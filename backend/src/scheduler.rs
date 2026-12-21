use crate::{
    App,
    domain::{Result, bad},
    local_accounts::{admin, audit},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, patch},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    Connection, Either,
    postgres::{PgAdvisoryLock, PgAdvisoryLockKey, PgListener},
};
use std::{future::Future, sync::Arc, time::Duration};
use tokio::time::Instant;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/scheduled-tasks", get(list))
        .route("/admin/scheduled-tasks/{key}", patch(update))
        .route("/admin/scheduled-tasks/{key}/runs", get(history))
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let items: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(t)-'lock_id'||jsonb_build_object(
            'last_status',CASE WHEN last_status='running' AND NOT EXISTS(
                SELECT 1 FROM pg_locks l WHERE l.locktype='advisory' AND l.granted
                AND l.classid=1935897188::oid AND l.objid=t.lock_id::oid AND l.objsubid=2
                AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())
            ) THEN 'interrupted' ELSE last_status END,
            'next_run_at',CASE WHEN NOT manageable OR NOT enabled THEN NULL
                WHEN run_requested THEN now() ELSE next_run_at END)
         FROM scheduled_tasks t ORDER BY lock_id",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":items})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    enabled: Option<bool>,
    interval_seconds: Option<i32>,
    #[serde(default)]
    reset_interval: bool,
    #[serde(default)]
    run_now: bool,
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(key): Path<String>,
    Json(change): Json<Change>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    if change
        .interval_seconds
        .is_some_and(|v| !(1..=86400).contains(&v))
        || (change.reset_interval && change.interval_seconds.is_some())
        || (change.run_now && change.enabled == Some(false))
        || (change.enabled.is_none()
            && change.interval_seconds.is_none()
            && !change.reset_interval
            && !change.run_now)
    {
        return Err(bad("调度参数无效，执行间隔须为 1 至 86400 秒"));
    }
    let mut tx = app.db.begin().await?;
    let changed = sqlx::query(
        "UPDATE scheduled_tasks SET enabled=COALESCE($2,enabled),
            interval_seconds=CASE WHEN $4 THEN NULL ELSE COALESCE($3,interval_seconds) END,
            run_requested=CASE WHEN $2=false THEN false WHEN $5 THEN true ELSE run_requested END,
            next_run_at=CASE WHEN $2=true AND NOT enabled THEN now()
                WHEN $3 IS NOT NULL OR $4 THEN COALESCE(last_finished_at,now())+
                    make_interval(secs=>COALESCE($3,default_interval_seconds))
                ELSE next_run_at END
         WHERE task_key=$1 AND manageable AND (NOT $5 OR COALESCE($2,enabled))",
    )
    .bind(&key)
    .bind(change.enabled)
    .bind(change.interval_seconds)
    .bind(change.reset_interval)
    .bind(change.run_now)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed != 1 {
        return Err(bad("任务不存在、属于受保护的系统任务或已暂停"));
    }
    audit(
        &mut tx,
        actor.id,
        "admin_scheduled_task_updated",
        json!({"task_key":key,"enabled":change.enabled,"interval_seconds":change.interval_seconds,
            "reset_interval":change.reset_interval,"run_now":change.run_now}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct HistoryFilters {
    date_from: Option<chrono::NaiveDate>,
    date_to: Option<chrono::NaiveDate>,
    result: Option<String>,
}

async fn history(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(key): Path<String>,
    Query(filters): Query<HistoryFilters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let result = filters.result.unwrap_or_default();
    if filters
        .date_from
        .zip(filters.date_to)
        .is_some_and(|(from, to)| from > to)
        || !["", "success", "failed"].contains(&result.as_str())
    {
        return Err(bad("执行历史的日期或结果筛选无效"));
    }
    // Apply filters only within the same latest 100 records exposed before this change.
    let items: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM
         (SELECT * FROM scheduled_task_runs WHERE task_key=$1 ORDER BY id DESC LIMIT 100) r
         WHERE ($2::date IS NULL OR r.started_at>=($2::date::timestamp AT TIME ZONE 'UTC'))
           AND ($3::date IS NULL OR r.started_at<(($3::date+1)::timestamp AT TIME ZONE 'UTC'))
           AND ($4='' OR r.succeeded=($4='success'))
         ORDER BY id DESC",
    )
    .bind(key)
    .bind(filters.date_from)
    .bind(filters.date_to)
    .bind(result)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":items})))
}

// The session lock spans the visible claim and the completion transaction.
// Both use its connection so that only the current owner can record a run.
const SCHEDULE_LOCK_NAMESPACE: i32 = 1935897188;

enum Dispatch {
    Idle,
    OwnedElsewhere(i32),
    Finished,
}

async fn execute<F>(
    app: &App,
    key: &str,
    desired_default: Option<i32>,
    work: F,
) -> anyhow::Result<Dispatch>
where
    F: Future<Output = anyhow::Result<()>>,
{
    let candidate: Option<(i32, i32)> = sqlx::query_as(
        "SELECT lock_id,default_interval_seconds FROM scheduled_tasks WHERE task_key=$1 AND manageable
         AND (default_interval_seconds<>$2 OR (enabled AND (run_requested OR next_run_at<=now() OR last_status='running')))",
    )
    .bind(key)
    .bind(desired_default)
    .fetch_optional(&app.db)
    .await?;
    let Some((id, previous_default)) = candidate else {
        return Ok(Dispatch::Idle);
    };
    let lock = PgAdvisoryLock::with_key(PgAdvisoryLockKey::IntPair(SCHEDULE_LOCK_NAMESPACE, id));
    let Either::Left(mut guard) = lock.try_acquire(app.db.acquire().await?).await? else {
        return Ok(Dispatch::OwnedElsewhere(id));
    };
    if let Some(default_seconds) = desired_default.filter(|value| *value != previous_default) {
        sqlx::query(
            "UPDATE scheduled_tasks SET default_interval_seconds=$2,
                next_run_at=CASE WHEN interval_seconds IS NULL THEN
                    COALESCE(COALESCE(last_finished_at,last_started_at)+make_interval(secs=>$2),next_run_at)
                    ELSE next_run_at END
             WHERE task_key=$1 AND default_interval_seconds<>$2",
        )
        .bind(key)
        .bind(default_seconds)
        .execute(&mut *guard)
        .await?;
    }
    let started: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "UPDATE scheduled_tasks SET last_started_at=now(),last_status='running',
            default_interval_seconds=COALESCE($2,default_interval_seconds),run_requested=false,
            next_run_at=now()+make_interval(secs=>COALESCE(interval_seconds,$2,default_interval_seconds))
         WHERE task_key=$1 AND enabled AND (run_requested OR next_run_at<=now() OR last_status='running')
         RETURNING last_started_at",
    )
    .bind(key)
    .bind(desired_default)
    .fetch_optional(&mut *guard)
    .await?;
    let Some(started) = started else {
        guard.release_now().await?;
        return Ok(Dispatch::Idle);
    };
    let result = work.await;
    let retry_soon = key == "asset_retention"
        && result.as_ref().err().is_some_and(|error| {
            error
                .downcast_ref::<sqlx::Error>()
                .and_then(sqlx::Error::as_database_error)
                .and_then(|db| db.code())
                .is_some_and(|code| matches!(code.as_ref(), "55P03" | "40P01" | "40001"))
        });
    let succeeded = result.is_ok();
    if let Err(error) = result {
        if retry_soon {
            tracing::warn!(
                task = key,
                ?error,
                "recycle bin cleanup postponed due to database contention"
            );
        } else {
            tracing::warn!(task = key, ?error, "scheduled task failed");
        }
    }
    let mut tx = guard.begin().await?;
    let finished: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "UPDATE scheduled_tasks SET last_finished_at=statement_timestamp(),
            last_success_at=CASE WHEN $2 THEN statement_timestamp() ELSE last_success_at END,
            last_status=CASE WHEN $2 THEN 'succeeded' ELSE 'failed' END,
            run_count=run_count+1,
            next_run_at=statement_timestamp()+make_interval(secs=>CASE WHEN $3 THEN 2
                ELSE COALESCE(interval_seconds,$4,default_interval_seconds) END)
         WHERE task_key=$1 RETURNING last_finished_at",
    )
    .bind(key)
    .bind(succeeded)
    .bind(retry_soon)
    .bind(desired_default)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO scheduled_task_runs(task_key,started_at,finished_at,succeeded) VALUES($1,$2,$3,$4)")
        .bind(key).bind(started).bind(finished).bind(succeeded).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM scheduled_task_runs WHERE task_key=$1 AND id<(SELECT id FROM scheduled_task_runs WHERE task_key=$1 ORDER BY id DESC OFFSET 99 LIMIT 1)")
        .bind(key).execute(&mut *tx).await?;
    tx.commit().await?;
    guard.release_now().await?;
    Ok(Dispatch::Finished)
}

pub async fn tick<F>(app: &App, key: &str, default_seconds: i32, work: F)
where
    F: Future<Output = anyhow::Result<()>>,
{
    if let Err(error) = execute(app, key, Some(default_seconds), work).await {
        tracing::warn!(task = key, ?error, "scheduled task dispatch failed");
    }
}

/// Wait on the scheduler's own advisory lock instead of polling a row that
/// belongs to another API instance. A transaction-scoped wait is released on
/// cancellation, crash or rollback; the next dispatch still claims normally.
async fn wait_for_owner(app: &App, lock_id: i32) -> anyhow::Result<()> {
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1,$2)")
        .bind(SCHEDULE_LOCK_NAMESPACE)
        .bind(lock_id)
        .execute(&mut *tx)
        .await?;
    tx.rollback().await?;
    Ok(())
}

const NEXT_API_DEADLINE_SQL: &str = "SELECT EXTRACT(EPOCH FROM (CASE
          WHEN run_requested OR last_status='running' THEN clock_timestamp()
          ELSE next_run_at END - clock_timestamp()))::float8
     FROM scheduled_tasks
     WHERE task_key=$1 AND scope='api' AND manageable AND enabled";
const API_WAKE_CHANNEL: &str = "smartcourse_api_schedule_v1";

fn local_deadline(seconds: f64) -> anyhow::Result<Instant> {
    anyhow::ensure!(seconds.is_finite(), "invalid scheduled task deadline");
    let delay = Duration::try_from_secs_f64(seconds.max(0.0))?;
    Instant::now()
        .checked_add(delay)
        .ok_or_else(|| anyhow::anyhow!("scheduled task deadline is out of range"))
}

async fn wait_for_api_schedule(
    listener: &mut PgListener,
    key: &str,
    deadline: Option<Instant>,
) -> sqlx::Result<bool> {
    let timer = async {
        if let Some(at) = deadline {
            tokio::time::sleep_until(at).await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    tokio::pin!(timer);
    loop {
        tokio::select! {
            biased;
            event = listener.try_recv() => match event? {
                Some(event) if event.payload() == key => return Ok(true),
                Some(_) => {},
                None => return Ok(false),
            },
            _ = &mut timer => return Ok(true),
        }
    }
}

/// A managed API schedule needs one authoritative wake-up, not an idle tick.
/// LISTEN precedes reconciliation so a committed change can't fall in a gap.
pub(crate) async fn run_on_api_schedule<F, W>(
    app: &App,
    key: &str,
    default_seconds: i32,
    mut work: F,
) where
    F: FnMut() -> W,
    W: Future<Output = anyhow::Result<()>>,
{
    const RETRY_START: Duration = Duration::from_millis(250);
    const RETRY_LIMIT: Duration = Duration::from_secs(30);
    let mut retry = RETRY_START;
    // Install the process environment default at startup only. Thereafter
    // the stored value is authoritative, so differently configured replicas
    // cannot repeatedly wake one another by rewriting each other's default.
    let mut desired_default = Some(default_seconds);
    loop {
        let outcome: anyhow::Result<()> = async {
            let mut listener = PgListener::connect_with(&app.db).await?;
            // A transparent reconnect can miss committed schedule mutations.
            listener.eager_reconnect(false);
            listener.listen(API_WAKE_CHANNEL).await?;
            loop {
                if app.db.is_closed() {
                    return Ok(());
                }
                if let Dispatch::OwnedElsewhere(lock_id) =
                    execute(app, key, desired_default, work()).await?
                {
                    tokio::select! {
                        _ = app.db.close_event() => return Ok(()),
                        result = wait_for_owner(app, lock_id) => result?,
                    }
                    continue;
                }
                desired_default = None;
                let deadline = sqlx::query_scalar::<_, f64>(NEXT_API_DEADLINE_SQL)
                    .bind(key)
                    .fetch_optional(&app.db)
                    .await?
                    .map(local_deadline)
                    .transpose()?;
                retry = RETRY_START;
                let keep_listening = tokio::select! {
                    _ = app.db.close_event() => return Ok(()),
                    result = wait_for_api_schedule(&mut listener, key, deadline) => result?,
                };
                anyhow::ensure!(keep_listening, "API schedule listener disconnected");
            }
        }
        .await;
        let Err(error) = outcome else { return };
        if app.db.is_closed() {
            return;
        }
        tracing::warn!(
            task = key,
            ?error,
            retry_ms = retry.as_millis(),
            "API scheduled task reconciliation failed"
        );
        tokio::select! {
            _ = app.db.close_event() => return,
            _ = tokio::time::sleep(retry) => {},
        }
        retry = retry.saturating_mul(2).min(RETRY_LIMIT);
    }
}

// Security-critical and instance-local tasks retain their original execution frequency.
// Record recent observations without allowing configuration to disable their execution.
pub async fn observe(app: &App, key: &str, succeeded: bool) {
    let status = if succeeded { "succeeded" } else { "failed" };
    if let Err(error) = sqlx::query(
        "UPDATE scheduled_tasks SET last_finished_at=now(),
            last_success_at=CASE WHEN $2='succeeded' THEN now() ELSE last_success_at END,
            last_status=$2,run_count=run_count+1
         WHERE task_key=$1 AND NOT manageable
         AND (last_finished_at IS NULL OR last_finished_at<now()-interval '10 seconds'
            OR last_status<>$2)",
    )
    .bind(key)
    .bind(status)
    .execute(&app.db)
    .await
    {
        tracing::warn!(task = key, ?error, "scheduled task observation failed");
    }
}
