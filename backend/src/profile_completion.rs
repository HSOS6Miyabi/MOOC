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
    token: Option<String>,
}

fn signing_key() -> Result<&'static [u8; 32]> {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    static KEY: std::sync::OnceLock<Option<[u8; 32]>> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let raw = std::env::var("PROFILE_EMAIL_SIGNING_KEY").ok()?;
        URL_SAFE_NO_PAD.decode(raw.trim()).ok()?.try_into().ok()
    })
    .as_ref()
    .ok_or_else(|| bad("邮箱验证尚未配置，请联系系统管理员"))
}

fn verification_url(raw: &str) -> Result<url::Url> {
    let url = url::Url::parse(raw).map_err(|_| bad("站点地址未正确配置，请联系系统管理员"))?;
    let loopback = match url.host() {
        Some(url::Host::Domain("localhost")) => true,
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        _ => false,
    };
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
    {
        return Err(bad("邮箱验证需要配置 HTTPS 站点地址"));
    }
    Ok(url)
}

fn configured_verification_url(
    primary: &str,
    configured: Option<&str>,
    allowed_origins: &crate::origins::AllowedOrigins,
) -> Result<url::Url> {
    let raw = configured
        .filter(|value| !value.is_empty())
        .unwrap_or(primary);
    let url = verification_url(raw)?;
    if !allowed_origins.contains(&url.origin().ascii_serialization()) {
        return Err(bad("邮箱验证站点地址不在允许来源列表中"));
    }
    Ok(url)
}

fn app_verification_url(app: &App) -> Result<url::Url> {
    let configured = match std::env::var("PROFILE_EMAIL_PUBLIC_ORIGIN") {
        Ok(value) => Some(value),
        Err(std::env::VarError::NotPresent) => None,
        Err(std::env::VarError::NotUnicode(_)) => {
            return Err(bad("邮箱验证站点地址未正确配置"));
        }
    };
    configured_verification_url(&app.public_url, configured.as_deref(), &app.allowed_origins)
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
            if !status.verification_required || body.token.is_some() {
                return Err(bad("当前配置或操作不允许发送邮箱验证链接"));
            }
            let key = signing_key()?;
            if !crate::mail::configured(&app).await? {
                return Err(bad("邮件服务尚未配置，请联系系统管理员"));
            }
            let mut link = app_verification_url(&app)?;
            let audience = link.origin().ascii_serialization();
            let revision: i32 = sqlx::query_scalar(
                "UPDATE users SET email_verification_last_sent_at=now() WHERE id=$1 AND enabled
                 AND (email_verification_last_sent_at IS NULL OR
                      email_verification_last_sent_at<=now()-interval '60 seconds')
                 RETURNING email_verification_revision",
            )
            .bind(user.id)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(|| {
                Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "请在 60 秒后重新发送验证链接".into(),
                )
            })?;
            let token = crate::profile_email_link::issue(
                key,
                &audience,
                user.id,
                revision,
                email,
                chrono::Utc::now().timestamp(),
            )
            .ok_or_else(|| bad("无法生成邮箱验证链接"))?;
            let fragment = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("profile-email-token", &token)
                .append_pair("profile-email-address", email)
                .finish();
            link.set_fragment(Some(&fragment));
            crate::mail::send_verification_link(&app, email, link.as_str()).await?;
        }
        "save" => {
            let mut tx = app.db.begin().await?;
            let (previous, revision): (String, i32) = sqlx::query_as(
                "SELECT email,email_verification_revision FROM users WHERE id=$1 AND enabled FOR UPDATE",
            )
            .bind(user.id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(forbidden)?;
            if status.verification_required {
                let audience = verification_url(&app.public_url)?
                    .origin()
                    .ascii_serialization();
                if app.allowed_origins.browser_origin(&headers) != Some(audience.as_str()) {
                    return Err(forbidden());
                }
                let token = body.token.as_deref().unwrap_or_default();
                if !crate::profile_email_link::verify(
                    signing_key()?,
                    &audience,
                    user.id,
                    revision,
                    email,
                    chrono::Utc::now().timestamp(),
                    token,
                ) {
                    return Err(bad("验证链接无效或已失效，请重新发送"));
                }
            } else if body.token.is_some() {
                return Err(bad("当前配置不要求邮箱验证"));
            }
            sqlx::query("UPDATE users SET email=$2,profile_overrides=ARRAY(SELECT DISTINCT unnest(profile_overrides||ARRAY['email'])) WHERE id=$1")
                .bind(user.id)
                .bind(email)
                .execute(&mut *tx)
                .await?;
            if status.verification_required {
                sqlx::query(
                    "UPDATE users SET email_verified_at=now(),
                             email_verification_revision=email_verification_revision+1 WHERE id=$1",
                )
                .bind(user.id)
                .execute(&mut *tx)
                .await?;
            }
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
    fn email_verification_requires_https_except_loopback() {
        for raw in [
            "https://school.example.test",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://[::1]:5173",
        ] {
            assert!(verification_url(raw).is_ok(), "{raw}");
        }
        for raw in [
            "http://school.example.test",
            "http://localhost.evil.test",
            "ftp://localhost",
            "https://user@school.example.test",
            "https://school.example.test/?redirect=elsewhere",
            "https://school.example.test/lab/terminal/",
        ] {
            assert!(verification_url(raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn independent_public_email_origin_must_be_explicitly_allowlisted() {
        let primary = "http://internal.example.test";
        let external = "https://school.example.test";
        let origins = crate::origins::AllowedOrigins::parse(primary, external).unwrap();
        assert!(configured_verification_url(primary, None, &origins).is_err());
        let url = configured_verification_url(primary, Some(external), &origins).unwrap();
        assert_eq!(url.origin().ascii_serialization(), external);
        assert!(
            configured_verification_url(primary, Some("https://other.example.test"), &origins)
                .is_err()
        );
    }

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
}
