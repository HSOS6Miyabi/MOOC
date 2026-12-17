use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
};
use axum::{Json, Router, extract::State, http::HeaderMap, routing::get};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct AiRuntimeConfig {
    pub protocol: String,
    pub reasoning_style: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub timeout_seconds: u64,
    pub assistant_rate_limit_per_minute: i64,
    pub quality_max_calls_per_job: u64,
}

impl AiRuntimeConfig {
    pub fn configured(&self) -> bool {
        !self.base_url.trim().is_empty() && !self.model.trim().is_empty()
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/admin/ai-settings", get(read).patch(update))
}

fn env_u64(name: &str, fallback: u64, min: u64, max: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(fallback)
        .clamp(min, max)
}

fn env_i64(name: &str, fallback: i64, min: i64, max: i64) -> i64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(fallback)
        .clamp(min, max)
}

async fn stored(app: &App) -> Result<Value> {
    Ok(
        sqlx::query_scalar::<_, Value>("SELECT value FROM system_settings WHERE key='ai'")
            .fetch_optional(&app.db)
            .await?
            .unwrap_or_else(|| json!({})),
    )
}

pub async fn prompt_only_assistant(app: &App) -> Result<bool> {
    Ok(stored(app).await?["assistant_integrity_mode"] == "prompt")
}

pub async fn ai_runtime(app: &App) -> Result<AiRuntimeConfig> {
    let value = stored(app).await?;
    let string = |key: &str, env: &str| {
        value[key]
            .as_str()
            .map(str::to_owned)
            .or_else(|| {
                std::env::var(env)
                    .ok()
                    .filter(|value| !value.trim().is_empty())
            })
            .unwrap_or_default()
    };
    let api_key = value["api_key"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| std::env::var("AI_API_KEY").ok())
        .filter(|value| !value.is_empty());
    let protocol = string("protocol", "AI_API_PROTOCOL");
    let reasoning_style = string("reasoning_style", "AI_REASONING_STYLE");
    Ok(AiRuntimeConfig {
        protocol: if protocol.is_empty() {
            "chat_completions".into()
        } else {
            protocol
        },
        reasoning_style: if reasoning_style.is_empty() {
            "auto".into()
        } else {
            reasoning_style
        },
        base_url: string("base_url", "AI_BASE_URL"),
        model: string("model", "AI_MODEL"),
        api_key,
        timeout_seconds: value["timeout_seconds"]
            .as_u64()
            .unwrap_or_else(|| env_u64("AI_TIMEOUT_SECONDS", 90, 1, 600))
            .clamp(1, 600),
        assistant_rate_limit_per_minute: value["assistant_rate_limit_per_minute"]
            .as_i64()
            .unwrap_or_else(|| env_i64("ASSISTANT_RATE_LIMIT_PER_MINUTE", 5, 1, 120))
            .clamp(1, 120),
        quality_max_calls_per_job: value["quality_max_calls_per_job"]
            .as_u64()
            .unwrap_or_else(|| env_u64("QUALITY_MAX_CALLS_PER_JOB", 20, 1, 40))
            .clamp(1, 40),
    })
}

async fn require_admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

async fn read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    require_admin(&app, &headers).await?;
    let runtime = ai_runtime(&app).await?;
    Ok(Json(json!({
        "reasoning_efforts": crate::ai_management::feature_reasoning_efforts(&app, "default").await,
        "protocol": runtime.protocol,
        "reasoning_style": runtime.reasoning_style,
        "base_url": runtime.base_url,
        "model": runtime.model,
        "api_key_configured": runtime.api_key.is_some(),
        "timeout_seconds": runtime.timeout_seconds,
        "assistant_rate_limit_per_minute": runtime.assistant_rate_limit_per_minute,
        "quality_max_calls_per_job": runtime.quality_max_calls_per_job
    })))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = require_admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query(
        "INSERT INTO system_settings(key,value) VALUES('ai','{}') ON CONFLICT(key) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    let mut value: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='ai' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await?;
    let snapshot = |v: &Value| json!({"base_url_configured":v["base_url"].as_str().is_some_and(|s| !s.is_empty()),"model":v["model"],"protocol":v["protocol"],"reasoning_style":v["reasoning_style"],"api_key_configured":v["api_key"].as_str().is_some_and(|s| !s.is_empty()),"timeout_seconds":v["timeout_seconds"],"assistant_rate_limit_per_minute":v["assistant_rate_limit_per_minute"],"quality_max_calls_per_job":v["quality_max_calls_per_job"]});
    let before = snapshot(&value);
    let object = value.as_object_mut().ok_or(bad("系统配置格式无效"))?;
    if body["reset_to_environment"] == true {
        object.clear();
    }

    for (key, valid) in [
        ("protocol", crate::llm::valid_protocol as fn(&str) -> bool),
        ("reasoning_style", crate::llm::valid_reasoning_style),
    ] {
        if let Some(raw) = body.get(key) {
            let value = raw
                .as_str()
                .filter(|v| valid(v))
                .ok_or(bad("模型接口配置无效"))?;
            object.insert(key.into(), json!(value));
        }
    }
    if let Some(base_url) = body.get("base_url") {
        let base_url = base_url.as_str().ok_or(bad("模型服务地址无效"))?.trim();
        if base_url.len() > 2048
            || (!base_url.is_empty()
                && !(base_url.starts_with("http://") || base_url.starts_with("https://")))
        {
            return Err(bad("模型服务地址必须使用 HTTP 或 HTTPS"));
        }
        object.insert("base_url".into(), json!(base_url));
    }
    if let Some(model) = body.get("model") {
        let model = model.as_str().ok_or(bad("模型名称无效"))?.trim();
        if model.chars().count() > 200 {
            return Err(bad("模型名称不能超过 200 个字符"));
        }
        object.insert("model".into(), json!(model));
    }
    if body["clear_api_key"].as_bool() == Some(true) {
        object.insert("api_key".into(), json!(""));
    } else if let Some(api_key) = body.get("api_key").and_then(Value::as_str) {
        if !api_key.is_empty() {
            if api_key.len() > 4096 {
                return Err(bad("模型密钥过长"));
            }
            object.insert("api_key".into(), json!(api_key));
        }
    }
    for (key, min, max) in [
        ("timeout_seconds", 1_u64, 600_u64),
        ("assistant_rate_limit_per_minute", 1_u64, 120_u64),
        ("quality_max_calls_per_job", 1_u64, 40_u64),
    ] {
        if let Some(raw) = body.get(key) {
            let number = raw.as_u64().ok_or(bad("模型配置数值无效"))?;
            if !(min..=max).contains(&number) {
                return Err(bad("模型配置数值超出允许范围"));
            }
            object.insert(key.into(), json!(number));
        }
    }

    sqlx::query(
        "INSERT INTO system_settings(key,value,updated_by) VALUES('ai',$1,$2)
         ON CONFLICT(key) DO UPDATE SET value=$1,updated_by=$2,updated_at=now()",
    )
    .bind(&value)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,action,details)
         VALUES($1,$2,'admin_ai_settings_updated',$3)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(json!({
        "before": before,
        "after": snapshot(&value),
        "reset_to_environment": body["reset_to_environment"] == true,
        "base_url_changed": body.get("base_url").is_some(),
        "model_changed": body.get("model").is_some(),
        "api_key_changed": body.get("api_key").and_then(Value::as_str).is_some_and(|value| !value.is_empty()) || body["clear_api_key"].as_bool()==Some(true),
        "timeout_seconds": body.get("timeout_seconds"),
        "assistant_rate_limit_per_minute": body.get("assistant_rate_limit_per_minute"),
        "quality_max_calls_per_job": body.get("quality_max_calls_per_job")
    }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    read(State(app), headers).await
}
