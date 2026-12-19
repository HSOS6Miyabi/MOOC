use crate::App;
use serde_json::{Value, json};
use sqlx::Row;
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
use uuid::Uuid;

pub async fn run(app: Arc<App>) -> anyhow::Result<()> {
    let mut tasks = tokio::task::JoinSet::new();
    let mut maintenance = tokio::task::JoinSet::new();
    let result = {
        let work = run_worker(app, &mut tasks, &mut maintenance);
        tokio::pin!(work);
        tokio::select! {
            biased;
            _ = crate::process::shutdown_signal() => Ok(()),
            result = &mut work => result,
        }
    };
    tasks.abort_all();
    maintenance.abort_all();
    while tasks.join_next().await.is_some() {}
    while maintenance.join_next().await.is_some() {}
    result
}

async fn set_judge_capabilities(app: &App, capabilities: &mut Value, enabled: bool) {
    let runtimes = if enabled {
        crate::judging::worker_runtimes(app).await
    } else {
        Vec::new()
    };
    capabilities["java"] = json!(runtimes.contains(&crate::judging::LEGACY_JAVA));
    capabilities["teacher_trial"] = json!(enabled);
    capabilities["judge_runtimes"] = json!(runtimes);
}

async fn run_worker(
    app: Arc<App>,
    tasks: &mut tokio::task::JoinSet<()>,
    maintenance: &mut tokio::task::JoinSet<()>,
) -> anyhow::Result<()> {
    let worker = Uuid::new_v4().to_string();
    let role = std::env::var("WORKER_ROLE").unwrap_or("all".into());
    anyhow::ensure!(
        matches!(role.as_str(), "media" | "judge" | "all"),
        "invalid WORKER_ROLE"
    );
    let media = role == "media" || role == "all";
    let java = role == "judge" || role == "all";
    let remote = if media {
        crate::encoder::Remote::from_env()?
    } else {
        None
    };
    let mut capabilities = if media {
        execution_capabilities(&app, remote.as_ref()).await
    } else {
        json!({"encoders":[],"documents":false,"probe":false})
    };
    set_judge_capabilities(&app, &mut capabilities, java).await;
    let mut capability_checked = std::time::Instant::now();
    let mut advertised_at = std::time::Instant::now() - Duration::from_secs(6);
    if media {
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "storage_snapshot", 3600, async {
                    crate::storage_usage::snapshot(&task_app).await
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "storage_deduplication", 30, async {
                    crate::storage_usage::deduplicate(&task_app).await
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "teaching_reports", 60, async {
                    crate::teaching_reports::generate_due(&task_app)
                        .await
                        .map_err(|e| anyhow::anyhow!(e.1))
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "asset_retention", 60, async {
                    crate::assets::cleanup_retention(&task_app).await
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "expired_uploads", 60, async {
                    cleanup_uploads(&task_app).await
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let task_app = app.clone();
        maintenance.spawn(async move {
            loop {
                crate::scheduler::tick(&task_app, "storage_deletions", 15, async {
                    crate::direct_uploads::cleanup_deletions(&task_app)
                        .await
                        .map_err(|e| anyhow::anyhow!(e.1))
                })
                .await;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
    }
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
            if media {
                capabilities = execution_capabilities(&app, remote.as_ref()).await;
            }
            set_judge_capabilities(&app, &mut capabilities, java).await;
            capability_checked = std::time::Instant::now();
        }
        let submitted = crate::assessment::submit_expired(&app).await;
        crate::scheduler::observe(&app, "exam_submission", submitted.is_ok()).await;
        if let Err(error) = submitted {
            tracing::warn!(error=?error,"automatic submission deferred");
        }
        if advertised_at.elapsed() >= Duration::from_secs(5) {
            sqlx::query("INSERT INTO worker_capabilities(id,capabilities) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET capabilities=$2,updated_at=now()")
                .bind(&worker).bind(&capabilities).execute(&app.db).await?;
            advertised_at = std::time::Instant::now();
        }
        let recovered = recover_expired_jobs(&app).await;
        crate::scheduler::observe(&app, "job_recovery", recovered.is_ok()).await;
        if let Err(error) = recovered {
            tracing::warn!(%error, "job recovery deferred");
        }
        let quality_configured = java && crate::ai_management::configured(&app, "quality").await;
        while tasks.len() < count {
            let lease = Uuid::new_v4();
            let mut claim = app.db.begin().await?;
            // Serialize job claims across workers so the next statement sees committed limits.
            sqlx::query("SELECT pg_advisory_xact_lock(1935897187,1)")
                .execute(&mut *claim)
                .await?;
            let row=sqlx::query(r#"UPDATE jobs SET status='running',progress=0,error=NULL,lease_id=$1,locked_at=now(),heartbeat_at=now(),tries=tries+1,updated_at=now() WHERE id=(SELECT id FROM jobs WHERE status='queued' AND available_at<=now() AND (kind<>'teacher_trial' OR created_at>now()-interval '5 minutes') AND NOT EXISTS(SELECT 1 FROM job_scheduling s WHERE s.paused AND (s.kind='*' OR s.kind=jobs.kind OR (s.kind='java_run' AND jobs.kind='teacher_trial'))) AND ((kind IN ('document','video','probe','knowledge_index') AND $5) OR (kind IN ('judge','java_run','teacher_trial') AND $6 AND $7::jsonb @> CASE
                    WHEN payload ? 'judge_runtimes' THEN CASE
                      WHEN jsonb_typeof(payload->'judge_runtimes')='array' THEN CASE
                        WHEN jsonb_array_length(payload->'judge_runtimes')>0
                        THEN payload->'judge_runtimes' ELSE '["unsupported"]'::jsonb END
                      ELSE '["unsupported"]'::jsonb END
                    WHEN kind='java_run' THEN jsonb_build_array(
                      COALESCE(payload->>'language','java') || ':' || COALESCE(payload->>'jdk_target','21'))
                    WHEN kind='judge' THEN COALESCE((
                      SELECT jsonb_build_array(COALESCE(q->>'language','java') || ':' || COALESCE(q->>'jdk_target','21'))
                      FROM attempts a CROSS JOIN LATERAL jsonb_array_elements(a.questions) AS items(q)
                      WHERE a.id=CASE WHEN payload->>'attempt_id' ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
                        THEN (payload->>'attempt_id')::uuid END
                        AND q->>'id'=payload->>'question_id' AND q->>'type'='java'
                      LIMIT 1), '["unsupported"]'::jsonb)
                    WHEN kind='teacher_trial' THEN COALESCE((
                      SELECT jsonb_agg(DISTINCT (COALESCE(q->>'language','java') || ':' || COALESCE(q->>'jdk_target','21')))
                      FROM assessments a CROSS JOIN LATERAL jsonb_array_elements(a.questions) AS items(q)
                      WHERE a.id=CASE WHEN payload->>'assessment_id' ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
                        THEN (payload->>'assessment_id')::uuid END
                        AND a.revision::text=payload#>>'{trial,revision}'
                        AND NOT a.deleted AND a.purged_at IS NULL AND q->>'type'='java'
                        AND (payload#>'{trial,question_ids}') ? (q->>'id')
                        AND (payload#>>'{trial,run_question}' IS NULL OR q->>'id'=payload#>>'{trial,run_question}')
                        AND ((payload#>'{trial,answers}') -> (q->>'id')) <> 'null'::jsonb
                    ), '["unsupported"]'::jsonb)
                    ELSE '["unsupported"]'::jsonb END) OR (kind='quality' AND $6 AND $8) OR (kind='similarity' AND $6)) AND (kind<>'video' OR ($2::jsonb ? COALESCE(payload#>>'{options,encoder}','libvpx-vp9') AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='video')<$9)) AND (kind<>'document' OR ($3 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='document')<$10)) AND (kind<>'knowledge_index' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='knowledge_index')<$10) AND (kind<>'probe' OR ($4 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='probe')<$11)) AND (kind NOT IN ('judge','java_run','teacher_trial') OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind IN ('judge','java_run','teacher_trial'))<$12) AND (kind<>'quality' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='quality')<$13) AND (kind<>'similarity' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='similarity')<$14) ORDER BY priority DESC,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,kind,payload"#)
    .bind(lease)
    .bind(&capabilities["encoders"])
    .bind(capabilities["documents"].as_bool().unwrap_or(false))
    .bind(capabilities["probe"].as_bool().unwrap_or(false))
    .bind(media)
    .bind(java)
    .bind(&capabilities["judge_runtimes"])
    .bind(quality_configured)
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
        tokio::select! {
            _=tokio::time::sleep(Duration::from_secs(2))=>{},
            _=tasks.join_next(),if !tasks.is_empty()=>{}
        }
    }
}

async fn cleanup_uploads(app: &App) -> anyhow::Result<()> {
    let mut failed = false;
    if let Err(error) = crate::uploads::cleanup_expired(app).await {
        failed = true;
        tracing::warn!(error=?error,"expired upload cleanup deferred");
    }
    if let Err(error) = crate::direct_uploads::cleanup_expired(app).await {
        failed = true;
        tracing::warn!(error=?error,"S3 upload cleanup deferred");
    }
    if let Err(error) =
        sqlx::query("DELETE FROM worker_capabilities WHERE updated_at<now()-interval '1 day'")
            .execute(&app.db)
            .await
    {
        failed = true;
        tracing::warn!(%error, "inactive worker cleanup deferred");
    }
    anyhow::ensure!(!failed, "upload maintenance failed");
    Ok(())
}

async fn recover_expired_jobs(app: &App) -> anyhow::Result<()> {
    let jobs = sqlx::query(
        "SELECT id,lease_id,kind,payload FROM jobs WHERE status='running' AND COALESCE(heartbeat_at,locked_at)<now()-interval '120 seconds' ORDER BY COALESCE(heartbeat_at,locked_at),id LIMIT 100",
    )
    .fetch_all(&app.db)
    .await?;
    for job in jobs {
        let id: Uuid = job.get("id");
        let kind: String = job.get("kind");
        let payload: Value = job.get("payload");
        if let Err(error) = record_failure(
            app,
            id,
            job.get("lease_id"),
            &kind,
            &payload,
            "执行进程中断，等待重试",
            true,
        )
        .await
        {
            tracing::warn!(%id,%error,"expired job recovery deferred");
        }
    }
    Ok(())
}

async fn record_failure(
    app: &App,
    job: Uuid,
    lease: Option<Uuid>,
    kind: &str,
    payload: &Value,
    message: &str,
    expired: bool,
) -> anyhow::Result<()> {
    let mut tx = app.db.begin().await?;
    if expired {
        sqlx::query("SET LOCAL lock_timeout = '1s'")
            .execute(&mut *tx)
            .await?;
    }
    // The judge and manual regrade operations acquire the attempt before the job.
    let mut grade = None;
    if kind == "judge" {
        if let (Ok(attempt), Some(key)) = (
            crate::domain::id(payload, "attempt_id"),
            payload["question_id"].as_str(),
        ) {
            let row =
                sqlx::query("SELECT grading,grading_revision FROM attempts WHERE id=$1 FOR UPDATE")
                    .bind(attempt)
                    .fetch_optional(&mut *tx)
                    .await?;
            if let Some(row) = row {
                let mut grading: Value = row.get("grading");
                if row.get::<i32, _>("grading_revision")
                    == payload["generation"].as_i64().unwrap_or(1) as i32
                    && grading[key]["job_id"].as_str() == Some(job.to_string().as_str())
                    && !grading[key]["manual_override"].as_bool().unwrap_or(false)
                    && grading[key]["status"] != "graded"
                {
                    grading[key]["status"] = json!("error");
                    grading[key]["comment"] = json!("自动判题暂未完成，请等待教师处理。");
                    grade = Some((attempt, grading));
                }
            }
        }
    }
    let non_retryable =
        kind == "teacher_trial" || kind == "quality" && message.contains("模型评分格式无效");
    let status: Option<String> = sqlx::query_scalar(
        "UPDATE jobs SET status=CASE WHEN $4 OR tries>=3 THEN 'failed' ELSE 'queued' END,
         error=CASE WHEN $5 AND tries>=3 THEN '执行进程多次中断，任务执行失败' ELSE $3 END,
         log=RIGHT(COALESCE(log,'')||E'\\nerror='||$3,16000),
         available_at=CASE WHEN $5 OR $4 THEN now() ELSE now()+interval '20 seconds' END,
         lease_id=CASE WHEN $5 THEN NULL ELSE lease_id END,
         heartbeat_at=CASE WHEN $5 THEN NULL ELSE heartbeat_at END,
         locked_at=CASE WHEN $5 AND tries<3 THEN NULL ELSE locked_at END,
         progress=CASE WHEN $4 OR tries>=3 THEN progress ELSE 0 END,updated_at=now()
         WHERE id=$1 AND lease_id IS NOT DISTINCT FROM $2 AND status='running'
         AND (NOT $5 OR COALESCE(heartbeat_at,locked_at)<now()-interval '120 seconds')
         RETURNING status",
    )
    .bind(job)
    .bind(lease)
    .bind(message.chars().take(2000).collect::<String>())
    .bind(non_retryable)
    .bind(expired)
    .fetch_optional(&mut *tx)
    .await?;
    if status.as_deref() == Some("failed") {
        if let Some((attempt, grading)) = grade {
            crate::assessment::update_grade(&mut tx, attempt, &grading)
                .await
                .map_err(|e| anyhow::anyhow!(e.1))?;
        }
        mark_media_failed(&mut tx, job).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn lock_media_asset(
    connection: &mut sqlx::PgConnection,
    job: Uuid,
) -> std::result::Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar("SELECT a.id FROM jobs j JOIN assets a ON a.id=retention_uuid(j.payload->>'asset_id') WHERE j.id=$1 AND j.kind IN ('document','video','probe') FOR NO KEY UPDATE OF a")
        .bind(job).fetch_optional(connection).await
}

pub(crate) async fn mark_media_failed(
    connection: &mut sqlx::PgConnection,
    job: Uuid,
) -> std::result::Result<(), sqlx::Error> {
    if let Some(asset) = lock_media_asset(connection, job).await? {
        sqlx::query("UPDATE assets a SET state='failed' WHERE a.id=$1 AND a.state='processing' AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.status IN ('queued','running') AND j.kind IN ('document','video','probe') AND retention_uuid(j.payload->>'asset_id')=a.id)")
            .bind(asset).execute(connection).await?;
    }
    Ok(())
}

struct TemporaryOutput {
    path: PathBuf,
    directory: bool,
    retained: bool,
}

impl TemporaryOutput {
    fn new(path: PathBuf, directory: bool) -> Self {
        Self {
            path,
            directory,
            retained: false,
        }
    }

    fn retain(&mut self) {
        self.retained = true;
    }
}

impl Drop for TemporaryOutput {
    fn drop(&mut self) {
        if !self.retained {
            let result = if self.directory {
                std::fs::remove_dir_all(&self.path)
            } else {
                std::fs::remove_file(&self.path)
            };
            if let Err(error) = result {
                if error.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(%error,"temporary media cleanup deferred");
                }
            }
        }
    }
}

async fn execution_capabilities(app: &App, remote: Option<&crate::encoder::Remote>) -> Value {
    let mut value = capabilities().await;
    if let Some(remote) = remote {
        value["transport"] = json!("http");
        value["encoders"] = match remote.capabilities(&app.http).await {
            Ok(remote) => remote["encoders"]
                .as_array()
                .cloned()
                .map(Value::Array)
                .unwrap_or_else(|| json!([])),
            Err(error) => {
                tracing::warn!(%error, "HTTP encoder is unavailable");
                json!([])
            }
        };
    }
    value
}

pub(crate) async fn capabilities() -> Value {
    let output = Command::new(std::env::var("FFMPEG_PATH").unwrap_or("ffmpeg".into()))
        .arg("-encoders")
        .kill_on_drop(true)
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
        if list.contains("libx265") {
            encoders.push("libx265");
        }
        if Command::new("nvidia-smi")
            .args(["--query-gpu=name", "--format=csv,noheader"])
            .kill_on_drop(true)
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
        .kill_on_drop(true)
        .output()
        .await
        .is_ok_and(|v| v.status.success());
    let probe = Command::new(std::env::var("FFPROBE_PATH").unwrap_or("ffprobe".into()))
        .arg("-version")
        .kill_on_drop(true)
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
    let heartbeat = async {
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            let updated=sqlx::query("UPDATE jobs SET heartbeat_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(id).bind(lease).execute(&app.db).await?;
            anyhow::ensure!(updated.rows_affected() == 1, "任务执行租约已失效");
        }
    };
    let work = async {
        match kind.as_str() {
            "document" => document(&app, id, lease, &payload).await,
            "knowledge_index" => crate::knowledge_admin::execute(&app, id, lease, &payload).await,
            "video" => video(&app, id, lease, &payload).await,
            "probe" => probe(&app, id, lease, &payload).await,
            "judge" => {
                let mut input = payload.clone();
                input["_job_id"] = json!(id);
                input["_lease_id"] = json!(lease);
                crate::judging::judge(&app, &input).await
            }
            "teacher_trial" => crate::assessment::run_teacher_trial(&app, &payload).await,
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
     result=heartbeat=>result,
     result=cancelled=>match result { Ok(())=>Err(anyhow::anyhow!("任务已取消或执行租约已失效")), Err(error)=>Err(error.into()) }
    };
    match result {
        Ok(value) => {
            sqlx::query("UPDATE jobs SET status='completed',progress=1,result=$3,error=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(id).bind(lease).bind(value).execute(&app.db).await?;
        }
        Err(error) => {
            tracing::warn!(%id,%error,"background processing failed");
            let message = error.to_string();
            record_failure(&app, id, Some(lease), &kind, &payload, &message, false).await?;
        }
    }
    Ok(())
}

async fn probe(app: &App, id: Uuid, lease: Uuid, payload: &Value) -> anyhow::Result<Value> {
    let asset = crate::domain::id(payload, "asset_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let path: String = sqlx::query_scalar("SELECT path FROM assets WHERE id=$1")
        .bind(asset)
        .fetch_one(&app.db)
        .await?;
    let input = app.storage.materialize(&path).await?;
    let metadata = video_metadata(input.path()).await?;
    let mut tx = app.db.begin().await?;
    require_lease(&mut tx, id, lease).await?;
    sqlx::query("UPDATE assets SET metadata=metadata||$2,state='ready' WHERE id=$1")
        .bind(asset)
        .bind(&metadata)
        .execute(&mut *tx)
        .await?;
    let result = json!({"asset_id":asset,"metadata":metadata});
    complete_job(&mut tx, id, lease, &result).await?;
    tx.commit().await?;
    Ok(result)
}

pub(crate) async fn require_lease(
    connection: &mut sqlx::PgConnection,
    id: Uuid,
    lease: Uuid,
) -> anyhow::Result<()> {
    let active: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM jobs WHERE id=$1 AND lease_id=$2 AND status='running' FOR UPDATE",
    )
    .bind(id)
    .bind(lease)
    .fetch_optional(connection)
    .await?;
    anyhow::ensure!(active.is_some(), "任务已取消");
    Ok(())
}

pub(crate) async fn complete_job(
    connection: &mut sqlx::PgConnection,
    id: Uuid,
    lease: Uuid,
    result: &Value,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE jobs SET status='completed',progress=1,result=$3,error=NULL,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'")
        .bind(id).bind(lease).bind(result).execute(connection).await?;
    Ok(())
}

pub(crate) async fn video_metadata(path: &std::path::Path) -> anyhow::Result<Value> {
    let output = Command::new(std::env::var("FFPROBE_PATH").unwrap_or("ffprobe".into()))
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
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
    let mut temporary = TemporaryOutput::new(work.clone(), true);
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
    require_lease(&mut tx, id, lease).await?;
    let remote = app.storage.provider_using(&destination, &mut *tx).await?;
    app.storage
        .publish_resolved(&relative, &destination, "application/pdf", remote)
        .await?;
    sqlx::query("UPDATE assets SET preview_path=$2,state='ready' WHERE id=$1")
        .bind(asset)
        .bind(&destination)
        .execute(&mut *tx)
        .await?;
    let result = json!({"asset_id":asset,"preview_ready":true});
    complete_job(&mut tx, id, lease, &result).await?;
    // Preserve a published local file if the commit result is uncertain.
    if !destination.starts_with("s3/") {
        temporary.retain();
    }
    tx.commit().await?;
    if !destination.starts_with("s3/") {
        let _ = tokio::fs::remove_dir_all(work.join("profile")).await;
    }
    Ok(result)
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
    if options["compatibility"] == true {
        let valid: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND media_type='video/mp4' AND metadata->>'compatibility'='true' AND metadata->>'source_asset_id'=$2)")
            .bind(asset).bind(source.to_string()).fetch_one(&app.db).await?;
        anyhow::ensure!(
            valid && encoder == "libx264" && sample_seconds.is_none(),
            "兼容视频任务参数无效"
        );
    }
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
    let mut temporary = TemporaryOutput::new(app.storage.local_path(&output)?, false);
    if let Some(remote) = crate::encoder::Remote::from_env()? {
        remote
            .encode(
                app,
                id,
                lease,
                options,
                input.path(),
                &app.storage.local_path(&output)?,
            )
            .await?;
    } else {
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
            .arg(input.path())
            .args(["-map", "0:v:0", "-map", "0:a:0?"]);
        command.args(crate::media::video_arguments(options)?);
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
    }
    let size = app.storage.metadata(&output).await?.len();
    anyhow::ensure!(size > 0, "编码结果为空");
    let metadata = video_metadata(&app.storage.local_path(&output)?).await?;
    let mut tx = app.db.begin().await?;
    require_lease(&mut tx, id, lease).await?;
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
    let result = json!({"asset_id":asset,"size":size,"source_size":original_size,"smaller":sample_seconds.is_none()&&size<(original_size as u64),"sample_seconds":sample_seconds,"encoding":options});
    complete_job(&mut tx, id, lease, &result).await?;
    if !destination.starts_with("s3/") {
        temporary.retain();
    }
    tx.commit().await?;
    Ok(result)
}
