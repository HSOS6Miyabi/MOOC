use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
    job_events::{self, Signals},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header::CACHE_CONTROL},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use futures_util::stream;
use serde_json::{Value, json};
use sqlx::Row;
use std::{convert::Infallible, future::Future, sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/jobs/{id}", get(status))
        .route("/jobs/{id}/events", get(events))
        .route("/jobs/{id}/cancel", post(cancel))
        .route("/jobs/{id}/retry", post(retry))
        .route("/admin/jobs/batch", post(batch))
        .route("/media/encoders", get(encoders))
        .route("/assets/{id}/encode", post(encode))
        .route(
            "/assets/{id}/compatibility",
            get(compatibility_status).post(compatibility_request),
        )
        .route(
            "/assets/{id}/compatibility/events",
            get(crate::asset_compat_events::events),
        )
}
async fn owner(app: &App, user: &auth::User, id: Uuid, control: bool) -> Result<()> {
    let row = sqlx::query("SELECT owner_id,class_id,kind FROM jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or(crate::domain::missing())?;
    if user.platform_role == "admin" {
        return Ok(());
    }
    // Teacher preview results can include that teacher's own fixture
    // locations. A previously authorized job owner cannot keep access after
    // losing class-management access.
    if row.get::<String, _>("kind") == "teacher_trial" {
        return auth::class_access(
            app,
            user,
            row.get::<Option<Uuid>, _>("class_id").ok_or(forbidden())?,
            true,
        )
        .await;
    }
    if crate::rbac::browser()
        && sqlx::query_scalar::<_, bool>("SELECT authorization_job($1,$2,$3)")
            .bind(user.id)
            .bind(id)
            .bind(control)
            .fetch_one(&app.db)
            .await?
    {
        return Ok(());
    }
    if ["quality", "similarity"].contains(&row.get::<String, _>("kind").as_str())
        || row.get::<String, _>("kind") == "judge"
    {
        return auth::class_access(
            app,
            user,
            row.get::<Option<Uuid>, _>("class_id").ok_or(forbidden())?,
            true,
        )
        .await;
    }
    if row.get::<Option<Uuid>, _>("owner_id") == Some(user.id) {
        return Ok(());
    }
    if let Some(class) = row.get::<Option<Uuid>, _>("class_id") {
        return auth::class_access(app, user, class, true).await;
    }
    Err(forbidden())
}
const JOB_STATUS_SQL: &str = "SELECT jsonb_build_object(
    'id',id,
    'kind',kind,
    'status',status,
    'progress',progress,
    'judge_phase',CASE WHEN kind NOT IN ('judge','java_run') THEN NULL
        WHEN status='queued' THEN 'queued'
        WHEN status='running' THEN CASE judge_phase
            WHEN 1 THEN 'provider_requested' WHEN 2 THEN 'scoring' ELSE 'preparing' END
        ELSE NULL END,
    'result',CASE WHEN result IS NOT NULL
        AND result->>'output_policy' IS DISTINCT FROM 'student-safe-v1'
        AND kind='java_run'
        THEN jsonb_build_object('status',result->'status','runtime',result->'runtime','output_unavailable',true)
        ELSE result END,
    'error',CASE WHEN kind IN ('java_run','teacher_trial') AND error IS NOT NULL
        AND error<>'等待 Java 判题节点超过 5 分钟。未执行，请检查节点后重试。'
        THEN '运行服务暂不可用，请重试或联系教师。' ELSE error END,
    'log',CASE WHEN kind IN ('java_run','teacher_trial') THEN NULL ELSE log END,
    'tries',tries,
    'created_at',created_at,
    'started_at',CASE WHEN status<>'queued' THEN locked_at END,
    'updated_at',updated_at,
    'queue_ms',GREATEST(0,EXTRACT(EPOCH FROM ((CASE WHEN status='queued' THEN now() ELSE COALESCE(locked_at,updated_at) END)-created_at))*1000),
    'execution_ms',CASE WHEN locked_at IS NULL OR status='queued' THEN NULL ELSE GREATEST(0,EXTRACT(EPOCH FROM ((CASE WHEN status IN ('completed','failed','cancelled') THEN updated_at ELSE now() END)-locked_at))*1000) END
) FROM jobs WHERE id=$1";

async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, false).await?;
    let mut result: Value = sqlx::query_scalar(JOB_STATUS_SQL)
        .bind(id)
        .fetch_one(&app.db)
        .await?;
    if expire_teacher_trial_if_due(&app, id, &result).await? {
        result = sqlx::query_scalar(JOB_STATUS_SQL)
            .bind(id)
            .fetch_one(&app.db)
            .await?;
    }
    crate::judging::archived_teacher_run_output(&mut result);
    Ok(Json(result))
}

fn teacher_trial_remaining(result: &Value) -> Option<chrono::Duration> {
    if result["kind"] != "teacher_trial" || result["status"] != "queued" {
        return None;
    }
    // queue_ms is computed from the same database clock used to guard UPDATE.
    let elapsed_ms = result["queue_ms"].as_f64()?;
    if !elapsed_ms.is_finite() || elapsed_ms < 0.0 {
        return None;
    }
    Some(chrono::Duration::microseconds(
        ((300_000.0 - elapsed_ms).max(0.0) * 1_000.0).ceil() as i64,
    ))
}

pub(crate) struct JobSnapshot {
    pub value: Value,
    pub next_boundary: Option<DateTime<Utc>>,
}

// Both authenticated observation paths settle a ticket even when all nodes disappeared.
// Keep the DB-side compare-and-update guard, so a worker that claimed the job wins.
// A due snapshot is reloaded also on zero rows affected, to observe that race.
async fn expire_teacher_trial_if_due(app: &App, id: Uuid, result: &Value) -> Result<bool> {
    if teacher_trial_remaining(result) != Some(chrono::Duration::zero()) {
        return Ok(false);
    }
    sqlx::query("UPDATE jobs SET status='failed',error='等待 Java 判题节点超过 5 分钟。未执行，请检查节点后重试。',updated_at=now() WHERE id=$1 AND kind='teacher_trial' AND status='queued' AND created_at<=now()-interval '5 minutes'").bind(id).execute(&app.db).await?;
    Ok(true)
}

async fn events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    let signals = app.job_events.subscribe_job(user.id, id, None);
    signals.ensure_connected()?;
    owner(&app, &user, id, false).await?;
    Ok(job_state_events(signals, move || {
        let app = app.clone();
        let headers = headers.clone();
        async move { streaming_job_state(&app, &headers, user.id, id).await }
    }))
}

async fn streaming_job_state(
    app: &App,
    headers: &HeaderMap,
    user_id: Uuid,
    id: Uuid,
) -> Result<JobSnapshot> {
    let path = format!("/jobs/{id}/events");
    let access_edge = job_events::access_deadline(app, headers, user_id).await?;
    let identity = crate::api::stream_identity(app, headers, &path).await?;
    if identity.user.id != user_id {
        return Err(forbidden());
    }
    if identity.exam.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间任务状态推送已停止".into(),
        ));
    }
    let browser = !headers.contains_key("authorization");
    let mut result = authorized_stream_job(app, &identity.user, id, browser).await?;
    if expire_teacher_trial_if_due(app, id, &result).await? {
        // The second read retains the same ACL and teacher class-role check.
        result = authorized_stream_job(app, &identity.user, id, browser).await?;
    }
    let trial_edge = teacher_trial_remaining(&result).map(|remaining| Utc::now() + remaining);
    crate::judging::archived_teacher_run_output(&mut result);
    Ok(JobSnapshot {
        value: result,
        next_boundary: job_events::earlier(access_edge, trial_edge),
    })
}

async fn authorized_stream_job(
    app: &App,
    user: &auth::User,
    id: Uuid,
    browser: bool,
) -> Result<Value> {
    let query = format!(
        "{JOB_STATUS_SQL} AND ($3 OR ($4 AND authorization_job($2,id,false)) OR (kind IN ('quality','similarity','judge') AND class_id IS NOT NULL AND EXISTS(SELECT 1 FROM members m JOIN classes c ON c.id=m.class_id AND c.deleted_at IS NULL WHERE m.class_id=jobs.class_id AND m.user_id=$2 AND m.role='teacher' AND m.status='active')) OR (kind NOT IN ('quality','similarity','judge') AND (owner_id=$2 OR EXISTS(SELECT 1 FROM members m JOIN classes c ON c.id=m.class_id AND c.deleted_at IS NULL WHERE m.class_id=jobs.class_id AND m.user_id=$2 AND m.role='teacher' AND m.status='active'))))"
    );
    let result: Value = sqlx::query_scalar(&query)
        .bind(id)
        .bind(user.id)
        .bind(user.platform_role == "admin")
        .bind(browser)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(forbidden)?;
    if result["kind"] == "teacher_trial" {
        owner(app, user, id, false).await?;
    }
    Ok(result)
}

fn same_job_state(previous: &Value, current: &Value) -> bool {
    match (previous.as_object(), current.as_object()) {
        (Some(previous), Some(current)) => {
            // These two GET fields advance with now() in SQL even with zero state
            // changes. Keep the full durations on each real job event.
            let significant = |key: &str| !matches!(key, "queue_ms" | "execution_ms");
            previous
                .iter()
                .filter(|(key, _)| significant(key))
                .eq(current.iter().filter(|(key, _)| significant(key)))
        }
        _ => previous == current,
    }
}

pub(crate) fn job_state_events<F, Fut>(signals: Signals, load: F) -> Response
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: Future<Output = Result<JobSnapshot>> + Send + 'static,
{
    let stream = stream::unfold(
        (signals, load, None::<Value>, None, false),
        |(mut signals, mut load, previous, mut next_boundary, finished)| async move {
            if finished {
                return None;
            }
            loop {
                let snapshot = async {
                    if previous.is_some() {
                        job_events::wait(&mut signals, next_boundary).await?;
                    }
                    signals.ensure_connected()?;
                    let snapshot = load().await?;
                    // A listen gap while fetching the initial or later snapshot
                    // invalidates the entire client subscription.
                    signals.ensure_connected()?;
                    Ok::<_, crate::domain::Error>(snapshot)
                }
                .await;
                let value = match snapshot {
                    Ok(snapshot) => {
                        next_boundary = snapshot.next_boundary;
                        snapshot.value
                    }
                    Err(error) => {
                        let message = if error.0 == StatusCode::LOCKED {
                            "安全考试期间任务状态推送已停止"
                        } else {
                            "任务状态不可用"
                        };
                        let event = Event::default()
                            .event("error")
                            .data(json!({"error":message,"status":error.0.as_u16()}).to_string());
                        return Some((
                            Ok::<_, Infallible>(event),
                            (signals, load, previous, None, true),
                        ));
                    }
                };
                let finished = matches!(
                    value["status"].as_str(),
                    Some("completed" | "failed" | "cancelled")
                );
                if !finished
                    && previous
                        .as_ref()
                        .is_some_and(|previous| same_job_state(previous, &value))
                {
                    continue;
                }
                let event = Event::default().event("job").data(value.to_string());
                return Some((
                    Ok(event),
                    (signals, load, Some(value), next_boundary, finished),
                ));
            }
        },
    );
    let mut response = Sse::new(stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(10))
                .text("keep-alive"),
        )
        .into_response();
    response.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
}

async fn cancel(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, true).await?;
    cancel_one(&app, &user, id).await?;
    Ok(Json(json!({"ok":true})))
}

// Match the lock order used by the judge, manual grading and regrading.
async fn lock_judge_grade(
    connection: &mut sqlx::PgConnection,
    job: Uuid,
) -> Result<Option<(Uuid, String, Value)>> {
    let row = sqlx::query("SELECT t.id,t.status,t.grading,t.grading_revision,j.payload FROM jobs j JOIN attempts t ON t.id=retention_uuid(j.payload->>'attempt_id') WHERE j.id=$1 AND j.kind='judge' FOR UPDATE OF t")
        .bind(job).fetch_optional(connection).await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let payload: Value = row.get("payload");
    let grading: Value = row.get("grading");
    let Some(key) = payload["question_id"].as_str() else {
        return Ok(None);
    };
    if row.get::<String, _>("status") == "working"
        || i64::from(row.get::<i32, _>("grading_revision"))
            != payload["generation"].as_i64().unwrap_or(1)
        || grading[key]["job_id"].as_str() != Some(job.to_string().as_str())
        || grading[key]["manual_override"].as_bool().unwrap_or(false)
        || !matches!(grading[key]["status"].as_str(), Some("queued" | "error"))
    {
        return Ok(None);
    }
    Ok(Some((row.get("id"), key.to_owned(), grading)))
}

async fn cancel_one(app: &App, user: &auth::User, id: Uuid) -> Result<bool> {
    let mut tx = app.db.begin().await?;
    let judge_grade = lock_judge_grade(&mut tx, id).await?;
    let changed = sqlx::query("UPDATE jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running')").bind(id).execute(&mut *tx).await?.rows_affected();
    if changed > 0 {
        if let Some((attempt, key, mut grading)) = judge_grade {
            grading[&key]["status"] = json!("error");
            grading[&key]["score"] = Value::Null;
            grading[&key]["comment"] = json!("自动判题已取消，请等待教师处理。");
            crate::assessment::update_grade(&mut tx, attempt, &grading).await?;
        }
        crate::worker::mark_media_failed(&mut tx, id).await?;
        sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) SELECT $1,$2,class_id,'job_cancelled',$3 FROM jobs WHERE id=$4")
            .bind(Uuid::new_v4()).bind(user.id).bind(json!({"job_id":id})).bind(id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(changed > 0)
}
async fn retry(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, true).await?;
    retry_one(&app, &user, id).await?;
    Ok(Json(json!({"ok":true})))
}

async fn retry_one(app: &App, user: &auth::User, id: Uuid) -> Result<()> {
    let mut tx = app.db.begin().await?;
    let judge_grade = lock_judge_grade(&mut tx, id).await?;
    // The row lock also prevents the retention sweep from changing attachments
    // between the availability check and the transition back to the queue.
    let (kind, available, class_available): (String, bool, bool) = sqlx::query_as(
        r#"SELECT j.kind, NOT EXISTS(
            SELECT 1 FROM (VALUES (j.payload->>'asset_id'),(j.payload->>'source_asset_id')) AS ref(id)
            WHERE ref.id IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM assets a WHERE a.id=retention_uuid(ref.id) AND a.recycle_at IS NULL
            )
        ), ((j.class_id IS NULL AND j.kind NOT IN ('quality','similarity','judge'))
            OR EXISTS(SELECT 1 FROM classes c WHERE c.id=j.class_id AND c.deleted_at IS NULL))
        FROM jobs j WHERE j.id=$1 FOR UPDATE"#,
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !class_available {
        return Err(bad("任务关联的教学班不可用，请先恢复教学班"));
    }
    if !available {
        return Err(bad("任务所需文件已进入回收站或已清理，请先恢复可用文件"));
    }
    if kind == "judge" && judge_grade.is_none() {
        return Err(bad("该判题任务已失效，请使用当前评分记录或重新评分"));
    }
    let media_asset = crate::worker::lock_media_asset(&mut tx, id).await?;
    let updated=sqlx::query("UPDATE jobs SET status='queued',tries=0,error=NULL,result=NULL,progress=0,available_at=now(),lease_id=NULL,locked_at=NULL,heartbeat_at=NULL,updated_at=now() WHERE id=$1 AND status IN ('failed','cancelled')").bind(id).execute(&mut *tx).await.map_err(|error| {
        if error.as_database_error().and_then(|db| db.constraint()) == Some("jobs_knowledge_index_active") {
            bad("该文件已有等待执行或正在执行的索引任务")
        } else {
            error.into()
        }
    })?;
    if updated.rows_affected() == 0 {
        return Err(bad("只有失败或已取消的任务可以重试"));
    }
    if let Some((attempt, key, mut grading)) = judge_grade {
        let entry = &mut grading[&key];
        entry["status"] = json!("queued");
        entry["score"] = Value::Null;
        if let Some(fields) = entry.as_object_mut() {
            fields.remove("comment");
            fields.remove("verdict");
            fields.remove("details");
        }
        crate::assessment::update_grade(&mut tx, attempt, &grading).await?;
    }
    if let Some(asset) = media_asset {
        sqlx::query("UPDATE assets SET state='processing' WHERE id=$1 AND state='failed'")
            .bind(asset)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) SELECT $1,$2,class_id,'job_retried',$3 FROM jobs WHERE id=$4")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"job_id":id})).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

#[derive(serde::Deserialize)]
struct BatchRequest {
    ids: Vec<Uuid>,
    action: String,
}

async fn batch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<BatchRequest>,
) -> Result<Json<Value>> {
    let user = crate::local_accounts::admin(&app, &headers).await?;
    if body.ids.is_empty()
        || body.ids.len() > 100
        || !matches!(body.action.as_str(), "cancel" | "retry")
    {
        return Err(bad("请选择 1 至 100 个任务并指定有效操作"));
    }
    let mut seen = std::collections::HashSet::new();
    let mut results = Vec::new();
    for id in body.ids {
        if !seen.insert(id) {
            continue;
        }
        let result = async {
            owner(&app, &user, id, true).await?;
            if body.action == "cancel" {
                if !cancel_one(&app, &user, id).await? {
                    return Err(bad("只有等待或执行中的任务可以取消"));
                }
            } else {
                retry_one(&app, &user, id).await?;
            }
            Ok::<(), crate::domain::Error>(())
        }
        .await;
        results.push(match result {
            Ok(()) => json!({"id":id,"ok":true}),
            Err(e) => json!({"id":id,"ok":false,"error":e.1}),
        });
    }
    let succeeded = results.iter().filter(|r| r["ok"] == true).count();
    Ok(Json(
        json!({"items":results,"succeeded":succeeded,"failed":results.len()-succeeded}),
    ))
}
async fn encoders(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    auth::current(&app, &headers).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'capabilities',capabilities) FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds'").fetch_all(&app.db).await?;
    Ok(Json(
        json!({"workers":rows,"browser":{"encoder":"libvpx-vp9","crf":24,"cpu_used":2,"multithread":true}}),
    ))
}
pub(crate) async fn compatibility_value(app: &App, id: Uuid) -> Result<Value> {
    let row =
        sqlx::query("SELECT metadata,media_type FROM assets WHERE id=$1 AND recycle_at IS NULL")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(crate::domain::missing)?;
    if !row.get::<String, _>("media_type").starts_with("video/") {
        return Err(bad("只能为视频创建兼容版本"));
    }
    let metadata: Value = row.get("metadata");
    if let Some(asset) = metadata["compatibility_asset_id"]
        .as_str()
        .and_then(|value| value.parse::<Uuid>().ok())
    {
        let ready: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND state='ready' AND recycle_at IS NULL AND media_type='video/mp4' AND metadata->>'compatibility'='true' AND metadata->>'source_asset_id'=$2)")
            .bind(asset).bind(id.to_string()).fetch_one(&app.db).await?;
        if ready {
            return Ok(
                json!({"status":"ready","asset_id":asset,"url":format!("/api/v1/assets/{asset}")}),
            );
        }
    }
    let job:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('status',status,'error',error) FROM jobs WHERE kind='video' AND payload->>'source_asset_id'=$1 AND payload#>>'{options,compatibility}'='true' ORDER BY (status IN ('queued','running')) DESC,created_at DESC,id DESC LIMIT 1")
        .bind(id.to_string())
        .fetch_optional(&app.db)
        .await?;
    if let Some(job) = job {
        if matches!(job["status"].as_str(), Some("queued") | Some("running")) {
            return Ok(json!({"status":"processing"}));
        }
        if job["status"] == "failed" {
            return Ok(json!({"status":"failed","error":job["error"]}));
        }
    }
    Ok(json!({"status":"missing"}))
}

async fn compatibility_status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    crate::assets::access(&app, &user, id).await?;
    Ok(Json(compatibility_value(&app, id).await?))
}

async fn compatibility_request(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    crate::assets::access(&app, &user, id).await?;
    let current = compatibility_value(&app, id).await?;
    if matches!(
        current["status"].as_str(),
        Some("ready") | Some("processing")
    ) {
        return Ok(Json(current));
    }
    let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? 'libx264')")
        .fetch_one(&app.db)
        .await?;
    if !available {
        return Err(bad("目前没有可用的 H.264 CPU 编码服务"));
    }
    let mut tx = app.db.begin().await?;
    let source=sqlx::query("SELECT owner_id,name,media_type,state,metadata FROM assets WHERE id=$1 AND recycle_at IS NULL FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(crate::domain::missing)?;
    if source.get::<String, _>("state") != "ready"
        || !source.get::<String, _>("media_type").starts_with("video/")
    {
        return Err(bad("源视频尚未就绪"));
    }
    let metadata: Value = source.get("metadata");
    if let Some(existing) = metadata["compatibility_asset_id"]
        .as_str()
        .and_then(|value| value.parse::<Uuid>().ok())
    {
        let ready: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND state='ready' AND recycle_at IS NULL AND media_type='video/mp4' AND metadata->>'compatibility'='true' AND metadata->>'source_asset_id'=$2)")
            .bind(existing).bind(id.to_string()).fetch_one(&mut *tx).await?;
        if ready {
            return Ok(Json(
                json!({"status":"ready","asset_id":existing,"url":format!("/api/v1/assets/{existing}")}),
            ));
        }
    }
    let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM jobs WHERE kind='video' AND status IN ('queued','running') AND payload->>'source_asset_id'=$1 AND payload#>>'{options,compatibility}'='true')")
        .bind(id.to_string())
        .fetch_one(&mut *tx)
        .await?;
    if active {
        return Ok(Json(json!({"status":"processing"})));
    }
    let asset = Uuid::new_v4();
    let job = Uuid::new_v4();
    let options = json!({"encoder":"libx264","crf":23,"preset":"medium","compatibility":true});
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES($1,$2,$3,$4,'video/mp4','processing',$5)")
        .bind(asset)
        .bind(source.get::<Uuid,_>("owner_id"))
        .bind(source.get::<String,_>("name"))
        .bind(format!("{asset}.mp4"))
        .bind(json!({"source_asset_id":id,"compatibility":true,"encoding":options}))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,'video',$2,$3)")
        .bind(job)
        .bind(json!({"source_asset_id":id,"asset_id":asset,"options":options}))
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"status":"processing","job_id":job,"asset_id":asset}),
    ))
}

async fn encode(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(options): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row =
        sqlx::query("SELECT owner_id,media_type,name FROM assets WHERE id=$1 AND state='ready' AND recycle_at IS NULL")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or(bad("源文件尚未就绪"))?;
    if row.get::<Uuid, _>("owner_id") != user.id && user.platform_role != "admin" {
        return Err(forbidden());
    }
    if !row.get::<String, _>("media_type").starts_with("video/") {
        return Err(bad("只能对视频文件编码"));
    }
    if !options.is_object()
        || options
            .get("compatibility")
            .is_some_and(|value| value.as_bool() != Some(false))
    {
        return Err(bad("编码参数无效，兼容版本须通过专用接口创建"));
    }
    for key in ["crf", "cpu_used", "cq", "sample_seconds"] {
        if !options[key].is_null() && options[key].as_i64().is_none() {
            return Err(bad("编码数值参数必须为整数"));
        }
    }
    for key in ["encoder", "preset"] {
        if !options[key].is_null() && !options[key].is_string() {
            return Err(bad("编码器及预设必须为字符串"));
        }
    }
    let mut options = options;
    if options["encoder"].is_null() {
        let encoder: String = sqlx::query_scalar(
            "SELECT candidate.encoder FROM unnest(ARRAY['hevc_nvenc','libx265','libvpx-vp9','libx264','h264_nvenc']::text[]) WITH ORDINALITY AS candidate(encoder,priority) WHERE EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? candidate.encoder) ORDER BY candidate.priority LIMIT 1",
        )
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(|| bad("目前没有可用的服务器视频编码服务"))?;
        options["encoder"] = json!(encoder);
    }
    let encoder = options["encoder"]
        .as_str()
        .ok_or_else(|| bad("编码器无效"))?;
    if encoder == "libvpx-vp9" {
        let crf = options["crf"].as_i64().unwrap_or(24);
        let effort = options["cpu_used"].as_i64().unwrap_or(2);
        if !(0..=63).contains(&crf) || !(0..=5).contains(&effort) {
            return Err(bad("VP9 编码参数无效"));
        }
        let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? 'libvpx-vp9')").fetch_one(&app.db).await?;
        if !available {
            return Err(bad("目前没有可用的 VP9 CPU 编码服务"));
        }
    } else if ["libx264", "libx265"].contains(&encoder) {
        let crf = options["crf"].as_i64().unwrap_or(23);
        let preset = options["preset"].as_str().unwrap_or("medium");
        if !(0..=51).contains(&crf) || !crate::media::valid_x264_preset(preset) {
            return Err(bad("CPU 视频编码参数无效"));
        }
        let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? $1)").bind(encoder).fetch_one(&app.db).await?;
        if !available {
            return Err(bad("目前没有可用的所选 CPU 编码服务"));
        }
    } else if ["h264_nvenc", "hevc_nvenc"].contains(&encoder) {
        let cq = options["cq"].as_i64().unwrap_or(20);
        let preset = options["preset"].as_str().unwrap_or("p6");
        if !(0..=51).contains(&cq) || !["p1", "p2", "p3", "p4", "p5", "p6", "p7"].contains(&preset)
        {
            return Err(bad("NVENC 编码参数无效"));
        }
        let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? $1)").bind(encoder).fetch_one(&app.db).await?;
        if !available {
            return Err(bad("目前没有可用的 GPU 编码服务"));
        }
    } else {
        return Err(bad("不支持该编码器"));
    }
    if let Some(seconds) = options["sample_seconds"].as_i64() {
        if !(1..=60).contains(&seconds) {
            return Err(bad("试编码时长应在 1 至 60 秒之间"));
        }
    }
    let asset = Uuid::new_v4();
    let job = Uuid::new_v4();
    let webm = encoder == "libvpx-vp9";
    let mime = if webm { "video/webm" } else { "video/mp4" };
    let path = format!("{}.{}", asset, if webm { "webm" } else { "mp4" });
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT owner_id,media_type,name FROM assets WHERE id=$1 AND state='ready' AND recycle_at IS NULL FOR SHARE")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or_else(|| bad("源文件尚未就绪"))?;
    if row.get::<Uuid, _>("owner_id") != user.id && user.platform_role != "admin" {
        return Err(forbidden());
    }
    if !row.get::<String, _>("media_type").starts_with("video/") {
        return Err(bad("只能对视频文件编码"));
    }
    let source_name: String = row.get("name");
    let stem = source_name
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(&source_name);
    let output_name = format!("{stem}.{}", if webm { "webm" } else { "mp4" });
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES($1,$2,$3,$4,$5,'processing',$6)")
 .bind(asset).bind(user.id).bind(output_name).bind(path).bind(mime).bind(json!({"source_asset_id":id,"encoding":options})).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,'video',$2,$3)")
        .bind(job)
        .bind(json!({"source_asset_id":id,"asset_id":asset,"options":options}))
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"job_id":job,"asset_id":asset})))
}

#[cfg(test)]
mod job_event_tests {
    use super::*;
    use futures_util::FutureExt;
    use http_body_util::BodyExt;
    use std::{
        future::ready,
        sync::atomic::{AtomicUsize, Ordering},
    };

    fn active_hub() -> job_events::Hub {
        let hub = job_events::Hub::default();
        hub.set_listening(true);
        hub
    }

    fn snapshot(value: Value) -> Result<JobSnapshot> {
        Ok(JobSnapshot {
            value,
            next_boundary: None,
        })
    }

    #[test]
    fn trial_expiry_is_queued_only_at_five_minutes() {
        let trial = |kind, status, queue_ms| {
            json!({
                "kind":kind, "status":status, "queue_ms":queue_ms
            })
        };
        assert_eq!(
            teacher_trial_remaining(&trial("teacher_trial", "queued", 299_999.5)),
            Some(chrono::Duration::microseconds(500))
        );
        assert_eq!(
            teacher_trial_remaining(&trial("teacher_trial", "queued", 300_000.0)),
            Some(chrono::Duration::zero())
        );
        assert_eq!(
            teacher_trial_remaining(&trial("teacher_trial", "queued", 300_001.0)),
            Some(chrono::Duration::zero())
        );
        assert!(teacher_trial_remaining(&trial("teacher_trial", "running", 300_001.0)).is_none());
        assert!(teacher_trial_remaining(&trial("java_run", "queued", 300_001.0)).is_none());
        assert!(
            teacher_trial_remaining(&json!({"kind":"teacher_trial","status":"queued"})).is_none()
        );
    }

    async fn sse_frame(body: &mut axum::body::Body) -> String {
        let frame = tokio::time::timeout(Duration::from_secs(5), body.frame())
            .await
            .expect("expected another SSE frame")
            .unwrap()
            .unwrap()
            .into_data()
            .unwrap();
        String::from_utf8(frame.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn job_stream_first_immediate_then_no_idle_reads_and_only_changes() {
        let hub = active_hub();
        let user = Uuid::new_v4();
        let job = Uuid::new_v4();
        let calls = Arc::new(AtomicUsize::new(0));
        let loader_calls = calls.clone();
        let mut states = [
            json!({"status":"queued", "progress":0, "queue_ms":10, "execution_ms":null}),
            json!({"status":"queued", "progress":0, "queue_ms":510, "execution_ms":null}),
            json!({"status":"running", "progress":12, "queue_ms":880, "execution_ms":100}),
            json!({"status":"completed", "progress":100, "queue_ms":880, "execution_ms":900}),
        ]
        .into_iter();
        let response = job_state_events(hub.subscribe_job(user, job, None), move || {
            loader_calls.fetch_add(1, Ordering::SeqCst);
            ready(snapshot(states.next().expect("no read after terminal")))
        });
        assert_eq!(response.headers()[CACHE_CONTROL], "no-cache, no-transform");
        assert_eq!(response.headers()["x-accel-buffering"], "no");
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        let mut body = response.into_body();
        let first = body
            .frame()
            .now_or_never()
            .expect("first event is not delayed")
            .unwrap()
            .unwrap()
            .into_data()
            .unwrap();
        let first = String::from_utf8(first.to_vec()).unwrap();
        assert!(first.contains("event: job") && first.contains(r#""queue_ms":10"#));
        assert!(
            tokio::time::timeout(Duration::from_millis(650), body.frame())
                .await
                .is_err()
        );
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "idle stream never probes its loader"
        );
        hub.notify(&format!("job:{job}"));
        assert!(
            body.frame().now_or_never().is_none(),
            "timer-only change is not emitted"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        hub.notify(&format!("job:{job}"));
        assert!(sse_frame(&mut body).await.contains(r#""progress":12"#));
        hub.notify(&format!("job:{job}"));
        assert!(
            sse_frame(&mut body)
                .await
                .contains(r#""status":"completed""#)
        );
        assert!(body.frame().await.is_none());
    }

    #[tokio::test]
    async fn auth_signal_reloads_and_closes_without_leaking_revocation_or_exam_error() {
        for (status, message) in [
            (StatusCode::FORBIDDEN, "任务状态不可用"),
            (StatusCode::LOCKED, "安全考试期间任务状态推送已停止"),
        ] {
            let hub = active_hub();
            let user = Uuid::new_v4();
            let mut states = [
                snapshot(json!({"status":"running","progress":0})),
                Err(crate::domain::Error(
                    status,
                    "private error must never be written".into(),
                )),
            ]
            .into_iter();
            let mut body =
                job_state_events(hub.subscribe_job(user, Uuid::new_v4(), None), move || {
                    ready(states.next().expect("no read after error"))
                })
                .into_body();
            assert!(sse_frame(&mut body).await.contains("event: job"));
            hub.notify(&format!("user:{user}"));
            let error = sse_frame(&mut body).await;
            assert!(error.contains("event: error") && error.contains(message));
            assert!(!error.contains("private error") && !error.contains("progress"));
            assert!(body.frame().await.is_none());
        }
    }

    #[tokio::test]
    async fn scheduled_one_shot_wakes_even_without_database_signal() {
        let hub = active_hub();
        let mut states = [
            Ok(JobSnapshot {
                value: json!({"status":"queued"}),
                next_boundary: Some(Utc::now() + chrono::Duration::milliseconds(60)),
            }),
            snapshot(json!({"status":"failed"})),
        ]
        .into_iter();
        let mut body = job_state_events(
            hub.subscribe_job(Uuid::new_v4(), Uuid::new_v4(), None),
            move || ready(states.next().expect("no further timer wake")),
        )
        .into_body();
        assert!(sse_frame(&mut body).await.contains(r#""status":"queued""#));
        assert!(sse_frame(&mut body).await.contains(r#""status":"failed""#));
        assert!(body.frame().await.is_none());
    }
}
