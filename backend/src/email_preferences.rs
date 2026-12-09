use crate::{
    App, auth,
    domain::{Result, bad},
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::get};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};
use uuid::Uuid;

const KINDS: &[&str] = &[
    "announcement",
    "membership",
    "assessment",
    "grade",
    "discussion",
    "learning",
];

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/admin/email-preferences",
            get(admin_read).patch(admin_save),
        )
        .route("/me/email-preferences", get(user_read).patch(user_save))
}

fn validate(patch: &BTreeMap<String, bool>) -> Result<()> {
    if patch.is_empty() || patch.keys().any(|key| !KINDS.contains(&key.as_str())) {
        return Err(bad("请选择有效的邮件通知类型"));
    }
    Ok(())
}

fn enabled(value: &Value, key: &str) -> bool {
    value[key].as_bool().unwrap_or(true)
}

async fn read(app: &App, user: Uuid) -> Result<Value> {
    let (system, personal): (Value, Value) = sqlx::query_as("SELECT COALESCE((SELECT value FROM system_settings WHERE key='email_preferences'),'{}'::jsonb),COALESCE((SELECT preferences FROM user_email_preferences WHERE user_id=$1),'{}'::jsonb)")
        .bind(user).fetch_one(&app.db).await?;
    let mut system_flags = BTreeMap::new();
    let mut user_flags = BTreeMap::new();
    let mut effective = BTreeMap::new();
    let smtp = crate::mail::configured(app).await?;
    for &kind in KINDS {
        system_flags.insert(kind, enabled(&system, kind));
        user_flags.insert(kind, enabled(&personal, kind));
        effective.insert(
            kind,
            smtp && enabled(&system, kind) && enabled(&personal, kind),
        );
    }
    Ok(
        json!({"system":system_flags,"personal":user_flags,"effective":effective,"smtp_enabled":smtp}),
    )
}

async fn admin_read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    Ok(Json(read(&app, user.id).await?))
}

async fn user_read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    Ok(Json(read(&app, user.id).await?))
}

async fn admin_save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(patch): Json<BTreeMap<String, bool>>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    validate(&patch)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO system_settings(key,value,updated_by) VALUES('email_preferences',$1,$2) ON CONFLICT(key) DO UPDATE SET value=system_settings.value||EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()")
        .bind(json!(patch)).bind(user.id).execute(&mut *tx).await?;
    sqlx::query("UPDATE user_notifications SET email_status='disabled' WHERE email_status IN ('pending','sending') AND NOT email_preference_allows(user_id,kind)")
        .execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'email_preferences_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!(patch)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(read(&app, user.id).await?))
}

async fn user_save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(patch): Json<BTreeMap<String, bool>>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    validate(&patch)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO user_email_preferences(user_id,preferences) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET preferences=user_email_preferences.preferences||EXCLUDED.preferences,updated_at=now()")
        .bind(user.id).bind(json!(patch)).execute(&mut *tx).await?;
    sqlx::query("UPDATE user_notifications SET email_status='disabled' WHERE user_id=$1 AND email_status IN ('pending','sending') AND NOT email_preference_allows(user_id,kind)")
        .bind(user.id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(read(&app, user.id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_notification_categories() {
        assert!(validate(&BTreeMap::from([("grade".into(), false)])).is_ok());
        assert!(validate(&BTreeMap::from([("unknown".into(), true)])).is_err());
        assert!(validate(&BTreeMap::new()).is_err());
        assert!(enabled(&json!({}), "grade"));
        assert!(!enabled(&json!({"grade":false}), "grade"));
    }
}
