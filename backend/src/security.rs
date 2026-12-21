use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{ConnectInfo, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use uuid::Uuid;

pub const MIB: u64 = 1024 * 1024;

pub fn attachment_limit(value: &Value) -> Result<Option<u64>> {
    if value.is_null() {
        return Ok(None);
    }
    value
        .as_u64()
        .filter(|n| (1..=8192).contains(n))
        .map(Some)
        .ok_or_else(|| bad("附件大小限制必须为 1 至 8192 MiB"))
}

pub fn effective_attachment_bytes(global: u64, course: Option<u64>, question: Option<u64>) -> u64 {
    global
        .min(course.unwrap_or(global))
        .min(question.unwrap_or(global))
        * MIB
}

pub fn check_attachment_size(size: u64, maximum: u64) -> Result<()> {
    if size == 0 || size > maximum {
        return Err(Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("附件大小超出限制（{} MiB）", maximum / MIB),
        ));
    }
    Ok(())
}

pub async fn class_attachment_limit(app: &App, class: Uuid) -> Result<Option<u64>> {
    let value: Option<i32> = sqlx::query_scalar(
        "SELECT attachment_max_mib FROM classes WHERE id=$1 AND deleted_at IS NULL",
    )
    .bind(class)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(missing)?;
    Ok(value.map(|n| n as u64))
}

#[derive(Debug, Default, Deserialize)]
pub struct AttachmentScope {
    pub discussion_class_id: Option<Uuid>,
}

impl AttachmentScope {
    pub fn from_body(body: &Value) -> Result<Self> {
        serde_json::from_value(json!({"discussion_class_id": body["discussion_class_id"]}))
            .map_err(|_| bad("讨论区编号无效"))
    }
}

pub async fn scoped_upload_limit(
    app: &App,
    user: &auth::User,
    policy: &Policy,
    class: Option<Uuid>,
) -> Result<u64> {
    let course = if let Some(class) = class {
        auth::class_access(app, user, class, false).await?;
        crate::features::require(app, "discussion", Some(class)).await?;
        let (archived, maximum): (bool, Option<i32>) = sqlx::query_as(
            "SELECT archived,attachment_max_mib FROM classes WHERE id=$1 AND deleted_at IS NULL",
        )
        .bind(class)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(forbidden)?;
        if archived {
            return Err(bad("教学班已归档"));
        }
        maximum.map(|n| n as u64)
    } else {
        None
    };
    Ok(effective_attachment_bytes(
        policy.upload_max_mib,
        course,
        None,
    ))
}

pub fn check_scoped_upload(
    policy: &Policy,
    role: &str,
    name: &str,
    size: u64,
    class: Option<Uuid>,
    maximum: u64,
) -> Result<()> {
    if class.is_some() {
        policy.upload(role, name, size)?;
    } else {
        policy.asset_upload(role, name, size)?;
    }
    check_attachment_size(size, maximum)
}

const EXTENSIONS: &[&str] = &[
    "avif", "pdf", "docx", "pptx", "xlsx", "mp4", "webm", "mov", "vtt", "java", "txt", "zip",
];
const ROLES: &[&str] = &["admin", "teacher", "student"];
const DEFAULT_BROWSER_SESSION_HOURS: i32 = 30 * 24;
const MAX_BROWSER_SESSION_HOURS: i32 = 90 * 24;

const IP_HEADER: &str = "x-smartcourse-internal-peer";
const METHOD_HEADER: &str = "x-smartcourse-internal-login-method";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct Policy {
    pub login_ip_limit: i64,
    pub login_account_limit: i64,
    pub login_window_seconds: i64,
    pub trusted_proxies: Vec<String>,
    pub session_hours: i32,
    pub confirm_all_roles: bool,
    pub tokens_enabled: bool,
    pub token_max_days: i32,
    pub token_max_per_user: i64,
    pub maintenance_mode: String,
    pub maintenance_roles: Vec<String>,
    pub maintenance_message: String,
    pub maintenance_allow_active_exams: bool,
    pub upload_max_mib: u64,
    pub upload_extensions: Vec<String>,
    pub upload_roles: Vec<String>,
    pub alerts_enabled: bool,
    pub alert_login_blocked: bool,
    pub alert_server_errors: bool,
    pub alert_failed_jobs: bool,
    pub audit_retention_days: i32,
    pub login_retention_days: i32,
    pub alert_retention_days: i32,
    pub job_log_retention_days: i32,
    pub cleanup_interval_hours: i32,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            login_ip_limit: 1000,
            login_account_limit: 20,
            login_window_seconds: 60,
            trusted_proxies: vec![],
            session_hours: DEFAULT_BROWSER_SESSION_HOURS,
            confirm_all_roles: false,
            tokens_enabled: true,
            token_max_days: 90,
            token_max_per_user: 20,
            maintenance_mode: "off".into(),
            maintenance_roles: vec!["teacher".into(), "student".into()],
            maintenance_message: "系统正在维护，请稍后重试。".into(),
            maintenance_allow_active_exams: true,
            upload_max_mib: 8192,
            upload_extensions: EXTENSIONS.iter().map(|x| x.to_string()).collect(),
            upload_roles: ROLES.iter().map(|x| x.to_string()).collect(),
            alerts_enabled: true,
            alert_login_blocked: true,
            alert_server_errors: true,
            alert_failed_jobs: true,
            audit_retention_days: 365,
            login_retention_days: 90,
            alert_retention_days: 90,
            job_log_retention_days: 30,
            cleanup_interval_hours: 24,
        }
    }
}

impl Policy {
    fn validate(&self) -> Result<()> {
        if !(1..=100000).contains(&self.login_ip_limit)
            || !(1..=10000).contains(&self.login_account_limit)
            || !(10..=3600).contains(&self.login_window_seconds)
            || !(1..=MAX_BROWSER_SESSION_HOURS).contains(&self.session_hours)
            || !(1..=90).contains(&self.token_max_days)
            || !(1..=100).contains(&self.token_max_per_user)
            || !(1..=8192).contains(&self.upload_max_mib)
            || !(1..=8760).contains(&self.cleanup_interval_hours)
            || [
                self.audit_retention_days,
                self.login_retention_days,
                self.alert_retention_days,
                self.job_log_retention_days,
            ]
            .iter()
            .any(|n| !(1..=3650).contains(n))
        {
            return Err(bad("安全策略数值超出允许范围"));
        }
        if !["off", "read_only", "blocked"].contains(&self.maintenance_mode.as_str())
            || self.maintenance_message.trim().is_empty()
            || self.maintenance_message.chars().count() > 500
            || self
                .maintenance_roles
                .iter()
                .any(|r| !["teacher", "student"].contains(&r.as_str()))
            || self
                .upload_roles
                .iter()
                .any(|r| !ROLES.contains(&r.as_str()))
            || self
                .upload_extensions
                .iter()
                .any(|ext| !EXTENSIONS.contains(&ext.as_str()))
            || self.trusted_proxies.len() > 32
            || self
                .trusted_proxies
                .iter()
                .any(|ip| ip.parse::<IpAddr>().is_err())
        {
            return Err(bad("安全策略选项无效"));
        }
        Ok(())
    }

    pub fn upload(&self, role: &str, name: &str, size: u64) -> Result<()> {
        let ext = name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_default();
        if !self.upload_roles.iter().any(|r| r == role) {
            return Err(forbidden());
        }
        if !self.upload_extensions.contains(&ext) {
            return Err(bad("系统上传策略禁止此文件类型"));
        }
        if size == 0 || size > self.upload_max_mib * 1024 * 1024 {
            return Err(Error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "文件大小超出系统上传限制".into(),
            ));
        }
        Ok(())
    }

    pub fn asset_upload(&self, role: &str, name: &str, size: u64) -> Result<()> {
        self.upload(role, name, size)?;
        let ext = name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(role, "admin" | "teacher") && ext != "avif" {
            return Err(forbidden());
        }
        Ok(())
    }

    pub fn effective_maintenance(&self, role: &str, exam: bool) -> &str {
        if !self.maintenance_roles.iter().any(|r| r == role)
            || (exam && self.maintenance_allow_active_exams)
        {
            "off"
        } else {
            &self.maintenance_mode
        }
    }

    pub fn maintenance(&self, role: &str, path: &str, method: &Method) -> Result<()> {
        if self.maintenance_mode == "off"
            || !self.maintenance_roles.iter().any(|r| r == role)
            || matches!(path, "/me" | "/access-events")
            || crate::mfa::route_is_mfa(path)
        {
            return Ok(());
        }
        // MCP transports read and write calls over POST. Its nested API requests
        // pass through the same maintenance guard using their actual HTTP methods.
        let mcp_transport = path == "/mcp" && *method == Method::POST;
        if self.maintenance_mode == "blocked"
            || (!mcp_transport && !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS))
        {
            return Err(Error(
                StatusCode::SERVICE_UNAVAILABLE,
                self.maintenance_message.clone(),
            ));
        }
        Ok(())
    }
}

pub async fn load(app: &App) -> Result<Policy> {
    let value: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='security'")
            .fetch_optional(&app.db)
            .await?;
    decode(value.unwrap_or_else(|| json!({})))
}

pub async fn load_locked(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>) -> Result<Policy> {
    // Security policy readers share a transaction lock with policy updates.
    // A plain SELECT also remains compatible with storage retention's table lock.
    sqlx::query("SELECT pg_advisory_xact_lock_shared(1935897187,71)")
        .execute(&mut **tx)
        .await?;
    let value: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='security'")
            .fetch_optional(&mut **tx)
            .await?;
    decode(value.unwrap_or_else(|| json!({})))
}

fn decode(value: Value) -> Result<Policy> {
    let mut policy: Policy = serde_json::from_value(value).map_err(|_| bad("安全策略格式无效"))?;
    let mut extensions = Vec::new();
    for extension in std::mem::take(&mut policy.upload_extensions) {
        let extension = match extension.as_str() {
            "jpg" | "jpeg" | "png" | "webp" => "avif".to_owned(),
            _ => extension,
        };
        if !extensions.contains(&extension) {
            extensions.push(extension);
        }
    }
    policy.upload_extensions = extensions;
    Ok(policy)
}

async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/admin/security/policy",
            get(get_policy).patch(update_policy),
        )
        .route("/admin/security/records/{kind}", get(records))
        .route("/admin/security/accounts/{id}", patch(account))
        .route(
            "/admin/security/sessions/{id}",
            axum::routing::delete(revoke_session),
        )
        .route("/admin/security/tokens/{id}", patch(change_token))
        .route("/admin/security/alerts/{id}", post(acknowledge))
        .route("/admin/security/cleanup", post(manual_cleanup))
}

async fn get_policy(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    Ok(Json(json!(load(&app).await?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolicyUpdate {
    previous: Policy,
    policy: Policy,
}

async fn audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    actor: Uuid,
    action: &str,
    details: Value,
) -> Result<()> {
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(actor)
        .bind(action)
        .bind(details)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn update_policy(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<PolicyUpdate>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    body.policy.validate()?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187,71)")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO system_settings(key,value) VALUES('security','{}') ON CONFLICT(key) DO NOTHING")
        .execute(&mut *tx).await?;
    let raw: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='security' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await?;
    let before = decode(raw)?;
    if before != body.previous {
        return Err(Error(
            StatusCode::CONFLICT,
            "安全策略已被其他管理员修改，请刷新后重试".into(),
        ));
    }
    if before != body.policy {
        sqlx::query("UPDATE system_settings SET value=$1,updated_by=$2,updated_at=now() WHERE key='security'")
            .bind(json!(body.policy)).bind(user.id).execute(&mut *tx).await?;
        let shortened = if body.policy.token_max_days < before.token_max_days {
            sqlx::query("UPDATE integration_tokens SET expires_at=created_at+make_interval(days=>$1) WHERE revoked_at IS NULL AND expires_at>created_at+make_interval(days=>$1)")
                .bind(body.policy.token_max_days)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        } else {
            0
        };
        audit(
            &mut tx,
            user.id,
            "admin_security_policy_updated",
            json!({"before":before,"after":body.policy,"tokens_shortened":shortened}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!(body.policy)))
}

#[derive(Deserialize)]
struct AccountUpdate {
    enabled: bool,
    confirm_username: String,
}

async fn account(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<AccountUpdate>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let (username, enabled): (String, bool) =
        sqlx::query_as("SELECT username,enabled FROM users WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(missing)?;
    if username != body.confirm_username {
        return Err(bad("请确认目标账号"));
    }
    if id == actor.id || username == "admin" {
        return Err(bad("不能修改自身或系统初始管理员的启用状态"));
    }
    let mut sessions = 0;
    let mut tokens = 0;
    if enabled != body.enabled {
        sqlx::query("UPDATE users SET enabled=$2 WHERE id=$1")
            .bind(id)
            .bind(body.enabled)
            .execute(&mut *tx)
            .await?;
        if !body.enabled {
            sessions = sqlx::query("DELETE FROM sessions WHERE user_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?
                .rows_affected();
            tokens = sqlx::query("UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL")
                .bind(id).execute(&mut *tx).await?.rows_affected();
        }
        audit(&mut tx, actor.id, "admin_account_status_updated", json!({"user_id":id,"username":username,"before":{"enabled":enabled},"after":{"enabled":body.enabled},"sessions_revoked":sessions,"tokens_revoked":tokens})).await?;
    }
    tx.commit().await?;
    Ok(Json(
        json!({"enabled":body.enabled,"sessions_revoked":sessions,"tokens_revoked":tokens}),
    ))
}

#[derive(Deserialize, Default)]
struct Filters {
    count_only: Option<bool>,
    search: Option<String>,
    filter: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<String>,
    direction: Option<String>,
    date_from: Option<chrono::NaiveDate>,
    date_to: Option<chrono::NaiveDate>,
}

async fn unread_alert_count(app: &App) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT count(*) FROM security_alerts WHERE acknowledged_at IS NULL")
            .fetch_one(&app.db)
            .await?,
    )
}

async fn records(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Query(q): Query<Filters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    if q.count_only.unwrap_or(false) {
        if kind != "alerts" {
            return Err(bad("仅安全告警支持未读数量查询"));
        }
        return Ok(Json(json!({"unread":unread_alert_count(&app).await?})));
    }
    let search: String = q.search.unwrap_or_default().chars().take(200).collect();
    let filter: String = q.filter.unwrap_or_default().chars().take(80).collect();
    let page = q.page.unwrap_or(1).clamp(1, 100000);
    let page_size = q.page_size.unwrap_or(50).clamp(1, 500);
    if q.date_from
        .zip(q.date_to)
        .is_some_and(|(from, to)| from > to)
    {
        return Err(bad("开始日期不能晚于结束日期"));
    }
    let (from, item, predicate, order) = match kind.as_str() {
        "sessions" => (
            "sessions s JOIN users u ON u.id=s.user_id",
            "jsonb_build_object('id',s.id,'user_id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'ip',s.ip,'user_agent',s.user_agent,'login_method',s.login_method,'created_at',s.created_at,'expires_at',s.expires_at)",
            "s.expires_at>now() AND u.enabled AND strpos(lower(u.username||' '||u.display_name||' '||s.ip||' '||s.user_agent),lower($1))>0 AND ($2='' OR s.login_method=$2)",
            "s.created_at DESC,s.id",
        ),
        "tokens" => (
            "integration_tokens t JOIN users u ON u.id=t.user_id",
            "jsonb_build_object('id',t.id,'user_id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'name',t.name,'created_at',t.created_at,'expires_at',t.expires_at,'revoked_at',t.revoked_at,'read_only',t.read_only,'active',t.revoked_at IS NULL AND t.expires_at>now() AND u.enabled AND u.platform_role IN ('admin','teacher') AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND t.created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now())",
            "strpos(lower(u.username||' '||u.display_name||' '||t.name),lower($1))>0 AND ($2='' OR ($2='revoked' AND t.revoked_at IS NOT NULL) OR ($2='expired' AND t.revoked_at IS NULL AND NOT (t.revoked_at IS NULL AND t.expires_at>now() AND u.enabled AND u.platform_role IN ('admin','teacher') AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND t.created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now())) OR ($2='valid' AND t.revoked_at IS NULL AND t.expires_at>now() AND u.enabled AND u.platform_role IN ('admin','teacher') AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND t.created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now()))",
            "t.created_at DESC,t.id",
        ),
        "logins" => (
            "security_login_events e LEFT JOIN users u ON u.id=e.user_id",
            "to_jsonb(e)||jsonb_build_object('display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id)",
            "($1='' OR strpos(lower(e.username||' '||e.ip||' '||e.user_agent),lower($1))>0) AND ($2='' OR e.outcome=$2)",
            "e.created_at DESC,e.id",
        ),
        "alerts" => (
            "security_alerts a",
            "to_jsonb(a)-'dedup_key'",
            "strpos(lower(a.kind||' '||a.message),lower($1))>0 AND ($2='' OR ($2='unread' AND a.acknowledged_at IS NULL) OR ($2='read' AND a.acknowledged_at IS NOT NULL))",
            "a.last_seen DESC,a.id",
        ),
        _ => return Err(missing()),
    };
    let (date_field, id_field) = match kind.as_str() {
        "sessions" => ("s.created_at", "s.id"),
        "tokens" => ("t.created_at", "t.id"),
        "logins" => ("e.created_at", "e.id"),
        _ => ("a.last_seen", "a.id"),
    };
    let sort = match (kind.as_str(), q.sort.as_deref().unwrap_or("")) {
        ("sessions", "name") | ("tokens", "name") => Some("u.display_name"),
        ("sessions", "ip") => Some("s.ip"),
        ("sessions", "expires") => Some("s.expires_at"),
        ("tokens", "token") => Some("t.name"),
        ("tokens", "expires") => Some("t.expires_at"),
        ("tokens", "read_only") => Some("t.read_only"),
        ("logins", "name") => Some("e.username"),
        ("logins", "outcome") => Some("e.outcome"),
        ("logins", "ip") => Some("e.ip"),
        ("alerts", "name") => Some("a.kind"),
        ("alerts", "occurrences") => Some("a.occurrences"),
        (_, "created") => Some(date_field),
        _ => None,
    };
    let direction = if q.direction.as_deref() == Some("desc") {
        "DESC"
    } else {
        "ASC"
    };
    let order = sort
        .map(|column| format!("{column} {direction} NULLS LAST,{id_field}"))
        .unwrap_or_else(|| order.to_owned());
    let predicate = format!(
        "({predicate}) AND ($3::date IS NULL OR {date_field}>=($3::date::timestamp AT TIME ZONE 'UTC')) AND ($4::date IS NULL OR {date_field}<(($4::date+1)::timestamp AT TIME ZONE 'UTC'))"
    );
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {from} WHERE {predicate}"))
        .bind(&search)
        .bind(&filter)
        .bind(q.date_from)
        .bind(q.date_to)
        .fetch_one(&app.db)
        .await?;
    let mut items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT {item} FROM {from} WHERE {predicate} ORDER BY {order} LIMIT $6 OFFSET $5"
    ))
    .bind(&search)
    .bind(&filter)
    .bind(q.date_from)
    .bind(q.date_to)
    .bind((page - 1) * page_size)
    .bind(page_size)
    .fetch_all(&app.db)
    .await?;
    if kind == "sessions" {
        let current: Option<Uuid> = sqlx::query_scalar("SELECT id FROM sessions WHERE token=$1")
            .bind(auth::session_token(&headers))
            .fetch_optional(&app.db)
            .await?;
        for item in &mut items {
            item["current"] = json!(current.is_some_and(|id| item["id"] == json!(id)));
        }
    }
    let unread: i64 = if kind == "alerts" {
        unread_alert_count(&app).await?
    } else {
        0
    };
    let token_max_days = if kind == "tokens" {
        Some(load(&app).await?.token_max_days)
    } else {
        None
    };
    Ok(Json(
        json!({"items":items,"total":total,"page":page,"unread":unread,"token_max_days":token_max_days}),
    ))
}

async fn revoke_session(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let target: Option<Uuid> =
        sqlx::query_scalar("DELETE FROM sessions WHERE id=$1 AND token<>$2 RETURNING user_id")
            .bind(id)
            .bind(auth::session_token(&headers))
            .fetch_optional(&mut *tx)
            .await?;
    let target = target.ok_or_else(|| bad("会话不存在或为当前登录会话"))?;
    audit(
        &mut tx,
        actor.id,
        "admin_session_revoked",
        json!({"session_id":id,"user_id":target,"before":{"active":true},"after":{"active":false}}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenUpdate {
    read_only: Option<bool>,
    revoke: Option<bool>,
    shorten_days: Option<i32>,
}

async fn change_token(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<TokenUpdate>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let policy = load(&app).await?;
    if body
        .shorten_days
        .is_some_and(|days| !(1..=policy.token_max_days).contains(&days))
        || body.read_only == Some(false)
        || body.revoke == Some(false)
        || (body.read_only.is_none() && body.revoke.is_none() && body.shorten_days.is_none())
    {
        return Err(bad("仅可限制、缩短有效期或撤销接入令牌"));
    }
    let mut tx = app.db.begin().await?;
    let before: Value = sqlx::query_scalar(
        "SELECT to_jsonb(t)-'token_hash' FROM integration_tokens t WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let after: Value = sqlx::query_scalar("UPDATE integration_tokens t SET read_only=read_only OR COALESCE($2,false),revoked_at=CASE WHEN $3 THEN COALESCE(revoked_at,now()) ELSE revoked_at END,expires_at=CASE WHEN $4::integer IS NULL THEN expires_at ELSE LEAST(expires_at,now()+make_interval(days=>$4)) END WHERE id=$1 RETURNING to_jsonb(t)-'token_hash'")
        .bind(id).bind(body.read_only).bind(body.revoke.unwrap_or(false)).bind(body.shorten_days)
        .fetch_one(&mut *tx).await?;
    audit(
        &mut tx,
        actor.id,
        "admin_token_updated",
        json!({"token_id":id,"before":before,"after":after}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(after))
}

async fn acknowledge(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let n = sqlx::query("UPDATE security_alerts SET acknowledged_at=now(),acknowledged_by=$2 WHERE id=$1 AND acknowledged_at IS NULL")
        .bind(id).bind(actor.id).execute(&mut *tx).await?.rows_affected();
    if n > 0 {
        audit(
            &mut tx,
            actor.id,
            "admin_alert_acknowledged",
            json!({"alert_id":id,"before":{"acknowledged":false},"after":{"acknowledged":true}}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

fn limited(value: &str, n: usize) -> String {
    value.chars().filter(|c| !c.is_control()).take(n).collect()
}

fn peer(request: &Request, policy: &Policy) -> String {
    let address = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    if let Some(address) = address {
        if policy
            .trusted_proxies
            .iter()
            .any(|p| p.parse::<IpAddr>().ok() == Some(address))
        {
            if let Some(ip) = request
                .headers()
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.rsplit(',').next())
                .and_then(|v| v.trim().parse::<IpAddr>().ok())
            {
                return ip.to_string();
            }
        }
        return address.to_string();
    }
    "unknown".into()
}

pub fn session_ip(headers: &HeaderMap) -> String {
    headers
        .get(IP_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

pub fn session_agent(headers: &HeaderMap) -> String {
    limited(
        headers
            .get("user-agent")
            .and_then(|v| v.to_str().ok())
            .unwrap_or(""),
        500,
    )
}

pub fn session_method(headers: &HeaderMap) -> String {
    headers
        .get(METHOD_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

async fn rate(app: &App, bucket: &str, limit: i64, seconds: i64) -> Result<bool> {
    let attempts: i64 = sqlx::query_scalar(
        "INSERT INTO security_login_limits(bucket) VALUES($1) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN security_login_limits.started_at<=now()-make_interval(secs=>$2::double precision) THEN 1 ELSE LEAST(security_login_limits.attempts+1,100001) END,started_at=CASE WHEN security_login_limits.started_at<=now()-make_interval(secs=>$2::double precision) THEN now() ELSE security_login_limits.started_at END RETURNING attempts",
    ).bind(bucket).bind(seconds as f64).fetch_one(&app.db).await?;
    Ok(attempts <= limit)
}

async fn alert(app: &App, kind: &str, key: &str, message: &str) -> Result<()> {
    sqlx::query("INSERT INTO security_alerts(kind,dedup_key,message) VALUES($1,$2||':'||date_trunc('hour',now())::text,$3) ON CONFLICT(kind,dedup_key) DO UPDATE SET occurrences=security_alerts.occurrences+1,last_seen=now(),acknowledged_at=NULL,acknowledged_by=NULL")
        .bind(kind).bind(key).bind(message).execute(&app.db).await?;
    Ok(())
}

async fn log_login(
    app: &App,
    user: Option<Uuid>,
    username: &str,
    method: &str,
    outcome: &str,
    ip: &str,
    agent: &str,
    status: StatusCode,
) -> Result<()> {
    sqlx::query("INSERT INTO security_login_events(user_id,username,method,outcome,ip,user_agent,status) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(user).bind(username).bind(method).bind(outcome).bind(ip).bind(agent).bind(i32::from(status.as_u16()))
        .execute(&app.db).await?;
    Ok(())
}

fn route_path(request: &Request) -> &str {
    request
        .uri()
        .path()
        .strip_prefix("/api/v1")
        .unwrap_or(request.uri().path())
}

pub async fn observe(
    State(app): State<Arc<App>>,
    mut request: Request,
    next: Next,
) -> Result<Response> {
    request.headers_mut().remove(IP_HEADER);
    request.headers_mut().remove(METHOD_HEADER);
    let path = route_path(&request).to_owned();
    let mfa_method = match path.as_str() {
        "/me/mfa/passkey/finish" | "/me/mfa/verify/passkey/finish" => Some("mfa_passkey"),
        "/me/mfa/totp/finish" | "/me/mfa/verify/totp" => Some("mfa_totp"),
        "/me/mfa/verify/recovery" => Some("mfa_recovery"),
        _ => None,
    };
    if let Some(method) = mfa_method.filter(|_| request.method() == Method::POST) {
        let identity: Option<(Uuid, String)> = sqlx::query_as(
            "SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires_at>now() AND u.enabled",
        )
        .bind(auth::session_token(request.headers()))
        .fetch_optional(&app.db)
        .await?;
        if let Some((user, username)) = identity {
            let policy = load(&app).await?;
            let ip = peer(&request, &policy);
            let agent = session_agent(request.headers());
            let response = next.run(request).await;
            let status = response.status();
            let outcome = if status.is_success() {
                "success"
            } else if status == StatusCode::TOO_MANY_REQUESTS {
                "blocked"
            } else if status.is_server_error() {
                "error"
            } else {
                "failure"
            };
            if let Err(error) = log_login(
                &app,
                Some(user),
                &username,
                method,
                outcome,
                &ip,
                &agent,
                status,
            )
            .await
            {
                tracing::warn!(?error, "could not persist multifactor authentication event");
            }
            if outcome == "blocked" && policy.alerts_enabled && policy.alert_login_blocked {
                if let Err(error) = alert(
                    &app,
                    "login_blocked",
                    &format!("mfa:{user}"),
                    "多因素认证尝试超过限制",
                )
                .await
                {
                    tracing::warn!(?error, "could not persist multifactor authentication alert");
                }
            }
            return Ok(response);
        }
        return Ok(next.run(request).await);
    }
    let login = match (request.method().as_str(), path.as_str()) {
        ("POST", "/auth/admin") => Some("admin"),
        ("POST", "/auth/passkey/start") => Some("passkey_start"),
        ("POST", "/auth/passkey/finish") => Some("passkey"),
        ("POST", "/auth/ldap") => Some("ldap"),
        ("POST", "/auth/local") => Some("local"),
        ("POST", p) if p.starts_with("/auth/ldap/") => Some("ldap"),
        ("GET", p) if p.starts_with("/auth/oidc/") && p.ends_with("/callback") => Some("oidc"),
        ("GET", p) if p.starts_with("/auth/oidc/") => Some("oidc_start"),
        ("GET", p) if p.starts_with("/auth/oauth2/") && p.ends_with("/callback") => Some("oauth2"),
        ("GET", p) if p.starts_with("/auth/oauth2/") => Some("oauth2_start"),
        ("GET", "/auth/cas") => Some("cas_start"),
        ("GET", p) if p == "/auth/cas/callback" || p.starts_with("/auth/cas/callback/") => {
            Some("cas")
        }
        _ => None,
    };
    let Some(method) = login else {
        let group = path
            .trim_start_matches('/')
            .split('/')
            .next()
            .unwrap_or("")
            .to_owned();
        let response = next.run(request).await;
        if response.status().is_server_error()
            && response.status() != StatusCode::SERVICE_UNAVAILABLE
        {
            if let Ok(policy) = load(&app).await {
                if policy.alerts_enabled && policy.alert_server_errors {
                    let group = if [
                        "admin",
                        "assets",
                        "uploads",
                        "storage",
                        "classes",
                        "collections",
                        "assessments",
                        "attempts",
                        "mcp",
                        "integrations",
                        "jobs",
                        "assistant",
                        "me",
                    ]
                    .contains(&group.as_str())
                    {
                        group.as_str()
                    } else {
                        "other"
                    };
                    let key = format!("{}:{}", group, response.status().as_u16());
                    if let Err(e) =
                        alert(&app, "server_error", &key, &format!("接口服务异常：{key}")).await
                    {
                        tracing::warn!(?e, "could not persist security alert");
                    }
                }
            }
        }
        return Ok(response);
    };
    let policy = load(&app).await?;
    let ip = peer(&request, &policy);
    let agent = session_agent(request.headers());
    let mut username = if method == "admin" {
        "admin".to_owned()
    } else {
        String::new()
    };
    let ip_allowed = rate(
        &app,
        &if matches!(method, "passkey" | "passkey_start") {
            format!("passkey-ip:{ip}")
        } else {
            format!("ip:{ip}")
        },
        policy.login_ip_limit,
        policy.login_window_seconds,
    )
    .await?;
    if ip_allowed && matches!(method, "ldap" | "local" | "admin") {
        let (parts, body) = request.into_parts();
        let bytes = to_bytes(body, 64 * 1024)
            .await
            .map_err(|_| bad("登录请求过大"))?;
        if matches!(method, "ldap" | "local") {
            if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                username = limited(value["username"].as_str().unwrap_or("").trim(), 200);
            }
        }
        request = Request::from_parts(parts, Body::from(bytes));
    }
    let account_allowed = if ip_allowed && !username.is_empty() {
        rate(
            &app,
            &format!("account:{}", username.to_lowercase()),
            policy.login_account_limit,
            policy.login_window_seconds,
        )
        .await?
    } else {
        true
    };
    if !ip_allowed || !account_allowed {
        log_login(
            &app,
            None,
            &username,
            method,
            "blocked",
            &ip,
            &agent,
            StatusCode::TOO_MANY_REQUESTS,
        )
        .await?;
        if policy.alerts_enabled && policy.alert_login_blocked {
            alert(
                &app,
                "login_blocked",
                &ip,
                &format!("登录尝试超过限制，来源地址：{ip}"),
            )
            .await?;
        }
        let mut response = Error(
            StatusCode::TOO_MANY_REQUESTS,
            "登录尝试过于频繁，请稍后重试".into(),
        )
        .into_response();
        if let Ok(value) = HeaderValue::from_str(&policy.login_window_seconds.to_string()) {
            response.headers_mut().insert("retry-after", value);
        }
        response
            .headers_mut()
            .insert("cache-control", HeaderValue::from_static("no-store"));
        return Ok(response);
    }
    if let Ok(value) = HeaderValue::from_str(&ip) {
        request.headers_mut().insert(IP_HEADER, value);
    }
    request
        .headers_mut()
        .insert(METHOD_HEADER, HeaderValue::from_static(method));
    let response = next.run(request).await;
    let status = response.status();
    if method == "passkey_start" && status.is_success() {
        return Ok(response);
    }
    if matches!(method, "cas_start" | "oidc_start" | "oauth2_start") && status.is_redirection() {
        return Ok(response);
    }
    let token = response
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(|v| {
            v.strip_prefix("smartcourse_session=")
                .and_then(|v| v.split(';').next())
        });
    let identity: Option<(Uuid, String)> = if let Some(token) = token {
        sqlx::query_as("SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1")
            .bind(token).fetch_optional(&app.db).await?
    } else {
        None
    };
    let outcome = if identity.is_some() {
        "success"
    } else if status.is_server_error() {
        "error"
    } else {
        "failure"
    };
    let (user, name) = identity.map_or((None, username), |(id, name)| (Some(id), name));
    log_login(&app, user, &name, method, outcome, &ip, &agent, status).await?;
    if status.is_server_error() && policy.alerts_enabled && policy.alert_server_errors {
        alert(&app, "server_error", method, "身份认证服务异常").await?;
    }
    Ok(response)
}

async fn cleanup(app: &App, actor: Option<Uuid>) -> Result<Value> {
    let mut tx = app.db.begin().await?;
    let policy = load_locked(&mut tx).await?;
    let due: bool = sqlx::query_scalar("SELECT last_cleanup<=now()-make_interval(hours=>$1) FROM security_cleanup_state WHERE singleton FOR UPDATE")
        .bind(policy.cleanup_interval_hours).fetch_one(&mut *tx).await?;
    if actor.is_none() && !due {
        return Ok(json!({"skipped":true}));
    }
    let mut result = serde_json::Map::new();
    for (key, sql, days) in [
        (
            "audit",
            "DELETE FROM audit_log WHERE created_at<now()-make_interval(days=>$1)",
            policy.audit_retention_days,
        ),
        (
            "logins",
            "DELETE FROM security_login_events WHERE created_at<now()-make_interval(days=>$1)",
            policy.login_retention_days,
        ),
        (
            "alerts",
            "DELETE FROM security_alerts WHERE last_seen<now()-make_interval(days=>$1)",
            policy.alert_retention_days,
        ),
        (
            "job_logs",
            "UPDATE jobs SET log=NULL WHERE log IS NOT NULL AND status NOT IN ('queued','running') AND updated_at<now()-make_interval(days=>$1)",
            policy.job_log_retention_days,
        ),
    ] {
        let n = sqlx::query(sql)
            .bind(days)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        result.insert(key.into(), json!(n));
    }
    let sessions = sqlx::query("DELETE FROM sessions WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?
        .rows_affected();
    result.insert("expired_sessions".into(), json!(sessions));
    sqlx::query("UPDATE security_cleanup_state SET last_cleanup=now() WHERE singleton")
        .execute(&mut *tx)
        .await?;
    let result = Value::Object(result);
    if let Some(actor) = actor {
        audit(&mut tx, actor, "admin_security_cleanup", result.clone()).await?;
    }
    tx.commit().await?;
    Ok(result)
}

async fn manual_cleanup(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    Ok(Json(cleanup(&app, Some(actor.id)).await?))
}

async fn scheduled(app: &App) -> Result<()> {
    sqlx::query("DELETE FROM security_login_limits WHERE started_at<now()-interval '2 hours'")
        .execute(&app.db)
        .await?;
    cleanup(app, None).await?;
    Ok(())
}

async fn maintain_security(app: &App) {
    loop {
        let result = scheduled(app).await;
        crate::scheduler::observe(app, "security_maintenance", result.is_ok()).await;
        if let Err(e) = result {
            tracing::error!(?e, "security maintenance failed");
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

async fn publish_failed_job_alerts(app: &App, ids: &[Uuid]) -> Result<()> {
    let mut tx = app.db.begin().await?;
    let policy = load_locked(&mut tx).await?;
    if policy.alerts_enabled && policy.alert_failed_jobs {
        sqlx::query(
            "INSERT INTO security_alerts(kind,dedup_key,message,created_at,last_seen)
             SELECT 'job_failed',id::text||':'||updated_at::text,
                    '后台任务失败：'||kind||' ('||id::text||')',updated_at,updated_at
               FROM jobs WHERE id=ANY($1) AND status='failed'
                 AND updated_at>now()-interval '1 day'
             ON CONFLICT(kind,dedup_key) DO NOTHING",
        )
        .bind(ids)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn reconcile_job_alerts(app: &App) -> Result<()> {
    let mut expiry_cursor: Option<chrono::DateTime<chrono::Utc>> = None;
    let mut id_cursor: Option<Uuid> = None;
    loop {
        let mut tx = app.db.begin().await?;
        let policy = load_locked(&mut tx).await?;
        if !policy.alerts_enabled || !policy.alert_failed_jobs {
            return Ok(());
        }
        let key: Option<(chrono::DateTime<chrono::Utc>, Uuid)> = sqlx::query_as(
            "WITH batch AS MATERIALIZED (
                 SELECT id,kind,updated_at FROM jobs
                  WHERE status='failed' AND updated_at>now()-interval '1 day'
                    AND ($1::timestamptz IS NULL OR (updated_at,id)>($1,$2))
                  ORDER BY updated_at,id LIMIT 128
             ), inserted AS (
                 INSERT INTO security_alerts(kind,dedup_key,message,created_at,last_seen)
                 SELECT 'job_failed',id::text||':'||updated_at::text,
                        '后台任务失败：'||kind||' ('||id::text||')',updated_at,updated_at FROM batch
                 ON CONFLICT(kind,dedup_key) DO NOTHING
             )
             SELECT updated_at,id FROM batch ORDER BY updated_at DESC,id DESC LIMIT 1",
        )
        .bind(expiry_cursor)
        .bind(id_cursor)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        let Some((time, id)) = key else {
            return Ok(());
        };
        expiry_cursor = Some(time);
        id_cursor = Some(id);
    }
}

// Subscribe before catch-up. A committed change is visible in the initial
// view or still queued; a lag or listener reconnection requests catch-up.
async fn collect_failed_job_alerts(app: &App) {
    use crate::job_events::SecurityJobAlertSignal;
    use std::time::Duration;
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};

    let mut receiver = app.job_events.subscribe_security_job_alerts();
    let mut reconcile = true;
    let mut ids = Vec::with_capacity(128);
    let mut delay = Duration::from_millis(250);
    loop {
        let outcome = if reconcile {
            reconcile_job_alerts(app).await
        } else {
            publish_failed_job_alerts(app, &ids).await
        };
        if let Err(error) = outcome {
            tracing::warn!(?error, "failed-job alert delivery deferred");
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(5));
            continue;
        }
        delay = Duration::from_millis(250);
        reconcile = false;
        ids.clear();
        match receiver.recv().await {
            Ok(SecurityJobAlertSignal::Failed(id)) => ids.push(id),
            Ok(SecurityJobAlertSignal::Reconcile) | Err(RecvError::Lagged(_)) => reconcile = true,
            Err(RecvError::Closed) => return,
        }
        while !reconcile && ids.len() < 128 {
            match receiver.try_recv() {
                Ok(SecurityJobAlertSignal::Failed(id)) => ids.push(id),
                Ok(SecurityJobAlertSignal::Reconcile) | Err(TryRecvError::Lagged(_)) => {
                    reconcile = true;
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Closed) => return,
            }
        }
    }
}

pub async fn schedule(app: Arc<App>) {
    tokio::join!(maintain_security(&app), collect_failed_job_alerts(&app));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_defaults_and_validation() {
        let mut p = Policy::default();
        assert!(p.validate().is_ok());
        assert!(p.upload("student", "a.AVIF", 100).is_ok());
        assert!(p.asset_upload("student", "a.AVIF", 100).is_ok());
        assert!(p.asset_upload("student", "a.pdf", 100).is_err());
        assert!(p.asset_upload("teacher", "a.pdf", 100).is_ok());
        assert!(p.upload("teacher", "a.exe", 100).is_err());
        assert!(p.upload("teacher", "a.pdf", 0).is_err());
        p.upload_max_mib = 1;
        assert!(p.upload("teacher", "a.pdf", 1024 * 1024 + 1).is_err());
        p.upload_roles = vec!["admin".into()];
        assert!(p.upload("teacher", "a.pdf", 100).is_err());
        p.login_ip_limit = 0;
        assert!(p.validate().is_err());
    }

    #[test]
    fn browser_session_policy_uses_a_long_default_without_overriding_saved_limits() {
        assert_eq!(decode(json!({})).unwrap().session_hours, 720);
        let short = decode(json!({"session_hours": 8})).unwrap();
        assert_eq!(short.session_hours, 8);
        assert!(short.validate().is_ok());

        for (hours, valid) in [(0, false), (1, true), (2160, true), (2161, false)] {
            let policy = Policy {
                session_hours: hours,
                ..Policy::default()
            };
            assert_eq!(policy.validate().is_ok(), valid);
        }
    }

    #[test]
    fn saved_image_permissions_follow_the_current_upload_format() {
        let policy =
            decode(json!({"upload_extensions":["pdf","jpg","jpeg","png","webp"]})).unwrap();
        assert_eq!(policy.upload_extensions, vec!["pdf", "avif"]);
        assert!(policy.validate().is_ok());
        assert!(policy.asset_upload("student", "photo.avif", 100).is_ok());
        assert!(policy.upload("teacher", "photo.png", 100).is_err());

        let restricted = decode(json!({"upload_extensions":["pdf"]})).unwrap();
        assert_eq!(restricted.upload_extensions, vec!["pdf"]);
        assert!(
            restricted
                .asset_upload("student", "photo.avif", 100)
                .is_err()
        );
        assert!(
            decode(json!({"upload_extensions":[]}))
                .unwrap()
                .upload_extensions
                .is_empty()
        );
    }

    #[test]
    fn maintenance_preserves_administration() {
        let mut p = Policy::default();
        p.maintenance_mode = "read_only".into();
        assert!(p.maintenance("student", "/classes", &Method::GET).is_ok());
        assert!(p.maintenance("teacher", "/classes", &Method::POST).is_err());
        assert!(p.maintenance("teacher", "/mcp", &Method::POST).is_ok());
        assert!(
            p.maintenance("admin", "/admin/security/policy", &Method::PATCH)
                .is_ok()
        );
        p.maintenance_mode = "blocked".into();
        assert!(p.maintenance("student", "/classes", &Method::GET).is_err());
        assert!(p.maintenance("teacher", "/mcp", &Method::POST).is_err());
        assert!(p.maintenance("student", "/me", &Method::GET).is_ok());
    }
}

#[cfg(test)]
mod attachment_limit_tests {
    use super::*;

    #[test]
    fn inherited_limits_use_the_smallest_applicable_value() {
        assert_eq!(effective_attachment_bytes(100, None, None), 100 * MIB);
        assert_eq!(effective_attachment_bytes(100, Some(20), None), 20 * MIB);
        assert_eq!(effective_attachment_bytes(100, Some(20), Some(5)), 5 * MIB);
        assert_eq!(
            effective_attachment_bytes(10, Some(20), Some(100)),
            10 * MIB
        );
        assert!(check_attachment_size(5 * MIB, 5 * MIB).is_ok());
        assert!(check_attachment_size(5 * MIB + 1, 5 * MIB).is_err());
        assert!(check_attachment_size(0, MIB).is_err());
        assert_eq!(attachment_limit(&Value::Null).unwrap(), None);
        assert_eq!(attachment_limit(&json!(10)).unwrap(), Some(10));
        for invalid in [json!(0), json!(8193), json!(1.5), json!("10")] {
            assert!(attachment_limit(&invalid).is_err());
        }
    }

    #[test]
    fn student_files_require_an_authorized_discussion_scope() {
        let policy = Policy::default();
        assert!(check_scoped_upload(&policy, "student", "file.pdf", 1, None, MIB).is_err());
        let class = Some(Uuid::new_v4());
        assert!(check_scoped_upload(&policy, "student", "file.pdf", MIB, class, MIB).is_ok());
        assert!(check_scoped_upload(&policy, "student", "file.pdf", MIB + 1, class, MIB).is_err());
        assert!(check_scoped_upload(&policy, "teacher", "image.png", 1, class, MIB).is_err());
    }
}
