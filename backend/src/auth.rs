use crate::{
    App,
    domain::{Error, Result, forbidden},
};
use axum::http::{HeaderMap, StatusCode};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, FromRow)]
pub struct User {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    #[serde(default)]
    #[sqlx(default)]
    pub avatar_asset_id: Option<Uuid>,
    pub email: String,
    pub student_no: String,
    pub department: String,
    pub platform_role: String,
}

#[derive(FromRow)]
pub struct IdentityWithExam {
    #[sqlx(flatten)]
    pub user: User,
    pub exam: Option<Uuid>,
    pub has_mfa: bool,
    #[sqlx(default)]
    pub delegated: bool,
    pub mfa_verified_at: Option<chrono::DateTime<chrono::Utc>>,
}

pub async fn bootstrap(app: &App) -> anyhow::Result<()> {
    if std::env::var("ADMIN_TOKEN").is_ok_and(|s| s.len() >= 32) {
        sqlx::query("INSERT INTO users(id,username,display_name,platform_role) VALUES($1,'admin','系统管理员','admin') ON CONFLICT(username) DO NOTHING")
            .bind(Uuid::new_v4()).execute(&app.db).await?;
    }
    Ok(())
}

pub(crate) fn cookie_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all("cookie")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|value| value.trim().split_once('='))
        .find_map(|(key, value)| (key == name).then_some(value))
}

pub(crate) fn session_token(headers: &HeaderMap) -> &str {
    cookie_value(headers, "smartcourse_session").unwrap_or("")
}

pub async fn current(app: &App, headers: &HeaderMap) -> Result<User> {
    if headers.contains_key("authorization") {
        return crate::integration::bearer_user(app, headers).await;
    }
    let token = session_token(headers);
    let user=sqlx::query_as::<_,User>("SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=$1 AND s.expires_at>now() AND u.enabled")
        .bind(token).fetch_optional(&app.db).await?.ok_or(Error(StatusCode::UNAUTHORIZED,"请先登录".into()))?;
    Ok(user)
}

pub async fn current_with_exam(app: &App, headers: &HeaderMap) -> Result<IdentityWithExam> {
    if headers.contains_key("authorization") {
        return crate::integration::bearer_user_with_exam(app, headers).await;
    }
    sqlx::query_as::<_, IdentityWithExam>(
        "SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id,active_restricted_exam(u.id) AS exam, EXISTS(SELECT 1 FROM mfa_factors f WHERE f.user_id=u.id) AS has_mfa,cardinality(authorization_codes(u.id))>0 AS delegated,s.mfa_verified_at FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=$1 AND s.expires_at>now() AND u.enabled",
    )
    .bind(session_token(headers))
    .fetch_optional(&app.db)
    .await?
    .ok_or(Error(StatusCode::UNAUTHORIZED, "请先登录".into()))
}

const RESTRICTED_EXAM_SQL: &str = "SELECT active_restricted_exam($1)";

pub async fn restricted_exam(app: &App, user: Uuid) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(RESTRICTED_EXAM_SQL)
        .bind(user)
        .fetch_one(&app.db)
        .await?)
}

pub async fn restricted_exam_on(
    connection: &mut sqlx::PgConnection,
    user: Uuid,
) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(RESTRICTED_EXAM_SQL)
        .bind(user)
        .fetch_one(connection)
        .await?)
}

pub async fn session_exam(app: &App, headers: &HeaderMap) -> Result<Option<Uuid>> {
    let row: Option<(Option<Uuid>,)> = sqlx::query_as(
        "SELECT active_restricted_exam(s.user_id) FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires_at>now() AND u.enabled",
    )
    .bind(session_token(headers))
    .fetch_optional(&app.db)
    .await?;
    row.map(|(exam,)| exam)
        .ok_or(Error(StatusCode::UNAUTHORIZED, "请先登录".into()))
}

pub async fn class_access(app: &App, user: &User, class: Uuid, manage: bool) -> Result<()> {
    let (exam, role, exists): (Option<Uuid>, Option<String>, bool) = sqlx::query_as(
        "SELECT active_restricted_exam($1), (SELECT role FROM members WHERE class_id=$2 AND user_id=$1 AND status='active'), EXISTS(SELECT 1 FROM classes WHERE id=$2 AND deleted_at IS NULL)",
    )
    .bind(user.id)
    .bind(class)
    .fetch_one(&app.db)
    .await?;
    if exam.is_some() {
        return Err(Error(
            StatusCode::LOCKED,
            "安全考试期间仅可访问指定考试".into(),
        ));
    }
    if !exists {
        return Err(forbidden());
    }
    if user.platform_role == "admin" {
        return Ok(());
    }
    if role.as_deref() == Some("teacher")
        || (!manage && role.is_some())
        || crate::rbac::request_class(app, user.id, class, manage).await?
    {
        Ok(())
    } else {
        Err(forbidden())
    }
}

#[cfg(test)]
mod tests {
    use super::{cookie_value, session_token};
    use axum::http::{HeaderMap, HeaderValue};

    #[test]
    fn session_token_accepts_multiple_cookie_headers() {
        let mut headers = HeaderMap::new();
        headers.append("cookie", HeaderValue::from_static("theme=light"));
        headers.append(
            "cookie",
            HeaderValue::from_static("locale=zh; smartcourse_session=token"),
        );
        assert_eq!(session_token(&headers), "token");
    }

    #[test]
    fn cookie_value_matches_exact_names_across_headers() {
        let mut headers = HeaderMap::new();
        headers.append(
            "cookie",
            HeaderValue::from_static("smartcourse_oauth2_other=wrong; theme=light"),
        );
        headers.append(
            "cookie",
            HeaderValue::from_static("smartcourse_oauth2=state; smartcourse_cas=cas-state"),
        );
        assert_eq!(cookie_value(&headers, "smartcourse_oauth2"), Some("state"));
        assert_eq!(cookie_value(&headers, "smartcourse_cas"), Some("cas-state"));
        assert_eq!(cookie_value(&headers, "smartcourse_oidc"), None);
    }

    #[test]
    fn session_token_handles_missing_and_single_cookie_headers() {
        let mut headers = HeaderMap::new();
        assert_eq!(session_token(&headers), "");
        headers.insert(
            "cookie",
            HeaderValue::from_static("theme=light; smartcourse_session=token; locale=zh"),
        );
        assert_eq!(session_token(&headers), "token");
    }
}
