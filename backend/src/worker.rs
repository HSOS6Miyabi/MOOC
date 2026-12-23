use crate::App;
use serde_json::{Value, json};
use sqlx::{Row, postgres::PgListener};
use std::{future::Future, path::PathBuf, pin::Pin, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::{broadcast, watch},
    time::Instant,
};
use uuid::Uuid;

const WORK_EVENTS: &str = "smartcourse_work_ready_v1";
const MEDIA_SCHEDULE: [(&str, i32); 6] = [
    ("storage_snapshot", 3600),
    ("storage_deduplication", 30),
    ("teaching_reports", 60),
    ("asset_retention", 300),
    ("expired_uploads", 60),
    ("storage_deletions", 15),
];

#[derive(Clone, Copy, Default)]
struct WorkerWake {
    listening: bool,
    reconcile: u64,
    queue: u64,
    settings: u64,
    examinations: u64,
    leases: u64,
    maintenance: [u64; MEDIA_SCHEDULE.len()],
}

#[derive(Clone, Copy)]
enum LeaseEvent {
    RecheckAll,
    Ended(Uuid, Uuid),
}

async fn subscribe(db: &sqlx::PgPool) -> Result<PgListener, sqlx::Error> {
    let mut listener = PgListener::connect_with(db).await?;
    listener.eager_reconnect(true);
    listener.listen(WORK_EVENTS).await?;
    Ok(listener)
}

fn reconcile(wake: &watch::Sender<WorkerWake>, leases: &broadcast::Sender<LeaseEvent>) {
    wake.send_modify(|w| {
        w.listening = true;
        w.reconcile = w.reconcile.wrapping_add(1);
    });
    let _ = leases.send(LeaseEvent::RecheckAll);
}

fn dispatch_notice(
    payload: &str,
    wake: &watch::Sender<WorkerWake>,
    leases: &broadcast::Sender<LeaseEvent>,
) {
    if let Some(parts) = payload.strip_prefix("retire:")
        && let Some((id, lease)) = parts.split_once(':')
        && let (Ok(id), Ok(lease)) = (Uuid::parse_str(id), Uuid::parse_str(lease))
    {
        let _ = leases.send(LeaseEvent::Ended(id, lease));
        wake.send_modify(|w| {
            w.queue = w.queue.wrapping_add(1);
            w.leases = w.leases.wrapping_add(1);
        });
        return;
    }
    match payload {
        "queue" => wake.send_modify(|w| w.queue = w.queue.wrapping_add(1)),
        "settings" => wake.send_modify(|w| w.settings = w.settings.wrapping_add(1)),
        "exam" => wake.send_modify(|w| w.examinations = w.examinations.wrapping_add(1)),
        "lease" => wake.send_modify(|w| w.leases = w.leases.wrapping_add(1)),
        name => {
            if let Some(key) = name.strip_prefix("scheduled:")
                && let Some(index) = MEDIA_SCHEDULE.iter().position(|&(name, _)| name == key)
            {
                wake.send_modify(|w| {
                    w.maintenance[index] = w.maintenance[index].wrapping_add(1);
                });
            }
        }
    }
}

async fn relay_worker_events(
    db: sqlx::PgPool,
    mut listener: PgListener,
    wake: watch::Sender<WorkerWake>,
    leases: broadcast::Sender<LeaseEvent>,
) {
    loop {
        match listener.try_recv().await {
            Ok(Some(event)) => dispatch_notice(event.payload(), &wake, &leases),
            // SQLx returns None after reconnecting and re-LISTENing when eager_reconnect is set.
            Ok(None) => reconcile(&wake, &leases),
            Err(sqlx::Error::PoolClosed) => return,
            Err(error) => {
                tracing::warn!(%error, "worker event connection lost");
                wake.send_modify(|w| w.listening = false);
                drop(listener);
                let mut delay = Duration::from_millis(250);
                listener = loop {
                    tokio::time::sleep(delay).await;
                    match subscribe(&db).await {
                        Ok(connection) => break connection,
                        Err(sqlx::Error::PoolClosed) => return,
                        Err(error) => {
                            tracing::warn!(%error, "worker event reconnect deferred");
                            delay = (delay * 2).min(Duration::from_secs(10));
                        }
                    }
                };
                reconcile(&wake, &leases);
            }
        }
    }
}

async fn advertise_worker(app: Arc<App>, id: String, mut value: watch::Receiver<Value>) {
    let mut heartbeat = tokio::time::interval(Duration::from_secs(5));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {},
            result = value.changed() => if result.is_err() { return; },
        }
        let capabilities = value.borrow_and_update().clone();
        if let Err(error) = sqlx::query("INSERT INTO worker_capabilities(id,capabilities) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET capabilities=$2,updated_at=now()")
            .bind(&id).bind(&capabilities).execute(&app.db).await
        {
            tracing::warn!(%error, "worker capability heartbeat deferred");
        }
    }
}

fn scheduled_at(seconds: Option<f64>, overdue_floor: Duration) -> Option<Instant> {
    let wait = Duration::try_from_secs_f64(seconds?.max(0.0)).ok()?;
    Instant::now().checked_add(wait.max(overdue_floor))
}

fn due(deadline: Option<Instant>) -> bool {
    deadline.is_some_and(|value| value <= Instant::now())
}

async fn wait_until(deadline: Option<Instant>) {
    match deadline {
        Some(value) => tokio::time::sleep_until(value).await,
        None => std::future::pending::<()>().await,
    }
}

async fn run_media_schedule<F, T>(
    app: Arc<App>,
    mut wake: watch::Receiver<WorkerWake>,
    index: usize,
    action: F,
) where
    F: Fn(Arc<App>) -> T,
    T: Future<Output = anyhow::Result<()>>,
{
    let (key, seconds) = MEDIA_SCHEDULE[index];
    let mut last = WorkerWake::default();
    let mut deadline = Some(Instant::now());
    loop {
        let now = *wake.borrow_and_update();
        if now.listening
            && (due(deadline)
                || !last.listening
                || now.reconcile != last.reconcile
                || now.maintenance[index] != last.maintenance[index])
        {
            crate::scheduler::tick(&app, key, seconds, action(app.clone())).await;
            // A different worker may still own the advisory lock. Preserve a
            // real recovery deadline for an orphaned run, not a 1s status poll.
            let next = sqlx::query_as::<_, (f64,bool)>(
                "SELECT EXTRACT(EPOCH FROM ((CASE WHEN last_status='running' THEN
                   GREATEST(next_run_at,last_started_at+interval '5 minutes')
                 WHEN run_requested THEN now() ELSE next_run_at END) - now()))::float8,
                 last_status='running' FROM scheduled_tasks WHERE task_key=$1 AND manageable AND enabled",
            )
            .bind(key)
            .fetch_optional(&app.db)
            .await;
            deadline = match next {
                Ok(at) => at.and_then(|(seconds, running)| {
                    scheduled_at(
                        Some(seconds),
                        if running {
                            Duration::from_secs(30)
                        } else {
                            Duration::from_secs(1)
                        },
                    )
                }),
                Err(error) => {
                    tracing::warn!(task=key, %error, "scheduled deadline unavailable");
                    Some(Instant::now() + Duration::from_secs(10))
                }
            };
        }
        last = now;
        tokio::select! {
            _ = wait_until(if now.listening { deadline } else { None }) => {},
            result = wake.changed() => if result.is_err() { return; },
        }
    }
}

const EXAM_DUE: &str = "SELECT EXTRACT(EPOCH FROM (GREATEST(deadline,auto_submit_retry_at)-now()))::float8
    FROM attempts WHERE status='working' ORDER BY GREATEST(deadline,auto_submit_retry_at),id LIMIT 1";
const RECOVERY_DUE: &str = "SELECT EXTRACT(EPOCH FROM (min(COALESCE(heartbeat_at,locked_at))+interval '120 seconds'-now()))::float8
    FROM jobs WHERE status='running'";

async fn security_deadline(app: &App, exam: bool, timer: bool) -> Option<Instant> {
    let key = if exam {
        "exam_submission"
    } else {
        "job_recovery"
    };
    let read_due = || async {
        if exam {
            sqlx::query_scalar::<_, f64>(EXAM_DUE)
                .fetch_optional(&app.db)
                .await
        } else {
            sqlx::query_scalar::<_, Option<f64>>(RECOVERY_DUE)
                .fetch_one(&app.db)
                .await
        }
    };
    let next = match read_due().await {
        Ok(at) => at,
        Err(error) => {
            tracing::warn!(task=key, %error, "security deadline query deferred");
            return Some(Instant::now() + Duration::from_secs(3));
        }
    };
    if timer || next.is_some_and(|value| value <= 0.0) {
        let result = if exam {
            crate::assessment::submit_expired(app)
                .await
                .map_err(|e| anyhow::anyhow!(e.1))
        } else {
            recover_expired_jobs(app).await
        };
        crate::scheduler::observe(app, key, result.is_ok()).await;
        if let Err(error) = result {
            tracing::warn!(task=key, %error, "security deadline action deferred");
        }
        // A real overdue row that another transaction currently locks is retried
        // with a bound; with no pending deadlines the worker parks indefinitely.
        return match read_due().await {
            Ok(at) => scheduled_at(at, Duration::from_secs(1)),
            Err(error) => {
                tracing::warn!(task=key, %error, "security deadline reload deferred");
                Some(Instant::now() + Duration::from_secs(3))
            }
        };
    }
    scheduled_at(next, Duration::ZERO)
}

const CLAIM_CUTOFF: &str = "SELECT now() FROM pg_advisory_xact_lock(1935897187,1)";
const NEXT_QUEUE_DUE: &str = r#"SELECT EXTRACT(EPOCH FROM (min(available_at)-statement_timestamp()))::float8
    FROM jobs WHERE status='queued' AND available_at>$3
      AND (kind<>'teacher_trial' OR available_at<created_at+interval '5 minutes')
      AND (($1 AND kind IN ('document','video','probe','knowledge_index'))
        OR ($2 AND kind IN ('judge','java_run','teacher_trial','quality','similarity')))
      AND NOT EXISTS (SELECT 1 FROM job_scheduling s WHERE s.paused AND
         (s.kind='*' OR s.kind=jobs.kind OR (s.kind='java_run' AND jobs.kind='teacher_trial')))"#;

async fn next_queue_deadline(
    app: &App,
    media: bool,
    judge: bool,
    claim_cutoff: chrono::DateTime<chrono::Utc>,
) -> sqlx::Result<Option<Instant>> {
    // Only exclude rows that were already due at the last claim's transaction
    // timestamp. A delayed row which crossed its deadline since then must arm
    // an immediate retry; clock passage alone sends no PostgreSQL notification.
    let seconds = sqlx::query_scalar::<_, Option<f64>>(NEXT_QUEUE_DUE)
        .bind(media)
        .bind(judge)
        .bind(claim_cutoff)
        .fetch_one(&app.db)
        .await?;
    Ok(scheduled_at(seconds, Duration::ZERO))
}

struct DependencyRetry {
    job: Uuid,
    attempts: usize,
    deadline: Option<Instant>,
}

async fn awaiting_runtime(
    app: &App,
    capabilities: &Value,
    judge_configured: bool,
    remote_encoder: bool,
) -> sqlx::Result<Option<Uuid>> {
    let missing_judge = judge_configured
        && capabilities["judge_runtimes"]
            .as_array()
            .is_none_or(Vec::is_empty);
    let missing_encoder = remote_encoder
        && capabilities["encoders"]
            .as_array()
            .is_none_or(Vec::is_empty);
    if !missing_judge && !missing_encoder {
        return Ok(None);
    }
    sqlx::query_scalar(
        "SELECT id FROM jobs WHERE status='queued' AND available_at<=now()
         AND (($1 AND kind IN ('judge','java_run','teacher_trial')) OR ($2 AND kind='video'))
         AND (kind<>'teacher_trial' OR created_at>now()-interval '5 minutes')
         AND NOT EXISTS (SELECT 1 FROM job_scheduling s WHERE s.paused AND
            (s.kind='*' OR s.kind=jobs.kind OR (s.kind='java_run' AND jobs.kind='teacher_trial')))
         ORDER BY priority DESC,created_at,id LIMIT 1",
    )
    .bind(missing_judge)
    .bind(missing_encoder)
    .fetch_optional(&app.db)
    .await
}

pub async fn run(app: Arc<App>) -> anyhow::Result<()> {
    let mut tasks = tokio::task::JoinSet::new();
    let mut maintenance = tokio::task::JoinSet::new();
    let worker = Uuid::new_v4().to_string();
    let result = {
        let work = run_worker(app.clone(), &worker, &mut tasks, &mut maintenance);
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
    // The listener and per-job subscriptions are gone before cleanup. The
    // bounded best-effort removal affects only this instance's advertisement.
    let withdraw = sqlx::query("DELETE FROM worker_capabilities WHERE id=$1")
        .bind(&worker)
        .execute(&app.db);
    if !matches!(
        tokio::time::timeout(Duration::from_secs(2), withdraw).await,
        Ok(Ok(_))
    ) {
        tracing::warn!("worker advertisement withdrawal deferred");
    }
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

type WaitingClaim = (Uuid, Pin<Box<dyn Future<Output = bool> + Send>>);

async fn wait_claim_lock(db: sqlx::PgPool, id: Uuid) -> bool {
    loop {
        // This transaction NEVER holds the global claim advisory lock. It
        // blocks on one proven-due row, and never updates or claims it.
        let unlocked = async {
            let mut tx = db.begin().await?;
            sqlx::query("SET LOCAL lock_timeout = '20s'")
                .execute(&mut *tx)
                .await?;
            sqlx::query("SET LOCAL statement_timeout = '24s'")
                .execute(&mut *tx)
                .await?;
            sqlx::query_scalar::<_, Uuid>(CLAIM_ROW_WAIT)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
            tx.rollback().await
        }
        .await;
        match unlocked {
            Ok(()) => return true,
            Err(error)
                if error
                    .as_database_error()
                    .and_then(|database| database.code())
                    .is_some_and(|state| state == "55P03") =>
            {
                // A severely delayed holder is still a real in-flight wait
                // for this same row, not another queue scan. The server-side
                // timeout also bounds cleanup if the worker drops this future.
            }
            Err(error) => {
                tracing::warn!(job_id=%id, %error, "queue row wait interrupted; waiting for a database scheduling signal");
                return false;
            }
        }
    }
}

async fn claim_row_wakeup(waiting: &mut Option<WaitingClaim>) -> bool {
    match waiting {
        Some((_, future)) => future.as_mut().await,
        None => std::future::pending::<bool>().await,
    }
}

const CLAIM_ROW_WAIT: &str = "SELECT id FROM jobs WHERE id=$1 AND status='queued' FOR UPDATE";
// Keep the literal judge-only predicate in sync with its partial index. A
// bound boolean alone cannot prove that predicate in a generic SQL plan.
const JUDGE_CLAIM_SCOPE: &str =
    "kind IN ('judge','java_run','teacher_trial','quality','similarity')";
const ELIGIBLE_CLAIM: &str = r#"SELECT id FROM jobs WHERE {ROLE_SCOPE} AND $1::uuid IS NOT NULL AND status='queued' AND available_at<=now() AND (kind<>'teacher_trial' OR created_at>now()-interval '5 minutes') AND NOT EXISTS(SELECT 1 FROM job_scheduling s WHERE s.paused AND (s.kind='*' OR s.kind=jobs.kind OR (s.kind='java_run' AND jobs.kind='teacher_trial'))) AND ((kind IN ('document','video','probe','knowledge_index') AND $5) OR (kind IN ('judge','java_run','teacher_trial') AND $6 AND $7::jsonb @> CASE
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
                    ELSE '["unsupported"]'::jsonb END) OR (kind='quality' AND $6 AND $8) OR (kind='similarity' AND $6)) AND (kind<>'video' OR ($2::jsonb ? COALESCE(payload#>>'{options,encoder}','libvpx-vp9') AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='video')<$9)) AND (kind<>'document' OR ($3 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='document')<$10)) AND (kind<>'knowledge_index' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='knowledge_index')<$10) AND (kind<>'probe' OR ($4 AND (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='probe')<$11)) AND (kind NOT IN ('judge','java_run','teacher_trial') OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind IN ('judge','java_run','teacher_trial'))<$12) AND (kind<>'quality' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='quality')<$13) AND (kind<>'similarity' OR (SELECT count(*) FROM jobs running WHERE running.status='running' AND running.kind='similarity')<$14) ORDER BY priority DESC,created_at,id"#;

async fn run_worker(
    app: Arc<App>,
    worker: &str,
    tasks: &mut tokio::task::JoinSet<()>,
    maintenance: &mut tokio::task::JoinSet<()>,
) -> anyhow::Result<()> {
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
    // LISTEN is active before any state snapshot/claim, so commits made during
    // startup are either included in the drain or queued to this listener.
    let listener = subscribe(&app.db).await?;
    let (wake_tx, mut wake) = watch::channel(WorkerWake {
        listening: true,
        ..Default::default()
    });
    let (lease_tx, lease_events) = broadcast::channel(256);
    maintenance.spawn(relay_worker_events(
        app.db.clone(),
        listener,
        wake_tx,
        lease_tx,
    ));

    let mut capabilities = if media {
        execution_capabilities(&app, remote.as_ref()).await
    } else {
        json!({"encoders":[],"documents":false,"probe":false})
    };
    set_judge_capabilities(&app, &mut capabilities, java).await;
    let (capability_tx, advertised) = watch::channel(capabilities.clone());
    maintenance.spawn(advertise_worker(app.clone(), worker.to_owned(), advertised));
    let mut last_probe = Instant::now();
    let mut runtime = crate::runtime_settings::load(&app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let mut quality_configured = java && crate::ai_management::configured(&app, "quality").await;
    if media {
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            0,
            |app| async move { crate::storage_usage::snapshot(&app).await },
        ));
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            1,
            |app| async move { crate::storage_usage::deduplicate(&app).await },
        ));
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            2,
            |app| async move {
                crate::teaching_reports::generate_due(&app)
                    .await
                    .map_err(|e| anyhow::anyhow!(e.1))
            },
        ));
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            3,
            |app| async move { crate::assets::cleanup_retention(&app).await },
        ));
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            4,
            |app| async move { cleanup_uploads(&app).await },
        ));
        maintenance.spawn(run_media_schedule(
            app.clone(),
            wake.clone(),
            5,
            |app| async move {
                crate::direct_uploads::cleanup_deletions(&app)
                    .await
                    .map_err(|e| anyhow::anyhow!(e.1))
            },
        ));
    }
    let mut last = WorkerWake::default();
    let mut queue_due = None;
    let mut exam_due = None;
    let mut recover_due = None;
    let mut drain = true;
    let mut retry: Option<DependencyRetry> = None;
    let mut locked_row: Option<WaitingClaim> = None;
    let eligible_claim = ELIGIBLE_CLAIM.replace(
        "{ROLE_SCOPE}",
        if role == "judge" {
            JUDGE_CLAIM_SCOPE
        } else {
            "TRUE"
        },
    );
    let claim_sql = format!(
        "UPDATE jobs SET status='running',progress=0,error=NULL,judge_failure_reason=NULL,judge_phase=NULL,lease_id=$1,locked_at=now(),heartbeat_at=now(),tries=tries+1,updated_at=now() WHERE id=({eligible_claim} FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,kind,payload"
    );
    let visible_sql = format!("{eligible_claim} LIMIT 1");
    tracing::info!(%role, "worker event listener started");
    loop {
        let now = *wake.borrow_and_update();
        if !now.listening {
            locked_row = None;
            wake.changed().await?;
            continue;
        }
        let reconciled = !last.listening || now.reconcile != last.reconcile;
        let configured = now.settings != last.settings || (reconciled && last.listening);
        let changed = configured || reconciled || last.queue != now.queue;
        if configured {
            runtime = crate::runtime_settings::load(&app)
                .await
                .map_err(|e| anyhow::anyhow!(e.1))?;
            quality_configured = java && crate::ai_management::configured(&app, "quality").await;
        }
        let judge_configured = java && !runtime.text("PISTON_URL").trim().is_empty();
        if configured {
            retry = None;
        }
        let pending_retry = retry.as_ref().is_some_and(|retry| due(retry.deadline));
        let mut retry_probe = false;
        if pending_retry {
            let target =
                awaiting_runtime(&app, &capabilities, judge_configured, remote.is_some()).await?;
            if let Some(backoff) = &mut retry
                && Some(backoff.job) == target
            {
                backoff.deadline = None;
                backoff.attempts += 1;
                retry_probe = true;
            } else {
                retry = None;
            }
        }
        if configured
            || retry_probe
            || ((changed || due(queue_due)) && last_probe.elapsed() >= Duration::from_secs(15))
        {
            // Remote endpoints have no push protocol. Probe on eligible work/
            // configuration transitions, not every fifteen seconds when idle.
            if media {
                capabilities = execution_capabilities(&app, remote.as_ref()).await;
            }
            set_judge_capabilities(&app, &mut capabilities, java).await;
            last_probe = Instant::now();
        }
        let exams_ready = due(exam_due);
        if reconciled || exams_ready || now.examinations != last.examinations {
            exam_due = security_deadline(&app, true, exams_ready).await;
        }
        let recovery_ready = due(recover_due);
        if reconciled || recovery_ready || now.leases != last.leases {
            recover_due = security_deadline(&app, false, recovery_ready).await;
        }
        drain |= changed || due(queue_due) || exams_ready || recovery_ready || pending_retry;
        last = now;
        if drain {
            let count = runtime.number("WORKER_CONCURRENCY") as usize;
            let video_limit = runtime.number("VIDEO_CONCURRENCY");
            let document_limit = runtime.number("DOCUMENT_CONCURRENCY");
            let metadata_limit = runtime.number("MEDIA_METADATA_CONCURRENCY");
            let judge_limit = runtime.number("JUDGE_CONCURRENCY");
            let quality_limit = runtime.number("QUALITY_CONCURRENCY");
            let similarity_limit = runtime.number("SIMILARITY_CONCURRENCY");

            let mut blocked = None;
            let mut empty_claim_cutoff = None;
            while tasks.len() < count {
                let lease = Uuid::new_v4();
                let cancels = lease_events.resubscribe();
                let mut claim = app.db.begin().await?;
                // Serialize job claims across workers so the next statement sees committed limits.
                let claim_cutoff =
                    sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(CLAIM_CUTOFF)
                        .fetch_one(&mut *claim)
                        .await?;
                // The same eligibility predicate is used for both the atomic
                // SKIP LOCKED claim and the lock-free observation after a miss.
                macro_rules! eligible_query {
                    ($statement:expr) => {
                        sqlx::query($statement)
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
                    };
                }
                let row = eligible_query!(&claim_sql)
                    .fetch_optional(&mut *claim)
                    .await?;
                if row.is_none() {
                    blocked = eligible_query!(&visible_sql)
                        .fetch_optional(&mut *claim)
                        .await?
                        .map(|row| row.get::<Uuid, _>("id"));
                }
                claim.commit().await?;
                let Some(row) = row else {
                    empty_claim_cutoff = Some(claim_cutoff);
                    break;
                };
                let app = app.clone();
                tasks.spawn(async move {
                    let id: Uuid = row.get("id");
                    let kind: String = row.get("kind");
                    let payload: Value = row.get("payload");
                    if let Err(error) = execute(app, id, lease, kind, payload, cancels).await {
                        tracing::error!(%id,%error,"job bookkeeping failed");
                    }
                });
            }
            if locked_row.as_ref().map(|(id, _)| *id) != blocked {
                locked_row = blocked.map(|id| {
                    (
                        id,
                        Box::pin(wait_claim_lock(app.db.clone(), id))
                            as Pin<Box<dyn Future<Output = bool> + Send>>,
                    )
                });
            }
            queue_due = match empty_claim_cutoff {
                Some(cutoff) => next_queue_deadline(&app, media, java, cutoff).await?,
                // All local slots are occupied. Observing timers while we
                // cannot claim would just wake early; task completion drains
                // again, with a fresh claim cutoff and the existing global caps.
                None => None,
            };
            let blocked =
                awaiting_runtime(&app, &capabilities, judge_configured, remote.is_some()).await?;
            if retry.as_ref().map(|backoff| backoff.job) != blocked {
                retry = blocked.map(|job| DependencyRetry {
                    job,
                    attempts: 0,
                    deadline: None,
                });
            }
            if let Some(backoff) = &mut retry {
                if backoff.deadline.is_none() && backoff.attempts < 3 {
                    backoff.deadline =
                        Some(Instant::now() + Duration::from_secs([2, 5, 12][backoff.attempts]));
                } else if retry_probe && backoff.attempts >= 3 {
                    tracing::warn!(job_id=%backoff.job, "queued work requires an unavailable runtime; waiting for a new scheduling signal");
                }
            }
        }
        let status = retry.as_ref().map_or("idle", |backoff| {
            if backoff.attempts >= 3 {
                "unavailable"
            } else {
                "retrying"
            }
        });
        capabilities["queued_runtime_dependency"] = json!(status);
        let published_changed = *capability_tx.borrow() != capabilities;
        if published_changed {
            capability_tx.send_replace(capabilities.clone());
        }
        let retry_due = retry.as_ref().and_then(|backoff| backoff.deadline);
        drain = tokio::select! {
            event=wake.changed()=>{event?;false},
            _=tasks.join_next(),if !tasks.is_empty()=>true,
            unlocked=claim_row_wakeup(&mut locked_row)=>{locked_row=None;unlocked},
            _=wait_until([queue_due,exam_due,recover_due,retry_due].into_iter().flatten().min())=>false,
        };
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
            None,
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
    judge_failure_reason: Option<i16>,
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
         judge_failure_reason=CASE WHEN $4 OR tries>=3 THEN $6 ELSE NULL END,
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
    .bind(judge_failure_reason)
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
    mut cancellations: broadcast::Receiver<LeaseEvent>,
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
            "java_run" => crate::judging::run(&app, &payload, id, lease).await,
            "quality" => crate::quality::execute(&app, id, lease, &payload).await,
            "similarity" => crate::similarity::execute(&app, &payload).await,
            _ => anyhow::bail!("unsupported task"),
        }
    };
    let cancelled = async {
        loop {
            match cancellations.recv().await {
                Ok(LeaseEvent::Ended(job, old)) if job == id && old == lease => {}
                Ok(LeaseEvent::Ended(_, _)) => continue,
                Ok(LeaseEvent::RecheckAll) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => return Err(sqlx::Error::PoolClosed),
            }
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
            let reason = match kind.as_str() {
                "judge" | "java_run" | "teacher_trial" => {
                    crate::judging::infrastructure_failure(&error)
                }
                _ => None,
            };
            let message = if error.is::<crate::judging::InfrastructureFailure>() {
                error
                    .chain()
                    .nth(1)
                    .map_or_else(|| error.to_string(), ToString::to_string)
            } else {
                error.to_string()
            };
            record_failure(
                &app,
                id,
                Some(lease),
                &kind,
                &payload,
                &message,
                false,
                reason.map(|reason| reason as i16),
            )
            .await?;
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

#[cfg(test)]
mod worker_wake_tests {
    use super::*;

    #[tokio::test]
    async fn committed_event_routes_only_the_affected_scheduler_and_lease() {
        let (wake, mut current) = watch::channel(WorkerWake::default());
        let (leases, mut first) = broadcast::channel(8);
        let mut other = first.resubscribe();
        dispatch_notice("scheduled:expired_uploads", &wake, &leases);
        assert!(current.has_changed().unwrap());
        let state = *current.borrow_and_update();
        assert_eq!(state.maintenance, [0, 0, 0, 0, 1, 0]);
        assert_eq!(state.queue, 0);
        let id = Uuid::new_v4();
        let lease = Uuid::new_v4();
        dispatch_notice(&format!("retire:{id}:{lease}"), &wake, &leases);
        for reader in [&mut first, &mut other] {
            assert!(
                matches!(reader.try_recv(), Ok(LeaseEvent::Ended(job, owned)) if job==id && owned==lease)
            );
        }
        let state = *current.borrow_and_update();
        assert_eq!((state.queue, state.leases, state.examinations), (1, 1, 0));
        dispatch_notice("retire:malformed", &wake, &leases);
        assert!(!current.has_changed().unwrap());
        reconcile(&wake, &leases);
        assert!(matches!(first.try_recv(), Ok(LeaseEvent::RecheckAll)));
        assert!(current.borrow().listening);
    }

    #[tokio::test]
    async fn missing_deadline_parks_and_real_deadline_keeps_its_monotonic_budget() {
        assert!(
            tokio::time::timeout(
                Duration::from_millis(20),
                wait_until(scheduled_at(None, Duration::ZERO))
            )
            .await
            .is_err()
        );
        let now = Instant::now();
        assert!(
            scheduled_at(Some(-3.0), Duration::from_secs(1)).unwrap()
                >= now + Duration::from_secs(1)
        );
        assert!(scheduled_at(Some(9.0), Duration::ZERO).unwrap() >= now + Duration::from_secs(9));
    }
}
