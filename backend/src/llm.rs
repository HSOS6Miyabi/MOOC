use crate::{
    App,
    domain::{Error, Result, bad},
};
use axum::http::StatusCode;
use serde_json::{Value, json};
use std::{cmp::Ordering, collections::BinaryHeap, sync::OnceLock};
use tokio::sync::{mpsc, oneshot};

enum GateCommand {
    Acquire {
        priority: i32,
        limit: usize,
        grant: oneshot::Sender<ModelPermit>,
    },
    Release,
}

struct ModelPermit {
    sender: mpsc::UnboundedSender<GateCommand>,
    armed: bool,
}

impl ModelPermit {
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for ModelPermit {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.sender.send(GateCommand::Release);
        }
    }
}

struct Waiter {
    priority: i32,
    sequence: u64,
    grant: oneshot::Sender<ModelPermit>,
}

impl PartialEq for Waiter {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority && self.sequence == other.sequence
    }
}
impl Eq for Waiter {}
impl PartialOrd for Waiter {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Waiter {
    fn cmp(&self, other: &Self) -> Ordering {
        self.priority
            .cmp(&other.priority)
            .then_with(|| other.sequence.cmp(&self.sequence))
    }
}

static MODEL_GATE: OnceLock<mpsc::UnboundedSender<GateCommand>> = OnceLock::new();

fn model_gate() -> mpsc::UnboundedSender<GateCommand> {
    MODEL_GATE
        .get_or_init(|| {
            let (sender, mut receiver) = mpsc::unbounded_channel::<GateCommand>();
            let scheduler_sender = sender.clone();
            tokio::spawn(async move {
                let mut active = 0usize;
                let mut limit = 1usize;
                let mut sequence = 0u64;
                let mut waiting = BinaryHeap::<Waiter>::new();
                while let Some(command) = receiver.recv().await {
                    match command {
                        GateCommand::Acquire {
                            priority,
                            limit: configured_limit,
                            grant,
                        } => {
                            limit = configured_limit;
                            waiting.push(Waiter {
                                priority,
                                sequence,
                                grant,
                            });
                            sequence = sequence.wrapping_add(1);
                        }
                        GateCommand::Release => {
                            active = active.saturating_sub(1);
                        }
                    }
                    while active < limit {
                        let Some(waiter) = waiting.pop() else {
                            break;
                        };
                        active += 1;
                        let permit = ModelPermit {
                            sender: scheduler_sender.clone(),
                            armed: true,
                        };
                        if let Err(mut rejected) = waiter.grant.send(permit) {
                            rejected.disarm();
                            active = active.saturating_sub(1);
                        }
                    }
                }
            });
            sender
        })
        .clone()
}

async fn model_permit(priority: i32, limit: usize) -> Result<ModelPermit> {
    let sender = model_gate();
    let (grant, receiver) = oneshot::channel();
    sender
        .send(GateCommand::Acquire {
            priority: priority.clamp(-100, 100),
            limit,
            grant,
        })
        .map_err(|_| unavailable())?;
    receiver.await.map_err(|_| unavailable())
}

pub async fn configured(app: &App) -> bool {
    crate::ai_management::configured(app, "default").await
}

fn timeout_seconds_from(value: Option<&str>) -> u64 {
    value
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(90)
        .clamp(1, 600)
}

pub async fn complete(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
) -> Result<String> {
    complete_with_priority(app, messages, json_mode, tokens, 0).await
}

pub async fn complete_with_priority(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    priority: i32,
) -> Result<String> {
    complete_tracked(app, messages, json_mode, tokens, priority, None)
        .await
        .map(|(answer, _)| answer)
}

pub async fn complete_tracked(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    priority: i32,
    retry_of: Option<uuid::Uuid>,
) -> Result<(String, uuid::Uuid)> {
    complete_output(app, messages, json_mode, tokens, priority, retry_of, None)
        .await
        .map(|(output, id)| (output.content, id))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effort {
    Off,
    Low,
    High,
    ExtraHigh,
}

impl Effort {
    pub fn from_body(body: &Value) -> Result<Option<Self>> {
        match body.get("reasoning_effort") {
            None => Ok(None),
            Some(value) => match value.as_str() {
                Some("off") => Ok(Some(Self::Off)),
                Some("low") => Ok(Some(Self::Low)),
                Some("high") => Ok(Some(Self::High)),
                Some("xhigh") => Ok(Some(Self::ExtraHigh)),
                _ => Err(bad("思考强度无效")),
            },
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Low => "low",
            Self::High => "high",
            Self::ExtraHigh => "xhigh",
        }
    }

    fn provider_value(self, deepseek: bool) -> &'static str {
        match self {
            Self::Off => "none",
            Self::ExtraHigh if deepseek => "max",
            other => other.as_str(),
        }
    }

    fn extra_tokens(self) -> u32 {
        match self {
            Self::Off => 0,
            Self::Low => 4096,
            Self::High => 16384,
            Self::ExtraHigh => 32768,
        }
    }
}

#[derive(Debug, Default)]
pub struct ModelOutput {
    pub content: String,
    pub reasoning: String,
}

pub fn valid_protocol(value: &str) -> bool {
    matches!(value, "chat_completions" | "responses")
}

pub fn valid_reasoning_style(value: &str) -> bool {
    matches!(
        value,
        "auto" | "openai" | "deepseek" | "compatible" | "dashscope" | "legacy"
    )
}

fn request_body(
    config: &crate::settings::AiRuntimeConfig,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    requested: Option<Effort>,
) -> Result<(&'static str, Value, u32)> {
    let model = config.model.to_ascii_lowercase();
    let host = url::Url::parse(&config.base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_default();
    let style = match config.reasoning_style.as_str() {
        "auto" if host == "api.deepseek.com" || model.starts_with("deepseek") => "deepseek",
        "auto"
            if model.starts_with("gpt-4")
                || model.starts_with("gpt-3")
                || model.starts_with("qwen2")
                || model.starts_with("llama3") =>
        {
            "legacy"
        }
        "auto" if host.ends_with("aliyuncs.com") => "dashscope",
        "auto"
            if model.starts_with("gpt-5")
                || model.starts_with("gpt-6")
                || model.starts_with("o1")
                || model.starts_with("o3")
                || model.starts_with("o4") =>
        {
            "openai"
        }
        "auto" => "compatible",
        other => other,
    };
    let deepseek = style == "deepseek";
    let openai = style == "openai";
    let dashscope = style == "dashscope";
    let effort = requested.or_else(|| (deepseek || openai || dashscope).then_some(Effort::Low));
    let enabled = effort.is_some_and(|e| e != Effort::Off);
    if style == "legacy" && enabled {
        return Err(bad("所选模型不支持设置思考强度"));
    }
    if openai
        && effort == Some(Effort::Off)
        && (model.starts_with("gpt-6.2")
            || model.starts_with("gpt-6.1-sol")
            || model.starts_with("gpt-6-astra"))
    {
        return Err(bad("所选模型必须启用思考，请选择低、高或极高"));
    }
    let budget = tokens.saturating_add(effort.map_or(0, Effort::extra_tokens));
    if config.protocol == "responses" {
        let mut body =
            json!({"model":config.model,"input":messages,"max_output_tokens":budget,"store":false});
        if let Some(effort) = effort {
            if style != "legacy" {
                body["reasoning"] = json!({"effort":effort.provider_value(deepseek)});
                if openai && enabled {
                    body["reasoning"]["summary"] = json!("auto");
                }
            }
        }
        if !enabled && !openai {
            body["temperature"] = json!(0.2);
        }
        if enabled {
            body["stream"] = json!(true);
        }
        if json_mode {
            body["text"] = json!({"format":{"type":"json_object"}});
        }
        Ok(("responses", body, budget))
    } else if config.protocol == "chat_completions" {
        let mut body = json!({"model":config.model,"messages":messages});
        body[if openai {
            "max_completion_tokens"
        } else {
            "max_tokens"
        }] = json!(budget);
        if !enabled && !openai {
            body["temperature"] = json!(0.2);
        }
        if let Some(effort) = effort {
            if deepseek {
                body["thinking"] = json!({"type":if enabled {"enabled"} else {"disabled"}});
                body["reasoning_effort"] = json!(effort.provider_value(true));
            } else if dashscope {
                body["enable_thinking"] = json!(enabled);
                if enabled {
                    body["reasoning_effort"] = json!(effort.provider_value(false));
                }
            } else if style != "legacy" {
                body["reasoning_effort"] = json!(effort.provider_value(false));
            }
        }
        if enabled {
            body["stream"] = json!(true);
            body["stream_options"] = json!({"include_usage":true});
        }
        if json_mode {
            body["response_format"] = json!({"type":"json_object"});
        }
        Ok(("chat/completions", body, budget))
    } else {
        Err(bad("模型接口协议无效"))
    }
}

fn append_text(target: &mut String, value: &Value) {
    if let Some(text) = value.as_str().filter(|s| !s.trim().is_empty()) {
        if !target.is_empty() {
            target.push('\n');
        }
        target.push_str(text);
    }
}

// Some compatible servers put reasoning in explicit tags in the content field.
pub fn split_reasoning(text: &str) -> ModelOutput {
    let mut output = ModelOutput::default();
    let mut rest = text;
    while let Some(start) = rest.find("<think>") {
        output.content.push_str(&rest[..start]);
        rest = &rest[start + "<think>".len()..];
        if let Some(end) = rest.find("</think>") {
            if !output.reasoning.is_empty() {
                output.reasoning.push('\n');
            }
            output.reasoning.push_str(&rest[..end]);
            rest = &rest[end + "</think>".len()..];
        } else {
            if !output.reasoning.is_empty() {
                output.reasoning.push('\n');
            }
            output.reasoning.push_str(rest);
            rest = "";
            break;
        }
    }
    if let Some(end) = rest.find("</think>") {
        if !output.reasoning.is_empty() {
            output.reasoning.push('\n');
        }
        output.reasoning.push_str(&rest[..end]);
        rest = &rest[end + "</think>".len()..];
    }
    output.content.push_str(rest);
    output.content = output.content.trim().to_owned();
    output.reasoning = output.reasoning.trim().to_owned();
    output
}

fn parse_output(protocol: &str, value: &Value) -> std::result::Result<ModelOutput, &'static str> {
    let mut output = ModelOutput::default();
    if protocol == "responses" {
        if value["status"]
            .as_str()
            .is_some_and(|status| status != "completed")
        {
            return Err("incomplete_response");
        }
        if let Some(items) = value["output"].as_array() {
            for item in items {
                match item["type"].as_str() {
                    Some("reasoning") => {
                        for field in ["summary", "content"] {
                            if let Some(parts) = item[field].as_array() {
                                for part in parts {
                                    if matches!(
                                        part["type"].as_str(),
                                        Some("summary_text" | "reasoning_text" | "text")
                                    ) {
                                        append_text(&mut output.reasoning, &part["text"]);
                                    }
                                }
                            }
                        }
                    }
                    Some("message")
                        if item["role"].as_str().is_none_or(|role| role == "assistant") =>
                    {
                        if let Some(parts) = item["content"].as_array() {
                            for part in parts {
                                match part["type"].as_str() {
                                    Some("output_text") => {
                                        if let Some(text) = part["text"].as_str() {
                                            output.content.push_str(text);
                                        }
                                    }
                                    Some("refusal") => return Err("model_refusal"),
                                    _ => {}
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    } else {
        let choice = &value["choices"][0];
        if choice["finish_reason"]
            .as_str()
            .is_some_and(|reason| !matches!(reason, "stop" | "end_turn"))
        {
            return Err("incomplete_response");
        }
        let message = &choice["message"];
        if message["refusal"].as_str().is_some_and(|s| !s.is_empty()) {
            return Err("model_refusal");
        }
        append_text(&mut output.content, &message["content"]);
        for field in ["reasoning_content", "reasoning", "thinking"] {
            if let Some(text) = message[field].as_str().filter(|s| !s.trim().is_empty()) {
                output.reasoning = text.to_owned();
                break;
            }
        }
    }
    if protocol != "responses" && output.reasoning.is_empty() {
        if let Some(parts) = value["choices"][0]["message"]["reasoning_details"].as_array() {
            for part in parts {
                if matches!(
                    part["type"].as_str(),
                    Some("reasoning.text" | "reasoning.summary")
                ) {
                    append_text(&mut output.reasoning, &part["text"]);
                    append_text(&mut output.reasoning, &part["summary"]);
                }
            }
        }
    }
    let separated = split_reasoning(&output.content);
    output.content = separated.content;
    if output.reasoning.is_empty() {
        output.reasoning = separated.reasoning;
    } else if !separated.reasoning.is_empty() && output.reasoning.trim() != separated.reasoning {
        output.reasoning.push('\n');
        output.reasoning.push_str(&separated.reasoning);
    }
    if output.content.is_empty() {
        return Err("empty_answer");
    }
    Ok(output)
}

fn parse_sse(protocol: &str, bytes: &[u8]) -> std::result::Result<Value, &'static str> {
    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_stream")?;
    let mut lines = Vec::new();
    let mut content = String::new();
    let mut reasoning = String::new();
    let mut refusal = String::new();
    let mut finish = None;
    let mut usage = Value::Null;
    let mut terminal = None;
    for line in text.lines().chain(std::iter::once("")) {
        if let Some(data) = line.strip_prefix("data:") {
            lines.push(data.strip_prefix(' ').unwrap_or(data));
            continue;
        }
        if !line.is_empty() || lines.is_empty() {
            continue;
        }
        let raw = lines.join("\n");
        lines.clear();
        if raw == "[DONE]" {
            break;
        }
        let event: Value = serde_json::from_str(&raw).map_err(|_| "invalid_stream")?;
        if !event["error"].is_null() || event["type"] == "error" {
            return Err("upstream_stream_error");
        }
        if protocol == "responses" {
            match event["type"].as_str() {
                Some("response.completed" | "response.incomplete" | "response.failed") => {
                    let mut response = event["response"].clone();
                    if !response.is_object() {
                        return Err("invalid_stream");
                    }
                    if response["status"].is_null() {
                        response["status"] = json!(
                            event["type"]
                                .as_str()
                                .unwrap_or("")
                                .trim_start_matches("response.")
                        );
                    }
                    terminal = Some(response);
                }
                _ => {}
            }
        } else {
            if !event["usage"].is_null() {
                usage = event["usage"].clone();
            }
            if let Some(choice) = event["choices"].as_array().and_then(|items| {
                items
                    .iter()
                    .find(|choice| choice["index"].as_u64().unwrap_or(0) == 0)
            }) {
                let delta = &choice["delta"];
                if let Some(part) = delta["content"].as_str() {
                    content.push_str(part);
                }
                for field in ["reasoning_content", "reasoning", "thinking"] {
                    if let Some(part) = delta[field].as_str() {
                        reasoning.push_str(part);
                        break;
                    }
                }
                if let Some(part) = delta["refusal"].as_str() {
                    refusal.push_str(part);
                }
                if let Some(reason) = choice["finish_reason"].as_str() {
                    finish = Some(reason.to_owned());
                }
            }
        }
    }
    if protocol == "responses" {
        return terminal.ok_or("incomplete_response");
    }
    let finish = finish.ok_or("incomplete_response")?;
    Ok(
        json!({"choices":[{"finish_reason":finish,"message":{"content":content,"reasoning_content":reasoning,"refusal":refusal}}],"usage":usage}),
    )
}

pub async fn complete_output(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    priority: i32,
    retry_of: Option<uuid::Uuid>,
    effort: Option<Effort>,
) -> Result<(ModelOutput, uuid::Uuid)> {
    let runtime = crate::runtime_settings::load(app).await?;
    let _permit = model_permit(priority, runtime.number("AI_MODEL_CONCURRENCY") as usize).await?;
    let selected = crate::ai_management::selected(app).await?;
    let config = selected.config;
    if config.base_url.trim().is_empty() {
        return Err(bad("尚未配置 AI 服务"));
    }
    if config.model.trim().is_empty() {
        return Err(bad("尚未配置 AI 模型"));
    }
    let (endpoint, body, budget) = request_body(&config, messages, json_mode, tokens, effort)?;
    let reservation = (body.to_string().len() as i64)
        .saturating_add(i64::from(budget))
        .saturating_add(128);
    let usage_id = crate::ai_management::reserve_linked(
        app,
        selected.provider_id,
        &selected.provider_name,
        &config.model,
        Some(reservation),
        retry_of,
    )
    .await?;
    let mut error_code = None;
    let mut upstream_status = None;
    let result: Result<Value> = async {
        let mut request = app
            .http
            .post(format!(
                "{}/{}",
                config.base_url.trim_end_matches('/'),
                endpoint
            ))
            .timeout(std::time::Duration::from_secs(config.timeout_seconds))
            .json(&body);
        if let Some(key) = config.api_key {
            request = request.bearer_auth(key);
        }
        let mut response = request.send().await.map_err(|error| {
            error_code = Some(if error.is_timeout() {
                "timeout"
            } else {
                "connection"
            });
            unavailable()
        })?;
        upstream_status = Some(response.status().as_u16());
        if !response.status().is_success() {
            error_code = Some("http_status");
            return Err(unavailable());
        }
        let is_sse = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.to_ascii_lowercase().starts_with("text/event-stream"));
        let limit = if is_sse {
            16 * 1024 * 1024
        } else {
            1024 * 1024
        };
        if response.content_length().is_some_and(|n| n > limit as u64) {
            error_code = Some("response_too_large");
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            error_code = Some(if error.is_timeout() {
                "timeout"
            } else {
                "response_read"
            });
            unavailable()
        })? {
            if bytes.len() + chunk.len() > limit {
                error_code = Some("response_too_large");
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
        }
        if is_sse {
            return parse_sse(&config.protocol, &bytes).map_err(|code| {
                error_code = Some(code);
                unavailable()
            });
        }
        serde_json::from_slice(&bytes).map_err(|_| {
            error_code = Some("invalid_json");
            unavailable()
        })
    }
    .await;
    let value = match result {
        Ok(value) => value,
        Err(error) => {
            crate::ai_management::finish(
                app,
                usage_id,
                false,
                &Value::Null,
                error_code,
                upstream_status,
            )
            .await?;
            return Err(error);
        }
    };
    let answer = parse_output(&config.protocol, &value);
    crate::ai_management::finish(
        app,
        usage_id,
        answer.is_ok(),
        &value["usage"],
        answer.as_ref().err().copied(),
        upstream_status,
    )
    .await?;
    answer
        .map(|output| (output, usage_id))
        .map_err(|_| unavailable())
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

#[cfg(test)]
mod tests {
    use super::{ModelPermit, Waiter, timeout_seconds_from};
    use std::collections::BinaryHeap;
    use tokio::sync::{mpsc, oneshot};

    fn waiter(priority: i32, sequence: u64) -> Waiter {
        let (grant, _receiver) = oneshot::channel::<ModelPermit>();
        Waiter {
            priority,
            sequence,
            grant,
        }
    }

    #[test]
    fn priority_queue_prefers_higher_priority_then_fifo() {
        let mut queue = BinaryHeap::new();
        queue.push(waiter(10, 0));
        queue.push(waiter(20, 1));
        queue.push(waiter(20, 2));
        queue.push(waiter(-5, 3));

        let first = queue.pop().expect("first waiter");
        let second = queue.pop().expect("second waiter");
        let third = queue.pop().expect("third waiter");
        let fourth = queue.pop().expect("fourth waiter");

        assert_eq!((first.priority, first.sequence), (20, 1));
        assert_eq!((second.priority, second.sequence), (20, 2));
        assert_eq!((third.priority, third.sequence), (10, 0));
        assert_eq!((fourth.priority, fourth.sequence), (-5, 3));
    }

    #[test]
    fn model_timeout_is_configurable_and_bounded() {
        assert_eq!(timeout_seconds_from(None), 90);
        assert_eq!(timeout_seconds_from(Some("45")), 45);
        assert_eq!(timeout_seconds_from(Some("0")), 1);
        assert_eq!(timeout_seconds_from(Some("900")), 600);
        assert_eq!(timeout_seconds_from(Some("invalid")), 90);
    }

    #[test]
    fn model_permit_release_command_channel_is_constructible() {
        let (sender, _receiver) = mpsc::unbounded_channel();
        let permit = ModelPermit {
            sender,
            armed: false,
        };
        assert!(!permit.armed);
    }
}

#[cfg(test)]
mod reasoning_tests {
    use super::*;
    fn config(protocol: &str, style: &str) -> crate::settings::AiRuntimeConfig {
        crate::settings::AiRuntimeConfig {
            base_url: "https://example.com/v1".into(),
            model: "test".into(),
            api_key: None,
            timeout_seconds: 90,
            assistant_rate_limit_per_minute: 5,
            quality_max_calls_per_job: 20,
            protocol: protocol.into(),
            reasoning_style: style.into(),
        }
    }
    #[test]
    fn request_protocols_and_efforts() {
        for (effort, standard, deepseek) in [
            (Effort::Off, "none", "none"),
            (Effort::Low, "low", "low"),
            (Effort::High, "high", "high"),
            (Effort::ExtraHigh, "xhigh", "max"),
        ] {
            let (path, body, budget) = request_body(
                &config("chat_completions", "openai"),
                vec![],
                true,
                100,
                Some(effort),
            )
            .unwrap();
            assert_eq!(path, "chat/completions");
            assert_eq!(body["reasoning_effort"], standard);
            assert_eq!(body["max_completion_tokens"], budget);
            assert_eq!(body["response_format"]["type"], "json_object");
            assert!(body.get("temperature").is_none());
            let (path, body, _) = request_body(
                &config("responses", "deepseek"),
                vec![],
                true,
                100,
                Some(effort),
            )
            .unwrap();
            assert_eq!(path, "responses");
            assert_eq!(body["reasoning"]["effort"], deepseek);
            assert_eq!(body["text"]["format"]["type"], "json_object");
            assert_eq!(body["store"], false);
            let (_, body, _) = request_body(
                &config("chat_completions", "deepseek"),
                vec![],
                false,
                100,
                Some(effort),
            )
            .unwrap();
            assert_eq!(body["reasoning_effort"], deepseek);
            assert_eq!(
                body["thinking"]["type"],
                if effort == Effort::Off {
                    "disabled"
                } else {
                    "enabled"
                }
            );
        }
    }
    #[test]
    fn reasoning_never_enters_answer() {
        let chat = json!({"choices":[{"finish_reason":"stop","message":{"content":"<think>hidden</think>answer","reasoning_content":"separate"}}]});
        let answer = parse_output("chat_completions", &chat).unwrap();
        assert_eq!(answer.content, "answer");
        assert_eq!(answer.reasoning, "separate\nhidden");
        let response = json!({"status":"completed","output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"summary"}],"encrypted_content":"opaque"},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"answer"}]}]});
        let answer = parse_output("responses", &response).unwrap();
        assert_eq!(answer.content, "answer");
        assert_eq!(answer.reasoning, "summary");
        assert!(parse_output("responses", &json!({"status":"incomplete"})).is_err());
        assert!(
            parse_output(
                "chat_completions",
                &json!({"choices":[{"finish_reason":"length","message":{"content":"partial"}}]})
            )
            .is_err()
        );
        assert_eq!(split_reasoning("<think>unfinished").content, "");
        assert_eq!(split_reasoning("hidden</think>answer").content, "answer");
    }
    #[test]
    fn streaming_keeps_reasoning_and_content_separate() {
        let frames = [
            json!({"choices":[{"index":0,"delta":{"reasoning_content":"分"}}]}),
            json!({"choices":[{"index":0,"delta":{"reasoning_content":"析"}}]}),
            json!({"choices":[{"index":0,"delta":{"content":"答"}}]}),
            json!({"choices":[{"index":0,"delta":{"content":"案"},"finish_reason":"stop"}]}),
            json!({"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":4,"total_tokens":6}}),
        ];
        let stream = frames
            .iter()
            .map(|frame| format!("data: {frame}\r\n\r\n"))
            .collect::<String>()
            + "data: [DONE]\r\n\r\n";
        let value = parse_sse("chat_completions", stream.as_bytes()).unwrap();
        let output = parse_output("chat_completions", &value).unwrap();
        assert_eq!(output.content, "答案");
        assert_eq!(output.reasoning, "分析");
        assert_eq!(value["usage"]["total_tokens"], 6);
        let response = json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"分析"}]},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"答案"}]}]}});
        let stream = format!("event: response.completed\ndata: {response}\n\n");
        let value = parse_sse("responses", stream.as_bytes()).unwrap();
        let output = parse_output("responses", &value).unwrap();
        assert_eq!(output.content, "答案");
        assert_eq!(output.reasoning, "分析");
        assert!(parse_sse("responses", b"data: {\"type\":\"response.created\"}\n\n").is_err());
        assert!(
            parse_sse(
                "chat_completions",
                b"data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n"
            )
            .is_err()
        );
        assert!(
            parse_sse(
                "chat_completions",
                b"data: {\"error\":{\"message\":\"failed\"}}\n\n"
            )
            .is_err()
        );
    }

    #[test]
    fn legacy_requests_preserve_parameters() {
        let (_, body, budget) = request_body(
            &config("chat_completions", "auto"),
            vec![],
            false,
            100,
            None,
        )
        .unwrap();
        assert_eq!(budget, 100);
        assert_eq!(body["max_tokens"], 100);
        assert_eq!(body["temperature"], 0.2);
        assert!(body.get("reasoning_effort").is_none());
        let (_, body, _) = request_body(
            &config("chat_completions", "legacy"),
            vec![],
            false,
            100,
            Some(Effort::Off),
        )
        .unwrap();
        assert!(body.get("reasoning_effort").is_none());
        assert!(
            request_body(
                &config("chat_completions", "legacy"),
                vec![],
                false,
                100,
                Some(Effort::High)
            )
            .is_err()
        );
        let (_, body, _) = request_body(
            &config("chat_completions", "compatible"),
            vec![],
            false,
            100,
            Some(Effort::Off),
        )
        .unwrap();
        assert_eq!(body["reasoning_effort"], "none");
    }

    #[test]
    fn mandatory_reasoning_models_reject_off() {
        let mut cfg = config("responses", "openai");
        cfg.model = "gpt-6.2-sol".into();
        assert!(request_body(&cfg, vec![], false, 100, Some(Effort::Off)).is_err());
        assert!(request_body(&cfg, vec![], false, 100, Some(Effort::Low)).is_ok());
    }
}
