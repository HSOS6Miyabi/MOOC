use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use serde_json::{Map, Value, json};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicUsize, Ordering},
};
use uuid::Uuid;

fn fields() -> &'static [Value] {
    static FIELDS: OnceLock<Vec<Value>> = OnceLock::new();
    FIELDS.get_or_init(|| {
        serde_json::from_str(include_str!("runtime_settings.json"))
            .expect("valid embedded settings schema")
    })
}

fn field(key: &str) -> Option<&'static Value> {
    fields().iter().find(|field| field["key"] == key)
}

pub struct RuntimeSettings {
    values: Map<String, Value>,
}

impl RuntimeSettings {
    pub(crate) fn isolated_ldap(raw: &Value) -> Result<Self> {
        let mut values = Map::new();
        for descriptor in fields()
            .iter()
            .filter(|field| field["key"].as_str().unwrap_or("").starts_with("LDAP_"))
        {
            let key = descriptor["key"].as_str().unwrap();
            let value = raw.get(key).unwrap_or(&descriptor["default"]);
            values.insert(key.to_owned(), validate(descriptor, value)?);
        }
        Ok(Self { values })
    }

    pub(crate) fn ldap_provider_values(raw: &Value) -> Result<Value> {
        Ok(Value::Object(Self::isolated_ldap(raw)?.values))
    }

    fn value(&self, key: &str) -> Value {
        let descriptor = field(key).expect("known runtime setting");
        if let Some(value) = self.values.get(key) {
            return value.clone();
        }
        let default = &descriptor["default"];
        let Ok(value) = std::env::var(key) else {
            return default.clone();
        };
        if descriptor["group"] == "branding" {
            if descriptor["kind"] == "brand_image" {
                return crate::branding::normalize_config_image(&value, key == "SITE_FAVICON")
                    .map(|value| json!(value))
                    .unwrap_or_else(|_| default.clone());
            }
            return validate(descriptor, &json!(value)).unwrap_or_else(|_| default.clone());
        }
        match descriptor["kind"].as_str().unwrap_or("") {
            "integer" => json!(
                value
                    .parse::<i64>()
                    .unwrap_or(default.as_i64().unwrap())
                    .clamp(
                        descriptor["min"].as_i64().unwrap(),
                        descriptor["max"].as_i64().unwrap()
                    )
            ),
            "boolean" => json!(value == "true"),
            _ => json!(value),
        }
    }

    pub fn text(&self, key: &str) -> String {
        self.value(key).as_str().unwrap_or("").to_owned()
    }

    pub fn number(&self, key: &str) -> i64 {
        self.value(key).as_i64().expect("numeric runtime setting")
    }

    pub fn flag(&self, key: &str) -> bool {
        self.value(key).as_bool().expect("boolean runtime setting")
    }

    pub fn identity_revision(&self) -> &str {
        self.values
            .get("_identity_revision")
            .and_then(Value::as_str)
            .unwrap_or("initial")
    }

    fn public(&self, app: &App) -> Value {
        let items: Vec<Value> = fields()
            .iter()
            .map(|descriptor| {
                let key = descriptor["key"].as_str().unwrap();
                let value = self.value(key);
                let mut item = descriptor.clone();
                item.as_object_mut().unwrap().remove("default");
                item["source"] = json!(if self.values.contains_key(key) {
                    "saved"
                } else if std::env::var_os(key).is_some() {
                    "environment"
                } else {
                    "default"
                });
                if descriptor["kind"] == "secret" {
                    item["configured"] = json!(value.as_str().is_some_and(|s| !s.is_empty()));
                    item["value"] = Value::Null;
                } else {
                    item["value"] = value;
                }
                item
            })
            .collect();
        json!({"fields":items,"public_url":app.public_url})
    }
}

pub async fn load(app: &App) -> Result<RuntimeSettings> {
    load_on(&app.db).await
}

pub async fn load_on<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
) -> Result<RuntimeSettings> {
    let values: Option<Value> = sqlx::query_scalar(
        "SELECT value - 'SITE_LOGO' - 'SITE_FAVICON' - 'SITE_SSO_APPEARANCES_JSON' FROM system_settings WHERE key='runtime'",
    )
    .fetch_optional(executor)
    .await?;
    Ok(from_values(values))
}

fn from_values(values: Option<Value>) -> RuntimeSettings {
    RuntimeSettings {
        values: match values {
            Some(Value::Object(values)) => values,
            _ => Map::new(),
        },
    }
}

pub async fn load_with_images(app: &App) -> Result<RuntimeSettings> {
    let values: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='runtime'")
            .fetch_optional(&app.db)
            .await?;
    Ok(from_values(values))
}

pub async fn load_brand_image(app: &App, key: &str) -> Result<String> {
    let values: Option<Value> = sqlx::query_scalar(
        "SELECT CASE WHEN value ? $1 THEN jsonb_build_object($1,value->$1) ELSE '{}'::jsonb END FROM system_settings WHERE key='runtime'",
    )
    .bind(key)
    .fetch_optional(&app.db)
    .await?;
    Ok(from_values(values).text(key))
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/runtime-settings", get(read).patch(update))
        .route("/admin/runtime-settings/test", post(test_service))
}

async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

async fn read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    Ok(Json(load_with_images(&app).await?.public(&app)))
}

fn normalized_url(value: &str, schemes: &[&str]) -> Option<String> {
    let url = url::Url::parse(value.trim()).ok()?;
    if !schemes.contains(&url.scheme())
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    Some(url.as_str().trim_end_matches('/').to_owned())
}

fn validate(descriptor: &Value, raw: &Value) -> Result<Value> {
    let label = descriptor["label"].as_str().unwrap_or("配置项");
    let invalid = || bad(&format!("{label}格式无效或超出允许范围"));
    let kind = descriptor["kind"].as_str().unwrap_or("");
    if kind == "integer" {
        let number = raw.as_i64().ok_or_else(invalid)?;
        if !(descriptor["min"].as_i64().unwrap()..=descriptor["max"].as_i64().unwrap())
            .contains(&number)
        {
            return Err(invalid());
        }
        return Ok(json!(number));
    }
    if kind == "boolean" {
        return raw.as_bool().map(|value| json!(value)).ok_or_else(invalid);
    }
    let raw = raw.as_str().ok_or_else(invalid)?;
    if kind == "brand_image" {
        return crate::branding::normalize_image(raw, descriptor["key"] == "SITE_FAVICON")
            .map(|value| json!(value));
    }
    if kind == "brand_color" {
        return crate::branding::normalize_login_color(
            raw,
            descriptor["key"] == "SITE_LOGIN_BACKGROUND_COLOR",
        )
        .map(|value| json!(value));
    }
    if kind == "sso_appearances" {
        return crate::branding::normalize_sso_appearances(raw).map(|value| json!(value));
    }
    if matches!(kind, "brand_text" | "brand_multiline") {
        let value = raw.trim();
        let limit = descriptor["max_length"].as_u64().unwrap_or(600) as usize;
        if value.chars().count() > limit
            || (descriptor["required"] == true && value.is_empty())
            || value.chars().any(|c| {
                c.is_control() && !(kind == "brand_multiline" && matches!(c, '\n' | '\r' | '\t'))
            })
        {
            return Err(invalid());
        }
        return Ok(json!(value));
    }
    if kind == "cas_sources" {
        return crate::identity::normalize_cas_sources(raw).map(|value| json!(value));
    }
    let value = if kind == "secret" || kind == "prompt" {
        raw
    } else {
        raw.trim()
    };
    if descriptor["key"] == "ATTENDANCE_NETWORK_PROXY_SECRET"
        && !value.is_empty()
        && !crate::attendance_network::valid_key(value)
    {
        return Err(invalid());
    }
    if descriptor["key"] == "CAS_VALIDATION_PATH" {
        let path = value.strip_prefix('/').unwrap_or(value);
        return if matches!(path, "validate" | "serviceValidate" | "p3/serviceValidate") {
            Ok(json!(path))
        } else {
            Err(invalid())
        };
    }
    if value.chars().count() > if kind == "urls" { 16384 } else { 4096 } {
        return Err(invalid());
    }
    match kind {
        "secret" | "text" => Ok(json!(value)),
        "prompt" if value.chars().count() <= 4000 => Ok(json!(value)),
        "http_url" | "ldap_url" if value.is_empty() => Ok(json!("")),
        "http_url" => normalized_url(value, &["http", "https"])
            .map(|value| json!(value))
            .ok_or_else(invalid),
        "ldap_url" => normalized_url(value, &["ldap", "ldaps"])
            .map(|value| json!(value))
            .ok_or_else(invalid),
        "urls" => {
            let mut urls = Vec::new();
            for raw in value.split([',', '\n', '\r']) {
                if raw.trim().is_empty() {
                    continue;
                }
                let url = normalized_url(raw, &["http", "https"])
                    .filter(|url| url.ends_with("/v1"))
                    .ok_or_else(invalid)?;
                if !urls.contains(&url) {
                    urls.push(url);
                }
            }
            if urls.len() > 64 {
                return Err(invalid());
            }
            Ok(json!(urls.join("\n")))
        }
        "attribute" | "ldap_attribute" => {
            let optional = descriptor["optional"] == true;
            if (optional || !value.is_empty())
                && value.len() <= 128
                && value.chars().all(|c| {
                    c.is_ascii_alphanumeric()
                        || c == '-'
                        || (kind == "attribute" && "_.:".contains(c))
                })
            {
                Ok(json!(value))
            } else {
                Err(invalid())
            }
        }
        "path"
            if !value.is_empty()
                && value.len() <= 512
                && !value.starts_with("//")
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
                && !value.split('/').any(|part| part == "." || part == "..") =>
        {
            Ok(json!(value))
        }
        "version"
            if value.starts_with("21.")
                && value.split('.').count() == 3
                && value
                    .split('.')
                    .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit())) =>
        {
            Ok(json!(value))
        }
        "choice"
            if descriptor["options"]
                .as_array()
                .is_some_and(|options| options.iter().any(|option| option["value"] == value)) =>
        {
            Ok(json!(value))
        }
        _ => Err(invalid()),
    }
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let empty = Map::new();
    let changes = match body.get("values") {
        None => &empty,
        Some(value) => value.as_object().ok_or(bad("配置修改格式无效"))?,
    };
    let reset = match body.get("reset") {
        None => &[][..],
        Some(value) => value.as_array().ok_or(bad("恢复配置格式无效"))?,
    };
    if changes.len() + reset.len() > fields().len() {
        return Err(bad("配置修改数量无效"));
    }
    let mut validated = Map::new();
    for (key, value) in changes {
        let descriptor = field(key).ok_or(bad("未知配置项"))?;
        let value = if matches!(
            descriptor["kind"].as_str(),
            Some("brand_image" | "sso_appearances")
        ) {
            let runtime = load(&app).await?;
            let permit =
                crate::assets::image_permit(runtime.number("IMAGE_CONCURRENCY") as usize).await;
            let value = value.clone();
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                validate(descriptor, &value)
            })
            .await
            .map_err(anyhow::Error::from)??
        } else {
            validate(descriptor, value)?
        };
        validated.insert(key.clone(), value);
    }
    let mut reset_keys = Vec::new();
    for key in reset {
        let key = key.as_str().ok_or(bad("未知配置项"))?;
        if field(key).is_none() || validated.contains_key(key) || reset_keys.contains(&key) {
            return Err(bad("恢复配置项无效"));
        }
        reset_keys.push(key);
    }
    let mut tx = app.db.begin().await?;
    sqlx::query(
        "INSERT INTO system_settings(key,value) VALUES('runtime','{}') ON CONFLICT(key) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    let current: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='runtime' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await?;
    let mut values = current.as_object().cloned().unwrap_or_default();
    let mut names = Vec::new();
    for key in reset_keys {
        values.remove(key);
        names.push(key.to_owned());
    }
    for (key, value) in validated {
        values.insert(key.clone(), value);
        names.push(key);
    }
    if names
        .iter()
        .any(|key| field(key).is_some_and(|descriptor| descriptor["group"] == "identity"))
    {
        values.insert(
            "_identity_revision".into(),
            json!(Uuid::new_v4().simple().to_string()),
        );
    }
    let config = RuntimeSettings { values };
    if names.iter().any(|key| key.starts_with("LDAP_"))
        && !config.text("LDAP_URL").is_empty()
        && config.text("LDAP_BASE_DN").trim().is_empty()
    {
        return Err(bad("启用 LDAP 时必须填写查询根目录"));
    }
    let snapshot = |values: &Map<String, Value>| {
        let mut snapshot = Map::new();
        for key in &names {
            let value = values.get(key);
            let safe = if field(key).is_some_and(|d| {
                matches!(
                    d["kind"].as_str(),
                    Some("secret" | "brand_image" | "sso_appearances")
                )
            }) || key.contains("URL")
                || key.contains("JSON")
            {
                json!({"configured":value.is_some_and(|v| !v.is_null() && v.as_str()!=Some(""))})
            } else {
                value.cloned().unwrap_or(Value::Null)
            };
            snapshot.insert(key.clone(), safe);
        }
        Value::Object(snapshot)
    };
    let before = snapshot(&current.as_object().cloned().unwrap_or_default());
    let after = snapshot(&config.values);
    sqlx::query(
        "UPDATE system_settings SET value=$1,updated_by=$2,updated_at=now() WHERE key='runtime'",
    )
    .bind(json!(config.values))
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_runtime_settings_updated',$3)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(json!({"fields":names,"before":before,"after":after}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(config.public(&app)))
}

async fn test_service(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let config = load(&app).await?;
    let ok = match body["service"].as_str() {
        Some("ldap") => crate::identity::test_ldap(&config).await,
        Some("cas") => crate::identity::test_cas(&app, &config, body["source"].as_str()).await,
        Some("piston") => crate::judging::available(&app).await,
        _ => return Err(bad("请选择要测试的服务")),
    };
    Ok(Json(json!({"ok":ok})))
}

pub struct ActiveLimit {
    active: AtomicUsize,
    changed: tokio::sync::Notify,
}

impl ActiveLimit {
    pub const fn new() -> Self {
        Self {
            active: AtomicUsize::new(0),
            changed: tokio::sync::Notify::const_new(),
        }
    }

    pub fn try_acquire(&'static self, limit: usize) -> Option<ActivePermit> {
        self.active
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < limit).then_some(active + 1)
            })
            .ok()?;
        Some(ActivePermit(self))
    }

    pub async fn acquire(&'static self, limit: usize) -> ActivePermit {
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if let Some(permit) = self.try_acquire(limit) {
                return permit;
            }
            changed.await;
        }
    }
}

pub struct ActivePermit(&'static ActiveLimit);

impl Drop for ActivePermit {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::AcqRel);
        self.0.changed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avatar_policy_is_a_web_presentation_choice() {
        let descriptor = field("SITE_AVATAR_POLICY").unwrap();
        assert_eq!(descriptor["default"], "off");
        for mode in ["off", "recommend", "required"] {
            assert_eq!(validate(descriptor, &json!(mode)).unwrap(), mode);
        }
        assert!(validate(descriptor, &json!("invalid")).is_err());
    }

    #[test]
    fn settings_validation_and_secret_handling() {
        assert!(validate(field("IMAGE_CONCURRENCY").unwrap(), &json!(0)).is_err());
        assert!(validate(field("LDAP_USER_ATTRIBUTE").unwrap(), &json!("uid)(*")).is_err());
        let cas_path = field("CAS_VALIDATION_PATH").unwrap();
        for path in ["validate", "serviceValidate", "p3/serviceValidate"] {
            assert_eq!(validate(cas_path, &json!(path)).unwrap(), path);
        }
        assert_eq!(
            validate(cas_path, &json!("/serviceValidate")).unwrap(),
            "serviceValidate"
        );
        assert!(validate(cas_path, &json!("unsupported")).is_err());
        assert!(validate(cas_path, &json!("//serviceValidate")).is_err());
        assert!(
            validate(
                field("PISTON_URL").unwrap(),
                &json!("http://user:password@host")
            )
            .is_err()
        );
        assert_eq!(
            validate(
                field("DIFY_ALLOWED_BASE_URLS").unwrap(),
                &json!("https://example.edu/v1/,\nhttps://example.edu/v1"),
            )
            .unwrap(),
            "https://example.edu/v1"
        );
        assert_eq!(
            validate(field("LDAP_BIND_PASSWORD").unwrap(), &json!("")).unwrap(),
            ""
        );
        assert!(validate(field("JAVA_RUNTIME_VERSION").unwrap(), &json!("17.0.0")).is_err());
    }

    #[tokio::test]
    async fn concurrency_decrease_preserves_active_permits() {
        static LIMIT: ActiveLimit = ActiveLimit::new();
        let first = LIMIT.try_acquire(2).unwrap();
        let second = LIMIT.try_acquire(2).unwrap();
        assert!(LIMIT.try_acquire(1).is_none());
        drop(first);
        assert!(LIMIT.try_acquire(1).is_none());
        drop(second);
        let third = LIMIT.acquire(1).await;
        assert!(LIMIT.try_acquire(1).is_none());
        drop(third);
    }
}
