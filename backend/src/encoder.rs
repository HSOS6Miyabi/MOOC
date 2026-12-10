use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures_util::{StreamExt, TryStreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, BufWriter},
    process::Command,
    sync::{Mutex, Notify, OwnedSemaphorePermit, RwLock, Semaphore},
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

type ApiResult<T> = Result<T, (StatusCode, Json<Value>)>;

fn failure(status: StatusCode, message: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({"error":message.into()})))
}

fn internal(error: impl std::fmt::Display) -> (StatusCode, Json<Value>) {
    tracing::warn!(error=%error, "encoder request failed");
    failure(StatusCode::INTERNAL_SERVER_ERROR, "编码节点处理失败")
}

fn setting(name: &str, default: usize, maximum: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
        .clamp(1, maximum)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Parameters {
    encoder: Option<String>,
    crf: Option<u8>,
    cpu_used: Option<u8>,
    cq: Option<u8>,
    preset: Option<String>,
    sample_seconds: Option<u8>,
}

#[derive(Clone, Serialize)]
struct JobView {
    id: Uuid,
    status: String,
    progress: f32,
    error: Option<String>,
    size: Option<u64>,
    encoding: Value,
}

struct Job {
    view: Mutex<JobView>,
    directory: PathBuf,
    created: Instant,
    last_seen: std::sync::Mutex<Instant>,
    cancelled: AtomicBool,
    notify: Notify,
    _admission: OwnedSemaphorePermit,
}

impl Job {
    fn touch(&self) {
        *self
            .last_seen
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Instant::now();
    }
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.notify.notify_one();
    }

    async fn cancellation(&self) {
        if !self.cancelled.load(Ordering::Acquire) {
            self.notify.notified().await;
        }
    }

    fn output(&self, options: &Value) -> PathBuf {
        self.directory.join(
            if options["encoder"].as_str().unwrap_or("libvpx-vp9") == "libvpx-vp9" {
                "output.webm"
            } else {
                "output.mp4"
            },
        )
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Err(error) = recycle_directory(&self.directory) {
            tracing::warn!(%error, "encoder task files could not be recycled");
        }
    }
}

fn recycle_directory(directory: &std::path::Path) -> std::io::Result<()> {
    let name = directory
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let owned = name
        .strip_prefix("encoder-job-")
        .is_some_and(|id| Uuid::parse_str(id).is_ok());
    if !directory.is_absolute() || !owned || !directory.exists() {
        return Ok(());
    }
    let root = directory
        .parent()
        .ok_or_else(|| std::io::Error::other("missing encoder storage root"))?;
    let trash = root.join(".trash");
    std::fs::create_dir_all(&trash)?;
    let entry = format!("{name}-{}", Uuid::new_v4());
    std::fs::rename(directory, trash.join(&entry))?;
    let metadata = json!({"original_path":directory,"recycled_at":chrono::Utc::now()});
    std::fs::write(
        trash.join(format!("{entry}.json")),
        serde_json::to_vec(&metadata).map_err(std::io::Error::other)?,
    )?;
    Ok(())
}

struct Encoder {
    token: String,
    root: PathBuf,
    jobs: RwLock<HashMap<Uuid, Arc<Job>>>,
    admission: Arc<Semaphore>,
    execution: Arc<Semaphore>,
    gpu_count: usize,
    next_gpu: AtomicUsize,
    maximum_bytes: u64,
    ttl: Duration,
    idle_timeout: Duration,
}

fn authorize(state: &Encoder, headers: &HeaderMap) -> ApiResult<()> {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    if bool::from(supplied.as_bytes().ct_eq(state.token.as_bytes())) {
        Ok(())
    } else {
        Err(failure(StatusCode::UNAUTHORIZED, "编码节点认证失败"))
    }
}

pub async fn serve() -> anyhow::Result<()> {
    let token = std::env::var("ENCODER_TOKEN")?;
    anyhow::ensure!(
        token.len() >= 32 && token.bytes().all(|byte| byte.is_ascii_graphic()),
        "ENCODER_TOKEN must contain at least 32 visible ASCII characters"
    );
    let root =
        PathBuf::from(std::env::var("ENCODER_STORAGE_PATH").unwrap_or("encoder-storage".into()));
    tokio::fs::create_dir_all(&root).await?;
    let root = tokio::fs::canonicalize(root).await?;
    let mut entries = tokio::fs::read_dir(&root).await?;
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name
            .strip_prefix("encoder-job-")
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
            && entry.file_type().await?.is_dir()
        {
            let path = entry.path();
            tokio::task::spawn_blocking(move || recycle_directory(&path)).await??;
        }
    }
    let gpu_count = Command::new("nvidia-smi")
        .args(["--query-gpu=index", "--format=csv,noheader"])
        .output()
        .await
        .ok()
        .filter(|output| output.status.success())
        .map(|output| {
            String::from_utf8_lossy(&output.stdout)
                .lines()
                .filter(|line| !line.trim().is_empty())
                .count()
        })
        .unwrap_or(0);
    let state = Arc::new(Encoder {
        token,
        root,
        jobs: RwLock::new(HashMap::new()),
        admission: Arc::new(Semaphore::new(setting("ENCODER_QUEUE_CAPACITY", 64, 1024))),
        execution: Arc::new(Semaphore::new(setting("ENCODER_CONCURRENCY", 8, 256))),
        gpu_count,
        next_gpu: AtomicUsize::new(0),
        maximum_bytes: setting("ENCODER_MAX_UPLOAD_MIB", 8192, 65536) as u64 * 1024 * 1024,
        ttl: Duration::from_secs(setting("ENCODER_JOB_TTL_SECONDS", 10800, 86400) as u64),
        idle_timeout: Duration::from_secs(setting("ENCODER_IDLE_TIMEOUT_SECONDS", 120, 3600) as u64),
    });
    let cleanup = Arc::downgrade(&state);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let Some(state) = cleanup.upgrade() else {
                break;
            };
            state.jobs.write().await.retain(|_, job| {
                let idle = job
                    .last_seen
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .elapsed();
                if job.created.elapsed() > state.ttl || idle > state.idle_timeout {
                    job.cancel();
                    false
                } else {
                    true
                }
            });
        }
    });
    let shutdown = state.clone();
    let router = Router::new()
        .route("/health", get(|| async { Json(json!({"status":"ok"})) }))
        .route("/v1/capabilities", get(capabilities))
        .route("/v1/jobs/{id}", post(upload).get(status).delete(cancel))
        .route("/v1/jobs/{id}/result", get(download))
        .layer(DefaultBodyLimit::disable())
        .with_state(state);
    let address = std::env::var("ENCODER_BIND_ADDRESS").unwrap_or("0.0.0.0:18330".into());
    let listener = tokio::net::TcpListener::bind(&address).await?;
    tracing::info!(%address, "HTTP encoder started");
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            #[cfg(unix)]
            {
                if let Ok(mut terminate) =
                    tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                {
                    tokio::select! { _=tokio::signal::ctrl_c()=>{}, _=terminate.recv()=>{} }
                } else {
                    let _ = tokio::signal::ctrl_c().await;
                }
            }
            #[cfg(not(unix))]
            {
                let _ = tokio::signal::ctrl_c().await;
            }
            for job in shutdown.jobs.read().await.values() {
                job.cancel();
            }
        })
        .await?;
    Ok(())
}

async fn capabilities(
    State(state): State<Arc<Encoder>>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    authorize(&state, &headers)?;
    let mut value = crate::worker::capabilities().await;
    value["gpu_count"] = json!(state.gpu_count);
    value["concurrency"] = json!(state.execution.available_permits());
    Ok(Json(value))
}

async fn upload(
    State(state): State<Arc<Encoder>>,
    Path(id): Path<Uuid>,
    Query(parameters): Query<Parameters>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<impl IntoResponse> {
    authorize(&state, &headers)?;
    let options = serde_json::to_value(parameters).map_err(internal)?;
    crate::media::video_arguments(&options)
        .map_err(|error| failure(StatusCode::BAD_REQUEST, error.to_string()))?;
    if !headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.split(';').next().unwrap_or("").trim() == "application/octet-stream"
        })
    {
        return Err(failure(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "请使用 application/octet-stream 发送原始视频",
        ));
    }
    let expected = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if expected.is_some_and(|size| size == 0 || size > state.maximum_bytes) {
        return Err(failure(
            StatusCode::PAYLOAD_TOO_LARGE,
            "视频大小超出编码节点限制",
        ));
    }
    let admission = state
        .admission
        .clone()
        .try_acquire_owned()
        .map_err(|_| failure(StatusCode::TOO_MANY_REQUESTS, "编码节点任务队列已满"))?;
    let directory = state.root.join(format!("encoder-job-{id}"));
    let mut jobs = state.jobs.write().await;
    if jobs.contains_key(&id) {
        return Err(failure(StatusCode::CONFLICT, "编码任务编号已存在"));
    }
    tokio::fs::create_dir(&directory).await.map_err(internal)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
            .await
            .map_err(internal)?;
    }
    let job = Arc::new(Job {
        view: Mutex::new(JobView {
            id,
            status: "uploading".into(),
            progress: 0.0,
            error: None,
            size: None,
            encoding: options.clone(),
        }),
        directory,
        created: Instant::now(),
        last_seen: std::sync::Mutex::new(Instant::now()),
        cancelled: AtomicBool::new(false),
        notify: Notify::new(),
        _admission: admission,
    });
    jobs.insert(id, job.clone());
    drop(jobs);
    let receive = async {
        let file = tokio::fs::File::create(job.directory.join("input"))
            .await
            .map_err(internal)?;
        let mut file = BufWriter::with_capacity(1024 * 1024, file);
        let mut stream = body.into_data_stream();
        let mut size = 0u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| failure(StatusCode::BAD_REQUEST, "视频传输中断"))?;
            size = size
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| failure(StatusCode::PAYLOAD_TOO_LARGE, "视频过大"))?;
            if size > state.maximum_bytes {
                return Err(failure(StatusCode::PAYLOAD_TOO_LARGE, "视频过大"));
            }
            file.write_all(&chunk).await.map_err(internal)?;
            job.touch();
        }
        if size == 0 || expected.is_some_and(|expected| expected != size) {
            return Err(failure(StatusCode::BAD_REQUEST, "视频数据不完整"));
        }
        file.flush().await.map_err(internal)?;
        Ok(())
    };
    let received = tokio::select! {
        result=tokio::time::timeout(Duration::from_secs(1800),receive)=>result.unwrap_or_else(|_|Err(failure(StatusCode::REQUEST_TIMEOUT,"视频上传超时"))),
        _=job.cancellation()=>Err(failure(StatusCode::CONFLICT,"编码任务已取消")),
    };
    if let Err(error) = received {
        state.jobs.write().await.remove(&id);
        return Err(error);
    }
    job.view.lock().await.status = "queued".into();
    let view = job.view.lock().await.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            result=tokio::time::timeout(Duration::from_secs(7200),encode(&state,&job,&options))=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("编码执行超时"))),
            _=job.cancellation()=>Err(anyhow::anyhow!("编码任务已取消")),
        };
        let mut view = job.view.lock().await;
        match result {
            Ok(size) => {
                view.status = "completed".into();
                view.progress = 1.0;
                view.size = Some(size);
            }
            Err(error) => {
                view.status = if job.cancelled.load(Ordering::Acquire) {
                    "cancelled"
                } else {
                    "failed"
                }
                .into();
                view.error = Some(error.to_string());
            }
        }
    });
    Ok((StatusCode::ACCEPTED, Json(view)))
}

async fn encode(state: &Encoder, job: &Job, options: &Value) -> anyhow::Result<u64> {
    let _permit = state.execution.acquire().await?;
    job.view.lock().await.status = "running".into();
    let metadata = crate::worker::video_metadata(&job.directory.join("input")).await?;
    let duration = metadata["duration"].as_f64().unwrap_or(0.0);
    let duration = options["sample_seconds"]
        .as_u64()
        .map(|seconds| duration.min(seconds as f64))
        .unwrap_or(duration)
        .max(0.001);
    let mut command = Command::new(std::env::var("FFMPEG_PATH").unwrap_or("ffmpeg".into()));
    command
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(job.directory.join("input"))
        .args(["-map", "0:v:0", "-map", "0:a:0?"])
        .args(crate::media::video_arguments(options)?);
    if options["encoder"]
        .as_str()
        .is_some_and(|encoder| encoder.ends_with("_nvenc"))
        && state.gpu_count > 0
    {
        let gpu = state.next_gpu.fetch_add(1, Ordering::Relaxed) % state.gpu_count;
        command.args(["-gpu", &gpu.to_string()]);
    }
    command
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(job.output(options))
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    crate::process::isolate(&mut command);
    let mut child = command.spawn()?;
    let mut group = crate::process::ProcessGroup::new(child.id());
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing encoder stderr"))?;
    let errors = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut last = String::new();
        while let Ok(Some(line)) = lines.next_line().await {
            last = line.chars().take(2000).collect();
        }
        last
    });
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing encoder progress"))?;
    let mut lines = BufReader::new(stdout).lines();
    while let Some(line) = lines.next_line().await? {
        if let Some(time) = line
            .strip_prefix("out_time_us=")
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite())
        {
            job.view.lock().await.progress =
                (time / 1_000_000.0 / duration).clamp(0.0, 0.99) as f32;
        }
    }
    let status = child.wait().await?;
    group.disarm();
    let error = errors.await.unwrap_or_default();
    anyhow::ensure!(status.success(), "视频编码失败：{error}");
    let size = tokio::fs::metadata(job.output(options)).await?.len();
    anyhow::ensure!(size > 0, "编码结果为空");
    Ok(size)
}

async fn lookup(state: &Encoder, id: Uuid) -> ApiResult<Arc<Job>> {
    let job = state
        .jobs
        .read()
        .await
        .get(&id)
        .cloned()
        .ok_or_else(|| failure(StatusCode::NOT_FOUND, "编码任务不存在或已过期"))?;
    job.touch();
    Ok(job)
}

async fn status(
    State(state): State<Arc<Encoder>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> ApiResult<Json<JobView>> {
    authorize(&state, &headers)?;
    let job = lookup(&state, id).await?;
    let view = job.view.lock().await.clone();
    Ok(Json(view))
}

async fn cancel(
    State(state): State<Arc<Encoder>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> ApiResult<StatusCode> {
    authorize(&state, &headers)?;
    if let Some(job) = state.jobs.write().await.remove(&id) {
        job.cancel();
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn download(
    State(state): State<Arc<Encoder>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    authorize(&state, &headers)?;
    let job = lookup(&state, id).await?;
    let view = job.view.lock().await.clone();
    if view.status != "completed" {
        return Err(failure(StatusCode::CONFLICT, "编码结果尚未就绪"));
    }
    let file = tokio::fs::File::open(job.output(&view.encoding))
        .await
        .map_err(internal)?;
    let stream = ReaderStream::with_capacity(file, 1024 * 1024).map(move |chunk| {
        let _keep_alive = &job;
        chunk
    });
    let mime = if view.encoding["encoder"].as_str().unwrap_or("libvpx-vp9") == "libvpx-vp9" {
        "video/webm"
    } else {
        "video/mp4"
    };
    Ok((
        [
            (header::CONTENT_TYPE, mime.to_owned()),
            (header::CONTENT_LENGTH, view.size.unwrap_or(0).to_string()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

#[derive(Clone)]
pub struct Remote {
    base: String,
    token: String,
}

impl Remote {
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        let Some(base) = std::env::var("REMOTE_ENCODER_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
        else {
            return Ok(None);
        };
        let token = std::env::var("REMOTE_ENCODER_TOKEN")?;
        Self::parse(&base, &token).map(Some)
    }

    fn parse(base: &str, token: &str) -> anyhow::Result<Self> {
        let url = url::Url::parse(base.trim())?;
        anyhow::ensure!(
            ["http", "https"].contains(&url.scheme())
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none(),
            "invalid REMOTE_ENCODER_URL"
        );
        anyhow::ensure!(
            token.len() >= 32 && token.bytes().all(|byte| byte.is_ascii_graphic()),
            "REMOTE_ENCODER_TOKEN must contain at least 32 visible ASCII characters"
        );
        Ok(Self {
            base: url.to_string().trim_end_matches('/').to_owned(),
            token: token.to_owned(),
        })
    }

    pub async fn capabilities(&self, client: &reqwest::Client) -> anyhow::Result<Value> {
        let response = client
            .get(format!("{}/v1/capabilities", self.base))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(10))
            .send()
            .await?;
        anyhow::ensure!(
            response.status().is_success(),
            "编码节点能力查询失败：{}",
            response.status()
        );
        Ok(response.json().await?)
    }

    pub async fn encode(
        &self,
        app: &crate::App,
        job: Uuid,
        lease: Uuid,
        options: &Value,
        input: &std::path::Path,
        output: &std::path::Path,
    ) -> anyhow::Result<()> {
        let endpoint = format!("{}/v1/jobs/{lease}", self.base);
        let _cleanup = RemoteCleanup {
            client: app.http.clone(),
            endpoint: endpoint.clone(),
            token: self.token.clone(),
        };
        let mut query = Vec::new();
        for key in [
            "encoder",
            "crf",
            "cpu_used",
            "cq",
            "preset",
            "sample_seconds",
        ] {
            if let Some(value) = options.get(key).filter(|value| !value.is_null()) {
                query.push((
                    key,
                    value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string()),
                ));
            }
        }
        let file = tokio::fs::File::open(input).await?;
        let size = file.metadata().await?.len();
        let body = http_body_util::StreamBody::new(
            ReaderStream::with_capacity(file, 1024 * 1024).map_ok(http_body::Frame::data),
        );
        let response = app
            .http
            .post(&endpoint)
            .bearer_auth(&self.token)
            .query(&query)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::CONTENT_LENGTH, size.to_string())
            .body(reqwest::Body::wrap(body))
            .timeout(Duration::from_secs(7200))
            .send()
            .await?;
        anyhow::ensure!(
            response.status() == StatusCode::ACCEPTED,
            "编码节点拒绝任务：{}",
            response.status()
        );
        loop {
            let response = app
                .http
                .get(&endpoint)
                .bearer_auth(&self.token)
                .timeout(Duration::from_secs(20))
                .send()
                .await?;
            anyhow::ensure!(
                response.status().is_success(),
                "编码节点任务查询失败：{}",
                response.status()
            );
            let view: Value = response.json().await?;
            match view["status"].as_str() {
                Some("completed") => break,
                Some("failed" | "cancelled") => {
                    anyhow::bail!("{}", view["error"].as_str().unwrap_or("远程编码失败"))
                }
                Some("queued" | "running") => {}
                _ => anyhow::bail!("编码节点返回了无效任务状态"),
            }
            let progress = view["progress"]
                .as_f64()
                .filter(|value| value.is_finite())
                .unwrap_or(0.0)
                .clamp(0.0, 0.99) as f32;
            let updated=sqlx::query("UPDATE jobs SET progress=$3,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(job).bind(lease).bind(progress).execute(&app.db).await?;
            anyhow::ensure!(updated.rows_affected() == 1, "编码任务已取消或租约已失效");
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let mut response = app
            .http
            .get(format!("{endpoint}/result"))
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(7200))
            .send()
            .await?;
        anyhow::ensure!(
            response.status().is_success(),
            "编码结果下载失败：{}",
            response.status()
        );
        let expected = response.content_length();
        let file = tokio::fs::File::create(output).await?;
        let mut file = BufWriter::with_capacity(1024 * 1024, file);
        let mut received = 0u64;
        while let Some(chunk) = response.chunk().await? {
            received = received
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| anyhow::anyhow!("编码结果过大"))?;
            anyhow::ensure!(
                received <= 64 * 1024 * 1024 * 1024,
                "编码结果超出64 GiB限制"
            );
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        anyhow::ensure!(
            received > 0 && expected.is_none_or(|size| size == received),
            "编码结果不完整"
        );
        Ok(())
    }
}

struct RemoteCleanup {
    client: reqwest::Client,
    endpoint: String,
    token: String,
}

impl Drop for RemoteCleanup {
    fn drop(&mut self) {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let (client, endpoint, token) = (
                self.client.clone(),
                self.endpoint.clone(),
                self.token.clone(),
            );
            handle.spawn(async move {
                let _ = client
                    .delete(endpoint)
                    .bearer_auth(token)
                    .timeout(Duration::from_secs(10))
                    .send()
                    .await;
            });
        }
    }
}

#[cfg(test)]
mod tests {
    include!("encoder_tests.rs");
}
