use crate::{
    App,
    domain::{Result, bad, forbidden, missing, required},
    local_accounts::{admin, audit},
    runtime_settings::RuntimeSettings,
};
use axum::{
    Json, Router,
    extract::{OriginalUri, Path, Query, State},
    http::{HeaderMap, HeaderValue},
    response::Redirect,
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::Utc;
use ring::signature;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Arc, time::Duration};
use url::Url;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct Provider {
    id: Uuid,
    protocol: String,
    label: String,
    enabled: bool,
    settings: Value,
    revision: Uuid,
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/identity-providers", get(list).post(create))
        .route(
            "/admin/identity-providers/{id}",
            axum::routing::patch(update),
        )
        .route("/admin/identity-providers/{id}/test", post(test))
        .route("/auth/ldap/{id}", post(ldap_login))
        .route("/auth/oidc/{id}", get(start))
        .route("/auth/oidc/{id}/callback", get(callback))
        .route("/auth/oauth2/{id}", get(start))
        .route("/auth/oauth2/{id}/callback", get(callback))
}

fn endpoint(value: &str) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| bad("认证服务地址无效"))?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(bad("联合认证服务须使用 HTTPS 地址"));
    }
    Ok(url)
}

fn authorization_endpoint(value: &str) -> Result<Url> {
    let url = endpoint(value)?;
    if url.query_pairs().any(|(key, _)| {
        matches!(
            key.as_ref(),
            "client_id"
                | "response_type"
                | "response_mode"
                | "redirect_uri"
                | "state"
                | "code_challenge"
                | "code_challenge_method"
                | "scope"
                | "nonce"
                | "kc_idp_hint"
        )
    }) {
        return Err(bad("授权端点不得预设登录流程参数"));
    }
    Ok(url)
}

fn token_auth_method(settings: &Value) -> Result<&str> {
    match settings.get("token_auth_method") {
        None => Ok("client_secret_basic"),
        Some(Value::String(method))
            if matches!(
                method.as_str(),
                "client_secret_basic" | "client_secret_post"
            ) =>
        {
            Ok(method)
        }
        _ => Err(bad("不支持此令牌端点认证方式")),
    }
}

fn validate_settings(protocol: &str, settings: &Value) -> Result<()> {
    if !settings.is_object() {
        return Err(bad("认证源配置无效"));
    }
    match protocol {
        "ldap" => {
            let config = RuntimeSettings::isolated_ldap(settings)?;
            if config.text("LDAP_URL").is_empty()
                || config.text("LDAP_BASE_DN").is_empty()
                || config.flag("LDAP_ALLOW_INSECURE")
                || config.text("LDAP_BIND_DN").is_empty()
                    != config.text("LDAP_BIND_PASSWORD").is_empty()
            {
                return Err(bad(
                    "LDAP 须配置目录地址、查询根目录和完整的查询凭据，并使用 TLS",
                ));
            }
        }
        "oauth2" => {
            authorization_endpoint(required(settings, "authorization_endpoint")?)?;
            for key in ["token_endpoint", "userinfo_endpoint"] {
                endpoint(required(settings, key)?)?;
            }
            required(settings, "client_id")?;
            required(settings, "client_secret")?;
            required(settings, "subject_field")?;
            for key in [
                "subject_field",
                "username_field",
                "name_field",
                "email_field",
                "student_no_field",
                "scope",
            ] {
                if let Some(value) = settings.get(key) {
                    if !value
                        .as_str()
                        .is_some_and(|s| s.len() <= 1024 && !s.chars().any(char::is_control))
                    {
                        return Err(bad("OAuth 2.0 属性映射或授权范围无效"));
                    }
                }
            }
            token_auth_method(settings)?;
        }
        "oidc" | "saml" => {
            let issuer = endpoint(required(settings, "issuer")?)?;
            if issuer.query().is_some() {
                return Err(bad("Issuer 不得包含查询参数"));
            }
            required(settings, "client_id")?;
            required(settings, "client_secret")?;
            if protocol == "saml" {
                required(settings, "idp_hint")?;
            }
            token_auth_method(settings)?;
        }
        _ => return Err(bad("认证协议无效")),
    }
    Ok(())
}

fn flow_protocol(protocol: &str) -> &str {
    if protocol == "oauth2" {
        "oauth2"
    } else {
        "oidc"
    }
}

fn callback_url(app: &App, source: &Provider) -> String {
    format!(
        "{}/api/v1/auth/{}/{}/callback",
        app.public_url.trim_end_matches('/'),
        flow_protocol(&source.protocol),
        source.id
    )
}

fn sanitized(provider: &Provider, app: &App) -> Value {
    let mut settings = provider.settings.clone();
    if let Some(values) = settings.as_object_mut() {
        for name in ["LDAP_BIND_PASSWORD", "client_secret"] {
            let configured = values
                .remove(name)
                .and_then(|v| v.as_str().map(|s| !s.is_empty()))
                .unwrap_or(false);
            values.insert(format!("{name}_configured"), json!(configured));
        }
    }
    json!({"id":provider.id,"protocol":provider.protocol,"label":provider.label,"enabled":provider.enabled,"settings":settings,"callback_url":callback_url(app,provider)})
}

async fn providers(app: &App) -> Result<Vec<Provider>> {
    Ok(sqlx::query_as("SELECT id,protocol,label,enabled,settings,revision FROM identity_providers ORDER BY created_at,id").fetch_all(&app.db).await?)
}

async fn provider(app: &App, id: Uuid) -> Result<Provider> {
    sqlx::query_as(
        "SELECT id,protocol,label,enabled,settings,revision FROM identity_providers WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(missing)
}

pub(crate) async fn public_sources(app: &App) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar("SELECT jsonb_build_object('id',id,'label',label,'protocol',protocol) FROM identity_providers WHERE enabled ORDER BY created_at,id").fetch_all(&app.db).await?)
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let items = providers(&app)
        .await?
        .iter()
        .map(|p| sanitized(p, &app))
        .collect::<Vec<_>>();
    Ok(Json(json!({"items":items})))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let protocol = required(&body, "protocol")?;
    let label = required(&body, "label")?;
    if label.chars().count() > 100 {
        return Err(bad("认证源名称过长"));
    }
    let raw = &body["settings"];
    validate_settings(protocol, raw)?;
    let settings = if protocol == "ldap" {
        RuntimeSettings::ldap_provider_values(raw)?
    } else {
        raw.clone()
    };
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO identity_providers(id,protocol,label,settings,revision) VALUES($1,$2,$3,$4,$5)")
        .bind(id).bind(protocol).bind(label).bind(&settings).bind(Uuid::new_v4()).execute(&mut *tx).await?;
    audit(
        &mut tx,
        actor.id,
        "identity_provider_created",
        json!({"provider_id":id,"protocol":protocol}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(sanitized(&provider(&app, id).await?, &app)))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let old = provider(&app, id).await?;
    let label = body["label"].as_str().unwrap_or(&old.label).trim();
    if label.is_empty() || label.chars().count() > 100 {
        return Err(bad("认证源名称无效"));
    }
    let enabled = body["enabled"].as_bool().unwrap_or(old.enabled);
    let mut settings = if old.protocol == "ldap" {
        RuntimeSettings::ldap_provider_values(&old.settings)?
    } else {
        old.settings.clone()
    };
    if let Some(patch) = body["settings"].as_object() {
        for (key, value) in patch {
            if key.ends_with("_configured") {
                continue;
            }
            if matches!(
                key.as_str(),
                "issuer"
                    | "client_id"
                    | "LDAP_URL"
                    | "LDAP_BASE_DN"
                    | "LDAP_IDENTITY_ATTRIBUTE"
                    | "idp_hint"
                    | "authorization_endpoint"
                    | "token_endpoint"
                    | "userinfo_endpoint"
                    | "subject_field"
            ) && settings.get(key) != Some(value)
            {
                return Err(bad("认证源身份标识配置不可修改，请新建认证源"));
            }
            if matches!(key.as_str(), "client_secret" | "LDAP_BIND_PASSWORD")
                && value.as_str() == Some("")
            {
                continue;
            }
            settings[key] = value.clone();
        }
    }
    validate_settings(&old.protocol, &settings)?;
    let mut tx = app.db.begin().await?;
    let updated = sqlx::query("UPDATE identity_providers SET label=$2,enabled=$3,settings=$4,revision=$5 WHERE id=$1 AND revision=$6")
        .bind(id).bind(label).bind(enabled).bind(settings).bind(Uuid::new_v4()).bind(old.revision).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(bad("认证源已被修改，请刷新页面"));
    }
    audit(
        &mut tx,
        actor.id,
        "identity_provider_updated",
        json!({"provider_id":id,"enabled":enabled}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(sanitized(&provider(&app, id).await?, &app)))
}

fn client() -> Result<reqwest::Client> {
    crate::identity::http_client(Duration::from_secs(20))
}

async fn discovery(http: &reqwest::Client, settings: &Value) -> Result<Value> {
    let issuer = required(settings, "issuer")?;
    endpoint(issuer)?;
    let response = http
        .get(format!(
            "{}/.well-known/openid-configuration",
            issuer.trim_end_matches('/')
        ))
        .send()
        .await
        .map_err(crate::identity::upstream_error)?;
    let data = crate::identity::identity_json(response).await?;
    if data["issuer"].as_str() != Some(issuer) {
        return Err(bad("OIDC Issuer 与发现文档不一致"));
    }
    authorization_endpoint(required(&data, "authorization_endpoint")?)?;
    for key in ["token_endpoint", "jwks_uri"] {
        endpoint(required(&data, key)?)?;
    }
    if let Some(algorithms) = data["id_token_signing_alg_values_supported"].as_array() {
        if !algorithms.iter().any(|alg| alg == "RS256") {
            return Err(bad("认证服务必须支持 RS256 签名"));
        }
    }
    if let Some(methods) = data["code_challenge_methods_supported"].as_array() {
        if !methods.iter().any(|m| m == "S256") {
            return Err(bad("认证服务必须支持 PKCE S256"));
        }
    }
    Ok(data)
}

async fn test(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let source = provider(&app, id).await?;
    validate_settings(&source.protocol, &source.settings)?;
    if source.protocol == "ldap" {
        if !crate::identity::test_ldap(&RuntimeSettings::isolated_ldap(&source.settings)?).await {
            return Err(bad("LDAP 连接或目录查询失败"));
        }
    } else if source.protocol == "oauth2" {
        let http = client()?;
        let response = http
            .get(required(&source.settings, "userinfo_endpoint")?)
            .send()
            .await
            .map_err(crate::identity::upstream_error)?;
        if !response.status().is_success() && !matches!(response.status().as_u16(), 401 | 403) {
            return Err(bad("OAuth 2.0 用户信息端点不可用"));
        }
    } else {
        let http = client()?;
        let info = discovery(&http, &source.settings).await?;
        let response = http
            .get(required(&info, "jwks_uri")?)
            .send()
            .await
            .map_err(crate::identity::upstream_error)?;
        let keys = crate::identity::identity_json(response).await?;
        if !keys["keys"]
            .as_array()
            .is_some_and(|k| k.iter().any(|v| v["kty"] == "RSA"))
        {
            return Err(bad("OIDC 服务未公布 RSA 公钥"));
        }
    }
    Ok(Json(json!({"ok":true})))
}

async fn ldap_login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let source = provider(&app, id).await?;
    if !source.enabled || source.protocol != "ldap" {
        return Err(forbidden());
    }
    let remember = crate::identity::remember_login_from_body(&body)?.unwrap_or(true);
    let username = required(&body, "username")?;
    let password = body["password"].as_str().unwrap_or("");
    if username.len() > 200 || password.is_empty() || password.len() > 1024 {
        return Err(forbidden());
    }
    let config = RuntimeSettings::isolated_ldap(&source.settings)?;
    let attrs = tokio::time::timeout(
        Duration::from_secs(20),
        crate::identity::directory(&config, username, Some(password)),
    )
    .await
    .map_err(|_| crate::domain::bad("认证服务响应超时"))?
    .map_err(|_| crate::domain::invalid_login())?;
    let canonical = attrs
        .get("_username")
        .and_then(|v| v.first())
        .ok_or_else(forbidden)?;
    if canonical.is_empty() || canonical.len() > 200 || canonical.chars().any(char::is_control) {
        return Err(forbidden());
    }
    let namespace = format!("ldap:{id}");
    let account = format!("{namespace}:{canonical}");
    let current = provider(&app, id).await?;
    if current.revision != source.revision || !current.enabled {
        return Err(forbidden());
    }
    let user =
        crate::identity::upsert_account(&app, &account, &namespace, username, attrs, "refresh")
            .await?;
    crate::identity::session(&app, user, &headers, remember).await
}

fn random() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Deserialize)]
struct Start {
    return_to: Option<String>,
    remember_login: Option<bool>,
}

async fn start(
    State(app): State<Arc<App>>,
    OriginalUri(uri): OriginalUri,
    Path(id): Path<Uuid>,
    Query(query): Query<Start>,
    headers: HeaderMap,
) -> Result<(HeaderMap, Redirect)> {
    if headers.contains_key("origin") && app.allowed_origins.browser_origin(&headers).is_none() {
        return Err(forbidden());
    }
    if let Some(target) = app.allowed_origins.canonical_redirect(
        &headers,
        uri.path_and_query()
            .map(|path| path.as_str())
            .unwrap_or("/"),
    ) {
        return Ok((HeaderMap::new(), Redirect::to(&target)));
    }
    let source = provider(&app, id).await?;
    if !source.enabled
        || !matches!(source.protocol.as_str(), "oidc" | "saml" | "oauth2")
        || (uri.path().contains("/auth/oauth2/") != (source.protocol == "oauth2"))
    {
        return Err(forbidden());
    }
    let http = client()?;
    let oauth2 = source.protocol == "oauth2";
    let info = if oauth2 {
        source.settings.clone()
    } else {
        discovery(&http, &source.settings).await?
    };
    let mut url = authorization_endpoint(required(&info, "authorization_endpoint")?)?;
    let state = crate::identity::remember_state(random(), query.remember_login);
    let nonce = random();
    let verifier = random();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let callback = callback_url(&app, &source);
    let return_to = crate::identity::cas_return_to(query.return_to.as_deref());
    sqlx::query("DELETE FROM oidc_login_flows WHERE expires_at<=now()")
        .execute(&app.db)
        .await?;
    sqlx::query("INSERT INTO oidc_login_flows(state,provider_id,revision,verifier,nonce,return_to,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes')")
        .bind(&state).bind(id).bind(source.revision).bind(&verifier).bind(&nonce).bind(return_to).execute(&app.db).await?;
    url.query_pairs_mut()
        .append_pair("client_id", required(&source.settings, "client_id")?)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", &callback)
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    if oauth2 {
        if let Some(scope) = source.settings["scope"].as_str().filter(|s| !s.is_empty()) {
            url.query_pairs_mut().append_pair("scope", scope);
        }
    } else {
        url.query_pairs_mut()
            .append_pair("scope", "openid profile email")
            .append_pair("nonce", &nonce);
    }
    if source.protocol == "saml" {
        url.query_pairs_mut()
            .append_pair("kc_idp_hint", required(&source.settings, "idp_hint")?);
    }
    let mut headers = HeaderMap::new();
    let secure = if app.public_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let protocol = flow_protocol(&source.protocol);
    headers.insert("set-cookie", HeaderValue::from_str(&format!("smartcourse_{protocol}={state}; Path=/api/v1/auth/{protocol}; HttpOnly; SameSite=Lax; Max-Age=300{secure}")).map_err(|_| bad("登录状态创建失败"))?);
    Ok((headers, Redirect::to(url.as_str())))
}

fn validate_token(
    token: &str,
    keys: &Value,
    issuer: &str,
    client_id: &str,
    nonce: &str,
) -> Result<Value> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 || token.len() > 65536 {
        return Err(forbidden());
    }
    let decode = |value: &str| URL_SAFE_NO_PAD.decode(value).map_err(|_| forbidden());
    let header: Value = serde_json::from_slice(&decode(parts[0])?).map_err(|_| forbidden())?;
    if header["alg"] != "RS256" || header.get("crit").is_some() {
        return Err(forbidden());
    }
    let kid = header["kid"].as_str().ok_or_else(forbidden)?;
    let mut candidates = keys["keys"]
        .as_array()
        .ok_or_else(forbidden)?
        .iter()
        .filter(|key| {
            key["kid"].as_str() == Some(kid)
                && key["kty"] == "RSA"
                && key["use"].as_str().is_none_or(|v| v == "sig")
                && key["alg"].as_str().is_none_or(|v| v == "RS256")
        });
    let key = candidates.next().ok_or_else(forbidden)?;
    if candidates.next().is_some() {
        return Err(forbidden());
    }
    let n = decode(key["n"].as_str().ok_or_else(forbidden)?)?;
    let e = decode(key["e"].as_str().ok_or_else(forbidden)?)?;
    let signed = format!("{}.{}", parts[0], parts[1]);
    signature::RsaPublicKeyComponents { n: &n, e: &e }
        .verify(
            &signature::RSA_PKCS1_2048_8192_SHA256,
            signed.as_bytes(),
            &decode(parts[2])?,
        )
        .map_err(|_| forbidden())?;
    let claims: Value = serde_json::from_slice(&decode(parts[1])?).map_err(|_| forbidden())?;
    let audiences = match &claims["aud"] {
        Value::String(s) => vec![s.as_str()],
        Value::Array(values) => values
            .iter()
            .map(|v| v.as_str().ok_or_else(forbidden))
            .collect::<Result<Vec<_>>>()?,
        _ => return Err(forbidden()),
    };
    let now = Utc::now().timestamp();
    let expires = claims["exp"].as_i64().ok_or_else(forbidden)?;
    let issued = claims["iat"].as_i64().ok_or_else(forbidden)?;
    let subject = claims["sub"].as_str().ok_or_else(forbidden)?;
    if claims["iss"].as_str() != Some(issuer)
        || !audiences.contains(&client_id)
        || (audiences.len() > 1 && claims["azp"].as_str() != Some(client_id))
        || claims["azp"].as_str().is_some_and(|azp| azp != client_id)
        || claims["nonce"].as_str() != Some(nonce)
        || expires <= now
        || issued > now + 60
        || issued < now - 600
        || claims["nbf"].as_i64().is_some_and(|v| v > now + 60)
        || subject.is_empty()
        || subject.len() > 255
        || !subject.is_ascii()
        || subject.chars().any(char::is_control)
    {
        return Err(forbidden());
    }
    Ok(claims)
}

fn mapped_claim<'a>(
    settings: &Value,
    claims: &'a Value,
    key: &str,
    default: &str,
) -> Option<&'a Value> {
    let field = settings[key].as_str().unwrap_or(default);
    if field.is_empty() {
        None
    } else if field.starts_with('/') {
        claims.pointer(field)
    } else {
        claims.get(field)
    }
}

type IdentityFields = (String, String, HashMap<String, Vec<String>>);

fn oauth2_identity(settings: &Value, profile: &Value) -> Result<IdentityFields> {
    let value = mapped_claim(settings, profile, "subject_field", "id").ok_or_else(forbidden)?;
    let subject = value
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.as_u64().map(|n| n.to_string()))
        .filter(|s| !s.trim().is_empty() && s.len() <= 255 && !s.chars().any(char::is_control))
        .ok_or_else(forbidden)?;
    let text = |key, default| {
        mapped_claim(settings, profile, key, default)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| {
                !s.is_empty() && s.chars().count() <= 200 && !s.chars().any(char::is_control)
            })
    };
    let username = text("username_field", "username")
        .unwrap_or(&subject)
        .to_owned();
    let mut attrs = HashMap::new();
    if let Some(name) = text("name_field", "name") {
        attrs.insert("displayName".to_owned(), vec![name.to_owned()]);
    }
    if let Some(email) = mapped_claim(settings, profile, "email_field", "email")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| crate::mail::address(s))
    {
        attrs.insert("mail".to_owned(), vec![email.to_owned()]);
    }
    if let Some(student_no) = mapped_claim(settings, profile, "student_no_field", "")
        .and_then(Value::as_str)
        .filter(|s| !s.chars().any(char::is_control))
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 200)
    {
        attrs.insert("employeeNumber".to_owned(), vec![student_no.to_owned()]);
    }
    Ok((subject, username, attrs))
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: String,
}

async fn callback(
    State(app): State<Arc<App>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<Callback>,
) -> Result<(HeaderMap, Redirect)> {
    let source = provider(&app, id).await?;
    if !source.enabled
        || !matches!(source.protocol.as_str(), "oidc" | "saml" | "oauth2")
        || (uri.path().contains("/auth/oauth2/") != (source.protocol == "oauth2"))
    {
        return Err(forbidden());
    }
    let cookie_name = format!("smartcourse_{}", flow_protocol(&source.protocol));
    let cookie = crate::auth::cookie_value(&headers, &cookie_name);
    if cookie != Some(query.state.as_str()) || query.code.is_empty() || query.code.len() > 4096 {
        return Err(forbidden());
    }
    let (verifier, nonce, return_to): (String, String, String) = sqlx::query_as("DELETE FROM oidc_login_flows WHERE state=$1 AND provider_id=$2 AND revision=$3 AND expires_at>now() RETURNING verifier,nonce,return_to")
        .bind(&query.state).bind(id).bind(source.revision).fetch_optional(&app.db).await?.ok_or_else(forbidden)?;
    let remember = crate::identity::remember_from_bound_state(&query.state, 64)?;
    let http = client()?;
    let oauth2 = source.protocol == "oauth2";
    let info = if oauth2 {
        source.settings.clone()
    } else {
        discovery(&http, &source.settings).await?
    };
    let client_id = required(&source.settings, "client_id")?;
    let secret = required(&source.settings, "client_secret")?;
    let callback = callback_url(&app, &source);
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", query.code.as_str()),
        ("redirect_uri", callback.as_str()),
        ("code_verifier", verifier.as_str()),
    ];
    let mut request = http
        .post(required(&info, "token_endpoint")?)
        .header("accept", "application/json");
    if token_auth_method(&source.settings)? == "client_secret_post" {
        form.push(("client_id", client_id));
        form.push(("client_secret", secret));
    } else {
        let encode =
            |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
        request = request.basic_auth(encode(client_id), Some(encode(secret)));
    }
    let response = request
        .form(&form)
        .send()
        .await
        .map_err(crate::identity::upstream_error)?;
    let token = crate::identity::identity_json(response).await?;
    let (subject, label, attrs, verified_email) = if oauth2 {
        if !token["token_type"]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case("Bearer"))
        {
            return Err(forbidden());
        }
        let access_token = token["access_token"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 20000
                    && !s.chars().any(|c| c.is_control() || c.is_whitespace())
            })
            .ok_or_else(forbidden)?;
        let response = http
            .get(required(&info, "userinfo_endpoint")?)
            .bearer_auth(access_token)
            .header("accept", "application/json")
            .send()
            .await
            .map_err(crate::identity::upstream_error)?;
        let profile = crate::identity::identity_json(response).await?;
        let (subject, label, attrs) = oauth2_identity(&source.settings, &profile)?;
        (subject, label, attrs, None)
    } else {
        let response = http
            .get(required(&info, "jwks_uri")?)
            .send()
            .await
            .map_err(crate::identity::upstream_error)?;
        let keys = crate::identity::identity_json(response).await?;
        let claims = validate_token(
            required(&token, "id_token")?,
            &keys,
            required(&source.settings, "issuer")?,
            client_id,
            &nonce,
        )?;
        let subject = claims["sub"].as_str().ok_or_else(forbidden)?.to_owned();
        let mut attrs = HashMap::new();
        for (claim, field) in [
            ("name", "displayName"),
            ("email", "mail"),
            ("phone_number", "phone"),
            ("student_no", "employeeNumber"),
            ("department", "departmentNumber"),
        ] {
            if claim == "email" && claims["email_verified"] != true {
                continue;
            }
            if let Some(value) = claims[claim]
                .as_str()
                .filter(|s| s.chars().count() <= 200 && !s.chars().any(char::is_control))
            {
                attrs.insert(field.to_owned(), vec![value.to_owned()]);
            }
        }
        let label = claims["preferred_username"]
            .as_str()
            .filter(|s| s.len() <= 200 && !s.chars().any(char::is_control))
            .unwrap_or(&subject)
            .to_owned();
        let verified_email = attrs
            .get("mail")
            .and_then(|v| v.first())
            .filter(|s| crate::mail::address(s))
            .cloned();
        (subject, label, attrs, verified_email)
    };
    // Federated providers share the reserved account namespace. A provider's
    // immutable subject identifies its account, independently of names or email.
    let namespace = format!("oidc:{id}");
    let account = format!("{namespace}:{}", URL_SAFE_NO_PAD.encode(subject));
    let current = provider(&app, id).await?;
    if current.revision != source.revision || !current.enabled {
        return Err(forbidden());
    }
    let user =
        crate::identity::upsert_account(&app, &account, &namespace, &label, attrs, "refresh")
            .await?;
    if let Some(email) = verified_email {
        sqlx::query("UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1 AND email=$2")
            .bind(user.id)
            .bind(email)
            .execute(&app.db)
            .await?;
    }
    let (headers, _) = crate::identity::session(&app, user, &headers, remember).await?;
    Ok((
        headers,
        Redirect::to(&crate::identity::cas_return_to(Some(&return_to))),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oauth2_maps_stable_identity_separately_from_name() {
        let settings = json!({"subject_field":"/account/id","username_field":"login"});
        let profile = json!({"account":{"id":42},"login":"student","name":"同名用户"});
        let (subject, username, attrs) = oauth2_identity(&settings, &profile).unwrap();
        assert_eq!(subject, "42");
        assert_eq!(username, "student");
        assert_eq!(attrs["displayName"], vec!["同名用户".to_owned()]);
        assert!(!attrs.contains_key("mail"));
        assert!(oauth2_identity(&settings, &json!({"login":"student"})).is_err());
        assert!(oauth2_identity(&settings, &json!({"account":{"id":true}})).is_err());
    }

    #[test]
    fn oauth2_student_number_is_opt_in_and_preserves_string_identity() {
        let profile = json!({
            "id":"0012345", "username":"0012345", "displayName":"测试用户",
            "email":"student@example.invalid", "email_verified":false
        });
        let (subject, username, attrs) = oauth2_identity(
            &json!({"name_field":"displayName","student_no_field":"username"}),
            &profile,
        )
        .unwrap();
        assert_eq!(subject, "0012345");
        assert_eq!(username, "0012345");
        assert_eq!(attrs["displayName"], vec!["测试用户".to_owned()]);
        assert_eq!(attrs["employeeNumber"], vec!["0012345".to_owned()]);

        for setting in [
            json!({}),
            json!({"student_no_field":""}),
            json!({"student_no_field":"absent"}),
        ] {
            let (_, _, attrs) = oauth2_identity(&setting, &profile).unwrap();
            assert!(!attrs.contains_key("employeeNumber"));
        }
        let settings = json!({"student_no_field":"/attributes/number"});
        let profile = json!({"id":"stable", "attributes":{"number":" 0007 "}});
        let (subject, _, attrs) = oauth2_identity(&settings, &profile).unwrap();
        assert_eq!(subject, "stable");
        assert_eq!(attrs["employeeNumber"], vec!["0007".to_owned()]);
        for value in [
            json!(""),
            json!(" "),
            json!("bad\nnumber"),
            json!(7),
            json!(null),
            json!("x".repeat(201)),
        ] {
            let (_, _, attrs) = oauth2_identity(
                &settings,
                &json!({"id":"stable","attributes":{"number":value}}),
            )
            .unwrap();
            assert!(!attrs.contains_key("employeeNumber"));
        }
    }

    #[test]
    fn oauth2_student_number_mapping_uses_existing_validation_bounds() {
        let mut settings = json!({
            "authorization_endpoint":"https://identity.example.invalid/authorize",
            "token_endpoint":"https://identity.example.invalid/token",
            "userinfo_endpoint":"https://identity.example.invalid/userinfo",
            "client_id":"synthetic","client_secret":"synthetic",
            "subject_field":"id"
        });
        assert!(validate_settings("oauth2", &settings).is_ok());
        for value in [json!(""), json!("username"), json!("/attributes/number")] {
            settings["student_no_field"] = value;
            assert!(validate_settings("oauth2", &settings).is_ok());
        }
        for value in [
            json!(true),
            json!(null),
            json!("x".repeat(1025)),
            json!("bad\nfield"),
        ] {
            settings["student_no_field"] = value;
            assert!(validate_settings("oauth2", &settings).is_err());
        }
    }

    #[test]
    fn authorization_endpoint_preserves_routing_but_rejects_flow_parameters() {
        assert!(authorization_endpoint("https://identity.example/authorize?tenant=school").is_ok());
        for name in [
            "state",
            "client_id",
            "response_type",
            "response_mode",
            "redirect_uri",
            "code_challenge",
            "code_challenge_method",
            "scope",
            "nonce",
            "kc_idp_hint",
            "%73tate",
        ] {
            assert!(
                authorization_endpoint(&format!("https://identity.example/authorize?{name}=x"))
                    .is_err()
            );
        }
    }

    #[test]
    fn token_auth_method_accepts_only_supported_values() {
        assert_eq!(
            token_auth_method(&json!({})).unwrap(),
            "client_secret_basic"
        );
        assert_eq!(
            token_auth_method(&json!({"token_auth_method":"client_secret_post"})).unwrap(),
            "client_secret_post"
        );
        for value in [json!(null), json!(true), json!("unsupported")] {
            assert!(token_auth_method(&json!({"token_auth_method":value})).is_err());
        }
    }

    #[test]
    fn federation_rejects_insecure_and_invalid_urls() {
        assert!(endpoint("https://identity.example/realms/school").is_ok());
        assert!(endpoint("http://identity.example").is_err());
        assert!(endpoint("https://user:secret@identity.example").is_err());
        assert!(
            validate_token(
                "a.b.c",
                &json!({}),
                "https://identity.example",
                "app",
                "nonce"
            )
            .is_err()
        );
    }
}
