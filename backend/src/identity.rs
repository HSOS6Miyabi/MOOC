use crate::runtime_settings::{self, RuntimeSettings};
use crate::{
    App,
    auth::User,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue},
    response::Redirect,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/options", get(options))
        .route("/auth/ldap", post(ldap_login))
        .route("/auth/cas", get(cas_start))
        .route("/auth/cas/callback", get(cas_callback))
}
async fn options(State(app): State<Arc<App>>) -> Result<Json<Value>> {
    let config = runtime_settings::load(&app).await?;
    Ok(Json(
        json!({"cas":!config.text("CAS_URL").trim().is_empty(),"ldap":!config.text("LDAP_URL").trim().is_empty()}),
    ))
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

async fn directory(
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
    ldap.simple_bind(
        &config.text("LDAP_BIND_DN"),
        &config.text("LDAP_BIND_PASSWORD"),
    )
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

fn cas_attributes(
    xml: &str,
    config: &RuntimeSettings,
) -> anyhow::Result<HashMap<String, Vec<String>>> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut in_attributes = false;
    let mut key = String::new();
    let mut attrs: HashMap<String, Vec<String>> = HashMap::new();
    loop {
        match reader.read_event()? {
            Event::Start(event) => {
                let name = String::from_utf8_lossy(event.local_name().as_ref()).to_string();
                if name == "attributes" {
                    in_attributes = true;
                } else if in_attributes {
                    key = name;
                }
            }
            Event::End(event) => {
                if event.local_name().as_ref() == b"attributes" {
                    in_attributes = false;
                }
                key.clear();
            }
            Event::Text(text) if in_attributes && !key.is_empty() => {
                let decoded = text.decode()?;
                let decoded = quick_xml::escape::unescape(&decoded)?.into_owned();
                attrs.entry(key.clone()).or_default().push(decoded);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    attrs.remove("_username");
    Ok(normalize_fields(attrs, config, "CAS"))
}

async fn upsert(
    app: &App,
    config: &RuntimeSettings,
    username: &str,
    attrs: HashMap<String, Vec<String>>,
) -> Result<User> {
    let username = attrs
        .get("_username")
        .and_then(|v| v.first())
        .map(String::as_str)
        .unwrap_or(username);
    if username.eq_ignore_ascii_case("admin") || username.trim().is_empty() || username.len() > 200
    {
        return Err(forbidden());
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
    let sync_mode = config.text("IDENTITY_SYNC_MODE").to_ascii_lowercase();
    if !["refresh", "fill_missing", "preserve"].contains(&sync_mode.as_str()) {
        return Err(bad("IDENTITY_SYNC_MODE 配置无效"));
    }
    let user=sqlx::query_as::<_,User>("INSERT INTO users(id,username,display_name,email,student_no,department,external_id) VALUES($1,$2,COALESCE(NULLIF($3,''),$2),$4,$5,$6,$2) ON CONFLICT(username) DO UPDATE SET display_name=CASE WHEN $7='preserve' THEN users.display_name WHEN $7='fill_missing' THEN CASE WHEN users.display_name='' AND $3<>'' THEN EXCLUDED.display_name ELSE users.display_name END ELSE CASE WHEN $3='' THEN users.display_name ELSE EXCLUDED.display_name END END,email=CASE WHEN $7='preserve' THEN users.email WHEN $7='fill_missing' THEN CASE WHEN users.email='' AND EXCLUDED.email<>'' THEN EXCLUDED.email ELSE users.email END ELSE CASE WHEN EXCLUDED.email='' THEN users.email ELSE EXCLUDED.email END END,student_no=CASE WHEN $7='preserve' THEN users.student_no WHEN $7='fill_missing' THEN CASE WHEN users.student_no='' AND EXCLUDED.student_no<>'' THEN EXCLUDED.student_no ELSE users.student_no END ELSE CASE WHEN EXCLUDED.student_no='' THEN users.student_no ELSE EXCLUDED.student_no END END,department=CASE WHEN $7='preserve' THEN users.department WHEN $7='fill_missing' THEN CASE WHEN users.department='' AND EXCLUDED.department<>'' THEN EXCLUDED.department ELSE users.department END ELSE CASE WHEN EXCLUDED.department='' THEN users.department ELSE EXCLUDED.department END END RETURNING id,username,display_name,email,student_no,department,platform_role")
 .bind(Uuid::new_v4()).bind(username).bind(name).bind(field("mail")).bind(field("employeeNumber")).bind(field("departmentNumber")).bind(sync_mode).fetch_one(&app.db).await?;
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
    let config = runtime_settings::load(&app).await?;
    let attrs = directory(&config, username, Some(password))
        .await
        .map_err(|e| {
            tracing::warn!(error=%e,"LDAP authentication failed");
            forbidden()
        })?;
    let user = upsert(&app, &config, username, attrs).await?;
    session(&app, user).await
}

#[derive(Deserialize, Default)]
struct CasStart {
    return_to: Option<String>,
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
    let config = runtime_settings::load(&app).await?;
    let base = config.text("CAS_URL");
    if base.trim().is_empty() {
        return Err(bad("尚未配置 CAS"));
    }
    let nonce = format!("{}-{}", Uuid::new_v4().simple(), config.identity_revision());
    let return_to = cas_return_to(query.return_to.as_deref());
    let mut service_url = url::Url::parse(&format!(
        "{}/api/v1/auth/cas/callback",
        app.public_url.trim_end_matches('/')
    ))
    .map_err(|_| bad("PUBLIC_URL 配置无效"))?;
    service_url.query_pairs_mut().append_pair("state", &nonce);
    if return_to != "/" {
        service_url
            .query_pairs_mut()
            .append_pair("return_to", &return_to);
    }
    let service = service_url.to_string();
    sqlx::query("INSERT INTO login_flows(nonce,service_url,expires_at) VALUES($1,$2,now()+interval '5 minutes')").bind(&nonce).bind(&service).execute(&app.db).await?;
    let mut url = url::Url::parse(&format!("{}/login", base.trim_end_matches('/')))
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
    let config = runtime_settings::load(&app).await?;
    if !query
        .state
        .ends_with(&format!("-{}", config.identity_revision()))
    {
        return Err(forbidden());
    }
    let service: Option<String> = sqlx::query_scalar(
        "DELETE FROM login_flows WHERE nonce=$1 AND expires_at>now() RETURNING service_url",
    )
    .bind(&query.state)
    .fetch_optional(&app.db)
    .await?;
    let service = service.ok_or(forbidden())?;
    let return_to = url::Url::parse(&service)
        .ok()
        .and_then(|url| {
            url.query_pairs()
                .find(|(key, _)| key == "return_to")
                .map(|(_, value)| cas_return_to(Some(value.as_ref())))
        })
        .unwrap_or_else(|| "/".into());
    let base = config.text("CAS_URL");
    if base.trim().is_empty() {
        return Err(bad("尚未配置 CAS"));
    }
    let endpoint = config.text("CAS_VALIDATION_PATH");
    let response = app
        .http
        .get(format!(
            "{}/{}",
            base.trim_end_matches('/'),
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
    if xml.len() > 65536 || xml.contains("<!DOCTYPE") {
        return Err(forbidden());
    }
    #[derive(Deserialize)]
    struct CasEnvelope {
        #[serde(rename = "authenticationSuccess")]
        success: Option<CasSuccess>,
    }
    #[derive(Deserialize)]
    struct CasSuccess {
        user: String,
    }
    let envelope: CasEnvelope = quick_xml::de::from_str(&xml).map_err(|_| forbidden())?;
    let username = envelope.success.ok_or(forbidden())?.user;
    if username == "admin" || username.is_empty() {
        return Err(forbidden());
    }
    let mut attrs = cas_attributes(&xml, &config).map_err(|_| forbidden())?;
    if !config.text("LDAP_URL").trim().is_empty() {
        match directory(&config, &username, None).await {
            Ok(directory) => {
                for (key, value) in directory {
                    if attrs
                        .get(&key)
                        .is_none_or(|v| v.iter().all(|s| s.is_empty()))
                    {
                        attrs.insert(key, value);
                    }
                }
            }
            Err(error) => tracing::warn!(%error,"LDAP profile enrichment unavailable"),
        }
    }
    let user = upsert(&app, &config, &username, attrs).await?;
    let (headers, _) = session(&app, user).await?;
    Ok((headers, Redirect::to(&return_to)))
}

pub(crate) async fn test_ldap(config: &RuntimeSettings) -> bool {
    use ldap3::{LdapConnAsync, LdapConnSettings, Scope};
    let address = config.text("LDAP_URL");
    if address.is_empty() || config.text("LDAP_BASE_DN").is_empty() {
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

pub(crate) async fn test_cas(app: &App, config: &RuntimeSettings) -> bool {
    let base = config.text("CAS_URL");
    if base.is_empty() {
        return false;
    }
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
    else {
        return false;
    };
    let service = format!(
        "{}/api/v1/auth/cas/callback",
        app.public_url.trim_end_matches('/')
    );
    client
        .get(format!("{}/login", base.trim_end_matches('/')))
        .query(&[("service", service)])
        .send()
        .await
        .is_ok_and(|response| response.status().is_success() || response.status().is_redirection())
}
