use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, patch, post},
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use futures_util::{Stream, stream};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{convert::Infallible, sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/maintenance", get(configuration))
        .route("/admin/maintenance/state", get(state))
        .route("/admin/maintenance/events", get(events))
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
    backup_date_from: Option<NaiveDate>,
    backup_date_to: Option<NaiveDate>,
    backup_status: Option<String>,
    job_date_from: Option<NaiveDate>,
    job_date_to: Option<NaiveDate>,
    job_kind: Option<String>,
    job_status: Option<String>,
}

impl Pages {
    fn history_query(&self) -> Result<(String, Value)> {
        let mut query = String::new();
        let mut applied = serde_json::Map::new();
        for (from, to, prefix) in [
            (self.backup_date_from, self.backup_date_to, "backup"),
            (self.job_date_from, self.job_date_to, "job"),
        ] {
            if from.zip(to).is_some_and(|(from, to)| from > to) {
                return Err(bad("开始日期不能晚于结束日期"));
            }
            for (date, suffix) in [(from, "date_from"), (to, "date_to")] {
                if let Some(date) = date {
                    if !(1..=9999).contains(&date.year()) {
                        return Err(bad("日期格式无效"));
                    }
                    query.push_str(&format!("&{prefix}_{suffix}={date}"));
                    applied.insert(format!("{prefix}_{suffix}"), json!(date.to_string()));
                }
            }
        }
        for (name, value, allowed) in [
            (
                "backup_status",
                self.backup_status.as_deref(),
                &["available", "invalid"][..],
            ),
            (
                "job_kind",
                self.job_kind.as_deref(),
                &["backup", "restore"][..],
            ),
            (
                "job_status",
                self.job_status.as_deref(),
                &["planned", "running", "completed", "failed", "cancelled"][..],
            ),
        ] {
            if let Some(value) = value.filter(|value| !value.is_empty()) {
                if !allowed.contains(&value) {
                    return Err(bad("历史筛选参数无效"));
                }
                query.push_str(&format!("&{name}={value}"));
                applied.insert(name.to_owned(), json!(value));
            }
        }
        Ok((query, Value::Object(applied)))
    }
}

fn matches_history_filters(response: &Value, applied: &Value) -> bool {
    response
        .get("history_filter_version")
        .and_then(Value::as_u64)
        == Some(1)
        && response.get("history_filters") == Some(applied)
}

async fn state(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(pages): Query<Pages>,
) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    let (history_query, applied_filters) = pages.history_query()?;
    let url = public_url();
    let Some(connection) = connection() else {
        return Ok(Json(
            json!({"url":url,"configured":false,"connected":false}),
        ));
    };
    let path = format!(
        "/internal/state?backup_page={}&job_page={}&backup_page_size={}&job_page_size={}{}",
        pages.backup_page.unwrap_or(1).clamp(1, 100000),
        pages.job_page.unwrap_or(1).clamp(1, 100000),
        pages.backup_page_size.unwrap_or(20).clamp(1, 100),
        pages.job_page_size.unwrap_or(20).clamp(1, 100),
        history_query
    );
    match service(connection, &path, None).await {
        Ok(value)
            if !history_query.is_empty() && !matches_history_filters(&value, &applied_filters) =>
        {
            Err(Error(
                StatusCode::CONFLICT,
                "独立维护服务不支持或未确认当前历史筛选，请更新维护服务或重置筛选".into(),
            ))
        }
        Ok(value) => Ok(Json(
            json!({"url":url,"configured":true,"connected":true,"state":value}),
        )),
        Err(_) => Ok(Json(json!({"url":url,"configured":true,"connected":false}))),
    }
}

static EVENT_CONNECTIONS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(16);

async fn stream_administrator(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let identity = crate::api::stream_identity(app, headers, "/admin/maintenance/events").await?;
    if identity.exam.is_some() {
        return Err(Error(
            StatusCode::LOCKED,
            "安全考试期间不能读取维护状态".into(),
        ));
    }
    if identity.user.platform_role != "admin" {
        return Err(forbidden());
    }
    Ok(identity.user)
}

#[derive(Default)]
struct MaintenanceSignals {
    frame: Vec<u8>,
    seen_ready: bool,
    ready: bool,
    refresh: bool,
}
impl MaintenanceSignals {
    fn read(&mut self, bytes: &[u8]) -> Result<()> {
        for byte in bytes {
            if self.frame.len() >= 128 {
                return Err(unavailable());
            }
            self.frame.push(*byte);
            if self.frame.ends_with(b"\n\n") {
                match self.frame.as_slice() {
                    b"event: ready\ndata: {}\n\n" if !self.seen_ready => {
                        self.seen_ready = true;
                        self.ready = true;
                    }
                    b"event: refresh\ndata: {}\n\n" if self.seen_ready => self.refresh = true,
                    b": keep-alive\n\n" if self.seen_ready => (),
                    _ => return Err(unavailable()),
                }
                self.frame.clear();
            }
        }
        Ok(())
    }

    fn pop(&mut self) -> Option<&'static str> {
        if std::mem::take(&mut self.ready) {
            Some("ready")
        } else if std::mem::take(&mut self.refresh) {
            Some("refresh")
        } else {
            None
        }
    }
}

struct MaintenanceStream {
    app: Arc<App>,
    headers: HeaderMap,
    user: Uuid,
    access: crate::job_events::Signals,
    deadline: Option<DateTime<Utc>>,
    upstream: Option<reqwest::Response>,
    incoming: MaintenanceSignals,
    done: bool,
    _permit: tokio::sync::SemaphorePermit<'static>,
}

impl MaintenanceStream {
    async fn revalidate(&mut self) -> Result<()> {
        self.access.ensure_connected()?;
        if stream_administrator(&self.app, &self.headers).await?.id != self.user {
            return Err(forbidden());
        }
        self.deadline =
            crate::job_events::access_deadline(&self.app, &self.headers, self.user).await?;
        Ok(())
    }

    fn failure(&mut self, error: Error) -> Event {
        self.done = true;
        self.upstream = None;
        let status = error.0.as_u16();
        Event::default()
            .event("maintenance-unavailable")
            .data(json!({"status":status}).to_string())
    }
}

async fn maintenance_deadline(deadline: Option<DateTime<Utc>>) {
    if let Some(deadline) = deadline {
        tokio::time::sleep((deadline - Utc::now()).to_std().unwrap_or_default()).await;
    } else {
        std::future::pending::<()>().await;
    }
}

async fn events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>> {
    let viewer = stream_administrator(&app, &headers).await?;
    let access = app.job_events.subscribe_access(viewer.id);
    access.ensure_connected()?;
    let connection = connection().ok_or_else(unavailable)?;
    let permit = EVENT_CONNECTIONS.try_acquire().map_err(|_| unavailable())?;
    let url = connection
        .base
        .join("/internal/events")
        .map_err(|_| unavailable())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .read_timeout(Duration::from_secs(26))
        .no_proxy()
        .build()
        .map_err(|_| unavailable())?;
    let upstream = tokio::time::timeout(
        Duration::from_secs(7),
        client
            .get(url)
            .header("X-Maintenance-Token", connection.token)
            .send(),
    )
    .await
    .map_err(|_| unavailable())?
    .map_err(|_| unavailable())?;
    if upstream.status() != StatusCode::OK
        || upstream
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .map(str::trim)
            != Some("text/event-stream")
    {
        return Err(unavailable());
    }
    let mut state = MaintenanceStream {
        app,
        headers,
        user: viewer.id,
        access,
        deadline: None,
        upstream: Some(upstream),
        incoming: MaintenanceSignals::default(),
        done: false,
        _permit: permit,
    };
    state.revalidate().await?;
    let events = stream::unfold(state, |mut state| async move {
        while !state.done {
            if let Some(event) = state.incoming.pop() {
                // Recheck just before forwarding a meaningful signal; outgoing
                // events are reconstructed, never copied from the sidecar.
                if let Err(error) = state.revalidate().await {
                    let event = state.failure(error);
                    return Some((Ok(event), state));
                }
                return Some((Ok(Event::default().event(event).data("{}")), state));
            }
            let wake = tokio::select! {
                biased;
                notice = state.access.changed() => notice,
                () = maintenance_deadline(state.deadline) => Ok(()),
                next = state.upstream.as_mut().expect("active maintenance upstream").chunk() => {
                    let result = match next {
                        Ok(Some(bytes)) => state.incoming.read(&bytes),
                        _ => Err(unavailable()),
                    };
                    if let Err(error) = result {
                        let event = state.failure(error);
                        return Some((Ok(event), state));
                    }
                    continue;
                }
            };
            if let Err(error) = wake {
                let event = state.failure(error);
                return Some((Ok(event), state));
            }
            if let Err(error) = state.revalidate().await {
                let event = state.failure(error);
                return Some((Ok(event), state));
            }
        }
        None
    });
    Ok(Sse::new(events).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(10))
            .text("keep-alive"),
    ))
}

#[cfg(test)]
mod maintenance_signal_tests {
    use super::*;

    #[test]
    fn maintenance_history_query_preserves_independent_valid_filters() {
        let filters: Pages = serde_json::from_value(json!({"backup_date_from":"2040-06-15","backup_date_to":"2040-06-15","backup_status":"available","job_kind":"restore","job_status":"failed"})).unwrap();
        assert_eq!(
            filters.history_query().unwrap().0,
            "&backup_date_from=2040-06-15&backup_date_to=2040-06-15&backup_status=available&job_kind=restore&job_status=failed"
        );
        let applied = filters.history_query().unwrap().1;
        assert_eq!(
            applied,
            json!({"backup_date_from":"2040-06-15","backup_date_to":"2040-06-15","backup_status":"available","job_kind":"restore","job_status":"failed"})
        );
        assert!(matches_history_filters(
            &json!({"history_filter_version":1,"history_filters":applied}),
            &applied
        ));
        assert!(!matches_history_filters(&json!({}), &applied));
        assert!(!matches_history_filters(
            &json!({"history_filter_version":1,"history_filters":{}}),
            &applied
        ));
        let defaults: Pages = serde_json::from_value(json!({})).unwrap();
        assert_eq!(
            defaults.history_query().unwrap(),
            (String::new(), json!({}))
        );
        for invalid in [
            json!({"job_date_from":"2040-06-16","job_date_to":"2040-06-15"}),
            json!({"backup_status":"unknown"}),
            json!({"job_kind":"unknown"}),
            json!({"job_status":"unknown"}),
        ] {
            let filters: Pages = serde_json::from_value(invalid).unwrap();
            assert!(filters.history_query().is_err());
        }
    }

    #[test]
    fn maintenance_sse_only_forwards_known_empty_signals_and_coalesces_bursts() {
        let mut parser = MaintenanceSignals::default();
        parser.read(b"event: re").unwrap();
        parser.read(b"ady\ndata: {}\n\n: keep-alive\n\nevent: refresh\ndata: {}\n\nevent: refresh\ndata: {}\n\n").unwrap();
        assert_eq!(parser.pop(), Some("ready"));
        assert_eq!(parser.pop(), Some("refresh"));
        assert_eq!(parser.pop(), None);
        assert!(parser.read(b"event: refresh\ndata: private\n\n").is_err());
        assert!(MaintenanceSignals::default().read(&[b'x'; 129]).is_err());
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
