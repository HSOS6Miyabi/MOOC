use crate::App;
use serde_json::{Value, json};
use sqlx::Row;
use std::{process::Stdio, sync::Arc};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
use uuid::Uuid;

pub async fn run(app: Arc<App>) -> anyhow::Result<()> {
    let worker = Uuid::new_v4().to_string();
    let mut capabilities = capabilities().await;
    capabilities["java"] = json!(crate::judging::available(&app).await);
    let role = std::env::var("WORKER_ROLE").unwrap_or("all".into());
    let media = role == "media" || role == "all";
    let java = role == "judge" || role == "all";
    let mut capability_checked = std::time::Instant::now();
    let mut cleanup_checked = std::time::Instant::now() - std::time::Duration::from_secs(61);
    let mut tasks = tokio::task::JoinSet::new();
    tracing::info!(%role, "worker started");
    loop {
        let runtime = crate::runtime_settings::load(&app)
            .await
            .map_err(|e| anyhow::anyhow!(e.1))?;
        let count = runtime.number("WORKER_CONCURRENCY") as usize;
        let video_limit = runtime.number("VIDEO_CONCURRENCY");
        let document_limit = runtime.number("DOCUMENT_CONCURRENCY");
        let metadata_limit = runtime.number("MEDIA_METADATA_CONCURRENCY");
        let judge_limit = runtime.number("JUDGE_CONCURRENCY");
        let quality_limit = runtime.number("QUALITY_CONCURRENCY");
        let similarity_limit = runtime.number("SIMILARITY_CONCURRENCY");
        if capability_checked.elapsed().as_secs() >= 15 {
            capabilities["java"] = json!(crate::judging::available(&app).await);
            capability_checked = std::time::Instant::now();
        }
        if let Err(error) = crate::assessment::submit_expired(&app).await {
            tracing::warn!(error=?error,"automatic submission deferred");
        }
        if media && cleanup_checked.elapsed().as_secs() >= 60 {
            if let Err(error) = crate::uploads::cleanup_expired(&app).await {
                tracing::warn!(error=?error,"expired upload cleanup deferred");
            }
            if let Err(error) = crate::direct_uploads::cleanup_expired(&app).await {
                tracing::warn!(error=?error,"S3 upload cleanup deferred");
            }
            if let Err(error) = crate::assets::cleanup_retention(&app).await {
                tracing::warn!(error=?error,"recycle bin cleanup deferred");
            }
            if let Err(error) = crate::direct_uploads::cleanup_deletions(&app).await {
                tracing::warn!(error=?error,"storage deletion deferred");
            }
            cleanup_checked = std::time::Instant::now();
        }
        sqlx::query("INSERT INTO worker_capabilities(id,capabilities) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET capabilities=$2,updated_at=now()")
   .bind(&worker).bind(&capabilities).execute(&app.db).await?;
        sqlx::query("UPDATE jobs SET status=CASE WHEN tries>=3 THEN 'failed' ELSE 'queued' END,lease_id=NULL,locked_at=NULL,available_at=now(),error='执行进程中断，等待重试',updated_at=now() WHERE status='running' AND COALESCE(heartbeat_at,locked_at)<now()-interval '120 seconds'").execute(&app.db).await?;
        while tasks.len() < count {
            let lease = Uuid::new_v4();
            let llm_configured = crate::llm::configured(&app).await;
            let mut claim = app.db.begin().await?;
            // Serialize job claims across workers so the next statement sees committed limits.
            sqlx::query("SELECT pg_advisory_xact_lock(1935897187,1)")
                .execute(&mut *claim)
                .await?;
            let row=sqlx::query("UPDATE jobs SET status='running',lease_id=$1,locked_at=now(),heartbeat_at=now(),tries=tries+1,updated_at=now() WHERE id=(SELECT id FROM jobs WHERE status='queued' AND available_at<=now() AND ((kind IN ('document','video','probe') AND $5) OR (kind IN ('judge','java_run') AND $6 AND $7) OR (kind='quality' AND $6 AND $8) OR (kind='similarity' AND $6)) AND (kind<>'video' OR ($2::jsonb ? COALESCE(payload#>>'{options,encoder}','libvpx-vp9') AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='video')<$9)) AND (kind<>'document' OR ($3 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='document')<$10)) AND (kind<>'probe' OR ($4 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='probe')<$11)) AND (kind NOT IN ('judge','java_run') OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind IN ('judge','java_run'))<$12) AND (kind<>'quality' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='quality')<$13) AND (kind<>'similarity' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='similarity')<$14) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,kind,payload")
    .bind(lease)
    .bind(&capabilities["encoders"])
    .bind(capabilities["documents"].as_bool().unwrap_or(false))
    .bind(capabilities["probe"].as_bool().unwrap_or(false))
    .bind(media)
    .bind(java)
    .bind(capabilities["java"].as_bool().unwrap_or(false))
    .bind(llm_configured)
    .bind(video_limit)
    .bind(document_limit)
    .bind(metadata_limit)
    .bind(judge_limit)
    .bind(quality_limit)
    .bind(similarity_limit)
    .fetch_optional(&mut *claim)
    .await?;
            claim.commit().await?;
            let Some(row) = row else {
                break;
            };
            let app = app.clone();
            tasks.spawn(async move {
                let id: Uuid = row.get("id");
                let kind: String = row.get("kind");
                let payload: Value = row.get("payload");
                if let Err(error) = execute(app, id, lease, kind, payload).await {
                    tracing::error!(%id,%error,"job bookkeeping failed");
                }
            });
        }
        tokio::select! {_=tokio::signal::ctrl_c()=>{tasks.abort_all();return Ok(());},_=tokio::time::sleep(std::time::Duration::from_secs(2))=>{},_=tasks.join_next(),if !tasks.is_empty()=>{}}
    }
}

async fn capabilities() -> Value {
    let output = Command::new(std::env::var("FFMPEG_PATH").unwrap_or("ffmpeg".into()))
        .arg("-encoders")
        .output()
        .await;
    let mut encoders = Vec::new();
    if let Ok(out) = output {
        let list = String::from_utf8_lossy(&out.stdout);
        if list.contains("libvpx-vp9") {
            encoders.push("libvpx-vp9");
        }
        if list.contains("libx264") {
            encoders.push("libx264");
        }
        if Command::new("nvidia-smi")
            .args(["--query-gpu=name", "--format=csv,noheader"])
            .output()
            .await
            .is_ok_and(|v| v.status.success())
        {
            for name in ["h264_nvenc", "hevc_nvenc"] {
                if list.contains(name) {
                    encoders.push(name);
                }
            }
        }
    }
    let documents = Command::new(std::env::var("LIBREOFFICE_PATH").unwrap_or("libreoffice".into()))
        .arg("--version")
        .output()
        .await
        .is_ok_and(|v| v.status.success());
    let probe = Command::new(std::env::var("FFPROBE_PATH").unwrap_or("ffprobe".into()))
        .arg("-version")
        .output()
        .await
        .is_ok_and(|v| v.status.success());
    json!({"encoders":encoders,"documents":documents,"probe":probe})
}

async fn execute(
    app: Arc<App>,
    id: Uuid,
    lease: Uuid,
    kind: String,
    payload: Value,
) -> anyhow::Result<()> {
    let heartbeat_app = app.clone();
    let heartbeat = tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            let updated=sqlx::query("UPDATE jobs SET heartbeat_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(id).bind(lease).execute(&heartbeat_app.db).await;
            if !updated.is_ok_and(|r| r.rows_affected() == 1) {
                break;
            }
        }
    });
    let work = async {
        match kind.as_str() {
            "document" => document(&app, id, lease, &payload).await,
            "video" => video(&app, id, lease, &payload).await,
            "probe" => probe(&app, &payload).await,
            "judge" => {
                let mut input = payload.clone();
                input["_job_id"] = json!(id);
                input["_lease_id"] = json!(lease);
                crate::judging::judge(&app, &input).await
            }
            "java_run" => crate::judging::run(&app, &payload).await,
            "quality" => crate::quality::execute(&app, id, lease, &payload).await,
            "similarity" => crate::similarity::execute(&app, &payload).await,
            _ => anyhow::bail!("unsupported task"),
        }
    };
    let cancelled = async {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let active = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=$1 AND lease_id=$2 AND status='running')",
            )
            .bind(id)
            .bind(lease)
            .fetch_one(&app.db)
            .await?;
            if !active {
                return Ok::<(), sqlx::Error>(());
            }
        }
    };
    let result = tokio::select! {
     result=tokio::time::timeout(std::time::Duration::from_secs(7200),work)=>result.unwrap_or_else(|_|Err(anyhow::anyhow!("任务执行超时"))),
     _=cancelled=>Err(anyhow::anyhow!("任务已取消或执行租约已失效"))
    };
    heartbeat.abort();
    match result {
        Ok(value) => {
            sqlx::query("UPDATE jobs SET status='completed',progress=1,result=$3,error=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(id).bind(lease).bind(value).execute(&app.db).await?;
        }
        Err(error) => {
            tracing::warn!(%id,%error,"background processing failed");
            let message = error.to_string();
            let non_retryable = kind == "quality" && message.contains("模型评分格式无效");
            sqlx::query("UPDATE jobs SET status=CASE WHEN $4 OR tries>=3 THEN 'failed' ELSE 'queued' END,error=$3,log=RIGHT(COALESCE(log,'')||E'\\nerror='||$3,16000),available_at=CASE WHEN $4 THEN now() ELSE now()+interval '20 seconds' END,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'")
                .bind(id)
                .bind(lease)
                .bind(message.chars().take(2000).collect::<String>())
                .bind(non_retryable)
                .execute(&app.db)
                .await?;
            if kind == "judge" {
                crate::judging::mark_failed(&app, id, lease, &payload).await?;
            }
            if let Some(asset) = payload["asset_id"]
                .as_str()
                .and_then(|s| s.parse::<Uuid>().ok())
            {
                sqlx::query("UPDATE assets SET state='failed' WHERE id=$1 AND EXISTS(SELECT 1 FROM jobs WHERE id=$2 AND lease_id=$3 AND status='failed')").bind(asset).bind(id).bind(lease).execute(&app.db).await?;
            }
        }
    }
    Ok(())
}

async fn probe(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let asset = crate::domain::id(payload, "asset_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let path: String = sqlx::query_scalar("SELECT path FROM assets WHERE id=$1")
        .bind(asset)
        .fetch_one(&app.db)
        .await?;
    let input = app.storage.materialize(&path).await?;
    let metadata = video_metadata(input.path()).await?;
    sqlx::query("UPDATE assets SET metadata=metadata||$2,state='ready' WHERE id=$1")
        .bind(asset)
        .bind(&metadata)
        .execute(&app.db)
        .await?;
    Ok(json!({"asset_id":asset,"metadata":metadata}))
}

async fn video_metadata(path: &std::path::Path) -> anyhow::Result<Value> {
    let output = Command::new(std::env::var("FFPROBE_PATH").unwrap_or("ffprobe".into()))
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "format=duration:stream=width,height,r_frame_rate,codec_name",
            "-of",
            "json",
        ])
        .arg(path)
        .kill_on_drop(true)
        .output()
        .await?;
    anyhow::ensure!(output.status.success(), "无法读取视频信息");
    let value: Value = serde_json::from_slice(&output.stdout)?;
    let stream = &value["streams"][0];
    let duration = value["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    anyhow::ensure!(
        duration.is_finite() && duration > 0.0 && stream["width"].as_u64().unwrap_or(0) > 0,
        "视频信息无效"
    );
    Ok(
        json!({"duration":duration,"width":stream["width"],"height":stream["height"],"frame_rate":stream["r_frame_rate"],"codec":stream["codec_name"]}),
    )
}

async fn document(app: &App, id: Uuid, lease: Uuid, payload: &Value) -> anyhow::Result<Value> {
    let asset = crate::domain::id(payload, "asset_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let path: String = sqlx::query_scalar("SELECT path FROM assets WHERE id=$1")
        .bind(asset)
        .fetch_one(&app.db)
        .await?;
    let input = app.storage.materialize(&path).await?;
    let work = app
        .storage
        .create_dir(format!("document-{id}-{lease}"))
        .await?;
    let profile = work.join("profile");
    let profile = url::Url::from_directory_path(&profile)
        .map_err(|_| anyhow::anyhow!("invalid conversion directory"))?;
    let mut command =
        Command::new(std::env::var("LIBREOFFICE_PATH").unwrap_or("libreoffice".into()));
    command
        .arg(format!("-env:UserInstallation={profile}"))
        .args([
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(&work)
        .arg(input.path())
        .stdin(Stdio::null())
        .kill_on_drop(true);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::process::isolate(&mut command);
    let timeout = crate::runtime_settings::load(app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?
        .number("DOCUMENT_TIMEOUT_SECONDS") as u64;
    let child = command.spawn()?;
    let mut group = crate::process::ProcessGroup::new(child.id());
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(timeout),
        child.wait_with_output(),
    )
    .await;
    if result.as_ref().is_ok_and(|value| value.is_ok()) {
        group.disarm();
    }
    let output = result.map_err(|_| anyhow::anyhow!("文档转换超时"))??;
    anyhow::ensure!(
        output.status.success(),
        "文档转换失败：{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stem = input
        .path()
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow::anyhow!("invalid source path"))?;
    let relative = format!("document-{id}-{lease}/{stem}.pdf");
    let metadata = app.storage.metadata(&relative).await?;
    anyhow::ensure!(metadata.len() > 0, "未生成预览文件");
    let destination = app.storage.related_path(&path, &relative)?;
    let mut tx = app.db.begin().await?;
    let active: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM jobs WHERE id=$1 AND lease_id=$2 AND status='running' FOR UPDATE",
    )
    .bind(id)
    .bind(lease)
    .fetch_optional(&mut *tx)
    .await?;
    anyhow::ensure!(active.is_some(), "任务已取消");
    let remote = app.storage.provider_using(&destination, &mut *tx).await?;
    app.storage
        .publish_resolved(&relative, &destination, "application/pdf", remote)
        .await?;
    sqlx::query("UPDATE assets SET preview_path=$2,state='ready' WHERE id=$1")
        .bind(asset)
        .bind(&destination)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if destination.starts_with("s3/") {
        let _ = tokio::fs::remove_dir_all(&work).await;
    } else {
        let _ = tokio::fs::remove_dir_all(work.join("profile")).await;
    }
    Ok(json!({"asset_id":asset,"preview_ready":true}))
}

async fn video(app: &App, id: Uuid, lease: Uuid, payload: &Value) -> anyhow::Result<Value> {
    let source = crate::domain::id(payload, "source_asset_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let asset = crate::domain::id(payload, "asset_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let row = sqlx::query("SELECT path,size FROM assets WHERE id=$1")
        .bind(source)
        .fetch_one(&app.db)
        .await?;
    let path: String = row.get("path");
    let input = app.storage.materialize(&path).await?;
    let original_size: i64 = row.get("size");
    let duration: f64 = sqlx::query_scalar(
        "SELECT COALESCE((metadata->>'duration')::double precision,0) FROM assets WHERE id=$1",
    )
    .bind(source)
    .fetch_one(&app.db)
    .await?;
    let options = &payload["options"];
    let encoder = options["encoder"].as_str().unwrap_or("libvpx-vp9");
    let sample_seconds = options["sample_seconds"]
        .as_u64()
        .filter(|value| (1..=60).contains(value));
    let start_log = format!(
        "video start encoder={encoder} sample_seconds={} options={options}",
        sample_seconds
            .map(|value| value.to_string())
            .unwrap_or_else(|| "full".into())
    );
    sqlx::query("UPDATE jobs SET log=RIGHT(COALESCE(log,'')||E'\\n'||$3,16000),updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'")
        .bind(id)
        .bind(lease)
        .bind(start_log)
        .execute(&app.db)
        .await?;
    let progress_duration = sample_seconds
        .map(|value| duration.min(value as f64))
        .unwrap_or(duration)
        .max(0.001);
    let webm = encoder == "libvpx-vp9";
    let output = format!("{asset}-{lease}.{}", if webm { "webm" } else { "mp4" });
    let mut command = Command::new(std::env::var("FFMPEG_PATH").unwrap_or("ffmpeg".into()));
    command
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(input.path())
        .args(["-map", "0:v:0", "-map", "0:a:0?"]);
    if webm {
        let arguments = crate::media::Vp9Options {
            crf: options["crf"].as_u64().unwrap_or(24) as u8,
            cpu_used: options["cpu_used"].as_u64().unwrap_or(2) as u8,
        }
        .arguments()?;
        command.args(arguments);
    } else if encoder == "libx264" {
        let arguments = crate::media::H264Options {
            crf: options["crf"].as_u64().unwrap_or(23) as u8,
            preset: options["preset"].as_str().unwrap_or("medium").to_string(),
        }
        .arguments()?;
        command.args(arguments);
    } else {
        anyhow::ensure!(
            ["h264_nvenc", "hevc_nvenc"].contains(&encoder),
            "invalid encoder"
        );
        let preset = options["preset"].as_str().unwrap_or("p6");
        anyhow::ensure!(
            ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].contains(&preset),
            "invalid preset"
        );
        let quality = options["cq"].as_u64().unwrap_or(20);
        anyhow::ensure!(quality <= 51, "invalid quality");
        command.args([
            "-c:v",
            encoder,
            "-preset",
            preset,
            "-rc",
            "vbr",
            "-cq",
            &quality.to_string(),
            "-b:v",
            "0",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
        ]);
    }
    if let Some(seconds) = sample_seconds {
        command.arg("-t").arg(seconds.to_string());
    }
    command
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(app.storage.local_path(&output)?)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::process::isolate(&mut command);
    let mut child = command.spawn()?;
    let mut group = crate::process::ProcessGroup::new(child.id());
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing stderr"))?;
    let error_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr).lines();
        let mut last = String::new();
        while let Ok(Some(line)) = reader.next_line().await {
            last = line.chars().take(2000).collect();
        }
        last
    });
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing stdout"))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut last_check = std::time::Instant::now();
    while let Some(line) = lines.next_line().await? {
        if duration > 0.0 {
            if let Some(time) = line
                .strip_prefix("out_time_us=")
                .and_then(|s| s.parse::<f64>().ok())
            {
                let progress = (time / 1_000_000.0 / progress_duration).clamp(0.0, 0.99) as f32;
                sqlx::query("UPDATE jobs SET progress=$3,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(id).bind(lease).bind(progress).execute(&app.db).await?;
            }
        }
        if last_check.elapsed().as_secs() >= 2 {
            last_check = std::time::Instant::now();
            let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=$1 AND lease_id=$2 AND status='running')").bind(id).bind(lease).fetch_one(&app.db).await?;
            if !active {
                child.kill().await?;
                anyhow::bail!("任务已取消");
            }
        }
    }
    let status = child.wait().await?;
    group.disarm();
    let errors = error_task.await.unwrap_or_default();
    anyhow::ensure!(status.success(), "视频编码失败：{errors}");
    let size = app.storage.metadata(&output).await?.len();
    anyhow::ensure!(size > 0, "编码结果为空");
    let mut tx = app.db.begin().await?;
    let active: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM jobs WHERE id=$1 AND lease_id=$2 AND status='running' FOR UPDATE",
    )
    .bind(id)
    .bind(lease)
    .fetch_optional(&mut *tx)
    .await?;
    anyhow::ensure!(active.is_some(), "任务已取消");
    let metadata = video_metadata(&app.storage.local_path(&output)?).await?;
    let destination = app.storage.related_path(&path, &output)?;
    let remote = app.storage.provider_using(&destination, &mut *tx).await?;
    app.storage
        .publish_resolved(
            &output,
            &destination,
            if webm { "video/webm" } else { "video/mp4" },
            remote,
        )
        .await?;
    sqlx::query(
        "UPDATE assets SET state='ready',path=$2,size=$3,metadata=metadata||$4 WHERE id=$1",
    )
    .bind(asset)
    .bind(&destination)
    .bind(size as i64)
    .bind(metadata)
    .execute(&mut *tx)
    .await?;
    if options["compatibility"].as_bool() == Some(true) {
        sqlx::query("UPDATE assets SET metadata=metadata||jsonb_build_object('compatibility_asset_id',$2::text) WHERE id=$1")
            .bind(source)
            .bind(asset)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE jobs SET log=RIGHT(COALESCE(log,'')||E'\\n'||$3,16000) WHERE id=$1 AND lease_id=$2 AND status='running'")
        .bind(id)
        .bind(lease)
        .bind(format!("video completed size={size}"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(
        json!({"asset_id":asset,"size":size,"source_size":original_size,"smaller":sample_seconds.is_none()&&size<(original_size as u64),"sample_seconds":sample_seconds,"encoding":options}),
    )
}
