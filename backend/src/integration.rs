use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

pub fn eligible(user: &auth::User) -> bool {
    matches!(user.platform_role.as_str(), "admin" | "teacher")
}

pub fn require_staff(user: &auth::User) -> Result<()> {
    if eligible(user) {
        Ok(())
    } else {
        Err(forbidden())
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/integrations/tokens", get(list).post(create))
        .route("/integrations/tokens/{id}", axum::routing::delete(revoke))
}

pub fn hash(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

fn unauthorized() -> Error {
    Error(StatusCode::UNAUTHORIZED, "无效或已失效的接入令牌".into())
}

fn bearer_token(headers: &HeaderMap) -> Result<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
        .map(|(_, token)| token)
        .filter(|token| token.starts_with("sc_") && token.len() == 67)
        .ok_or_else(unauthorized)
}

pub async fn bearer_user(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let token = bearer_token(headers)?;
    let user = sqlx::query_as::<_, auth::User>(
        "SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id FROM integration_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.enabled AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND t.created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now()",
    )
    .bind(hash(token))
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(unauthorized)?;
    require_staff(&user)?;
    Ok(user)
}

pub async fn bearer_user_with_exam(
    app: &App,
    headers: &HeaderMap,
) -> Result<auth::IdentityWithExam> {
    let token = bearer_token(headers)?;
    let identity = sqlx::query_as::<_, auth::IdentityWithExam>(
        "SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id,active_restricted_exam(u.id) AS exam, EXISTS(SELECT 1 FROM mfa_factors f WHERE f.user_id=u.id) AS has_mfa,cardinality(authorization_codes(u.id))>0 AS delegated,NULL::timestamptz AS mfa_verified_at FROM integration_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.enabled AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND t.created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now()",
    )
    .bind(hash(token))
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(unauthorized)?;
    require_staff(&identity.user)?;
    Ok(identity)
}

pub async fn token_read_only(app: &App, headers: &HeaderMap) -> Result<bool> {
    let token = bearer_token(headers)?;
    sqlx::query_scalar("SELECT read_only FROM integration_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now()")
        .bind(hash(token)).fetch_optional(&app.db).await?.ok_or_else(unauthorized)
}

async fn browser_staff(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(app, headers).await?;
    require_staff(&user)?;
    Ok(user)
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = browser_staff(&app, &headers).await?;
    let items: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'name',name,'created_at',created_at,'expires_at',expires_at,'revoked_at',revoked_at,'read_only',read_only,'active',revoked_at IS NULL AND expires_at>now() AND COALESCE((SELECT (value->>'tokens_enabled')::boolean FROM system_settings WHERE key='security'),true) AND created_at+make_interval(days=>COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))>now()) FROM integration_tokens WHERE user_id=$1 ORDER BY (revoked_at IS NULL AND expires_at>now()) DESC, created_at DESC LIMIT 100",
    )
    .bind(user.id)
    .fetch_all(&app.db)
    .await?;
    let policy = crate::security::load(&app).await?;
    Ok(Json(
        json!({"items":items,"policy":{"enabled":policy.tokens_enabled,"max_days":policy.token_max_days,"max_per_user":policy.token_max_per_user}}),
    ))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let user = browser_staff(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let policy = crate::security::load_locked(&mut tx).await?;
    if !policy.tokens_enabled {
        return Err(forbidden());
    }
    let name = body["name"].as_str().unwrap_or("").trim();
    let days = match body.get("days") {
        None => i64::from(policy.token_max_days.min(30)),
        Some(value) => value.as_i64().ok_or_else(|| bad("有效期必须为整数"))?,
    };
    if name.is_empty()
        || name.chars().count() > 100
        || !(1..=i64::from(policy.token_max_days)).contains(&days)
    {
        return Err(bad("请输入令牌名称，有效期不得超过系统策略限制"));
    }
    let role: String =
        sqlx::query_scalar("SELECT platform_role FROM users WHERE id=$1 AND enabled FOR UPDATE")
            .bind(user.id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(forbidden)?;
    if !matches!(role.as_str(), "teacher" | "admin") {
        return Err(forbidden());
    }
    let has_mfa: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM mfa_factors WHERE user_id=$1)")
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
    if has_mfa || (role == "admin" && crate::mfa::admin_required(&app)) {
        return Err(bad("已启用多因素认证的账号不能签发外部接入令牌"));
    }
    let valid_session: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE token=$1 AND user_id=$2 AND expires_at>now())",
    )
    .bind(auth::session_token(&headers))
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    if !valid_session {
        return Err(Error(StatusCode::UNAUTHORIZED, "请先登录".into()));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM integration_tokens WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now()",
    )
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= policy.token_max_per_user {
        return Err(bad("有效接入令牌数量已达到系统策略限制"));
    }
    let token = format!("sc_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let id = Uuid::new_v4();
    let expires_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "INSERT INTO integration_tokens(id,user_id,name,token_hash,expires_at) VALUES($1,$2,$3,$4,now()+make_interval(days => $5::integer)) RETURNING expires_at",
    )
    .bind(id)
    .bind(user.id)
    .bind(name)
    .bind(hash(&token))
    .bind(days as i32)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'integration_token_created',$3)")
        .bind(Uuid::new_v4())
        .bind(user.id)
        .bind(json!({"token_id":id,"before":null,"after":{"name":name,"expires_at":expires_at,"read_only":false,"revoked":false}}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id":id,"token":token,"expires_at":expires_at})),
    ))
}

async fn revoke(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode> {
    let user = browser_staff(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let before: Value = sqlx::query_scalar("SELECT to_jsonb(t)-'token_hash' FROM integration_tokens t WHERE id=$1 AND user_id=$2 FOR UPDATE")
        .bind(id)
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    let after: Value = sqlx::query_scalar(
        "UPDATE integration_tokens t SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING to_jsonb(t)-'token_hash'",
    )
    .bind(id)
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'integration_token_revoked',$3)")
        .bind(Uuid::new_v4())
        .bind(user.id)
        .bind(json!({"token_id":id,"before":before,"after":after}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn exposed(path: &str, role: &str) -> bool {
    matches!(role, "admin" | "teacher")
        && (!path.starts_with("/admin/") || role == "admin")
        && !path.starts_with("/auth/")
        && !path.contains("/attendance")
        && !crate::mfa::route_is_mfa(path)
        && !path.starts_with("/admin/security/")
        && !path.starts_with("/avatars/")
        && !path.ends_with("/profile/avatar")
        && path != "/me/profile/email"
        && !path.starts_with("/admin/roles")
        && !path.starts_with("/admin/role-assignments")
        && !path.contains("/editor-context/")
        && !path.contains("/staff-roles")
        && !path.starts_with("/admin/local-accounts")
        && !path.starts_with("/admin/identity-providers")
        && path != "/admin/identity-merge"
        && !path.starts_with("/me/local-credentials")
        && !matches!(path, "/access-events" | "/health" | "/openapi.json")
}

pub fn matches_path(template: &str, actual: &str) -> bool {
    let mut parts = actual.split('/');
    for part in template.split('/') {
        let Some(value) = parts.next() else {
            return false;
        };
        if part.starts_with('{') && part.ends_with('}') {
            if value.is_empty() {
                return false;
            }
        } else if value != part {
            return false;
        }
    }
    parts.next().is_none()
}

pub fn allowed_request(path: &str, method: &str, role: &str) -> bool {
    if !matches!(role, "admin" | "teacher") {
        return false;
    }
    if matches!(path, "/mcp" | "/openapi.json") {
        return true;
    }
    let method = if method.eq_ignore_ascii_case("HEAD") {
        "get".to_owned()
    } else {
        method.to_ascii_lowercase()
    };
    crate::openapi::spec_ref()["paths"]
        .as_object()
        .is_some_and(|paths| {
            paths.iter().any(|(template, operations)| {
                exposed(template, role)
                    && matches_path(template, path)
                    && operations.get(&method).is_some()
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_permissions() {
        assert!(allowed_request("/classes", "GET", "teacher"));
        assert!(allowed_request("/classes", "HEAD", "teacher"));
        assert!(allowed_request("/assets/abc", "HEAD", "teacher"));
        assert!(!allowed_request("/admin/users", "HEAD", "teacher"));
        assert!(!allowed_request("/classes", "HEAD", "student"));
        assert!(allowed_request("/admin/users", "GET", "admin"));
        assert!(!allowed_request("/admin/users", "GET", "teacher"));
        assert!(!allowed_request("/classes", "GET", "student"));
        assert!(!allowed_request("/auth/admin", "POST", "admin"));
        assert!(!allowed_request("/me/profile/email", "POST", "admin"));
        assert!(!allowed_request("/me/profile/email", "POST", "teacher"));
        assert!(!allowed_request("/integrations/tokens", "POST", "admin"));
        assert!(!allowed_request("/admin/roles", "POST", "admin"));
        assert!(!allowed_request("/admin/role-assignments", "POST", "admin"));
        assert!(matches_path(
            "/classes/{id}/members",
            "/classes/abc/members"
        ));
        assert!(!matches_path(
            "/classes/{id}/members",
            "/classes/abc/members/extra"
        ));
    }
}
