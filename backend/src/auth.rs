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
    pub email: String,
    pub student_no: String,
    pub department: String,
    pub platform_role: String,
}

pub async fn bootstrap(app: &App) -> anyhow::Result<()> {
    if std::env::var("ADMIN_TOKEN").is_ok_and(|s| s.len() >= 32) {
        sqlx::query("INSERT INTO users(id,username,display_name,platform_role) VALUES($1,'admin','系统管理员','admin') ON CONFLICT(username) DO NOTHING")
            .bind(Uuid::new_v4()).execute(&app.db).await?;
    }
    Ok(())
}

pub(crate) fn session_token(headers: &HeaderMap) -> &str {
    headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';')
                .find_map(|v| v.trim().strip_prefix("smartcourse_session="))
        })
        .unwrap_or("")
}

pub async fn current(app: &App, headers: &HeaderMap) -> Result<User> {
    if headers.contains_key("authorization") {
        return crate::integration::bearer_user(app, headers).await;
    }
    let token = session_token(headers);
    let user=sqlx::query_as::<_,User>("SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=$1 AND s.expires_at>now()")
        .bind(token).fetch_optional(&app.db).await?.ok_or(Error(StatusCode::UNAUTHORIZED,"请先登录".into()))?;
    Ok(user)
}

pub async fn restricted_exam(app: &App, user: Uuid) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar("SELECT s.assessment_id FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id WHERE p.user_id=$1 AND s.enabled AND now()>=s.starts_at AND now()<s.ends_at ORDER BY s.starts_at LIMIT 1")
        .bind(user).fetch_optional(&app.db).await?)
}

pub async fn session_exam(app: &App, headers: &HeaderMap) -> Result<Option<Uuid>> {
    let row: Option<(Option<Uuid>,)> = sqlx::query_as(
        "SELECT (SELECT e.assessment_id FROM secure_exams e JOIN secure_exam_participants p ON p.policy_id=e.id WHERE p.user_id=s.user_id AND e.enabled AND now()>=e.starts_at AND now()<e.ends_at ORDER BY e.starts_at LIMIT 1) FROM sessions s WHERE s.token=$1 AND s.expires_at>now()",
    )
    .bind(session_token(headers))
    .fetch_optional(&app.db)
    .await?;
    row.map(|(exam,)| exam)
        .ok_or(Error(StatusCode::UNAUTHORIZED, "请先登录".into()))
}

pub async fn class_access(app: &App, user: &User, class: Uuid, manage: bool) -> Result<()> {
    if restricted_exam(app, user.id).await?.is_some() {
        return Err(Error(
            StatusCode::LOCKED,
            "安全考试期间仅可访问指定考试".into(),
        ));
    }
    if user.platform_role == "admin" {
        return Ok(());
    }
    let role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM members WHERE class_id=$1 AND user_id=$2 AND status='active'",
    )
    .bind(class)
    .bind(user.id)
    .fetch_optional(&app.db)
    .await?;
    if role.as_deref() == Some("teacher") || (!manage && role.is_some()) {
        Ok(())
    } else {
        Err(forbidden())
    }
}
