use crate::{
    App,
    domain::{Result, bad},
    local_accounts::{admin, audit},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, patch},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    Connection, Either,
    postgres::{PgAdvisoryLock, PgAdvisoryLockKey},
};
use std::{future::Future, sync::Arc};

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

async fn history(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let items: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM scheduled_task_runs r WHERE task_key=$1 ORDER BY id DESC LIMIT 100",
    )
    .bind(key)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":items})))
}

// The session lock spans the visible claim and the completion transaction.
// Both use its connection so that only the current owner can record a run.
async fn execute<F>(app: &App, key: &str, default_seconds: i32, work: F) -> anyhow::Result<()>
where
    F: Future<Output = anyhow::Result<()>>,
{
    let candidate: Option<(i32, i32)> = sqlx::query_as(
        "SELECT lock_id,default_interval_seconds FROM scheduled_tasks WHERE task_key=$1 AND manageable
         AND (default_interval_seconds<>$2 OR (enabled AND (run_requested OR next_run_at<=now() OR last_status='running')))",
    )
    .bind(key)
    .bind(default_seconds)
    .fetch_optional(&app.db)
    .await?;
    let Some((id, previous_default)) = candidate else {
        return Ok(());
    };
    let lock = PgAdvisoryLock::with_key(PgAdvisoryLockKey::IntPair(1935897188, id));
    let Either::Left(mut guard) = lock.try_acquire(app.db.acquire().await?).await? else {
        return Ok(());
    };
    if previous_default != default_seconds {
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
            default_interval_seconds=$2,run_requested=false,
            next_run_at=now()+make_interval(secs=>COALESCE(interval_seconds,$2))
         WHERE task_key=$1 AND enabled AND (run_requested OR next_run_at<=now() OR last_status='running')
         RETURNING last_started_at",
    )
    .bind(key)
    .bind(default_seconds)
    .fetch_optional(&mut *guard)
    .await?;
    let Some(started) = started else {
        return Ok(());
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
                ELSE COALESCE(interval_seconds,$4) END)
         WHERE task_key=$1 RETURNING last_finished_at",
    )
    .bind(key)
    .bind(succeeded)
    .bind(retry_soon)
    .bind(default_seconds)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO scheduled_task_runs(task_key,started_at,finished_at,succeeded) VALUES($1,$2,$3,$4)")
        .bind(key).bind(started).bind(finished).bind(succeeded).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM scheduled_task_runs WHERE task_key=$1 AND id<(SELECT id FROM scheduled_task_runs WHERE task_key=$1 ORDER BY id DESC OFFSET 99 LIMIT 1)")
        .bind(key).execute(&mut *tx).await?;
    tx.commit().await?;
    guard.release_now().await?;
    Ok(())
}

pub async fn tick<F>(app: &App, key: &str, default_seconds: i32, work: F)
where
    F: Future<Output = anyhow::Result<()>>,
{
    if let Err(error) = execute(app, key, default_seconds, work).await {
        tracing::warn!(task = key, ?error, "scheduled task dispatch failed");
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
