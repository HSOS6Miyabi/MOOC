use crate::runtime_settings::{self, RuntimeSettings};
use crate::{
    App,
    auth::User,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{OriginalUri, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::Redirect,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

const MAX_IDENTITY_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn upstream_error(error: reqwest::Error) -> crate::domain::Error {
    tracing::warn!(error = %error.without_url(), "identity provider request failed");
    crate::domain::Error(StatusCode::BAD_GATEWAY, "认证服务暂不可用".into())
}

pub(crate) fn http_client(timeout: std::time::Duration) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    if let Ok(path) = std::env::var("IDENTITY_CA_FILE") {
        let pem = std::fs::read(path).map_err(anyhow::Error::from)?;
        let certificate = reqwest::Certificate::from_pem(&pem).map_err(anyhow::Error::from)?;
        builder = builder.add_root_certificate(certificate);
    }
    builder.build().map_err(upstream_error)
}

pub(crate) async fn identity_response(mut response: reqwest::Response) -> Result<Vec<u8>> {
    if !response.status().is_success() {
        tracing::warn!(status = %response.status(), "identity provider returned an unsuccessful status");
        return Err(crate::domain::Error(
            StatusCode::BAD_GATEWAY,
            "认证服务响应异常".into(),
        ));
    }
    let too_large =
        || crate::domain::Error(StatusCode::BAD_GATEWAY, "认证服务响应超过大小限制".into());
    if response
        .content_length()
        .is_some_and(|size| size > MAX_IDENTITY_RESPONSE_BYTES as u64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(upstream_error)? {
        if chunk.len() > MAX_IDENTITY_RESPONSE_BYTES.saturating_sub(bytes.len()) {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(crate) async fn identity_json(response: reqwest::Response) -> Result<Value> {
    serde_json::from_slice(&identity_response(response).await?)
        .map_err(|_| crate::domain::Error(StatusCode::BAD_GATEWAY, "认证服务响应格式无效".into()))
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/options", get(options))
        .route("/auth/ldap", post(ldap_login))
        .route("/auth/cas", get(cas_start))
        .route("/auth/cas/callback", get(cas_callback))
        .route("/auth/cas/callback/{source}", get(cas_source_callback))
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CasSource {
    id: String,
    label: String,
    url: String,
    #[serde(default = "enabled_by_default")]
    enabled: bool,
    #[serde(default = "default_validation_path")]
    validation_path: String,
    #[serde(default)]
    attributes: HashMap<String, String>,
}

fn enabled_by_default() -> bool {
    true
}

fn default_validation_path() -> String {
    "p3/serviceValidate".into()
}

fn parse_sources(raw: &str) -> anyhow::Result<Vec<CasSource>> {
    let sources: Vec<CasSource> = if raw.trim().is_empty() {
        Vec::new()
    } else {
        serde_json::from_str(raw)?
    };
    let mut ids = HashSet::new();
    anyhow::ensure!(sources.len() <= 20, "too many CAS sources");
    for source in &sources {
        anyhow::ensure!(
            !source.id.is_empty()
                && source.id.len() <= 40
                && source.id != "default"
                && source.id != "legacy"
                && source
                    .id
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
                && ids.insert(&source.id),
            "invalid or duplicate CAS source ID"
        );
        anyhow::ensure!(
            !source.label.trim().is_empty()
                && source.label.chars().count() <= 80
                && !source.label.chars().any(char::is_control),
            "invalid CAS source label"
        );
        validate_source(source)?;
    }
    Ok(sources)
}

fn validate_source(source: &CasSource) -> anyhow::Result<()> {
    let url = url::Url::parse(&source.url)?;
    anyhow::ensure!(
        matches!(url.scheme(), "https" | "http")
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && source.url.len() <= 2048,
        "invalid CAS base URL"
    );
    anyhow::ensure!(
        matches!(
            source.validation_path.trim_start_matches('/'),
            "validate" | "serviceValidate" | "p3/serviceValidate"
        ),
        "invalid CAS validation path"
    );
    anyhow::ensure!(
        source.attributes.iter().all(|(key, value)| {
            matches!(
                key.as_str(),
                "displayName" | "mail" | "employeeNumber" | "departmentNumber" | "phone"
            ) && !value.trim().is_empty()
                && value.len() <= 200
        }),
        "invalid CAS attribute mapping"
    );
    Ok(())
}

pub(crate) fn normalize_cas_sources(raw: &str) -> Result<String> {
    if raw.len() > 65536 {
        return Err(bad("CAS 认证源配置过长"));
    }
    let sources = parse_sources(raw).map_err(|_| bad("CAS 认证源配置无效"))?;
    serde_json::to_string(&sources).map_err(|error| anyhow::Error::from(error).into())
}

fn cas_sources(config: &RuntimeSettings) -> Vec<CasSource> {
    let mut sources = match parse_sources(&config.text("CAS_SOURCES_JSON")) {
        Ok(sources) => sources,
        Err(_) => {
            tracing::warn!("Invalid independent CAS provider configuration");
            Vec::new()
        }
    };
    let url = config.text("CAS_URL");
    if !url.trim().is_empty() {
        let source = CasSource {
            id: "default".into(),
            label: "统一身份认证登录".into(),
            url,
            enabled: true,
            validation_path: config.text("CAS_VALIDATION_PATH"),
            attributes: field_mappings(config, "CAS")
                .into_iter()
                .map(|(key, value)| (key.to_string(), value))
                .collect(),
        };
        if validate_source(&source).is_ok() {
            sources.insert(0, source);
        } else {
            tracing::warn!("Invalid default CAS provider configuration");
        }
    }
    sources
}

pub async fn service_status(app: &App) -> Result<(bool, bool, String)> {
    let config = runtime_settings::load(app).await?;
    Ok((
        cas_sources(&config).iter().any(|source| source.enabled),
        !config.text("LDAP_URL").trim().is_empty(),
        config.text("IDENTITY_SYNC_MODE"),
    ))
}

async fn options(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let config = runtime_settings::load(&app).await?;
    let sources = cas_sources(&config);
    let enabled: Vec<_> = sources.iter().filter(|source| source.enabled).collect();
    let cas = !enabled.is_empty();
    let ldap = !config.text("LDAP_URL").trim().is_empty();
    let providers = crate::federation::public_sources(&app).await?;
    let local: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM local_credentials)")
        .fetch_one(&app.db)
        .await?;
    let mut options = json!({"cas":cas,"ldap":ldap,"local":local,"providers":providers});
    if enabled.iter().any(|source| source.id != "default") {
        let entries: Vec<_> = enabled
            .iter()
            .map(|source| json!({"id":source.id,"label":source.label}))
            .collect();
        options["cas_sources"] = json!(entries);
    }
    let mut appearances = crate::branding::sso_appearances(&app).await?;
    let mut allowed = HashSet::new();
    for source in enabled {
        allowed.insert(format!("cas:{}", source.id));
    }
    if let Some(providers) = options["providers"].as_array() {
        for provider in providers {
            if provider["protocol"] != "ldap"
                && let Some(id) = provider["id"].as_str()
            {
                allowed.insert(format!("federation:{id}"));
            }
        }
    }
    appearances.retain(|key, _| allowed.contains(key));
    if !appearances.is_empty() {
        options["appearances"] = Value::Object(appearances);
    }
    options["passkey_login"] = json!(crate::passkey_login::available(&app, &headers));
    options["remember_login_supported"] = json!(true);
    Ok(Json(options))
}

// Omission preserves the historical persistent session. The preference is
// never used as authentication authority or as a credential.
pub(crate) fn remember_login_from_body(body: &Value) -> Result<Option<bool>> {
    match body.get("remember_login") {
        None => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        _ => Err(bad("记住登录参数无效")),
    }
}

// Only for server-generated random flow values, recorded unchanged in the
// existing durable login-flow row and compared against the browser state.
pub(crate) fn remember_state(random: String, remember: Option<bool>) -> String {
    match remember {
        None => random,
        Some(true) => format!("r1_{random}"),
        Some(false) => format!("r0_{random}"),
    }
}

// Call only after the exact server-stored row has been consumed using its
// original state, browser cookie, provider/revision, and expiry checks.
pub(crate) fn remember_from_bound_state(state: &str, hex_len: usize) -> Result<bool> {
    let (remember, random) = if let Some(value) = state.strip_prefix("r1_") {
        (true, value)
    } else if let Some(value) = state.strip_prefix("r0_") {
        (false, value)
    } else {
        (true, state)
    };
    if random.len() != hex_len || !random.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(forbidden());
    }
    Ok(remember)
}

fn browser_session_hours(configured: i32, remember: bool) -> i32 {
    if remember {
        configured
    } else {
        configured.min(24)
    }
}

pub(crate) fn browser_session_cookie(
    token: &str,
    max_age_seconds: i64,
    secure: &str,
    remember: bool,
) -> String {
    if remember {
        format!(
            "smartcourse_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_seconds}{secure}"
        )
    } else {
        // Session restore can retain a browser-session cookie; the server-side
        // expiry remains authoritative and is capped for an explicit opt-out.
        format!("smartcourse_session={token}; Path=/; HttpOnly; SameSite=Lax{secure}")
    }
}

pub async fn session(
    app: &App,
    user: User,
    request_headers: &HeaderMap,
    remember: bool,
) -> Result<(HeaderMap, Json<Value>)> {
    let policy = crate::security::load(app).await?;
    let mut connection = app.db.begin().await?;
    let result = session_on(
        app,
        user,
        request_headers,
        &mut connection,
        policy.session_hours,
        remember,
    )
    .await?;
    connection.commit().await?;
    Ok(result)
}

pub(crate) async fn session_on(
    app: &App,
    user: User,
    request_headers: &HeaderMap,
    connection: &mut sqlx::PgConnection,
    session_hours: i32,
    remember: bool,
) -> Result<(HeaderMap, Json<Value>)> {
    session_with_login_key_on(
        app,
        user,
        request_headers,
        connection,
        session_hours,
        None,
        remember,
    )
    .await
}

pub(crate) async fn session_with_login_key_on(
    app: &App,
    user: User,
    request_headers: &HeaderMap,
    connection: &mut sqlx::PgConnection,
    session_hours: i32,
    login_passkey_id: Option<Uuid>,
    remember: bool,
) -> Result<(HeaderMap, Json<Value>)> {
    let session_hours = browser_session_hours(session_hours, remember);
    tracing::debug!(user_id=%user.id, stage="session_token", "creating authentication session");
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    tracing::debug!(user_id=%user.id, stage="session_pool", pool_size=app.db.size(), pool_idle=app.db.num_idle(), "acquiring session database connection");
    let enabled: bool = sqlx::query_scalar("SELECT enabled FROM users WHERE id=$1 FOR UPDATE")
        .bind(user.id)
        .fetch_optional(&mut *connection)
        .await?
        .ok_or_else(forbidden)?;
    if !enabled {
        return Err(forbidden());
    }
    tracing::debug!(user_id=%user.id, stage="session_insert", "persisting authentication session");
    sqlx::query(
        "INSERT INTO sessions(token,user_id,expires_at,ip,user_agent,login_method,primary_authenticated_at,login_passkey_id,remember_login) VALUES($1,$2,now()+make_interval(hours=>$3),$4,$5,$6,now(),$7,$8)",
    )
    .bind(&token)
    .bind(user.id)
    .bind(session_hours)
    .bind(crate::security::session_ip(request_headers))
    .bind(crate::security::session_agent(request_headers))
    .bind(crate::security::session_method(request_headers))
    .bind(login_passkey_id)
    .bind(remember)
    .execute(&mut *connection)
    .await?;
    tracing::debug!(user_id=%user.id, stage="session_cookie", "issuing authentication cookie");
    let secure = if app.allowed_origins.secure_request(request_headers) {
        "; Secure"
    } else {
        ""
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        "set-cookie",
        HeaderValue::from_str(&browser_session_cookie(
            &token,
            i64::from(session_hours) * 3600,
            secure,
            remember,
        ))
        .map_err(|_| bad("会话创建失败"))?,
    );
    headers.insert("cache-control", HeaderValue::from_static("no-store"));
    Ok((headers, Json(json!({"user":user}))))
}

pub(crate) async fn directory(
    config: &RuntimeSettings,
    username: &str,
    password: Option<&str>,
) -> anyhow::Result<HashMap<String, Vec<String>>> {
    use ldap3::{LdapConnAsync, LdapConnSettings, Scope, SearchEntry};
    let address = config.text("LDAP_URL");
    anyhow::ensure!(!address.trim().is_empty(), "LDAP is not configured");
    let insecure = config.flag("LDAP_ALLOW_INSECURE");
    let starttls = !address.starts_with("ldaps://") && !insecure;
    let settings = LdapConnSettings::new()
        .set_conn_timeout(std::time::Duration::from_secs(10))
        .set_starttls(starttls);
    let (connection, mut ldap) = LdapConnAsync::with_settings(settings, &address).await?;
    ldap3::drive!(connection);
    let bind_dn = config.text("LDAP_BIND_DN");
    let bind_password = config.text("LDAP_BIND_PASSWORD");
    anyhow::ensure!(
        bind_dn.is_empty() == bind_password.is_empty(),
        "LDAP bind credentials incomplete"
    );
    ldap.simple_bind(&bind_dn, &bind_password)
        .await?
        .success()?;
    let login_attribute = config.text("LDAP_USER_ATTRIBUTE");
    let identity_attribute = config.text("LDAP_IDENTITY_ATTRIBUTE");
    let cas_attribute = config.text("LDAP_CAS_ATTRIBUTE");
    let attribute = if password.is_some() || cas_attribute.is_empty() {
        login_attribute
    } else {
        cas_attribute
    };
    anyhow::ensure!(
        !attribute.is_empty()
            && attribute
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-'),
        "invalid LDAP attribute"
    );
    let filter = format!("({}={})", attribute, ldap3::ldap_escape(username));
    let mappings = field_mappings(config, "LDAP");
    let mut requested = vec![attribute.as_str(), identity_attribute.as_str(), "uid", "cn"];
    for (_, source) in &mappings {
        if !requested.contains(&source.as_str()) {
            requested.push(source);
        }
    }
    let (entries, _) = ldap
        .search(
            &config.text("LDAP_BASE_DN"),
            Scope::Subtree,
            &filter,
            requested,
        )
        .await?
        .success()?;
    anyhow::ensure!(entries.len() == 1, "LDAP identity not found or ambiguous");
    let entry = SearchEntry::construct(entries.into_iter().next().unwrap());
    if let Some(password) = password {
        anyhow::ensure!(!password.is_empty(), "empty password");
        ldap.simple_bind(&entry.dn, password).await?.success()?;
    }
    ldap.unbind().await?;
    let canonical = entry
        .attrs
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(&identity_attribute))
        .and_then(|(_, v)| v.first())
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("LDAP stable identity attribute missing"))?;
    let mut attrs = normalize_fields(entry.attrs, config, "LDAP");
    attrs.insert("_username".into(), vec![canonical]);
    Ok(attrs)
}

fn field_mappings(config: &RuntimeSettings, prefix: &str) -> Vec<(&'static str, String)> {
    [
        ("displayName", "DISPLAY_NAME_ATTRIBUTE", "displayName"),
        ("mail", "EMAIL_ATTRIBUTE", "mail"),
        ("phone", "PHONE_ATTRIBUTE", "telephoneNumber"),
        ("employeeNumber", "STUDENT_NO_ATTRIBUTE", "employeeNumber"),
        (
            "departmentNumber",
            "DEPARTMENT_ATTRIBUTE",
            "departmentNumber",
        ),
    ]
    .into_iter()
    .map(|(target, key, _)| (target, config.text(&format!("{prefix}_{key}"))))
    .collect()
}
fn normalize_fields(
    mut attrs: HashMap<String, Vec<String>>,
    config: &RuntimeSettings,
    prefix: &str,
) -> HashMap<String, Vec<String>> {
    for (target, source) in field_mappings(config, prefix) {
        if let Some(value) = attrs
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(&source))
            .map(|(_, v)| v.clone())
        {
            attrs.insert(target.into(), value);
        }
    }
    attrs
}

fn cas_attributes(xml: &str, source: &CasSource) -> anyhow::Result<HashMap<String, Vec<String>>> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut active: Option<(String, String, usize)> = None;
    let mut named_attrs: HashMap<String, Vec<String>> = HashMap::new();
    let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
    loop {
        match reader.read_event()? {
            Event::Start(event) => {
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                stack.push(name.clone());
                if stack.len() == 4
                    && stack[0] == "serviceResponse"
                    && stack[1] == "authenticationSuccess"
                    && stack[2] == "attributes"
                    && name != "userAttributes"
                {
                    active = Some((name, String::new(), stack.len()));
                } else if stack.len() == 5
                    && stack[0] == "serviceResponse"
                    && stack[1] == "authenticationSuccess"
                    && stack[2] == "attributes"
                    && stack[3] == "userAttributes"
                {
                    let mut key = name.clone();
                    if name == "attribute" {
                        key.clear();
                        for attribute in event.attributes() {
                            let attribute = attribute?;
                            if attribute.key.as_ref() == b"name" {
                                key = attribute
                                    .decode_and_unescape_value(reader.decoder())?
                                    .into_owned();
                            }
                        }
                    }
                    if !key.is_empty() {
                        active = Some((key, String::new(), stack.len()));
                    }
                }
            }
            Event::End(_) => {
                if active
                    .as_ref()
                    .is_some_and(|(_, _, depth)| *depth == stack.len())
                {
                    let (key, value, _) = active.take().unwrap();
                    let destination = if stack.len() == 5 {
                        &mut named_attrs
                    } else {
                        &mut attrs
                    };
                    destination
                        .entry(key)
                        .or_default()
                        .push(value.trim().into());
                }
                stack.pop();
            }
            Event::Text(text) => {
                if let Some((_, value, _)) = &mut active {
                    let decoded = reader.decoder().decode(text.as_ref())?;
                    value.push_str(&quick_xml::escape::unescape(&decoded)?);
                }
            }
            Event::CData(text) => {
                if let Some((_, value, _)) = &mut active {
                    value.push_str(&reader.decoder().decode(text.as_ref())?);
                }
            }
            Event::GeneralRef(reference) => {
                if let Some((_, value, _)) = &mut active {
                    let decoded = reader.decoder().decode(reference.as_ref())?;
                    value.push_str(&quick_xml::escape::unescape(&format!("&{decoded};"))?);
                }
            }
            Event::DocType(_) => anyhow::bail!("CAS XML must not contain a document type"),
            Event::Eof => break,
            _ => {}
        }
    }
    attrs.extend(named_attrs);
    attrs.remove("_username");
    for (target, aliases) in [
        ("displayName", &["displayName", "cn", "name"][..]),
        ("mail", &["mail", "email"][..]),
        (
            "employeeNumber",
            &["employeeNumber", "studentNo", "studentNumber"][..],
        ),
        (
            "departmentNumber",
            &["departmentNumber", "department", "ou"][..],
        ),
        ("phone", &["phone", "telephoneNumber", "mobile"][..]),
    ] {
        let value = source
            .attributes
            .get(target)
            .and_then(|name| attrs.get(name))
            .or_else(|| aliases.iter().find_map(|name| attrs.get(*name)))
            .cloned();
        if let Some(value) = value {
            attrs.insert(target.into(), value);
        }
    }
    Ok(attrs)
}

fn parse_cas_response(
    body: &str,
    source: &CasSource,
) -> Result<(String, HashMap<String, Vec<String>>)> {
    if body.len() > 65536 || body.contains("<!DOCTYPE") {
        return Err(forbidden());
    }
    if source.validation_path.trim_start_matches('/') == "validate" {
        let mut lines = body.lines();
        if lines.next() != Some("yes") {
            return Err(forbidden());
        }
        let username = lines
            .next()
            .filter(|name| !name.trim().is_empty())
            .ok_or_else(forbidden)?;
        return Ok((username.to_string(), HashMap::new()));
    }
    #[derive(Deserialize)]
    #[serde(rename = "serviceResponse")]
    struct CasEnvelope {
        #[serde(rename = "authenticationSuccess")]
        success: Option<CasSuccess>,
        #[serde(rename = "authenticationFailure")]
        failure: Option<serde::de::IgnoredAny>,
    }
    #[derive(Deserialize)]
    struct CasSuccess {
        user: String,
    }
    let envelope: CasEnvelope = quick_xml::de::from_str(body).map_err(|_| forbidden())?;
    if envelope.failure.is_some() {
        return Err(forbidden());
    }
    let username = envelope.success.ok_or_else(forbidden)?.user;
    let attrs = cas_attributes(body, source).map_err(|_| forbidden())?;
    Ok((username, attrs))
}

async fn upsert(
    app: &App,
    username: &str,
    attrs: HashMap<String, Vec<String>>,
    source: Option<&str>,
    sync_mode: &str,
) -> Result<User> {
    let username = attrs
        .get("_username")
        .and_then(|v| v.first())
        .map(String::as_str)
        .unwrap_or(username);
    if username.eq_ignore_ascii_case("admin")
        || username.trim().is_empty()
        || username.len() > 200
        || username.chars().any(char::is_control)
        || (source.is_none()
            && ["cas:", "local:", "ldap:", "oidc:"]
                .iter()
                .any(|prefix| username.to_ascii_lowercase().starts_with(prefix)))
    {
        return Err(forbidden());
    }
    let account = source.map_or_else(
        || username.to_string(),
        |source| format!("cas:{source}:{username}"),
    );
    let identity_source = source.unwrap_or("legacy");
    let username = username.to_owned();
    upsert_account(app, &account, identity_source, &username, attrs, sync_mode).await
}

pub(crate) async fn upsert_account(
    app: &App,
    account: &str,
    identity_source: &str,
    username: &str,
    attrs: HashMap<String, Vec<String>>,
    sync_mode: &str,
) -> Result<User> {
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187, 32)")
        .execute(&mut *tx)
        .await?;
    let alias: Option<User> = sqlx::query_as("SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id FROM identity_aliases a JOIN users u ON u.id=a.user_id WHERE a.account_name=$1 AND a.identity_source=$2")
        .bind(account).bind(identity_source).fetch_optional(&mut *tx).await?;
    if let Some(user) = alias {
        tx.commit().await?;
        return Ok(user);
    }
    let field = |key: &str| {
        attrs
            .get(key)
            .and_then(|v| v.first())
            .cloned()
            .unwrap_or_default()
    };
    let mut name = field("displayName");
    if name.is_empty() {
        name = field("cn");
    }
    if !["refresh", "fill_missing", "preserve"].contains(&sync_mode) {
        return Err(bad("IDENTITY_SYNC_MODE 配置无效"));
    }
    let user=sqlx::query_as::<_,User>("INSERT INTO users(id,username,display_name,email,student_no,department,external_id,identity_source,phone) VALUES($1,$2,COALESCE(NULLIF($3,''),$8),$4,$5,$6,$2,$9,$10) ON CONFLICT(username) DO UPDATE SET display_name=CASE WHEN 'display_name'=ANY(users.profile_overrides) OR $7='preserve' THEN users.display_name WHEN $7='fill_missing' THEN CASE WHEN users.display_name='' AND $3<>'' THEN EXCLUDED.display_name ELSE users.display_name END ELSE CASE WHEN $3='' THEN users.display_name ELSE EXCLUDED.display_name END END,email=CASE WHEN 'email'=ANY(users.profile_overrides) OR $7='preserve' THEN users.email WHEN $7='fill_missing' THEN CASE WHEN users.email='' AND EXCLUDED.email<>'' THEN EXCLUDED.email ELSE users.email END ELSE CASE WHEN EXCLUDED.email='' THEN users.email ELSE EXCLUDED.email END END,student_no=CASE WHEN 'student_no'=ANY(users.profile_overrides) OR $7='preserve' THEN users.student_no WHEN $7='fill_missing' THEN CASE WHEN users.student_no='' AND EXCLUDED.student_no<>'' THEN EXCLUDED.student_no ELSE users.student_no END ELSE CASE WHEN EXCLUDED.student_no='' THEN users.student_no ELSE EXCLUDED.student_no END END,department=CASE WHEN 'department'=ANY(users.profile_overrides) OR $7='preserve' THEN users.department WHEN $7='fill_missing' THEN CASE WHEN users.department='' AND EXCLUDED.department<>'' THEN EXCLUDED.department ELSE users.department END ELSE CASE WHEN EXCLUDED.department='' THEN users.department ELSE EXCLUDED.department END END,phone=CASE WHEN 'phone'=ANY(users.profile_overrides) OR $7='preserve' THEN users.phone WHEN $7='fill_missing' AND users.phone<>'' THEN users.phone WHEN EXCLUDED.phone='' THEN users.phone ELSE EXCLUDED.phone END WHERE users.identity_source=EXCLUDED.identity_source AND users.enabled RETURNING id,username,display_name,email,student_no,department,platform_role,avatar_asset_id")
 .bind(Uuid::new_v4()).bind(account).bind(name).bind(field("mail")).bind(field("employeeNumber")).bind(field("departmentNumber")).bind(sync_mode).bind(username).bind(identity_source).bind(field("phone")).fetch_optional(&mut *tx).await?.ok_or_else(forbidden)?;
    tx.commit().await?;
    Ok(user)
}

async fn ldap_login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let remember = remember_login_from_body(&body)?.unwrap_or(true);
    let username = crate::domain::required(&body, "username")?;
    if username == "admin" {
        return Err(forbidden());
    }
    let password = crate::domain::required(&body, "password")?;
    let config = runtime_settings::load(&app).await?;
    if config.text("LDAP_URL").trim().is_empty() {
        return Err(forbidden());
    }
    let attrs = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        directory(&config, username, Some(password)),
    )
    .await
    .map_err(|_| crate::domain::bad("认证服务响应超时"))?
    .map_err(|_| crate::domain::invalid_login())?;
    let user = upsert(
        &app,
        username,
        attrs,
        None,
        &config.text("IDENTITY_SYNC_MODE").to_ascii_lowercase(),
    )
    .await?;
    session(&app, user, &headers, remember).await
}

#[derive(Deserialize, Default)]
struct CasStart {
    return_to: Option<String>,
    source: Option<String>,
    remember_login: Option<bool>,
}

pub(crate) fn cas_return_to(value: Option<&str>) -> String {
    let Some(path) = value else {
        return "/".into();
    };
    let Some(token) = path.strip_prefix("/join/") else {
        return "/".into();
    };
    if token.is_empty()
        || token.len() > 128
        || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return "/".into();
    }
    path.into()
}

async fn cas_start(
    State(app): State<Arc<App>>,
    OriginalUri(uri): OriginalUri,
    request_headers: HeaderMap,
    Query(query): Query<CasStart>,
) -> Result<(HeaderMap, Redirect)> {
    if request_headers.contains_key("origin")
        && app
            .allowed_origins
            .browser_origin(&request_headers)
            .is_none()
    {
        return Err(forbidden());
    }
    if let Some(target) = app.allowed_origins.canonical_redirect(
        &request_headers,
        uri.path_and_query()
            .map(|path| path.as_str())
            .unwrap_or("/"),
    ) {
        return Ok((HeaderMap::new(), Redirect::to(&target)));
    }
    let config = runtime_settings::load(&app).await?;
    let all_sources = cas_sources(&config);
    let sources: Vec<_> = all_sources.iter().filter(|s| s.enabled).collect();
    let source = if let Some(id) = query.source.as_deref() {
        sources.iter().find(|source| source.id == id)
    } else {
        sources
            .iter()
            .find(|source| source.id == "default")
            .or_else(|| {
                if sources.len() == 1 {
                    sources.first()
                } else {
                    None
                }
            })
    }
    .ok_or_else(|| bad("请选择有效的 CAS 认证源"))?;
    let random = remember_state(Uuid::new_v4().simple().to_string(), query.remember_login);
    let nonce = format!("{random}-{}", config.identity_revision());
    let return_to = cas_return_to(query.return_to.as_deref());
    let suffix = if source.id == "default" {
        String::new()
    } else {
        format!("/{}", source.id)
    };
    let mut service_url = url::Url::parse(&format!(
        "{}/api/v1/auth/cas/callback{suffix}",
        app.public_url.trim_end_matches('/')
    ))
    .map_err(|_| bad("PUBLIC_URL 配置无效"))?;
    service_url.query_pairs_mut().append_pair("state", &nonce);
    let service = service_url.to_string();
    sqlx::query("INSERT INTO login_flows(nonce,service_url,expires_at,source_id,return_to) VALUES($1,$2,now()+interval '5 minutes',$3,$4)").bind(&nonce).bind(&service).bind(&source.id).bind(&return_to).execute(&app.db).await?;
    let mut url = url::Url::parse(&format!("{}/login", source.url.trim_end_matches('/')))
        .map_err(|_| bad("CAS 地址无效"))?;
    url.query_pairs_mut().append_pair("service", &service);
    let mut headers = HeaderMap::new();
    let secure = if app.public_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    headers.insert("set-cookie",HeaderValue::from_str(&format!("smartcourse_cas={nonce}; Path=/api/v1/auth/cas; HttpOnly; SameSite=Lax; Max-Age=300{secure}")).map_err(|_|bad("登录状态创建失败"))?);
    Ok((headers, Redirect::to(url.as_str())))
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    ticket: String,
}
async fn cas_callback(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Result<(HeaderMap, Redirect)> {
    complete_cas(&app, &headers, query, "default").await
}

async fn cas_source_callback(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(source): Path<String>,
    Query(query): Query<Callback>,
) -> Result<(HeaderMap, Redirect)> {
    if source == "default" {
        return Err(forbidden());
    }
    complete_cas(&app, &headers, query, &source).await
}

async fn complete_cas(
    app: &App,
    headers: &HeaderMap,
    query: Callback,
    source_id: &str,
) -> Result<(HeaderMap, Redirect)> {
    let cookie = crate::auth::cookie_value(headers, "smartcourse_cas");
    if cookie != Some(query.state.as_str()) || query.ticket.is_empty() || query.ticket.len() > 4096
    {
        return Err(forbidden());
    }
    let config = runtime_settings::load(app).await?;
    if !query
        .state
        .ends_with(&format!("-{}", config.identity_revision()))
    {
        return Err(forbidden());
    }
    let flow: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM login_flows WHERE nonce=$1 AND source_id=$2 AND expires_at>now()  RETURNING service_url,return_to",
    )
    .bind(&query.state)
    .bind(source_id)
     .fetch_optional(&app.db)
    .await?;
    let (service, return_to) = flow.ok_or_else(forbidden)?;
    let random = query
        .state
        .split_once('-')
        .map(|(part, _)| part)
        .ok_or_else(forbidden)?;
    let remember = remember_from_bound_state(random, 32)?;
    let return_to = cas_return_to(Some(&return_to));
    let sources = cas_sources(&config);
    let source = sources
        .iter()
        .find(|source| source.enabled && source.id == source_id)
        .ok_or_else(forbidden)?;
    let endpoint = &source.validation_path;
    let response = http_client(std::time::Duration::from_secs(30))?
        .get(format!(
            "{}/{}",
            source.url.trim_end_matches('/'),
            endpoint.trim_start_matches('/')
        ))
        .query(&[
            ("service", service.as_str()),
            ("ticket", query.ticket.as_str()),
        ])
        .send()
        .await
        .map_err(upstream_error)?;
    let bytes = identity_response(response).await?;
    let xml = std::str::from_utf8(&bytes).map_err(|_| {
        crate::domain::Error(StatusCode::BAD_GATEWAY, "认证服务响应格式无效".into())
    })?;
    let (username, mut attrs) = parse_cas_response(xml, source)?;
    if username.eq_ignore_ascii_case("admin") || username.trim().is_empty() {
        return Err(forbidden());
    }
    if source.id == "default" && !config.text("LDAP_URL").trim().is_empty() {
        match tokio::time::timeout(
            std::time::Duration::from_secs(20),
            directory(&config, &username, None),
        )
        .await
        {
            Ok(Ok(directory)) => {
                for (key, value) in directory {
                    if attrs
                        .get(&key)
                        .is_none_or(|v| v.iter().all(|s| s.is_empty()))
                    {
                        attrs.insert(key, value);
                    }
                }
            }
            _ => tracing::warn!("LDAP profile enrichment unavailable"),
        }
    }
    if runtime_settings::load(app).await?.identity_revision() != config.identity_revision() {
        return Err(forbidden());
    }
    let namespace = (source.id != "default").then_some(source.id.as_str());
    let user = upsert(
        app,
        &username,
        attrs,
        namespace,
        &config.text("IDENTITY_SYNC_MODE").to_ascii_lowercase(),
    )
    .await?;
    let (headers, _) = session(app, user, headers, remember).await?;
    Ok((headers, Redirect::to(&return_to)))
}

pub(crate) async fn test_ldap(config: &RuntimeSettings) -> bool {
    use ldap3::{LdapConnAsync, LdapConnSettings, Scope};
    let address = config.text("LDAP_URL");
    if address.is_empty() || config.text("LDAP_BASE_DN").is_empty() {
        return false;
    }
    if config.text("LDAP_BIND_DN").is_empty() != config.text("LDAP_BIND_PASSWORD").is_empty() {
        return false;
    }
    let result = async {
        let settings = LdapConnSettings::new()
            .set_conn_timeout(std::time::Duration::from_secs(10))
            .set_starttls(!address.starts_with("ldaps://") && !config.flag("LDAP_ALLOW_INSECURE"));
        let (connection, mut ldap) = LdapConnAsync::with_settings(settings, &address).await?;
        ldap3::drive!(connection);
        ldap.simple_bind(
            &config.text("LDAP_BIND_DN"),
            &config.text("LDAP_BIND_PASSWORD"),
        )
        .await?
        .success()?;
        let (entries, _) = ldap
            .search(
                &config.text("LDAP_BASE_DN"),
                Scope::Base,
                "(objectClass=*)",
                vec!["1.1"],
            )
            .await?
            .success()?;
        ldap.unbind().await?;
        Ok::<bool, anyhow::Error>(entries.len() == 1)
    };
    matches!(
        tokio::time::timeout(std::time::Duration::from_secs(15), result).await,
        Ok(Ok(true))
    )
}

pub(crate) async fn test_cas(app: &App, config: &RuntimeSettings, source_id: Option<&str>) -> bool {
    let sources = cas_sources(config);
    let selected: Vec<_> = sources
        .iter()
        .filter(|source| source.enabled && source_id.is_none_or(|id| id == source.id))
        .collect();
    if selected.is_empty() {
        return false;
    }
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
    else {
        return false;
    };
    let checks = selected.into_iter().map(|source| {
        let client = &client;
        async move {
            let suffix = if source.id == "default" {
                String::new()
            } else {
                format!("/{}", source.id)
            };
            let service = format!(
                "{}/api/v1/auth/cas/callback{suffix}",
                app.public_url.trim_end_matches('/')
            );
            client
                .get(format!("{}/login", source.url.trim_end_matches('/')))
                .query(&[("service", service)])
                .send()
                .await
                .is_ok_and(|response| {
                    response.status().is_success() || response.status().is_redirection()
                })
        }
    });
    futures_util::future::join_all(checks)
        .await
        .into_iter()
        .all(|ok| ok)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remember_login_preserves_default_and_bounds_explicit_browser_session() {
        assert_eq!(remember_login_from_body(&json!({})).unwrap(), None);
        assert_eq!(
            remember_login_from_body(&json!({"remember_login":true})).unwrap(),
            Some(true)
        );
        assert_eq!(
            remember_login_from_body(&json!({"remember_login":false})).unwrap(),
            Some(false)
        );
        assert!(remember_login_from_body(&json!({"remember_login":"false"})).is_err());
        assert!(remember_login_from_body(&json!({"remember_login":null})).is_err());
        assert_eq!(browser_session_hours(720, true), 720);
        assert_eq!(browser_session_hours(720, false), 24);
        assert_eq!(browser_session_hours(8, false), 8);
        assert_eq!(
            browser_session_cookie("fixture", 2592000, "; Secure", true),
            "smartcourse_session=fixture; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure"
        );
        assert_eq!(
            browser_session_cookie("fixture", 86400, "; Secure", false),
            "smartcourse_session=fixture; Path=/; HttpOnly; SameSite=Lax; Secure"
        );
        assert_eq!(
            browser_session_cookie("fixture", 28800, "", false),
            "smartcourse_session=fixture; Path=/; HttpOnly; SameSite=Lax"
        );
        for len in [32, 64] {
            let random = "a".repeat(len);
            for preference in [None, Some(true), Some(false)] {
                let state = remember_state(random.clone(), preference);
                assert_eq!(
                    remember_from_bound_state(&state, len).unwrap(),
                    preference.unwrap_or(true)
                );
                if preference.is_none() {
                    assert_eq!(state, random);
                }
            }
            assert!(remember_from_bound_state(&format!("r2_{random}"), len).is_err());
            assert!(remember_from_bound_state(&format!("r0_{random}x"), len).is_err());
        }
    }

    #[test]
    fn casdoor_attributes_and_named_custom_fields() {
        let sources = parse_sources(r#"[{"id":"school","label":"School","url":"https://id.example/cas/org/app","attributes":{"employeeNumber":"studentId"}}]"#).unwrap();
        let xml = r#"<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas"><cas:authenticationSuccess><cas:user>student</cas:user><cas:attributes><cas:displayName>张三 &amp; 李四</cas:displayName><cas:email>student@example.test</cas:email><cas:phone>123456</cas:phone><cas:userAttributes><cas:attribute name="studentId">2026001</cas:attribute><cas:attribute name="department">计算机学院</cas:attribute></cas:userAttributes></cas:attributes></cas:authenticationSuccess></cas:serviceResponse>"#;
        let (user, attrs) = parse_cas_response(xml, &sources[0]).unwrap();
        assert_eq!(user, "student");
        assert_eq!(attrs["displayName"], ["张三 & 李四"]);
        assert_eq!(attrs["mail"], ["student@example.test"]);
        assert_eq!(attrs["employeeNumber"], ["2026001"]);
        assert_eq!(attrs["departmentNumber"], ["计算机学院"]);
        assert_eq!(attrs["phone"], ["123456"]);
        assert!(parse_cas_response("<cas:serviceResponse xmlns:cas=\"http://www.yale.edu/tp/cas\"><cas:authenticationFailure code=\"INVALID_TICKET\">invalid</cas:authenticationFailure></cas:serviceResponse>", &sources[0]).is_err());
    }

    #[test]
    fn cas_source_validation_and_cas1() {
        assert!(
            parse_sources(r#"[{"id":"default","label":"Invalid","url":"https://id.example/cas"}]"#)
                .is_err()
        );
        assert!(
            parse_sources(
                r#"[{"id":"a","label":"Invalid","url":"https://id.example/cas?secret=x"}]"#
            )
            .is_err()
        );
        let sources = parse_sources(r#"[{"id":"a","label":"CAS","url":"https://id.example/cas","validation_path":"validate"}]"#).unwrap();
        assert_eq!(
            parse_cas_response("yes\r\nstudent\r\n", &sources[0])
                .unwrap()
                .0,
            "student"
        );
        assert!(parse_cas_response("no\n\n", &sources[0]).is_err());
    }
}
