use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/maintenance", get(configuration))
        .route("/admin/maintenance/state", get(state))
        .route("/admin/maintenance/backup", post(backup))
        .route("/admin/maintenance/schedule", patch(schedule))
        .route("/admin/maintenance/plan/cancel", post(cancel_plan))
}

async fn administrator(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    Ok(user)
}

fn http_url(value: &str) -> Option<url::Url> {
    url::Url::parse(value).ok().filter(|value| {
        matches!(value.scheme(), "http" | "https")
            && value.host().is_some()
            && value.username().is_empty()
            && value.password().is_none()
            && value.query().is_none()
            && value.fragment().is_none()
    })
}

fn public_url() -> Option<String> {
    std::env::var("MAINTENANCE_URL")
        .ok()
        .and_then(|value| http_url(&value))
        .map(|value| value.to_string())
}

struct Connection {
    base: url::Url,
    token: String,
}

fn connection() -> Option<Connection> {
    let token = std::env::var("MAINTENANCE_API_TOKEN").ok()?;
    if token.len() < 32
        || !token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return None;
    }
    let base = std::env::var("MAINTENANCE_INTERNAL_URL")
        .ok()
        .and_then(|value| http_url(&value))
        .filter(|value| value.path() == "/")?;
    Some(Connection { base, token })
}

fn unavailable() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "维护服务暂不可用，请检查部署配置和连接。".into(),
    )
}

async fn service(connection: Connection, path: &str, body: Option<Value>) -> Result<Value> {
    let url = connection.base.join(path).map_err(|_| unavailable())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(12))
        .no_proxy()
        .build()
        .map_err(|_| unavailable())?;
    let mut request = if let Some(body) = body {
        client
            .post(url)
            .header("X-Maintenance-Request", "1")
            .json(&body)
    } else {
        client.get(url)
    };
    request = request.header("X-Maintenance-Token", connection.token);
    let mut response = request.send().await.map_err(|_| unavailable())?;
    let status = response.status();
    let mut buffer = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if buffer.len().saturating_add(chunk.len()) > 512 * 1024 {
            return Err(unavailable());
        }
        buffer.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&buffer).map_err(|_| unavailable())?;
    if status.is_success() {
        return Ok(value);
    }
    if status == StatusCode::BAD_REQUEST {
        return Err(bad(value["error"].as_str().unwrap_or("维护操作失败。")));
    }
    Err(unavailable())
}

async fn configuration(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    Ok(Json(
        json!({"url":public_url(),"configured":connection().is_some()}),
    ))
}

#[derive(Deserialize)]
struct Pages {
    backup_page: Option<u32>,
    job_page: Option<u32>,
    backup_page_size: Option<u32>,
    job_page_size: Option<u32>,
}

async fn state(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(pages): Query<Pages>,
) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    let url = public_url();
    let Some(connection) = connection() else {
        return Ok(Json(
            json!({"url":url,"configured":false,"connected":false}),
        ));
    };
    let path = format!(
        "/internal/state?backup_page={}&job_page={}&backup_page_size={}&job_page_size={}",
        pages.backup_page.unwrap_or(1).clamp(1, 100000),
        pages.job_page.unwrap_or(1).clamp(1, 100000),
        pages.backup_page_size.unwrap_or(20).clamp(1, 100),
        pages.job_page_size.unwrap_or(20).clamp(1, 100)
    );
    match service(connection, &path, None).await {
        Ok(value) => Ok(Json(
            json!({"url":url,"configured":true,"connected":true,"state":value}),
        )),
        Err(_) => Ok(Json(json!({"url":url,"configured":true,"connected":false}))),
    }
}

async fn record(app: &App, user: Uuid, action: &str, details: Value) {
    if let Err(error) =
        sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
            .bind(Uuid::new_v4())
            .bind(user)
            .bind(action)
            .bind(details)
            .execute(&app.db)
            .await
    {
        tracing::warn!(%error, "maintenance audit unavailable");
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BackupRequest {
    scope: String,
}

async fn backup(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<BackupRequest>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    if !matches!(body.scope.as_str(), "database" | "full") {
        return Err(bad("备份范围无效。"));
    }
    let result = service(
        connection().ok_or_else(unavailable)?,
        "/internal/backup",
        Some(json!({"scope":body.scope,"actor":user.id})),
    )
    .await?;
    record(
        &app,
        user.id,
        "admin_maintenance_backup_requested",
        json!({"job_id":result["id"],"scope":body.scope}),
    )
    .await;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduleRequest {
    enabled: bool,
    frequency: String,
    time: String,
    timezone: String,
    weekday: u8,
    revision: String,
}

async fn schedule(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<ScheduleRequest>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    let result = service(
        connection().ok_or_else(unavailable)?,
        "/internal/schedule",
        Some(json!({"enabled":body.enabled,"frequency":body.frequency,"time":body.time,
            "timezone":body.timezone,"weekday":body.weekday,"revision":body.revision,"actor":user.id})),
    )
    .await?;
    record(
        &app,
        user.id,
        "admin_maintenance_schedule_updated",
        json!({"enabled":result["enabled"],"frequency":result["frequency"],
            "time":result["time"],"timezone":result["timezone"],"weekday":result["weekday"]}),
    )
    .await;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanRequest {
    id: String,
}

async fn cancel_plan(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<PlanRequest>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    let result = service(
        connection().ok_or_else(unavailable)?,
        "/internal/plan/cancel",
        Some(json!({"id":body.id,"actor":user.id})),
    )
    .await?;
    record(
        &app,
        user.id,
        "admin_maintenance_plan_cancelled",
        json!({"job_id":body.id}),
    )
    .await;
    Ok(Json(result))
}
