//! Discoverable passkeys for primary browser authentication.
//! They are explicitly registered and activated, and are never MFA factors.
use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
    mfa,
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    routing::{get, patch, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use std::sync::Arc;
use url::Url;
use uuid::Uuid;
use webauthn_rs::prelude::{
    AuthenticationResult, DiscoverableAuthentication, DiscoverableKey, Passkey,
    PasskeyRegistration, PublicKeyCredential, RegisterPublicKeyCredential, Webauthn,
};

const COOKIE: &str = "smartcourse_passkey_login";
const COOKIE_PATH: &str = "/api/v1/auth/passkey";
const MAX_KEYS: i64 = 10;
const MAX_ANONYMOUS: i64 = 4096;

type Response = (HeaderMap, Json<Value>);

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/passkey/start", post(login_start))
        .route("/auth/passkey/finish", post(login_finish))
        .route("/me/mfa/login-passkeys", get(list))
        .route(
            "/me/mfa/login-passkeys/register/start",
            post(register_start),
        )
        .route(
            "/me/mfa/login-passkeys/register/finish",
            post(register_finish),
        )
        .route(
            "/me/mfa/login-passkeys/{id}/activate/start",
            post(activate_start),
        )
        .route(
            "/me/mfa/login-passkeys/{id}/activate/finish",
            post(activate_finish),
        )
        .route("/me/mfa/login-passkeys/{id}", patch(rename).delete(remove))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

pub fn available(app: &App, headers: &HeaderMap) -> bool {
    mfa::webauthn(app, headers).is_ok()
}

fn origin(app: &App, headers: &HeaderMap, write: bool) -> Result<Url> {
    if headers.contains_key(header::AUTHORIZATION)
        || (write && app.allowed_origins.browser_origin(headers).is_none())
    {
        return Err(forbidden());
    }
    mfa::origin(app, headers)
}

fn cookie(raw: &str, url: &Url, lifetime: u32) -> Result<HeaderValue> {
    let secure = if url.scheme() == "https" {
        "; Secure"
    } else {
        ""
    };
    HeaderValue::from_str(&format!(
        "{COOKIE}={raw}; Path={COOKIE_PATH}; HttpOnly; SameSite=Strict; Max-Age={lifetime}{secure}"
    ))
    .map_err(|_| bad("无法创建通行密钥登录会话"))
}

fn invalid_login() -> Error {
    Error(
        StatusCode::FORBIDDEN,
        "通行密钥登录失败，请重试或使用原登录方式。".into(),
    )
}

fn no_store() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers
}

fn origin_key(url: &Url) -> String {
    url.origin().ascii_serialization()
}

fn browser_binding(raw: &str) -> Option<Vec<u8>> {
    if raw.len() != 43 {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    (bytes.len() == 32).then(|| digest::digest(&digest::SHA256, &bytes).as_ref().to_vec())
}

async fn signed_out(app: &App, headers: &HeaderMap) -> Result<()> {
    let token = auth::session_token(headers);
    if !token.is_empty()
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id \
             WHERE s.token=$1 AND s.expires_at>now() AND u.enabled)",
        )
        .bind(token)
        .fetch_one(&app.db)
        .await?
    {
        return Err(Error(StatusCode::CONFLICT, "请先退出当前账号".into()));
    }
    Ok(())
}

fn discoverable(webauthn: &Webauthn) -> Result<(Value, DiscoverableAuthentication)> {
    let (options, state) = webauthn
        .start_discoverable_authentication()
        .map_err(|_| bad("无法创建通行密钥验证请求"))?;
    // The client uses click-to-open mediation instead of automatic autofill. The
    // publicKey object remains unmodified: in particular there is no allow list.
    Ok((
        serde_json::to_value(options).map_err(anyhow::Error::from)?,
        state,
    ))
}

async fn cleanup_challenges(connection: &mut PgConnection) -> Result<()> {
    sqlx::query(
        "DELETE FROM login_passkey_challenges WHERE id IN \
         (SELECT id FROM login_passkey_challenges WHERE expires_at<=now() \
          ORDER BY expires_at,id LIMIT 128 FOR UPDATE SKIP LOCKED)",
    )
    .execute(connection)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
struct LoginStart {
    remember_login: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LoginRememberState {
    smartcourse_remember_login_v1: bool,
    authentication: DiscoverableAuthentication,
}

fn encode_login_state(state: DiscoverableAuthentication, remember: Option<bool>) -> Result<Value> {
    let value = match remember {
        None => serde_json::to_value(state),
        Some(remember) => serde_json::to_value(LoginRememberState {
            smartcourse_remember_login_v1: remember,
            authentication: state,
        }),
    };
    Ok(value.map_err(anyhow::Error::from)?)
}

fn decode_login_state(value: Value) -> Result<(DiscoverableAuthentication, bool)> {
    if value.get("smartcourse_remember_login_v1").is_some() {
        let stored: LoginRememberState =
            serde_json::from_value(value).map_err(|_| invalid_login())?;
        Ok((stored.authentication, stored.smartcourse_remember_login_v1))
    } else {
        // A challenge started by an older client/server has the historical raw
        // WebAuthn state. Never fall back from a malformed new envelope.
        Ok((
            serde_json::from_value(value).map_err(|_| invalid_login())?,
            true,
        ))
    }
}

async fn login_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<LoginStart>,
) -> Result<Response> {
    let url = origin(&app, &headers, true)?;
    signed_out(&app, &headers).await?;
    let mut nonce = [0u8; 32];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| bad("无法创建通行密钥登录请求"))?;
    let raw = URL_SAFE_NO_PAD.encode(nonce);
    let binding = browser_binding(&raw).expect("canonical binding");
    let (options, state) = discoverable(&mfa::webauthn(&app, &headers)?)?;
    let mut tx = app.db.begin().await?;
    // Only anonymous starts contend here. Atomic capacity check prevents a
    // distributed burst from outgrowing the bounded challenge store.
    sqlx::query("SELECT pg_advisory_xact_lock(20261220, 114)")
        .execute(&mut *tx)
        .await?;
    cleanup_challenges(&mut tx).await?;
    let queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (SELECT 1 FROM login_passkey_challenges \
         WHERE kind='login' AND expires_at>now() LIMIT $1) active",
    )
    .bind(MAX_ANONYMOUS)
    .fetch_one(&mut *tx)
    .await?;
    if queued >= MAX_ANONYMOUS {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "登录请求较多，请稍后重试".into(),
        ));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO login_passkey_challenges(id,kind,origin,browser_binding,state) VALUES($1,'login',$2,$3,$4)")
        .bind(id).bind(origin_key(&url)).bind(binding)
        .bind(encode_login_state(state, query.remember_login)?)
        .execute(&mut *tx).await?;
    tx.commit().await?;
    let mut out = no_store();
    out.insert(header::SET_COOKIE, cookie(&raw, &url, 120)?);
    Ok((out, Json(json!({"challenge_id":id, "options":options}))))
}

#[derive(Deserialize)]
struct Finish {
    challenge_id: Uuid,
    credential: Value,
}

#[derive(FromRow)]
struct Key {
    id: Uuid,
    credential: Value,
    last_counter: i64,
}

fn proof(
    webauthn: &Webauthn,
    user: Uuid,
    response: &PublicKeyCredential,
    state: DiscoverableAuthentication,
    stored: &Key,
) -> Result<(Passkey, i64)> {
    let (observed_user, observed_credential) = webauthn
        .identify_discoverable_authentication(response)
        .map_err(|_| invalid_login())?;
    let mut key: Passkey =
        serde_json::from_value(stored.credential.clone()).map_err(|_| invalid_login())?;
    if observed_user != user || observed_credential != key.cred_id().as_ref() {
        return Err(invalid_login());
    }
    let result = webauthn
        .finish_discoverable_authentication(response, state, &[DiscoverableKey::from(key.clone())])
        .map_err(|_| invalid_login())?;
    let counter = verified_counter(&result, stored.last_counter)?;
    if key.update_credential(&result).is_none() {
        return Err(invalid_login());
    }
    Ok((key, counter))
}

fn counter_advances(stored: i64, counter: i64) -> bool {
    (stored == 0 && counter == 0) || counter > stored
}

fn verified_counter(result: &AuthenticationResult, last: i64) -> Result<i64> {
    let counter = i64::from(result.counter());
    if !result.user_verified() || !counter_advances(last, counter) {
        return Err(invalid_login());
    }
    Ok(counter)
}

async fn login_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Finish>,
) -> Result<Response> {
    let url = origin(&app, &headers, true)?;
    signed_out(&app, &headers).await?;
    let origin = origin_key(&url);
    let binding = auth::cookie_value(&headers, COOKIE)
        .and_then(browser_binding)
        .ok_or_else(invalid_login)?;
    // Consume outside the verified-session transaction, even when the signed
    // response later fails, so a failed attempt is not replayable.
    let state: Value = sqlx::query_scalar(
        "DELETE FROM login_passkey_challenges WHERE id=$1 AND kind='login' \
         AND origin=$2 AND browser_binding=$3 AND expires_at>now() RETURNING state",
    )
    .bind(body.challenge_id)
    .bind(&origin)
    .bind(binding)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(invalid_login)?;
    let (state, remember) = decode_login_state(state)?;
    let response = serde_json::from_value(body.credential).map_err(|_| invalid_login())?;
    let webauthn = mfa::webauthn(&app, &headers)?;
    let (user_id, candidate_id) = webauthn
        .identify_discoverable_authentication(&response)
        .map_err(|_| invalid_login())?;
    let policy = crate::security::load(&app).await?;
    let mut tx = app.db.begin().await?;
    // The credential owner, current account eligibility and credential row
    // are checked in the same transaction as session issuance and usage.
    let user: auth::User = sqlx::query_as(
        "SELECT id,username,display_name,email,student_no,department,platform_role,avatar_asset_id \
         FROM users WHERE id=$1 AND enabled AND username<>'admin' AND platform_role<>'admin' \
         AND cardinality(authorization_codes(id))=0 FOR UPDATE",
    )
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid_login)?;
    let stored: Key = sqlx::query_as(
        "SELECT id,credential,last_counter FROM login_passkeys WHERE user_id=$1 AND origin=$2 \
         AND credential_id=$3 AND activated_at IS NOT NULL FOR UPDATE",
    )
    .bind(user.id)
    .bind(&origin)
    .bind(candidate_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid_login)?;
    let (key, counter) = proof(&webauthn, user.id, &response, state, &stored)?;
    sqlx::query(
        "UPDATE login_passkeys SET credential=$2,last_counter=$3,last_used_at=now() WHERE id=$1",
    )
    .bind(stored.id)
    .bind(serde_json::to_value(key).map_err(anyhow::Error::from)?)
    .bind(counter)
    .execute(&mut *tx)
    .await?;
    // Intentionally leave mfa_verified_at NULL. Existing factors and all
    // access policies continue on the server as for any other first factor.
    let (mut out, payload) = crate::identity::session_with_login_key_on(
        &app,
        user,
        &headers,
        &mut tx,
        policy.session_hours,
        Some(stored.id),
        remember,
    )
    .await?;
    mfa::audit(&mut tx, user_id, "login_passkey_authenticated").await?;
    out.append(header::SET_COOKIE, cookie("", &url, 0)?);
    tx.commit().await?;
    Ok((out, payload))
}

#[derive(FromRow)]
struct Manage {
    eligible: bool,
    can_change: bool,
}

async fn management_context(
    connection: &mut PgConnection,
    actor: Uuid,
    token: &str,
) -> Result<Manage> {
    let eligible = sqlx::query_scalar::<_, bool>(
        "SELECT username<>'admin' AND platform_role<>'admin' AND cardinality(authorization_codes(id))=0 \
         FROM users WHERE id=$1 AND enabled FOR UPDATE",
    ).bind(actor).fetch_optional(&mut *connection).await?.ok_or_else(forbidden)?;
    // Exclude sessions issued by a login passkey when creating/removing a
    // replacement. Prove another usable first-factor path before changing it.
    let can_change = sqlx::query_scalar::<_, bool>(
        "SELECT COALESCE(login_passkey_id IS NULL AND login_method <> 'passkey' AND \
         CASE WHEN EXISTS(SELECT 1 FROM mfa_factors WHERE user_id=$2) \
         THEN mfa_verified_at>now()-interval '10 minutes' \
         ELSE primary_authenticated_at>now()-interval '10 minutes' END,false) \
         FROM sessions WHERE token=$1 AND user_id=$2 AND expires_at>now() FOR UPDATE",
    )
    .bind(token)
    .bind(actor)
    .fetch_optional(&mut *connection)
    .await?
    .ok_or_else(forbidden)?;
    if auth::restricted_exam_on(connection, actor).await?.is_some() {
        return Err(forbidden());
    }
    Ok(Manage {
        eligible,
        can_change,
    })
}

impl Manage {
    fn change(&self, enroll: bool) -> Result<()> {
        if enroll && !self.eligible {
            return Err(forbidden());
        }
        if !self.can_change {
            return Err(Error(
                StatusCode::PRECONDITION_REQUIRED,
                "请使用原登录方式重新登录，并完成已启用的多因素认证后再管理登录通行密钥".into(),
            ));
        }
        Ok(())
    }
}

#[derive(FromRow, Serialize)]
struct Listed {
    id: Uuid,
    name: String,
    created_at: DateTime<Utc>,
    activated_at: Option<DateTime<Utc>>,
    last_used_at: Option<DateTime<Utc>>,
    current_origin: bool,
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Response> {
    let url = origin(&app, &headers, false)?;
    // Listing metadata does not grant entry through a pending existing MFA
    // session; registration and updates always require the stronger context.
    let identity = auth::current_with_exam(&app, &headers).await?;
    if identity.exam.is_some()
        || (mfa::required(&app, &identity) && identity.mfa_verified_at.is_none())
    {
        return Err(forbidden());
    }
    let actor = identity.user;
    let mut tx = app.db.begin().await?;
    let ctx = management_context(&mut tx, actor.id, auth::session_token(&headers)).await?;
    let keys: Vec<Listed> = sqlx::query_as(
        "SELECT id,name,created_at,activated_at,last_used_at,origin=$2 AS current_origin \
         FROM login_passkeys WHERE user_id=$1 ORDER BY created_at DESC,id",
    )
    .bind(actor.id)
    .bind(origin_key(&url))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        no_store(),
        Json(json!({"eligible":ctx.eligible,"can_change":ctx.can_change,"keys":keys})),
    ))
}

async fn put_managed(
    connection: &mut PgConnection,
    token: &str,
    url: &Url,
    kind: &str,
    state: Value,
) -> Result<Uuid> {
    cleanup_challenges(connection).await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO login_passkey_challenges(id,kind,origin,session_token,state) VALUES($1,$2,$3,$4,$5) \
                 ON CONFLICT(session_token,kind) DO UPDATE SET id=EXCLUDED.id,origin=EXCLUDED.origin,state=EXCLUDED.state,expires_at=EXCLUDED.expires_at")
        .bind(id).bind(kind).bind(origin_key(url)).bind(token).bind(state).execute(connection).await?;
    Ok(id)
}

async fn take_managed(app: &App, token: &str, url: &Url, kind: &str, id: Uuid) -> Result<Value> {
    sqlx::query_scalar(
        "DELETE FROM login_passkey_challenges WHERE id=$1 AND kind=$2 \
       AND origin=$3 AND session_token=$4 AND expires_at>now() RETURNING state",
    )
    .bind(id)
    .bind(kind)
    .bind(origin_key(url))
    .bind(token)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(|| bad("通行密钥请求无效或已过期，请重试"))
}

async fn register_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response> {
    let url = origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, token)
        .await?
        .change(true)?;
    let keys: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT credential_id FROM login_passkeys WHERE user_id=$1")
            .bind(actor.id)
            .fetch_all(&mut *tx)
            .await?;
    if keys.len() as i64 >= MAX_KEYS {
        return Err(bad("每个账号最多登记 10 把登录通行密钥"));
    }
    let mfa_keys: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT credential_id FROM mfa_factors WHERE user_id=$1 AND kind='passkey'",
    )
    .bind(actor.id)
    .fetch_all(&mut *tx)
    .await?;
    let default_name = mfa::passkey_device_name(
        headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok()),
    );
    let name = if body["name"]
        .as_str()
        .is_none_or(|name| name.trim().is_empty())
    {
        default_name
    } else {
        mfa::passkey_label(&body, &default_name)?
    };
    let (options, state) = mfa::webauthn(&app, &headers)?
        .start_passkey_registration(
            actor.id,
            &actor.username,
            &actor.display_name,
            Some(keys.into_iter().chain(mfa_keys).map(Into::into).collect()),
        )
        .map_err(|_| bad("无法创建登录通行密钥绑定请求"))?;
    let mut options = serde_json::to_value(options).map_err(anyhow::Error::from)?;
    let selection = options
        .pointer_mut("/publicKey/authenticatorSelection")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| bad("无法要求设备生成可登录的通行密钥"))?;
    selection.insert("residentKey".into(), json!("required"));
    selection.insert("requireResidentKey".into(), json!(true));
    // Changing creation options expresses a preference to the browser; it
    // is not our proof. Registration remains inactive until a verified,
    // usernameless assertion of this exact newly created credential.
    let id = put_managed(
        &mut tx,
        token,
        &url,
        "register",
        json!({"webauthn":state,"name":name}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        no_store(),
        Json(json!({"challenge_id":id,"options":options})),
    ))
}

async fn register_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Finish>,
) -> Result<Response> {
    let url = origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let token = auth::session_token(&headers);
    let pending = take_managed(&app, token, &url, "register", body.challenge_id).await?;
    let state: PasskeyRegistration = serde_json::from_value(pending["webauthn"].clone())
        .map_err(|_| bad("通行密钥请求无效，请重试"))?;
    let response: RegisterPublicKeyCredential =
        serde_json::from_value(body.credential).map_err(|_| bad("通行密钥响应无效"))?;
    let webauthn = mfa::webauthn(&app, &headers)?;
    let key = webauthn
        .finish_passkey_registration(&response, &state)
        .map_err(|_| bad("登录通行密钥绑定验证失败"))?;
    let credential_id: &[u8] = key.cred_id().as_ref();
    if credential_id.is_empty() || credential_id.len() > 1023 {
        return Err(bad("通行密钥响应无效"));
    }
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, token)
        .await?
        .change(true)?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM login_passkeys WHERE user_id=$1")
        .bind(actor.id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_KEYS {
        return Err(bad("每个账号最多登记 10 把登录通行密钥"));
    }
    let changed = sqlx::query(
        "INSERT INTO login_passkeys(id,user_id,origin,name,credential_id,credential) \
         SELECT $1,$2,$3,$4,$5,$6 WHERE NOT EXISTS(SELECT 1 FROM mfa_factors WHERE credential_id=$5) \
         ON CONFLICT DO NOTHING",
    ).bind(id).bind(actor.id).bind(origin_key(&url)).bind(mfa::passkey_label(&pending, "通行密钥")?)
        .bind(credential_id).bind(serde_json::to_value(&key).map_err(anyhow::Error::from)?)
        .execute(&mut *tx).await?.rows_affected();
    if changed != 1 {
        return Err(bad("这把通行密钥已绑定"));
    }
    mfa::audit(&mut tx, actor.id, "login_passkey_registered").await?;
    tx.commit().await?;
    Ok((no_store(), Json(json!({"id":id}))))
}

async fn activate_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let url = origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let token = auth::session_token(&headers);
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, token)
        .await?
        .change(true)?;
    if !sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM login_passkeys WHERE id=$1 AND user_id=$2 \
         AND origin=$3 AND activated_at IS NULL)",
    )
    .bind(id)
    .bind(actor.id)
    .bind(origin_key(&url))
    .fetch_one(&mut *tx)
    .await?
    {
        return Err(missing());
    }
    let (options, state) = discoverable(&mfa::webauthn(&app, &headers)?)?;
    let challenge_id = put_managed(
        &mut tx,
        token,
        &url,
        "activate",
        json!({"key_id":id,"webauthn":state}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        no_store(),
        Json(json!({"challenge_id":challenge_id,"options":options})),
    ))
}

async fn activate_finish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Finish>,
) -> Result<StatusCode> {
    let url = origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let token = auth::session_token(&headers);
    let pending = take_managed(&app, token, &url, "activate", body.challenge_id).await?;
    if pending["key_id"] != json!(id) {
        return Err(bad("请选择刚绑定的通行密钥"));
    }
    let response = serde_json::from_value(body.credential).map_err(|_| bad("通行密钥响应无效"))?;
    let state = serde_json::from_value(pending["webauthn"].clone())
        .map_err(|_| bad("通行密钥请求无效，请重试"))?;
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, token)
        .await?
        .change(true)?;
    let stored: Key = sqlx::query_as(
        "SELECT id,credential,last_counter FROM login_passkeys WHERE id=$1 AND user_id=$2 \
         AND origin=$3 AND activated_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .bind(actor.id)
    .bind(origin_key(&url))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let (key, counter) = proof(
        &mfa::webauthn(&app, &headers)?,
        actor.id,
        &response,
        state,
        &stored,
    )
    .map_err(|_| bad("未验证这把登录通行密钥，请选择刚绑定的通行密钥再试"))?;
    sqlx::query(
        "UPDATE login_passkeys SET activated_at=now(),credential=$2,last_counter=$3 WHERE id=$1",
    )
    .bind(stored.id)
    .bind(serde_json::to_value(key).map_err(anyhow::Error::from)?)
    .bind(counter)
    .execute(&mut *tx)
    .await?;
    mfa::audit(&mut tx, actor.id, "login_passkey_activated").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn rename(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<StatusCode> {
    origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let name = mfa::passkey_label(&body, "")?;
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, auth::session_token(&headers))
        .await?
        .change(false)?;
    let rows = sqlx::query("UPDATE login_passkeys SET name=$3 WHERE id=$1 AND user_id=$2")
        .bind(id)
        .bind(actor.id)
        .bind(name)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if rows != 1 {
        return Err(missing());
    }
    mfa::audit(&mut tx, actor.id, "login_passkey_renamed").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<StatusCode> {
    origin(&app, &headers, true)?;
    let actor = auth::current(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    management_context(&mut tx, actor.id, auth::session_token(&headers))
        .await?
        .change(false)?;
    let rows = sqlx::query("DELETE FROM login_passkeys WHERE id=$1 AND user_id=$2")
        .bind(id)
        .bind(actor.id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if rows != 1 {
        return Err(missing());
    }
    mfa::audit(&mut tx, actor.id, "login_passkey_removed").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_binding_accepts_only_canonical_size_and_never_stores_raw() {
        let input = URL_SAFE_NO_PAD.encode([7; 32]);
        assert_eq!(browser_binding(&input).unwrap().len(), 32);
        assert_ne!(browser_binding(&input).unwrap(), [7; 32]);
        assert!(browser_binding(&(input + "=")).is_none());
        assert!(browser_binding(&"~".repeat(43)).is_none());
    }

    #[test]
    fn login_challenge_remember_envelope_preserves_legacy_and_rejects_invalid_wrapper() {
        let origin = Url::parse("https://fixture.example.test").unwrap();
        let webauthn = webauthn_rs::WebauthnBuilder::new("fixture.example.test", &origin)
            .unwrap()
            .build()
            .unwrap();
        for preference in [None, Some(false), Some(true)] {
            let (_, state) = discoverable(&webauthn).unwrap();
            let expected = serde_json::to_value(&state).unwrap();
            let value = encode_login_state(state, preference).unwrap();
            if preference.is_none() {
                assert_eq!(value, expected);
            }
            let (actual, remember) = decode_login_state(value).unwrap();
            assert_eq!(serde_json::to_value(actual).unwrap(), expected);
            assert_eq!(remember, preference.unwrap_or(true));
        }
        assert!(
            decode_login_state(json!({"smartcourse_remember_login_v1":null,"authentication":{}}))
                .is_err()
        );
        assert!(
            decode_login_state(
                json!({"smartcourse_remember_login_v1":false,"authentication":{},"extra":true})
            )
            .is_err()
        );
    }

    #[test]
    fn signature_counters_match_existing_passkey_policy() {
        assert!(counter_advances(0, 0));
        assert!(counter_advances(0, 1));
        assert!(counter_advances(3, 4));
        assert!(!counter_advances(3, 3));
        assert!(!counter_advances(3, 2));
        assert!(!counter_advances(3, 0));
    }
}
