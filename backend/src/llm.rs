use crate::{
    App,
    domain::{Error, Result, bad},
};
use axum::http::StatusCode;
use serde_json::{Value, json};

pub fn configured() -> bool {
    std::env::var("AI_BASE_URL").is_ok_and(|v| !v.is_empty())
        && std::env::var("AI_MODEL").is_ok_and(|v| !v.is_empty())
}

pub async fn complete(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
) -> Result<String> {
    let base = std::env::var("AI_BASE_URL").map_err(|_| bad("尚未配置 AI 服务"))?;
    let model = std::env::var("AI_MODEL").map_err(|_| bad("尚未配置 AI 模型"))?;
    let mut body = json!({"model":model,"messages":messages,"max_tokens":tokens,"temperature":0.2});
    if json_mode {
        body["response_format"] = json!({"type":"json_object"});
    }
    let mut request = app
        .http
        .post(format!("{}/chat/completions", base.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(90))
        .json(&body);
    if let Ok(key) = std::env::var("AI_API_KEY") {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|_| unavailable())?;
    if !response.status().is_success() {
        return Err(unavailable());
    }
    if response.content_length().is_some_and(|n| n > 1024 * 1024) {
        return Err(unavailable());
    }
    let bytes = response.bytes().await.map_err(|_| unavailable())?;
    if bytes.len() > 1024 * 1024 {
        return Err(unavailable());
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    value["choices"][0]["message"]["content"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(unavailable)
}
pub fn object(text: &str) -> Result<Value> {
    serde_json::from_str(text.trim()).map_err(|_| unavailable())
}
fn unavailable() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "AI 服务暂不可用，请稍后重试".into(),
    )
}
