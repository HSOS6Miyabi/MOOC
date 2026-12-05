use crate::{
    App,
    auth::{self, User},
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue},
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

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/options", get(options))
        .route("/auth/ldap", post(ldap_login))
        .route("/auth/cas", get(cas_start))
        .route("/auth/cas/callback", get(cas_callback))
        .route("/auth/cas/callback/{source}", get(cas_source_callback))
        .route(
            "/admin/identity-settings",
            get(read_settings).put(save_settings),
        )
        .route("/admin/identity-settings/ldap-test", post(test_ldap))
}
fn configured(key: &str) -> bool {
    std::env::var(key).is_ok_and(|s| !s.trim().is_empty())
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
            !source.label.trim().is_empty() && source.label.chars().count() <= 80,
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

fn environment_cas_sources() -> anyhow::Result<Vec<CasSource>> {
    let mut sources = parse_sources(&std::env::var("CAS_SOURCES_JSON").unwrap_or_default())?;
    if configured("CAS_URL") {
        let legacy = CasSource {
            id: "default".into(),
            label: "统一身份认证登录".into(),
            url: std::env::var("CAS_URL")?,
            enabled: true,
            validation_path: std::env::var("CAS_VALIDATION_PATH")
                .unwrap_or_else(|_| default_validation_path()),
            attributes: field_mappings("CAS")
                .into_iter()
                .map(|(key, value)| (key.to_string(), value))
                .collect(),
        };
        validate_source(&legacy)?;
        sources.insert(0, legacy);
    }
    Ok(sources)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LdapConfig {
    enabled: bool,
    url: String,
    base_dn: String,
    bind_dn: String,
    #[serde(default)]
    bind_password: Option<String>,
    allow_insecure: bool,
    user_attribute: String,
    identity_attribute: String,
    cas_attribute: String,
    attributes: HashMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct IdentityConfig {
    revision: Option<Uuid>,
    cas_sources: Vec<CasSource>,
    ldap: LdapConfig,
    sync_mode: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsUpdate {
    revision: Option<Uuid>,
    cas_sources: Vec<CasSource>,
    ldap: LdapConfig,
    sync_mode: String,
    #[serde(default)]
    clear_ldap_password: bool,
}

fn environment_config() -> anyhow::Result<IdentityConfig> {
    let user_attribute = std::env::var("LDAP_USER_ATTRIBUTE").unwrap_or_else(|_| "uid".into());
    Ok(IdentityConfig {
        revision: None,
        cas_sources: environment_cas_sources()?,
        ldap: LdapConfig {
            enabled: configured("LDAP_URL"),
            url: std::env::var("LDAP_URL").unwrap_or_default(),
            base_dn: std::env::var("LDAP_BASE_DN").unwrap_or_default(),
            bind_dn: std::env::var("LDAP_BIND_DN").unwrap_or_default(),
            bind_password: std::env::var("LDAP_BIND_PASSWORD")
                .ok()
                .filter(|value| !value.is_empty()),
            allow_insecure: std::env::var("LDAP_ALLOW_INSECURE").as_deref() == Ok("true"),
            cas_attribute: std::env::var("LDAP_CAS_ATTRIBUTE")
                .unwrap_or_else(|_| user_attribute.clone()),
            user_attribute,
            identity_attribute: std::env::var("LDAP_IDENTITY_ATTRIBUTE")
                .unwrap_or_else(|_| "uid".into()),
            attributes: field_mappings("LDAP")
                .into_iter()
                .map(|(key, value)| (key.to_string(), value))
                .collect(),
        },
        sync_mode: std::env::var("IDENTITY_SYNC_MODE")
            .unwrap_or_else(|_| "refresh".into())
            .to_ascii_lowercase(),
    })
}

fn decode_config(value: Option<Value>) -> Result<IdentityConfig> {
    match value {
        Some(value) => Ok(serde_json::from_value(value).map_err(anyhow::Error::from)?),
        None => Ok(environment_config()?),
    }
}

async fn runtime(app: &App) -> Result<IdentityConfig> {
    let stored: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='identity'")
            .fetch_optional(&app.db)
            .await?;
    decode_config(stored)
}

pub async fn validate_configuration(app: &App) -> anyhow::Result<()> {
    runtime(app)
        .await
        .map_err(|error| anyhow::anyhow!("{}", error.1))?;
    Ok(())
}

pub async fn service_status(app: &App) -> Result<(bool, bool, String)> {
    let config = runtime(app).await?;
    Ok((
        config.cas_sources.iter().any(|source| source.enabled),
        config.ldap.enabled,
        config.sync_mode,
    ))
}

fn ldap_attribute(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
}

fn validate_ldap(config: &LdapConfig) -> Result<()> {
    if !config.enabled && config.url.is_empty() {
        return Ok(());
    }
    let url = url::Url::parse(&config.url).map_err(|_| bad("LDAP 服务地址无效"))?;
    if !matches!(url.scheme(), "ldap" | "ldaps")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
        || config.url.len() > 2048
    {
        return Err(bad("LDAP 服务地址必须为 ldap:// 或 ldaps:// 地址"));
    }
    if config.base_dn.trim().is_empty()
        || config.base_dn.len() > 2048
        || config.bind_dn.len() > 2048
        || config
            .bind_password
            .as_ref()
            .is_some_and(|v| v.len() > 4096)
    {
        return Err(bad("LDAP 查询根目录或绑定信息无效"));
    }
    if !config.bind_dn.is_empty() && config.bind_password.as_deref().is_none_or(str::is_empty) {
        return Err(bad("使用绑定账号时必须设置绑定密码"));
    }
    if config.bind_dn.is_empty() && config.bind_password.is_some() {
        return Err(bad("请同时设置 LDAP 绑定账号和密码"));
    }
    if !ldap_attribute(&config.user_attribute)
        || !ldap_attribute(&config.identity_attribute)
        || !ldap_attribute(&config.cas_attribute)
        || !config.attributes.iter().all(|(key, value)| {
            matches!(
                key.as_str(),
                "displayName" | "mail" | "employeeNumber" | "departmentNumber" | "phone"
            ) && ldap_attribute(value)
        })
    {
        return Err(bad("LDAP 属性名称无效"));
    }
    Ok(())
}

fn validate_update(config: &IdentityConfig, previous: &IdentityConfig) -> Result<()> {
    let mut ids = HashSet::new();
    if config.cas_sources.len() > 21 {
        return Err(bad("最多可配置 21 个 CAS 认证源"));
    }
    for source in &config.cas_sources {
        if source.id.is_empty()
            || source.id.len() > 40
            || source.id == "legacy"
            || !source
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            || !ids.insert(source.id.as_str())
            || (source.id == "default"
                && !previous.cas_sources.iter().any(|item| item.id == "default"))
        {
            return Err(bad("CAS 认证源标识无效或重复"));
        }
        if source.label.trim().is_empty()
            || source.label.chars().count() > 80
            || source.label.chars().any(char::is_control)
        {
            return Err(bad("CAS 认证源名称无效"));
        }
        validate_source(source).map_err(|_| bad("CAS 服务地址、验证路径或属性映射无效"))?;
    }
    if previous
        .cas_sources
        .iter()
        .any(|source| !ids.contains(source.id.as_str()))
    {
        return Err(bad(
            "已保存的 CAS 认证源必须保留原标识；可停用不再使用的认证源",
        ));
    }
    if !["refresh", "fill_missing", "preserve"].contains(&config.sync_mode.as_str()) {
        return Err(bad("身份资料同步策略无效"));
    }
    validate_ldap(&config.ldap)
}

fn public_settings(config: &IdentityConfig, public_url: &str) -> Value {
    let ldap = &config.ldap;
    json!({
        "revision":config.revision,
        "cas_sources":config.cas_sources,
        "sync_mode":config.sync_mode,
        "public_url":public_url,
        "ldap":{
            "enabled":ldap.enabled,"url":ldap.url,"base_dn":ldap.base_dn,
            "bind_dn":ldap.bind_dn,"bind_password_configured":ldap.bind_password.is_some(),
            "allow_insecure":ldap.allow_insecure,"user_attribute":ldap.user_attribute,
            "identity_attribute":ldap.identity_attribute,"cas_attribute":ldap.cas_attribute,
            "attributes":ldap.attributes
        }
    })
}

async fn administrator(app: &App, headers: &HeaderMap) -> Result<User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    Ok(user)
}

async fn read_settings(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    Ok(Json(public_settings(
        &runtime(&app).await?,
        &app.public_url,
    )))
}

async fn save_settings(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<SettingsUpdate>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1270032162)")
        .execute(&mut *tx)
        .await?;
    let stored: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='identity'")
            .fetch_optional(&mut *tx)
            .await?;
    let previous = decode_config(stored)?;
    if previous.revision != body.revision {
        return Err(crate::domain::Error(
            axum::http::StatusCode::CONFLICT,
            "认证配置已被修改，请重新加载".into(),
        ));
    }
    let mut config = IdentityConfig {
        revision: Some(Uuid::new_v4()),
        cas_sources: body.cas_sources,
        ldap: body.ldap,
        sync_mode: body.sync_mode,
    };
    for source in &mut config.cas_sources {
        source.label = source.label.trim().into();
        source.url = source.url.trim().trim_end_matches('/').into();
    }
    config.ldap.url = config.ldap.url.trim().into();
    config.ldap.base_dn = config.ldap.base_dn.trim().into();
    config.ldap.bind_dn = config.ldap.bind_dn.trim().into();
    if body.clear_ldap_password {
        config.ldap.bind_password = None;
    } else if config
        .ldap
        .bind_password
        .as_deref()
        .is_none_or(str::is_empty)
    {
        config.ldap.bind_password = if config.ldap.url == previous.ldap.url
            && config.ldap.bind_dn == previous.ldap.bind_dn
        {
            previous.ldap.bind_password.clone()
        } else {
            None
        };
    }
    validate_update(&config, &previous)?;
    let stored = serde_json::to_value(&config).map_err(anyhow::Error::from)?;
    sqlx::query("INSERT INTO system_settings(key,value,updated_by) VALUES('identity',$1,$2) ON CONFLICT(key) DO UPDATE SET value=$1,updated_by=$2,updated_at=now()")
        .bind(stored)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM login_flows")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_identity_settings_updated',$3)")
        .bind(Uuid::new_v4())
        .bind(user.id)
        .bind(json!({"cas_source_ids":config.cas_sources.iter().map(|s| &s.id).collect::<Vec<_>>(),"ldap_enabled":config.ldap.enabled,"sync_mode":config.sync_mode}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(public_settings(&config, &app.public_url)))
}

async fn options(State(app): State<Arc<App>>) -> Result<Json<Value>> {
    let config = runtime(&app).await?;
    let sources: Vec<_> = config.cas_sources.iter().filter(|s| s.enabled).collect();
    let mut value = json!({"cas":!sources.is_empty(),"ldap":config.ldap.enabled});
    if sources
        .iter()
        .any(|s| s.id != "default" || s.label != "统一身份认证登录")
    {
        value["cas_sources"] = json!(
            sources
                .iter()
                .map(|source| json!({"id":source.id,"label":source.label}))
                .collect::<Vec<_>>()
        );
    }
    Ok(Json(value))
}

pub async fn session(app: &App, user: User) -> Result<(HeaderMap, Json<Value>)> {
    tracing::debug!(user_id=%user.id, stage="session_token", "creating authentication session");
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    tracing::debug!(user_id=%user.id, stage="session_pool", pool_size=app.db.size(), pool_idle=app.db.num_idle(), "acquiring session database connection");
    let mut connection = app.db.acquire().await?;
    tracing::debug!(user_id=%user.id, stage="session_insert", "persisting authentication session");
    sqlx::query(
        "INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')",
    )
    .bind(&token)
    .bind(user.id)
    .execute(&mut *connection)
    .await?;
    tracing::debug!(user_id=%user.id, stage="session_cookie", "issuing authentication cookie");
    let secure = if app.public_url.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        "set-cookie",
        HeaderValue::from_str(&format!(
            "smartcourse_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800{secure}"
        ))
        .map_err(|_| bad("会话创建失败"))?,
    );
    headers.insert("cache-control", HeaderValue::from_static("no-store"));
    Ok((headers, Json(json!({"user":user}))))
}

async fn open_directory(config: &LdapConfig) -> anyhow::Result<ldap3::Ldap> {
    use ldap3::{LdapConnAsync, LdapConnSettings};
    anyhow::ensure!(config.enabled, "LDAP is disabled");
    let starttls = !config.url.starts_with("ldaps://") && !config.allow_insecure;
    let settings = LdapConnSettings::new()
        .set_conn_timeout(std::time::Duration::from_secs(10))
        .set_starttls(starttls);
    let (connection, mut ldap) = LdapConnAsync::with_settings(settings, &config.url).await?;
    ldap3::drive!(connection);
    let password = config.bind_password.as_deref().unwrap_or("");
    anyhow::ensure!(
        config.bind_dn.is_empty() || !password.is_empty(),
        "LDAP bind password is required"
    );
    ldap.simple_bind(&config.bind_dn, password)
        .await?
        .success()?;
    Ok(ldap)
}

async fn test_ldap(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    let config = runtime(&app).await?.ldap;
    if !config.enabled {
        return Err(bad("请先启用并保存 LDAP 配置"));
    }
    let started = std::time::Instant::now();
    let result = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        let mut ldap = open_directory(&config).await?;
        let (entries, _) = ldap
            .search(
                &config.base_dn,
                ldap3::Scope::Base,
                "(objectClass=*)",
                vec!["objectClass"],
            )
            .await?
            .success()?;
        anyhow::ensure!(entries.len() == 1, "LDAP base entry not found");
        ldap.unbind().await?;
        anyhow::Ok(())
    })
    .await;
    if !matches!(result, Ok(Ok(()))) {
        return Err(bad(
            "LDAP 连接或查询失败，请检查地址、TLS、绑定账号及查询根目录",
        ));
    }
    Ok(Json(
        json!({"ok":true,"elapsed_ms":started.elapsed().as_millis()}),
    ))
}

async fn directory(
    config: &LdapConfig,
    username: &str,
    password: Option<&str>,
) -> anyhow::Result<HashMap<String, Vec<String>>> {
    use ldap3::{Scope, SearchEntry};
    let mut ldap = open_directory(config).await?;
    let attribute = if password.is_some() {
        &config.user_attribute
    } else {
        &config.cas_attribute
    };
    let identity_attribute = &config.identity_attribute;
    anyhow::ensure!(
        ldap_attribute(attribute) && ldap_attribute(identity_attribute),
        "invalid LDAP attribute"
    );
    let filter = format!("({}={})", attribute, ldap3::ldap_escape(username));
    let mut requested = vec![attribute.as_str(), identity_attribute.as_str(), "uid", "cn"];
    for source in config.attributes.values() {
        if !requested.contains(&source.as_str()) {
            requested.push(source);
        }
    }
    let (entries, _) = ldap
        .search(&config.base_dn, Scope::Subtree, &filter, requested)
        .await?
        .success()?;
    anyhow::ensure!(entries.len() == 1, "LDAP identity not found or ambiguous");
    let entry = SearchEntry::construct(entries.into_iter().next().unwrap());
    if let Some(password) = password {
        anyhow::ensure!(!password.is_empty(), "empty password");
        ldap.simple_bind(&entry.dn, password).await?.success()?;
    }
    ldap.unbind().await?;
    let mut attrs = entry.attrs;
    let canonical = attrs
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(identity_attribute))
        .and_then(|(_, v)| v.first())
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("LDAP stable identity attribute missing"))?;
    for (target, source) in &config.attributes {
        if let Some(value) = attrs
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(source))
            .map(|(_, v)| v.clone())
        {
            attrs.insert(target.clone(), value);
        }
    }
    attrs.insert("_username".into(), vec![canonical]);
    Ok(attrs)
}

fn field_mappings(prefix: &str) -> Vec<(&'static str, String)> {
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
    .map(|(target, key, default)| {
        (
            target,
            std::env::var(format!("{prefix}_{key}")).unwrap_or(default.into()),
        )
    })
    .collect()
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
        || (source.is_none() && username.to_ascii_lowercase().starts_with("cas:"))
    {
        return Err(forbidden());
    }
    let account = source.map_or_else(
        || username.to_string(),
        |source| format!("cas:{source}:{username}"),
    );
    let identity_source = source.unwrap_or("legacy");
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
    let user=sqlx::query_as::<_,User>("INSERT INTO users(id,username,display_name,email,student_no,department,external_id,identity_source,phone) VALUES($1,$2,COALESCE(NULLIF($3,''),$8),$4,$5,$6,$2,$9,$10) ON CONFLICT(username) DO UPDATE SET display_name=CASE WHEN 'display_name'=ANY(users.profile_overrides) OR $7='preserve' THEN users.display_name WHEN $7='fill_missing' THEN CASE WHEN users.display_name='' AND $3<>'' THEN EXCLUDED.display_name ELSE users.display_name END ELSE CASE WHEN $3='' THEN users.display_name ELSE EXCLUDED.display_name END END,email=CASE WHEN 'email'=ANY(users.profile_overrides) OR $7='preserve' THEN users.email WHEN $7='fill_missing' THEN CASE WHEN users.email='' AND EXCLUDED.email<>'' THEN EXCLUDED.email ELSE users.email END ELSE CASE WHEN EXCLUDED.email='' THEN users.email ELSE EXCLUDED.email END END,student_no=CASE WHEN 'student_no'=ANY(users.profile_overrides) OR $7='preserve' THEN users.student_no WHEN $7='fill_missing' THEN CASE WHEN users.student_no='' AND EXCLUDED.student_no<>'' THEN EXCLUDED.student_no ELSE users.student_no END ELSE CASE WHEN EXCLUDED.student_no='' THEN users.student_no ELSE EXCLUDED.student_no END END,department=CASE WHEN 'department'=ANY(users.profile_overrides) OR $7='preserve' THEN users.department WHEN $7='fill_missing' THEN CASE WHEN users.department='' AND EXCLUDED.department<>'' THEN EXCLUDED.department ELSE users.department END ELSE CASE WHEN EXCLUDED.department='' THEN users.department ELSE EXCLUDED.department END END,phone=CASE WHEN 'phone'=ANY(users.profile_overrides) OR $7='preserve' THEN users.phone WHEN $7='fill_missing' AND users.phone<>'' THEN users.phone WHEN EXCLUDED.phone='' THEN users.phone ELSE EXCLUDED.phone END WHERE users.identity_source=EXCLUDED.identity_source RETURNING id,username,display_name,email,student_no,department,platform_role")
 .bind(Uuid::new_v4()).bind(&account).bind(name).bind(field("mail")).bind(field("employeeNumber")).bind(field("departmentNumber")).bind(sync_mode).bind(username).bind(identity_source).bind(field("phone")).fetch_optional(&app.db).await?.ok_or_else(forbidden)?;
    Ok(user)
}

async fn ldap_login(
    State(app): State<Arc<App>>,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let username = crate::domain::required(&body, "username")?;
    if username == "admin" {
        return Err(forbidden());
    }
    let password = crate::domain::required(&body, "password")?;
    let config = runtime(&app).await?;
    if !config.ldap.enabled {
        return Err(forbidden());
    }
    let attrs = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        directory(&config.ldap, username, Some(password)),
    )
    .await
    .map_err(|_| forbidden())?
    .map_err(|_| forbidden())?;
    let user = upsert(&app, username, attrs, None, &config.sync_mode).await?;
    session(&app, user).await
}

#[derive(Deserialize, Default)]
struct CasStart {
    return_to: Option<String>,
    source: Option<String>,
}

fn cas_return_to(value: Option<&str>) -> String {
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
    Query(query): Query<CasStart>,
) -> Result<(HeaderMap, Redirect)> {
    let config = runtime(&app).await?;
    let sources: Vec<_> = config.cas_sources.iter().filter(|s| s.enabled).collect();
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
    let nonce = Uuid::new_v4().simple().to_string();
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
    sqlx::query("INSERT INTO login_flows(nonce,service_url,expires_at,source_id,return_to,config_revision) VALUES($1,$2,now()+interval '5 minutes',$3,$4,$5)").bind(&nonce).bind(&service).bind(&source.id).bind(&return_to).bind(config.revision).execute(&app.db).await?;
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
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            v.split(';')
                .find_map(|s| s.trim().strip_prefix("smartcourse_cas="))
        });
    if cookie != Some(query.state.as_str()) {
        return Err(forbidden());
    }
    let config = runtime(app).await?;
    let flow: Option<(String, String)> = sqlx::query_as(
        "DELETE FROM login_flows WHERE nonce=$1 AND source_id=$2 AND expires_at>now() AND config_revision IS NOT DISTINCT FROM $3 RETURNING service_url,return_to",
    )
    .bind(&query.state)
    .bind(source_id)
    .bind(config.revision)
    .fetch_optional(&app.db)
    .await?;
    let (service, return_to) = flow.ok_or_else(forbidden)?;
    let return_to = cas_return_to(Some(&return_to));
    let source = config
        .cas_sources
        .iter()
        .find(|source| source.enabled && source.id == source_id)
        .ok_or_else(forbidden)?;
    let endpoint = &source.validation_path;
    let response = app
        .http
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
        .map_err(anyhow::Error::from)?
        .error_for_status()
        .map_err(anyhow::Error::from)?;
    let xml = response.text().await.map_err(anyhow::Error::from)?;
    let (username, mut attrs) = parse_cas_response(&xml, source)?;
    if username.eq_ignore_ascii_case("admin") || username.trim().is_empty() {
        return Err(forbidden());
    }
    if source.id == "default" && config.ldap.enabled {
        match tokio::time::timeout(
            std::time::Duration::from_secs(20),
            directory(&config.ldap, &username, None),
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
    let namespace = (source.id != "default").then_some(source.id.as_str());
    let user = upsert(app, &username, attrs, namespace, &config.sync_mode).await?;
    let (headers, _) = session(app, user).await?;
    Ok((headers, Redirect::to(&return_to)))
}

#[cfg(test)]
mod tests {
    use super::*;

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
