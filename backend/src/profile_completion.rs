use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden},
    runtime_settings::RuntimeSettings,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, Method, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/me/profile/email", post(complete))
}

#[derive(Serialize)]
pub struct Completion {
    pub eligible: bool,
    pub mode: String,
    pub verification_required: bool,
    pub email_verified: bool,
    pub needs_email: bool,
}

fn mode(settings: &RuntimeSettings) -> String {
    match settings.text("SSO_PROFILE_COMPLETION").as_str() {
        "off" => "off",
        "required" => "required",
        _ => "remind",
    }
    .to_owned()
}

fn needs_email(email: &str, verified: bool, verification_required: bool) -> bool {
    !crate::mail::address(email) || (verification_required && !verified)
}

async fn status_with(app: &App, user: Uuid, settings: &RuntimeSettings) -> Result<Completion> {
    let (email, verified, eligible): (String, bool, bool) = sqlx::query_as("SELECT email,email_verified_at IS NOT NULL,username<>'admin' AND (external_id IS NOT NULL OR EXISTS(SELECT 1 FROM identity_aliases a WHERE a.user_id=users.id AND a.identity_source<>'local')) FROM users WHERE id=$1")
        .bind(user)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(forbidden)?;
    let verification_required = eligible && settings.flag("SSO_EMAIL_VERIFICATION_REQUIRED");
    Ok(Completion {
        eligible,
        mode: if eligible {
            mode(settings)
        } else {
            "off".to_owned()
        },
        verification_required,
        email_verified: verified,
        needs_email: eligible && needs_email(&email, verified, verification_required),
    })
}

pub async fn status(app: &App, user: Uuid) -> Result<Completion> {
    let settings = crate::runtime_settings::load(app).await?;
    status_with(app, user, &settings).await
}

pub async fn guard(
    app: &App,
    identity: &auth::IdentityWithExam,
    path: &str,
    method: &Method,
    bearer: bool,
) -> Result<()> {
    // An ongoing secure examination must remain accessible.
    if identity.exam.is_some()
        || (!bearer
            && ((path == "/me" && *method == Method::GET)
                || (path == "/access-events" && *method == Method::GET)
                || (path == "/me/profile/email" && *method == Method::POST)
                || path == "/me/mfa"
                || path.starts_with("/me/mfa/")))
    {
        return Ok(());
    }
    let settings = crate::runtime_settings::load(app).await?;
    if mode(&settings) == "required"
        && status_with(app, identity.user.id, &settings)
            .await?
            .needs_email
    {
        return Err(Error(
            StatusCode::LOCKED,
            "请先补全并按要求验证电子邮箱".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmailRequest {
    action: String,
    email: String,
    code: Option<String>,
}

fn code_hash(user: Uuid, email: &str, code: &str) -> String {
    crate::integration::hash(&format!("{user}:{email}:{code}"))
}

async fn complete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<EmailRequest>,
) -> Result<Json<Value>> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(&app, &headers).await?;
    let status = status(&app, user.id).await?;
    if !status.eligible {
        return Err(forbidden());
    }
    let email = body.email.trim();
    if !crate::mail::address(email) {
        return Err(bad("请输入有效的电子邮箱"));
    }
    match body.action.as_str() {
        "send" => {
            if !status.verification_required {
                return Err(bad("当前配置不要求邮箱验证"));
            }
            if !crate::mail::configured(&app).await? {
                return Err(bad("邮件服务尚未配置，请联系系统管理员"));
            }
            let code = format!("{:08}", Uuid::new_v4().as_u128() % 100_000_000);
            let mut tx = app.db.begin().await?;
            sqlx::query("SELECT id FROM users WHERE id=$1 AND enabled FOR UPDATE")
                .bind(user.id)
                .fetch_one(&mut *tx)
                .await?;
            let changed = sqlx::query("INSERT INTO profile_email_challenges(user_id,email,code_hash,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(user_id) DO UPDATE SET email=EXCLUDED.email,code_hash=EXCLUDED.code_hash,sent_at=now(),expires_at=EXCLUDED.expires_at,attempts=0 WHERE profile_email_challenges.sent_at<=now()-interval '60 seconds'")
                .bind(user.id)
                .bind(email)
                .bind(code_hash(user.id, email, &code))
                .execute(&mut *tx)
                .await?;
            if changed.rows_affected() != 1 {
                return Err(Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "请在 60 秒后重新发送验证码".into(),
                ));
            }
            tx.commit().await?;
            crate::mail::send_verification_code(&app, email, &code).await?;
        }
        "save" => {
            let mut tx = app.db.begin().await?;
            let previous: String =
                sqlx::query_scalar("SELECT email FROM users WHERE id=$1 AND enabled FOR UPDATE")
                    .bind(user.id)
                    .fetch_one(&mut *tx)
                    .await?;
            if status.verification_required {
                let code = body
                    .code
                    .as_deref()
                    .filter(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_digit()))
                    .ok_or_else(|| bad("请输入 8 位邮箱验证码"))?;
                let stored: Option<String> = sqlx::query_scalar("UPDATE profile_email_challenges SET attempts=attempts+1 WHERE user_id=$1 AND email=$2 AND expires_at>now() AND attempts<5 RETURNING code_hash")
                    .bind(user.id)
                    .bind(email)
                    .fetch_optional(&mut *tx)
                    .await?;
                if stored.as_deref() != Some(code_hash(user.id, email, code).as_str()) {
                    tx.commit().await?;
                    return Err(bad("验证码错误、已失效或尝试次数已达上限，请重新发送"));
                }
            }
            sqlx::query("UPDATE users SET email=$2,profile_overrides=ARRAY(SELECT DISTINCT unnest(profile_overrides||ARRAY['email'])) WHERE id=$1")
                .bind(user.id)
                .bind(email)
                .execute(&mut *tx)
                .await?;
            if status.verification_required {
                sqlx::query("UPDATE users SET email_verified_at=now() WHERE id=$1")
                    .bind(user.id)
                    .execute(&mut *tx)
                    .await?;
            }
            sqlx::query("UPDATE profile_email_challenges SET code_hash='',attempts=5,expires_at=now() WHERE user_id=$1")
                .bind(user.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'profile_email_completed',$3)")
                .bind(Uuid::new_v4())
                .bind(user.id)
                .bind(json!({"user_id":user.id,"previous_email":previous,"email":email,"verified":status.verification_required}))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        _ => return Err(bad("邮箱操作无效")),
    }
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_and_unverified_email() {
        assert!(needs_email("", false, false));
        assert!(needs_email("  ", false, true));
        assert!(needs_email("invalid", false, false));
        assert!(needs_email("a@.", true, true));
        assert!(!needs_email("user@example.test", false, false));
        assert!(needs_email("user@example.test", false, true));
        assert!(!needs_email("user@example.test", true, true));
    }

    #[test]
    fn codes_are_bound_to_account_and_address() {
        let user = Uuid::new_v4();
        let code = "01234567";
        let hash = code_hash(user, "a@example.test", code);
        assert_ne!(hash, code_hash(user, "b@example.test", code));
        assert_ne!(hash, code_hash(Uuid::new_v4(), "a@example.test", code));
        assert_ne!(hash, code_hash(user, "a@example.test", "01234568"));
    }
}
