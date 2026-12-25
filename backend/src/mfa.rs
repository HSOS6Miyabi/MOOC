use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header::USER_AGENT},
    routing::{delete, get, post},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::Utc;
use ring::{
    aead, digest, hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use std::{sync::Arc, time::Duration};
use url::Url;
use uuid::Uuid;
use webauthn_rs::prelude::{
    Passkey, PasskeyAuthentication, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Webauthn, WebauthnBuilder,
};

const FRESH_SECONDS: i64 = 600;
const MAX_FACTORS: i64 = 10;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/me/mfa", get(status))
        .route("/me/mfa/totp/start", post(totp_start))
        .route("/me/mfa/totp/finish", post(totp_finish))
        .route("/me/mfa/passkey/start", post(passkey_start))
        .route("/me/mfa/passkey/finish", post(passkey_finish))
        .route("/me/mfa/verify/totp", post(verify_totp))
        .route("/me/mfa/verify/passkey/start", post(authenticate_start))
        .route("/me/mfa/verify/passkey/finish", post(authenticate_finish))
        .route("/me/mfa/verify/recovery", post(verify_recovery))
        .route("/me/mfa/recovery", post(recovery_codes))
        .route(
            "/me/mfa/factors/{id}",
            delete(remove_factor).patch(rename_passkey),
        )
}

fn loopback(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    })
}

pub fn admin_required(app: &App) -> bool {
    let setting = std::env::var("ADMIN_MFA_REQUIRED").unwrap_or_default();
    admin_mfa_policy(&app.public_url, setting.trim())
}

fn admin_mfa_policy(public_url: &str, setting: &str) -> bool {
    if setting.eq_ignore_ascii_case("false") {
        return false;
    }
    setting.eq_ignore_ascii_case("true") || !Url::parse(public_url).is_ok_and(|url| loopback(&url))
}

pub(crate) fn origin(app: &App, headers: &HeaderMap) -> Result<Url> {
    let selected = match app.allowed_origins.request_origin(headers) {
        Some(origin) => origin,
        None if !headers.contains_key("origin") => app.public_url.as_str(),
        None => return Err(forbidden()),
    };
    let url = Url::parse(selected).map_err(|_| bad("请检查站点来源配置"))?;
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback(&url)))
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(bad("多因素认证需要 HTTPS 站点地址或本地开发地址"));
    }
    Ok(url)
}

pub(crate) fn webauthn(app: &App, headers: &HeaderMap) -> Result<Webauthn> {
    let url = origin(app, headers)?;
    let rp_id = url.host_str().ok_or_else(|| bad("站点域名无效"))?;
    WebauthnBuilder::new(rp_id, &url)
        .and_then(|builder| {
            builder
                .rp_name("智慧课程平台")
                .timeout(Duration::from_secs(300))
                .build()
        })
        .map_err(|_| bad("当前站点地址不支持通行密钥"))
}

fn needed() -> Error {
    Error(
        StatusCode::PRECONDITION_REQUIRED,
        "请完成多因素认证后继续操作".into(),
    )
}

pub fn required(app: &App, identity: &auth::IdentityWithExam) -> bool {
    identity.has_mfa
        || ((identity.user.platform_role == "admin" || identity.delegated) && admin_required(app))
}

fn fresh_at(time: Option<chrono::DateTime<Utc>>) -> bool {
    time.is_some_and(|at| (0..FRESH_SECONDS).contains(&(Utc::now() - at).num_seconds()))
}

pub fn session_status(app: &App, identity: &auth::IdentityWithExam) -> Value {
    json!({
        "required": required(app, identity),
        "verified": identity.mfa_verified_at.is_some(),
        "fresh": fresh_at(identity.mfa_verified_at),
    })
}

pub fn route_is_mfa(path: &str) -> bool {
    path == "/me/mfa" || path.starts_with("/me/mfa/")
}

fn sensitive_management(path: &str) -> bool {
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    matches!(
        parts.as_slice(),
        ["admin", ..]
            | ["classes"]
            | ["classes", "bulk"]
            | ["course-templates", ..]
            | ["me", "local-credentials", "password"]
            | [
                "classes",
                _,
                "settings"
                    | "features"
                    | "transfer"
                    | "copy"
                    | "delete"
                    | "members"
                    | "invites"
                    | "collections"
                    | "assessments"
                    | "dify"
                    | "academic"
                    | "grade-calculation",
                ..
            ]
            | ["collections", _]
            | ["collections", _, "collaborators" | "transfer", ..]
            | ["assessments", _]
            | ["assessments", _, "secure" | "evaluation" | "regrade"]
            | ["attempts", _, "grade" | "regrade" | "reset-session"]
            | ["attempts", _, "quality", _, "apply"]
            | ["recycle-bin", ..]
            | ["assets", _, "restore"]
    )
}

pub async fn guard(
    app: &App,
    identity: &auth::IdentityWithExam,
    path: &str,
    method: &Method,
    bearer: bool,
) -> Result<()> {
    let protected = required(app, identity);
    let write = !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS);
    let management = write && sensitive_management(path);
    let class_manager = if management
        && identity.exam.is_none()
        && !protected
        && admin_required(app)
        && identity.user.platform_role == "student"
    {
        sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM members WHERE user_id=$1 AND role='teacher' AND status='active') OR EXISTS(SELECT 1 FROM collaborators WHERE user_id=$1) OR EXISTS(SELECT 1 FROM collections WHERE owner_id=$1 AND NOT deleted)")
            .bind(identity.user.id)
            .fetch_one(&app.db)
            .await?
    } else {
        false
    };
    let staff_management = management
        && (identity.user.platform_role == "teacher" || class_manager)
        && (protected || admin_required(app));
    if bearer && (protected || staff_management || route_is_mfa(path)) {
        return Err(forbidden());
    }
    if protected && path == "/integrations/tokens" && method == Method::POST {
        return Err(bad("已启用多因素认证的账号不能签发外部接入令牌"));
    }
    if route_is_mfa(path) || (path == "/me" && method == Method::GET) {
        return Ok(());
    }
    if protected && identity.mfa_verified_at.is_none() {
        return Err(needed());
    }
    // Exam access restrictions are enforced separately. A verified session must
    // be able to save answers and submit an ongoing examination.
    if identity.exam.is_some() {
        return Ok(());
    }
    let admin_write =
        protected && write && (identity.user.platform_role == "admin" || identity.delegated);
    let protected_write =
        protected && write && (sensitive_management(path) || path.starts_with("/integrations/"));
    if (admin_write || staff_management || protected_write) && !fresh_at(identity.mfa_verified_at) {
        return Err(needed());
    }
    Ok(())
}

async fn browser(app: &App, headers: &HeaderMap, write: bool) -> Result<auth::User> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    if headers.contains_key("origin") && app.allowed_origins.browser_origin(headers).is_none() {
        return Err(forbidden());
    }
    if write {
        app.allowed_origins
            .browser_origin(headers)
            .ok_or_else(forbidden)?;
        origin(app, headers)?;
    }
    auth::current(app, headers).await
}

#[derive(FromRow)]
struct Context {
    primary_recent: bool,
    verified: bool,
    fresh: bool,
    factors: i64,
}
async fn context(
    connection: &mut PgConnection,
    user: Uuid,
    token: &str,
) -> Result<(String, Context)> {
    let role: String =
        sqlx::query_scalar("SELECT platform_role FROM users WHERE id=$1 AND enabled FOR UPDATE")
            .bind(user)
            .fetch_optional(&mut *connection)
            .await?
            .ok_or_else(forbidden)?;
    let ctx = sqlx::query_as(
        "SELECT COALESCE(primary_authenticated_at>now()-interval '10 minutes',false) AS primary_recent,
         mfa_verified_at IS NOT NULL AS verified,
         COALESCE(mfa_verified_at>now()-interval '10 minutes',false) AS fresh,
         (SELECT count(*) FROM mfa_factors WHERE user_id=$2) AS factors
         FROM sessions WHERE token=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE"
    ).bind(token).bind(user).fetch_optional(connection).await?
        .ok_or_else(|| Error(StatusCode::UNAUTHORIZED,"请重新登录".into()))?;
    Ok((role, ctx))
}

fn constant_eq(expected: &str, actual: &str) -> bool {
    let key = hmac::Key::new(hmac::HMAC_SHA256, expected.as_bytes());
    let other = hmac::Key::new(hmac::HMAC_SHA256, actual.as_bytes());
    hmac::verify(
        &key,
        b"smartcourse-mfa-comparison",
        hmac::sign(&other, b"smartcourse-mfa-comparison").as_ref(),
    )
    .is_ok()
}

fn enrollment_secret() -> Option<String> {
    let token = std::env::var("MFA_ADMIN_ENROLLMENT_TOKEN").ok()?;
    let admin = std::env::var("ADMIN_TOKEN").unwrap_or_default();
    (token.len() >= 32 && !constant_eq(&admin, &token)).then_some(token)
}

fn enrollment_allowed(role: &str, ctx: &Context, bootstrap: bool) -> Result<()> {
    if ctx.factors >= MAX_FACTORS {
        return Err(bad("每个账号最多登记 10 个认证方式"));
    }
    if ctx.factors == 0 {
        if !ctx.primary_recent {
            return Err(bad("请重新登录后登记认证方式"));
        }
        if role == "admin" && !bootstrap {
            return Err(Error(
                StatusCode::FORBIDDEN,
                "管理员 MFA 登记密钥不正确，请核对当前站点的登记密钥。".into(),
            ));
        }
    } else if !ctx.fresh {
        return Err(needed());
    }
    Ok(())
}

fn check_bootstrap(role: &str, ctx: &Context, body: &Value) -> Result<()> {
    let allowed = if role == "admin" && ctx.factors == 0 {
        let expected =
            enrollment_secret().ok_or_else(|| bad("请联系部署管理员配置独立的 MFA 登记密钥"))?;
        constant_eq(&expected, body["enrollment_token"].as_str().unwrap_or(""))
    } else {
        true
    };
    enrollment_allowed(role, ctx, allowed)
}

fn verification_allowed(ctx: &Context) -> Result<()> {
    if ctx.factors == 0 {
        return Err(bad("请先登记认证方式"));
    }
    if !ctx.verified && !ctx.primary_recent {
        return Err(bad("登录验证已过期，请重新登录"));
    }
    Ok(())
}

async fn rate(app: &App, user: Uuid) -> Result<()> {
    let count: Option<i32> = sqlx::query_scalar(
        "INSERT INTO mfa_attempt_limits(user_id,window_start,attempts) VALUES($1,now(),1)
         ON CONFLICT(user_id) DO UPDATE SET
           window_start=CASE WHEN mfa_attempt_limits.window_start<=now()-interval '5 minutes' THEN now() ELSE mfa_attempt_limits.window_start END,
           attempts=CASE WHEN mfa_attempt_limits.window_start<=now()-interval '5 minutes' THEN 1 ELSE mfa_attempt_limits.attempts+1 END
         WHERE mfa_attempt_limits.window_start<=now()-interval '5 minutes' OR mfa_attempt_limits.attempts<12
         RETURNING attempts"
    ).bind(user).fetch_optional(&app.db).await?;
    if count.is_none() {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "认证尝试次数过多，请稍后重试".into(),
        ));
    }
    Ok(())
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0u8; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| bad("无法生成安全随机数"))?;
    Ok(bytes)
}

fn encryption_key() -> Result<aead::LessSafeKey> {
    let value = std::env::var("MFA_TOTP_KEY").unwrap_or_default();
    let bytes = STANDARD
        .decode(&value)
        .or_else(|_| URL_SAFE_NO_PAD.decode(&value))
        .map_err(|_| bad("TOTP 加密密钥未配置"))?;
    aead::UnboundKey::new(&aead::AES_256_GCM, &bytes)
        .map(aead::LessSafeKey::new)
        .map_err(|_| bad("TOTP 加密密钥必须为 32 字节"))
}

fn seal(key: &aead::LessSafeKey, user: Uuid, secret: &[u8]) -> Result<Vec<u8>> {
    let nonce = random::<12>()?;
    let mut bytes = secret.to_vec();
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(user.as_bytes()),
        &mut bytes,
    )
    .map_err(|_| bad("无法保存动态验证码密钥"))?;
    Ok([nonce.to_vec(), bytes].concat())
}

fn unseal(key: &aead::LessSafeKey, user: Uuid, encrypted: &[u8]) -> Result<Vec<u8>> {
    let nonce: [u8; 12] = encrypted
        .get(..12)
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| bad("认证密钥不可用"))?;
    let mut bytes = encrypted[12..].to_vec();
    key.open_in_place(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(user.as_bytes()),
        &mut bytes,
    )
    .map(|plain| plain.to_vec())
    .map_err(|_| bad("认证密钥不可用"))
}

fn base32(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut result = String::new();
    let mut value = 0u32;
    let mut bits = 0;
    for byte in bytes {
        value = (value << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            result.push(ALPHABET[((value >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        result.push(ALPHABET[((value << (5 - bits)) & 31) as usize] as char);
    }
    result
}

fn totp(secret: &[u8], counter: i64) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let mac = hmac::sign(&key, &(counter as u64).to_be_bytes());
    let bytes = mac.as_ref();
    let offset = (bytes[19] & 15) as usize;
    let value = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) & 0x7fff_ffff;
    format!("{:06}", value % 1_000_000)
}

fn matching_counter(secret: &[u8], code: &str, step: i64, last: i64) -> Option<i64> {
    if code.len() != 6 || !code.bytes().all(|v| v.is_ascii_digit()) {
        return None;
    }
    (step - 1..=step + 1)
        .filter(|c| *c >= 0 && *c > last && constant_eq(&totp(secret, *c), code))
        .max()
}

fn as_json(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|_| bad("认证状态无效"))
}
fn from_json<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(|_| bad("认证响应无效"))
}
fn label(body: &Value, default: &str) -> Result<String> {
    let name = body["name"].as_str().unwrap_or(default).trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(bad("请输入 1 至 100 个字符的认证方式名称"));
    }
    Ok(name.to_owned())
}

// Derive a display name at enrollment without persisting the UA. Only
// fixed, familiar labels may leave this function, even for a spoofed UA.
pub(crate) fn passkey_device_name(user_agent: Option<&str>) -> String {
    let Some(raw) = user_agent.filter(|value| value.len() <= 1024) else {
        return "通行密钥".into();
    };
    let ua = raw.to_ascii_lowercase();
    let device = if ua.contains("ipad") {
        Some("iPad")
    } else if ua.contains("iphone") || ua.contains("ipod") {
        Some("iPhone")
    } else if ua.contains("android") {
        Some("Android")
    } else if ua.contains("windows") {
        Some("Windows")
    } else if ua.contains("macintosh") || ua.contains("mac os x") {
        Some("Mac")
    } else if ua.contains("cros") {
        Some("Chromebook")
    } else if ua.contains("linux") {
        Some("Linux")
    } else {
        None
    };
    let browser = if ["edg/", "edge/", "edga/", "edgios/"]
        .iter()
        .any(|v| ua.contains(v))
    {
        Some("Edge")
    } else if ua.contains("opr/") || ua.contains("opera/") {
        Some("Opera")
    } else if ua.contains("firefox/") || ua.contains("fxios/") {
        Some("Firefox")
    } else if ua.contains("chrome/") || ua.contains("crios/") || ua.contains("chromium/") {
        Some("Chrome")
    } else if ua.contains("safari/") && ua.contains("version/") {
        Some("Safari")
    } else {
        None
    };
    match (device, browser) {
        (Some(device), Some(browser)) => format!("{device} · {browser}"),
        (Some(value), None) | (None, Some(value)) => format!("{value} 通行密钥"),
        (None, None) => "通行密钥".into(),
    }
}

pub(crate) fn passkey_label(body: &Value, default: &str) -> Result<String> {
    let name = label(body, default)?;
    if name.chars().any(char::is_control) {
        return Err(bad("通行密钥名称不能包含控制字符"));
    }
    Ok(name)
}

async fn challenge(
    connection: &mut PgConnection,
    token: &str,
    kind: &str,
    value: Value,
) -> Result<Uuid> {
    sqlx::query("DELETE FROM mfa_challenges WHERE expires_at<=now()")
        .execute(&mut *connection)
        .await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO mfa_challenges(id,session_token,kind,state) VALUES($1,$2,$3,$4)
        ON CONFLICT(session_token,kind) DO UPDATE SET id=$1,state=$4,expires_at=now()+interval '5 minutes'")
        .bind(id).bind(token).bind(kind).bind(value).execute(connection).await?;
    Ok(id)
}
async fn take_challenge(app: &App, token: &str, kind: &str, body: &Value) -> Result<Value> {
    let id = crate::domain::id(body, "challenge_id")?;
    sqlx::query_scalar("DELETE FROM mfa_challenges WHERE id=$1 AND session_token=$2 AND kind=$3 AND expires_at>now() RETURNING state")
        .bind(id).bind(token).bind(kind).fetch_optional(&app.db).await?
        .ok_or_else(|| bad("认证请求已过期或已使用，请重新发起"))
}

pub(crate) async fn audit(connection: &mut PgConnection, user: Uuid, action: &str) -> Result<()> {
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,'{}'::jsonb)")
        .bind(Uuid::new_v4())
        .bind(user)
        .bind(action)
        .execute(connection)
        .await?;
    Ok(())
}

async fn promote(
    connection: &mut PgConnection,
    user: Uuid,
    token: &str,
    rotate: bool,
    revoke_others: bool,
    app: &App,
    request_headers: &HeaderMap,
) -> Result<HeaderMap> {
    if revoke_others {
        sqlx::query("DELETE FROM sessions WHERE user_id=$1 AND token<>$2")
            .bind(user)
            .bind(token)
            .execute(&mut *connection)
            .await?;
        sqlx::query("UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL")
            .bind(user).execute(&mut *connection).await?;
    }
    let mut headers = HeaderMap::new();
    if rotate {
        sqlx::query("DELETE FROM mfa_challenges WHERE session_token=$1")
            .bind(token)
            .execute(&mut *connection)
            .await?;
        sqlx::query("DELETE FROM login_passkey_challenges WHERE session_token=$1")
            .bind(token)
            .execute(&mut *connection)
            .await?;
        let new_token = URL_SAFE_NO_PAD.encode(random::<32>()?);
        let (remaining, remember): (i64, bool) = sqlx::query_as(
            "UPDATE sessions SET token=$2,mfa_verified_at=now() WHERE token=$1 AND user_id=$3 RETURNING GREATEST(0,floor(extract(epoch FROM expires_at-clock_timestamp())))::bigint,remember_login",
        )
        .bind(token)
        .bind(&new_token)
        .bind(user)
        .fetch_one(&mut *connection)
        .await?;
        let secure = if app.allowed_origins.secure_request(request_headers) {
            "; Secure"
        } else {
            ""
        };
        headers.insert(
            "set-cookie",
            HeaderValue::from_str(&crate::identity::browser_session_cookie(
                &new_token, remaining, secure, remember,
            ))
            .map_err(|_| bad("会话创建失败"))?,
        );
    } else {
        sqlx::query("UPDATE sessions SET mfa_verified_at=now() WHERE token=$1 AND user_id=$2")
            .bind(token)
            .bind(user)
            .execute(&mut *connection)
            .await?;
    }
    sqlx::query("DELETE FROM mfa_attempt_limits WHERE user_id=$1")
        .bind(user)
        .execute(connection)
        .await?;
    Ok(headers)
}

async fn status(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = browser(&app, &headers, false).await?;
    let mut tx = app.db.begin().await?;
    let (role, ctx) = context(&mut tx, user.id, auth::session_token(&headers)).await?;
    let factors: Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'kind',kind,'name',name,'created_at',created_at,'last_used_at',last_used_at) FROM mfa_factors WHERE user_id=$1 ORDER BY created_at,id")
        .bind(user.id).fetch_all(&mut *tx).await?;
    let recovery: i64 =
        sqlx::query_scalar("SELECT count(*) FROM mfa_recovery_codes WHERE user_id=$1")
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"required":ctx.factors>0||(role=="admin"&&admin_required(&app)),
        "verified":ctx.verified,"fresh":ctx.fresh,"primary_recent":ctx.primary_recent,
        "factors":factors,"recovery_remaining":recovery,"admin_enrollment_token_required":role=="admin"&&ctx.factors==0,
        "enrollment_configured":role!="admin"||ctx.factors>0||enrollment_secret().is_some(),
        "totp_available":origin(&app, &headers).is_ok()&&encryption_key().is_ok(),"passkey_available":webauthn(&app, &headers).is_ok()}),
    ))
}

async fn totp_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (role, ctx) = context(&mut tx, user.id, token).await?;
    check_bootstrap(&role, &ctx, &body)?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM mfa_factors WHERE user_id=$1 AND kind='totp')",
    )
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    if exists {
        return Err(bad("已登记动态验证码认证方式"));
    }
    let secret = random::<20>()?;
    let encrypted = seal(&encryption_key()?, user.id, &secret)?;
    let id=challenge(&mut tx,token,"totp",json!({"secret":URL_SAFE_NO_PAD.encode(encrypted),"name":label(&body,"动态验证码")?,"admin_bootstrap":role=="admin"&&ctx.factors==0})).await?;
    tx.commit().await?;
    Ok(Json(json!({"challenge_id":id,"secret":base32(&secret)})))
}

async fn totp_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let value = take_challenge(&app, token, "totp", &body).await?;
    let encrypted = URL_SAFE_NO_PAD
        .decode(value["secret"].as_str().unwrap_or(""))
        .map_err(|_| bad("认证状态无效"))?;
    let secret = unseal(&encryption_key()?, user.id, &encrypted)?;
    let counter = matching_counter(
        &secret,
        body["code"].as_str().unwrap_or(""),
        Utc::now().timestamp() / 30,
        -1,
    )
    .ok_or_else(|| bad("动态验证码不正确，请重新登记"))?;
    let mut tx = app.db.begin().await?;
    let (role, ctx) = context(&mut tx, user.id, token).await?;
    enrollment_allowed(&role, &ctx, value["admin_bootstrap"] == true)?;
    let result=sqlx::query("INSERT INTO mfa_factors(id,user_id,kind,name,secret,last_counter,last_used_at) VALUES($1,$2,'totp',$3,$4,$5,now()) ON CONFLICT DO NOTHING")
        .bind(Uuid::new_v4()).bind(user.id).bind(label(&value,"动态验证码")?).bind(encrypted).bind(counter)
        .execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Err(bad("已登记动态验证码认证方式"));
    }
    let out = promote(
        &mut tx,
        user.id,
        token,
        !ctx.verified || ctx.factors == 0,
        ctx.factors == 0,
        &app,
        &headers,
    )
    .await?;
    audit(&mut tx, user.id, "mfa_factor_registered").await?;
    tx.commit().await?;
    Ok((out, Json(json!({"ok":true}))))
}

async fn passkeys(connection: &mut PgConnection, user: Uuid) -> Result<Vec<Passkey>> {
    let values: Vec<Value> = sqlx::query_scalar(
        "SELECT credential FROM mfa_factors WHERE user_id=$1 AND kind='passkey' ORDER BY id",
    )
    .bind(user)
    .fetch_all(connection)
    .await?;
    values.into_iter().map(from_json).collect()
}

async fn passkey_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (role, ctx) = context(&mut tx, user.id, token).await?;
    check_bootstrap(&role, &ctx, &body)?;
    let keys = passkeys(&mut tx, user.id).await?;
    let (options, state) = webauthn(&app, &headers)?
        .start_passkey_registration(
            user.id,
            &user.username,
            &user.display_name,
            Some(keys.iter().map(|key| key.cred_id().clone()).collect()),
        )
        .map_err(|_| bad("无法创建通行密钥绑定请求"))?;
    let default_name = passkey_device_name(
        headers
            .get(USER_AGENT)
            .and_then(|value| value.to_str().ok()),
    );
    let name = if body["name"]
        .as_str()
        .is_none_or(|name| name.trim().is_empty())
    {
        default_name
    } else {
        passkey_label(&body, &default_name)?
    };
    let id=challenge(&mut tx,token,"register",json!({"state":as_json(state)?,"name":name,"admin_bootstrap":role=="admin"&&ctx.factors==0})).await?;
    tx.commit().await?;
    Ok(Json(json!({"challenge_id":id,"options":as_json(options)?})))
}

async fn passkey_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let value = take_challenge(&app, token, "register", &body).await?;
    let state: PasskeyRegistration = from_json(value["state"].clone())?;
    let response: RegisterPublicKeyCredential = from_json(body["credential"].clone())?;
    let key = webauthn(&app, &headers)?
        .finish_passkey_registration(&response, &state)
        .map_err(|_| bad("通行密钥绑定验证失败"))?;
    let credential_id: &[u8] = key.cred_id().as_ref();
    let mut tx = app.db.begin().await?;
    let (role, ctx) = context(&mut tx, user.id, token).await?;
    enrollment_allowed(&role, &ctx, value["admin_bootstrap"] == true)?;
    let result=sqlx::query("INSERT INTO mfa_factors(id,user_id,kind,name,credential_id,credential,last_counter) SELECT $1,$2,'passkey',$3,$4,$5,0 WHERE NOT EXISTS(SELECT 1 FROM login_passkeys WHERE credential_id=$4) ON CONFLICT DO NOTHING")
        .bind(Uuid::new_v4()).bind(user.id).bind(passkey_label(&value,"通行密钥")?).bind(credential_id).bind(as_json(&key)?)
        .execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Err(bad("这把通行密钥已绑定"));
    }
    let out = promote(
        &mut tx,
        user.id,
        token,
        !ctx.verified || ctx.factors == 0,
        ctx.factors == 0,
        &app,
        &headers,
    )
    .await?;
    audit(&mut tx, user.id, "mfa_factor_registered").await?;
    tx.commit().await?;
    Ok((out, Json(json!({"ok":true}))))
}

async fn authenticate_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    verification_allowed(&ctx)?;
    let keys = passkeys(&mut tx, user.id).await?;
    if keys.is_empty() {
        return Err(bad("尚未绑定通行密钥"));
    }
    let (options, state) = webauthn(&app, &headers)?
        .start_passkey_authentication(&keys)
        .map_err(|_| bad("无法创建通行密钥验证请求"))?;
    let id = challenge(&mut tx, token, "authenticate", as_json(state)?).await?;
    tx.commit().await?;
    Ok(Json(json!({"challenge_id":id,"options":as_json(options)?})))
}

async fn authenticate_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let state: PasskeyAuthentication =
        from_json(take_challenge(&app, token, "authenticate", &body).await?)?;
    let response: PublicKeyCredential = from_json(body["credential"].clone())?;
    if response
        .get_user_unique_id()
        .is_some_and(|id| id != user.id.as_bytes())
    {
        return Err(forbidden());
    }
    let result = webauthn(&app, &headers)?
        .finish_passkey_authentication(&response, &state)
        .map_err(|_| bad("通行密钥验证失败"))?;
    if !result.user_verified() {
        return Err(forbidden());
    }
    let id: &[u8] = result.cred_id().as_ref();
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    verification_allowed(&ctx)?;
    let (stored,last):(Value,i64)=sqlx::query_as("SELECT credential,last_counter FROM mfa_factors WHERE user_id=$1 AND kind='passkey' AND credential_id=$2 FOR UPDATE")
        .bind(user.id).bind(id).fetch_optional(&mut *tx).await?.ok_or_else(forbidden)?;
    let counter = i64::from(result.counter());
    if (counter != 0 || last != 0) && counter <= last {
        return Err(bad("通行密钥验证计数异常"));
    }
    let mut key: Passkey = from_json(stored)?;
    if key.update_credential(&result).is_none() {
        return Err(forbidden());
    }
    sqlx::query("UPDATE mfa_factors SET credential=$3,last_counter=$4,last_used_at=now() WHERE user_id=$1 AND credential_id=$2")
        .bind(user.id).bind(id).bind(as_json(key)?).bind(counter).execute(&mut *tx).await?;
    let out = promote(&mut tx, user.id, token, !ctx.fresh, false, &app, &headers).await?;
    audit(&mut tx, user.id, "mfa_passkey_verified").await?;
    tx.commit().await?;
    Ok((out, Json(json!({"ok":true}))))
}

async fn verify_totp(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    verification_allowed(&ctx)?;
    let (id,encrypted,last):(Uuid,Vec<u8>,i64)=sqlx::query_as("SELECT id,secret,last_counter FROM mfa_factors WHERE user_id=$1 AND kind='totp' FOR UPDATE")
        .bind(user.id).fetch_optional(&mut *tx).await?.ok_or_else(|| bad("尚未登记动态验证码"))?;
    let secret = unseal(&encryption_key()?, user.id, &encrypted)?;
    let counter = matching_counter(
        &secret,
        body["code"].as_str().unwrap_or(""),
        Utc::now().timestamp() / 30,
        last,
    )
    .ok_or_else(|| bad("动态验证码不正确或已使用"))?;
    sqlx::query("UPDATE mfa_factors SET last_counter=$2,last_used_at=now() WHERE id=$1")
        .bind(id)
        .bind(counter)
        .execute(&mut *tx)
        .await?;
    let out = promote(&mut tx, user.id, token, !ctx.fresh, false, &app, &headers).await?;
    audit(&mut tx, user.id, "mfa_totp_verified").await?;
    tx.commit().await?;
    Ok((out, Json(json!({"ok":true}))))
}

async fn recovery_codes(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = browser(&app, &headers, true).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    if ctx.factors == 0 || !ctx.fresh {
        return Err(needed());
    }
    sqlx::query("DELETE FROM mfa_recovery_codes WHERE user_id=$1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let mut codes = Vec::new();
    for _ in 0..8 {
        let code = URL_SAFE_NO_PAD.encode(random::<16>()?);
        sqlx::query("INSERT INTO mfa_recovery_codes(user_id,digest) VALUES($1,$2)")
            .bind(user.id)
            .bind(digest::digest(&digest::SHA256, code.as_bytes()).as_ref())
            .execute(&mut *tx)
            .await?;
        codes.push(code);
    }
    audit(&mut tx, user.id, "mfa_recovery_codes_created").await?;
    tx.commit().await?;
    Ok(Json(json!({"codes":codes})))
}

async fn verify_recovery(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let user = browser(&app, &headers, true).await?;
    rate(&app, user.id).await?;
    let code = body["code"].as_str().unwrap_or("").trim();
    if code.len() != 22 {
        return Err(bad("恢复码无效或已使用"));
    }
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    verification_allowed(&ctx)?;
    let result = sqlx::query("DELETE FROM mfa_recovery_codes WHERE user_id=$1 AND digest=$2")
        .bind(user.id)
        .bind(digest::digest(&digest::SHA256, code.as_bytes()).as_ref())
        .execute(&mut *tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(bad("恢复码无效或已使用"));
    }
    let out = promote(&mut tx, user.id, token, !ctx.fresh, false, &app, &headers).await?;
    audit(&mut tx, user.id, "mfa_recovery_verified").await?;
    tx.commit().await?;
    Ok((out, Json(json!({"ok":true}))))
}

async fn rename_passkey(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<StatusCode> {
    let user = browser(&app, &headers, true).await?;
    let name = passkey_label(&body, "")?;
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, auth::session_token(&headers)).await?;
    if !ctx.fresh {
        return Err(needed());
    }
    let updated =
        sqlx::query("UPDATE mfa_factors SET name=$3 WHERE id=$1 AND user_id=$2 AND kind='passkey'")
            .bind(id)
            .bind(user.id)
            .bind(name)
            .execute(&mut *tx)
            .await?;
    if updated.rows_affected() != 1 {
        return Err(missing());
    }
    audit(&mut tx, user.id, "mfa_passkey_renamed").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(FromRow)]
struct AlternativeFactor {
    kind: String,
    credential: Option<Value>,
    secret: Option<Vec<u8>>,
}

async fn remove_factor(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode> {
    let user = browser(&app, &headers, true).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    let (_, ctx) = context(&mut tx, user.id, token).await?;
    if !ctx.fresh {
        return Err(needed());
    }
    if ctx.factors <= 1 {
        return Err(bad("请先登记另一种认证方式"));
    }
    // Do not count a factor this deployment cannot verify as a fallback.
    // The locked user row serializes this test with enrollment/removal.
    let others: Vec<AlternativeFactor> = sqlx::query_as(
        "SELECT kind,credential,secret FROM mfa_factors WHERE user_id=$1 AND id<>$2",
    )
    .bind(user.id)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let passkey_ready = webauthn(&app, &headers).is_ok();
    let totp_key = encryption_key().ok();
    if !others.into_iter().any(|factor| match factor.kind.as_str() {
        "passkey" => {
            passkey_ready
                && factor
                    .credential
                    .is_some_and(|value| from_json::<Passkey>(value).is_ok())
        }
        "totp" => totp_key
            .as_ref()
            .zip(factor.secret.as_deref())
            .is_some_and(|(key, secret)| unseal(key, user.id, secret).is_ok()),
        _ => false,
    }) {
        return Err(bad("请先登记另一种可用的认证方式"));
    }
    let result = sqlx::query("DELETE FROM mfa_factors WHERE id=$1 AND user_id=$2")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(missing());
    }
    sqlx::query("DELETE FROM mfa_challenges WHERE session_token IN (SELECT token FROM sessions WHERE user_id=$1)")
        .bind(user.id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM sessions WHERE user_id=$1 AND token<>$2")
        .bind(user.id)
        .bind(token)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    audit(&mut tx, user.id, "mfa_factor_removed").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reset(app: &App, username: &str) -> anyhow::Result<()> {
    let mut tx = app.db.begin().await?;
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE username=$1 FOR UPDATE")
        .bind(username)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Account not found"))?;
    for table in [
        "sessions",
        "mfa_factors",
        "mfa_recovery_codes",
        "mfa_attempt_limits",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE user_id=$1"))
            .bind(user)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(user)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO audit_log(id,action,details) VALUES($1,'mfa_operator_reset',$2)")
        .bind(Uuid::new_v4())
        .bind(json!({"user_id":user}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    println!("MFA factors and sessions revoked for {username}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sensitive_routes_cover_staff_management_and_not_student_answers() {
        for path in [
            "/classes",
            "/classes/123/members/bulk",
            "/classes/123/invites/456",
            "/classes/123/academic",
            "/classes/123/grade-calculation",
            "/collections/123",
            "/collections/123/collaborators",
            "/assessments/123/secure",
            "/attempts/123/grade",
            "/recycle-bin/asset/123/restore",
            "/admin/users",
            "/course-templates",
            "/course-templates/123/instantiate",
            "/me/local-credentials/password",
            "/classes/123/delete",
        ] {
            assert!(sensitive_management(path), "{path}");
        }
        for path in [
            "/attempts/123/answers",
            "/assessments/123/evaluation/reviews",
            "/attempts/123/submit",
            "/classes/123/items/456/learning",
            "/assistant/conversations/123/messages/stream",
        ] {
            assert!(!sensitive_management(path), "{path}");
        }
    }
    #[test]
    fn passkey_name_is_short_and_does_not_echo_browser_headers() {
        for (header, expected) in [
            (
                "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Edg/120.0",
                "Windows · Edge",
            ),
            (
                "Mozilla/5.0 (Linux; Android 14; private-device) Chrome/120.0",
                "Android · Chrome",
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS) Version/17.1 Safari/604.1",
                "iPhone · Safari",
            ),
            (
                "Mozilla/5.0 (X11; Linux x86_64) Firefox/123.0",
                "Linux · Firefox",
            ),
            ("private-device-name-from-user-agent", "通行密钥"),
        ] {
            assert_eq!(passkey_device_name(Some(header)), expected);
        }
        assert_eq!(passkey_device_name(None), "通行密钥");
        assert_eq!(
            passkey_device_name(Some(&"Windows".repeat(200))),
            "通行密钥"
        );
        assert_eq!(
            passkey_label(&json!({"name":"  实验室设备  "}), "").unwrap(),
            "实验室设备"
        );
        assert!(passkey_label(&json!({"name":""}), "").is_err());
        assert!(passkey_label(&json!({"name":"不合法\u{0000}名称"}), "").is_err());
        assert!(passkey_label(&json!({"name":"密".repeat(101)}), "").is_err());
    }

    #[test]
    fn rfc_totp_and_replay() {
        let secret = b"12345678901234567890";
        assert_eq!(totp(secret, 1), "287082");
        assert_eq!(matching_counter(secret, "287082", 1, -1), Some(1));
        assert_eq!(matching_counter(secret, "287082", 1, 1), None);
        assert_eq!(matching_counter(secret, "12345", 1, -1), None);
        assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
    }
    #[test]
    fn encryption_binds_account_and_detects_tampering() {
        let key =
            aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &[7; 32]).unwrap());
        let user = Uuid::new_v4();
        let mut sealed = seal(&key, user, b"secret").unwrap();
        assert_eq!(unseal(&key, user, &sealed).unwrap(), b"secret");
        assert!(unseal(&key, Uuid::new_v4(), &sealed).is_err());
        sealed[13] ^= 1;
        assert!(unseal(&key, user, &sealed).is_err());
    }

    #[test]
    fn admin_mfa_policy_defaults_by_public_url_and_honors_explicit_overrides() {
        for setting in ["", "auto", "invalid"] {
            assert!(
                !admin_mfa_policy("http://localhost:3000", setting),
                "loopback with setting {setting:?}"
            );
            assert!(
                admin_mfa_policy("https://courses.example.com", setting),
                "remote with setting {setting:?}"
            );
        }

        for public_url in ["http://localhost:3000", "https://courses.example.com"] {
            assert!(
                admin_mfa_policy(public_url, "true"),
                "explicit true for {public_url}"
            );
            assert!(
                !admin_mfa_policy(public_url, "false"),
                "explicit false for {public_url}"
            );
        }
    }
}
