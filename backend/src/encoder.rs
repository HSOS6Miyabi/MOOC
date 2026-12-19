use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, BufWriter},
    process::Command,
    sync::{Notify, OwnedSemaphorePermit, RwLock, Semaphore, watch},
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

const MAX_EVENT_BYTES: usize = 16 * 1024;
const MAX_JOB_SUBSCRIBERS: usize = 4;
const EVENT_PING: Duration = Duration::from_secs(10);
const EVENT_READ_DEADLINE: Duration = Duration::from_secs(35);
const MAX_EVENT_RECONNECTS: usize = 2;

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

#[derive(Serialize, Deserialize)]
struct JobEvent {
    id: Uuid,
    status: String,
    progress: f32,
    error: Option<String>,
}

impl JobEvent {
    fn from_view(view: &JobView, cancelled: bool) -> JobEvent {
        let mut event = JobEvent {
            id: view.id,
            status: view.status.clone(),
            progress: view.progress,
            error: view
                .error
                .as_ref()
                .map(|error| error.chars().take(1600).collect()),
        };
        if cancelled && !event.terminal() {
            event.status = "cancelled".into();
            event.error = Some("编码任务已取消或已过期".into());
        }
        event
    }

    fn terminal(&self) -> bool {
        matches!(self.status.as_str(), "completed" | "failed" | "cancelled")
    }
}

#[derive(Default)]
struct JobCancellation {
    flag: AtomicBool,
    notify: Notify,
}

impl JobCancellation {
    fn set(&self) {
        self.flag.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }

    fn is_set(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }

    async fn wait(&self) {
        let notification = self.notify.notified();
        tokio::pin!(notification);
        notification.as_mut().enable();
        if !self.is_set() {
            notification.await;
        }
    }
}

struct JobInterest {
    last_seen: Instant,
    subscribers: usize,
}

struct Job {
    view: watch::Sender<JobView>,
    directory: PathBuf,
    created: Instant,
    interest: std::sync::Mutex<JobInterest>,
    expiry_changed: Notify,
    cancelled: Arc<JobCancellation>,
    _admission: OwnedSemaphorePermit,
}

impl Job {
    fn touch(&self) {
        self.interest
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .last_seen = Instant::now();
    }

    fn subscribe(self: &Arc<Self>, capacity: OwnedSemaphorePermit) -> ApiResult<Subscription> {
        let mut interest = self
            .interest
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if interest.subscribers >= MAX_JOB_SUBSCRIBERS {
            return Err(failure(
                StatusCode::TOO_MANY_REQUESTS,
                "此编码任务的事件连接已满",
            ));
        }
        interest.subscribers += 1;
        self.expiry_changed.notify_one();
        Ok(Subscription {
            job: Arc::downgrade(self),
            cancelled: self.cancelled.clone(),
            _capacity: capacity,
        })
    }

    fn collect_at(&self, ttl: Duration, idle_timeout: Duration) -> Instant {
        let interest = self
            .interest
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let hard_stop = self.created + ttl;
        if interest.subscribers > 0 {
            hard_stop
        } else {
            hard_stop.min(interest.last_seen + idle_timeout)
        }
    }

    fn cancel(&self) {
        self.cancelled.set();
    }

    async fn cancellation(&self) {
        self.cancelled.wait().await;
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

// An unpolled response body must not retain the job, its files, or its admission
// permit after hard expiry. Only the bounded SSE permit and lightweight signal survive.
struct Subscription {
    job: Weak<Job>,
    cancelled: Arc<JobCancellation>,
    _capacity: OwnedSemaphorePermit,
}

impl Drop for Subscription {
    fn drop(&mut self) {
        let Some(job) = self.job.upgrade() else {
            return;
        };
        let mut interest = job
            .interest
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        interest.subscribers -= 1;
        if interest.subscribers == 0 {
            // Leave grace for reconnection or for the result GET after the completed event.
            interest.last_seen = Instant::now();
            job.expiry_changed.notify_one();
        }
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
    event_admission: Arc<Semaphore>,
    execution: Arc<Semaphore>,
    gpu_count: usize,
    next_gpu: AtomicUsize,
    maximum_bytes: u64,
    ttl: Duration,
    idle_timeout: Duration,
}

async fn expire_job(state: Weak<Encoder>, id: Uuid, job: Weak<Job>) {
    loop {
        let Some(job) = job.upgrade() else { return };
        let deadline = {
            let Some(state) = state.upgrade() else { return };
            job.collect_at(state.ttl, state.idle_timeout)
        };
        tokio::select! {
            _ = job.cancellation() => return,
            _ = job.expiry_changed.notified() => continue,
            _ = tokio::time::sleep_until(deadline.into()) => {},
        }
        let Some(state) = state.upgrade() else { return };
        let mut jobs = state.jobs.write().await;
        if !jobs
            .get(&id)
            .is_some_and(|current| Arc::ptr_eq(current, &job))
        {
            return;
        }
        // A fresh authenticated stream or GET can have renewed the grace while we waited.
        if Instant::now() >= job.collect_at(state.ttl, state.idle_timeout) {
            jobs.remove(&id);
            drop(jobs);
            job.cancel();
            return;
        }
    }
}

fn encoder_router(state: Arc<Encoder>) -> Router {
    Router::new()
        .route("/health", get(|| async { Json(json!({"status":"ok"})) }))
        .route("/v1/capabilities", get(capabilities))
        .route("/v1/jobs/{id}", post(upload).get(status).delete(cancel))
        .route("/v1/jobs/{id}/events", get(events))
        .route("/v1/jobs/{id}/result", get(download))
        .layer(DefaultBodyLimit::disable())
        .with_state(state)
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
    let queue_capacity = setting("ENCODER_QUEUE_CAPACITY", 64, 1024);
    let state = Arc::new(Encoder {
        token,
        root,
        jobs: RwLock::new(HashMap::new()),
        admission: Arc::new(Semaphore::new(queue_capacity)),
        event_admission: Arc::new(Semaphore::new(queue_capacity * MAX_JOB_SUBSCRIBERS)),
        execution: Arc::new(Semaphore::new(setting("ENCODER_CONCURRENCY", 8, 256))),
        gpu_count,
        next_gpu: AtomicUsize::new(0),
        maximum_bytes: setting("ENCODER_MAX_UPLOAD_MIB", 8192, 65536) as u64 * 1024 * 1024,
        ttl: Duration::from_secs(setting("ENCODER_JOB_TTL_SECONDS", 10800, 86400) as u64),
        idle_timeout: Duration::from_secs(setting("ENCODER_IDLE_TIMEOUT_SECONDS", 120, 3600) as u64),
    });
    let shutdown = state.clone();
    let router = encoder_router(state);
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
    value["job_events"] = json!(true);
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
        view: watch::Sender::new(JobView {
            id,
            status: "uploading".into(),
            progress: 0.0,
            error: None,
            size: None,
            encoding: options.clone(),
        }),
        directory,
        created: Instant::now(),
        interest: std::sync::Mutex::new(JobInterest {
            last_seen: Instant::now(),
            subscribers: 0,
        }),
        expiry_changed: Notify::new(),
        cancelled: Arc::new(JobCancellation::default()),
        _admission: admission,
    });
    jobs.insert(id, job.clone());
    drop(jobs);
    tokio::spawn(expire_job(Arc::downgrade(&state), id, Arc::downgrade(&job)));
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
        let mut jobs = state.jobs.write().await;
        if jobs
            .get(&id)
            .is_some_and(|current| Arc::ptr_eq(current, &job))
        {
            jobs.remove(&id);
        }
        drop(jobs);
        job.cancel();
        return Err(error);
    }
    job.view.send_modify(|view| view.status = "queued".into());
    let view = job.view.borrow().clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            result=tokio::time::timeout(Duration::from_secs(7200),encode(&state,&job,&options))=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("编码执行超时"))),
            _=job.cancellation()=>Err(anyhow::anyhow!("编码任务已取消")),
        };
        job.view.send_modify(|view| match result {
            Ok(size) => {
                view.status = "completed".into();
                view.progress = 1.0;
                view.size = Some(size);
            }
            Err(error) => {
                view.status = if job.cancelled.is_set() {
                    "cancelled"
                } else {
                    "failed"
                }
                .into();
                view.error = Some(error.to_string());
            }
        });
    });
    Ok((StatusCode::ACCEPTED, Json(view)))
}

async fn encode(state: &Encoder, job: &Job, options: &Value) -> anyhow::Result<u64> {
    let _permit = state.execution.acquire().await?;
    job.view.send_modify(|view| view.status = "running".into());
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
            let progress = (time / 1_000_000.0 / duration).clamp(0.0, 0.99) as f32;
            job.view.send_if_modified(|view| {
                if progress <= view.progress {
                    return false;
                }
                view.progress = progress;
                true
            });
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
    let jobs = state.jobs.read().await;
    let job = jobs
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
    let view = job.view.borrow().clone();
    Ok(Json(view))
}

async fn events(
    State(state): State<Arc<Encoder>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    authorize(&state, &headers)?;
    let jobs = state.jobs.read().await;
    let job = jobs
        .get(&id)
        .ok_or_else(|| failure(StatusCode::NOT_FOUND, "编码任务不存在或已过期"))?;
    // Register the stream while the same roster entry is protected from expiry.
    let capacity = state
        .event_admission
        .clone()
        .try_acquire_owned()
        .map_err(|_| failure(StatusCode::TOO_MANY_REQUESTS, "编码节点实时连接已满"))?;
    let subscription = job.subscribe(capacity)?;
    let updates = job.view.subscribe();
    drop(jobs);
    let stream = stream::unfold(
        (subscription, updates, true, false),
        |(subscription, mut updates, initial, done)| async move {
            if done {
                return None;
            }
            if !initial {
                tokio::select! {
                    change = updates.changed() => if change.is_err() && !subscription.cancelled.is_set() { return None; },
                    _ = subscription.cancelled.wait() => {},
                }
            }
            let status = JobEvent::from_view(
                &updates.borrow_and_update(),
                subscription.cancelled.is_set(),
            );
            let done = status.terminal();
            Some((
                Event::default().json_data(status),
                (subscription, updates, false, done),
            ))
        },
    );
    Ok((
        [
            (header::CACHE_CONTROL.as_str(), "no-store"),
            ("x-accel-buffering", "no"),
        ],
        Sse::new(stream).keep_alive(KeepAlive::new().interval(EVENT_PING)),
    )
        .into_response())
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
    let view = job.view.borrow().clone();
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

#[derive(Default)]
struct EventDecoder {
    line: Vec<u8>,
    data: Vec<u8>,
}

impl EventDecoder {
    fn push(&mut self, byte: u8) -> anyhow::Result<Option<JobEvent>> {
        if byte != b'\n' {
            anyhow::ensure!(self.line.len() < MAX_EVENT_BYTES, "编码节点事件行过长");
            self.line.push(byte);
            return Ok(None);
        }
        let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
        let event = if line.is_empty() && !self.data.is_empty() {
            let event = serde_json::from_slice(&self.data)?;
            self.data.clear();
            Some(event)
        } else {
            if let Some(data) = line.strip_prefix(b"data:") {
                let data = data.strip_prefix(b" ").unwrap_or(data);
                anyhow::ensure!(
                    self.data.len() + data.len() < MAX_EVENT_BYTES,
                    "编码节点事件过长"
                );
                self.data.extend_from_slice(data);
                self.data.push(b'\n');
            }
            None
        };
        self.line.clear();
        Ok(event)
    }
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

    async fn wait_for_result<F, O>(
        &self,
        client: &reqwest::Client,
        endpoint: &str,
        id: Uuid,
        mut on_progress: F,
    ) -> anyhow::Result<()>
    where
        F: FnMut(f32) -> O,
        O: std::future::Future<Output = anyhow::Result<()>>,
    {
        let events = format!("{endpoint}/events");
        let mut last = None;
        for attempt in 0..=MAX_EVENT_RECONNECTS {
            if attempt > 0 {
                // Retry only a broken transport; never fall back to periodic status GETs.
                tokio::time::sleep(Duration::from_millis(200 * attempt as u64)).await;
            }
            let request = client
                .get(&events)
                .bearer_auth(&self.token)
                .header(header::ACCEPT, "text/event-stream")
                .timeout(Duration::from_secs(7200));
            let mut response =
                match tokio::time::timeout(Duration::from_secs(20), request.send()).await {
                    Ok(Ok(response)) => response,
                    Ok(Err(_)) | Err(_) if attempt < MAX_EVENT_RECONNECTS => continue,
                    Ok(Err(error)) => return Err(error.into()),
                    Err(_) => anyhow::bail!("编码节点事件连接超时"),
                };
            let code = response.status();
            if code.is_server_error() && attempt < MAX_EVENT_RECONNECTS {
                continue;
            }
            anyhow::ensure!(
                code != StatusCode::NOT_FOUND && code != StatusCode::METHOD_NOT_ALLOWED,
                "编码节点不支持实时事件，或任务已过期；请确认远程编码节点已升级"
            );
            anyhow::ensure!(code == StatusCode::OK, "编码节点事件连接失败：{code}");
            anyhow::ensure!(
                response
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .is_some_and(|value| value
                        .split(';')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .eq_ignore_ascii_case("text/event-stream")),
                "编码节点未返回实时事件；请确认远程编码节点已升级"
            );
            let mut decoder = EventDecoder::default();
            loop {
                let chunk = match tokio::time::timeout(EVENT_READ_DEADLINE, response.chunk()).await
                {
                    Ok(Ok(Some(chunk))) => chunk,
                    _ => break,
                };
                for byte in chunk.iter().copied() {
                    let Some(event) = decoder.push(byte)? else {
                        continue;
                    };
                    anyhow::ensure!(event.id == id, "编码节点事件编号不匹配");
                    match event.status.as_str() {
                        "completed" => return Ok(()),
                        "failed" | "cancelled" => {
                            anyhow::bail!("{}", event.error.as_deref().unwrap_or("远程编码失败"))
                        }
                        "uploading" | "queued" | "running" => {}
                        _ => anyhow::bail!("编码节点返回了无效任务状态"),
                    }
                    let progress = event.progress.clamp(0.0, 0.99);
                    if last.is_none_or(|prior| progress > prior) {
                        on_progress(progress).await?;
                        last = Some(progress);
                    }
                }
            }
        }
        anyhow::bail!("编码节点事件流已断开，未收到终态")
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
        self.wait_for_result(&app.http, &endpoint, lease, |progress| async move {
            let updated=sqlx::query("UPDATE jobs SET progress=$3,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(job).bind(lease).bind(progress).execute(&app.db).await?;
            anyhow::ensure!(updated.rows_affected() == 1, "编码任务已取消或租约已失效");
            Ok(())
        }).await?;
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
