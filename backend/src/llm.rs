use crate::{
    App,
    domain::{Error, Result, bad},
};
use axum::http::StatusCode;
use serde_json::{Value, json};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::sync::{mpsc, oneshot};

enum GateCommand {
    Acquire {
        id: u64,
        priority: i32,
        limit: usize,
        grant: oneshot::Sender<ModelPermit>,
    },
    Cancel(u64),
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

type WaiterKey = (Reverse<i32>, u64);

#[derive(Default)]
struct Waiters {
    sequence: u64,
    by_priority: BTreeMap<WaiterKey, (u64, oneshot::Sender<ModelPermit>)>,
    by_id: HashMap<u64, WaiterKey>,
}

impl Waiters {
    fn push(&mut self, id: u64, priority: i32, grant: oneshot::Sender<ModelPermit>) {
        if grant.is_closed() {
            return;
        }
        let key = (Reverse(priority), self.sequence);
        self.sequence = self.sequence.wrapping_add(1);
        self.by_priority.insert(key, (id, grant));
        self.by_id.insert(id, key);
    }

    fn cancel(&mut self, id: u64) {
        if let Some(key) = self.by_id.remove(&id) {
            self.by_priority.remove(&key);
        }
    }

    fn pop(&mut self) -> Option<oneshot::Sender<ModelPermit>> {
        let (_, (id, grant)) = self.by_priority.pop_first()?;
        self.by_id.remove(&id);
        Some(grant)
    }
}

struct WaitingPermit {
    sender: mpsc::UnboundedSender<GateCommand>,
    receiver: oneshot::Receiver<ModelPermit>,
    id: u64,
    granted: bool,
}

impl Drop for WaitingPermit {
    fn drop(&mut self) {
        if !self.granted {
            // Close before enqueueing cancellation. If a grant raced with it,
            // the receiver drops that permit and releases the slot in turn.
            self.receiver.close();
            let _ = self.sender.send(GateCommand::Cancel(self.id));
        }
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
                let mut waiting = Waiters::default();
                while let Some(command) = receiver.recv().await {
                    match command {
                        GateCommand::Acquire {
                            id,
                            priority,
                            limit: configured_limit,
                            grant,
                        } => {
                            limit = configured_limit;
                            waiting.push(id, priority, grant);
                        }
                        GateCommand::Cancel(id) => waiting.cancel(id),
                        GateCommand::Release => {
                            active = active.saturating_sub(1);
                        }
                    }
                    while active < limit {
                        let Some(grant) = waiting.pop() else {
                            break;
                        };
                        active += 1;
                        let permit = ModelPermit {
                            sender: scheduler_sender.clone(),
                            armed: true,
                        };
                        if let Err(mut rejected) = grant.send(permit) {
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
    static NEXT_WAITER: AtomicU64 = AtomicU64::new(0);
    let id = NEXT_WAITER.fetch_add(1, Ordering::Relaxed);
    let sender = model_gate();
    let (grant, receiver) = oneshot::channel();
    sender
        .send(GateCommand::Acquire {
            id,
            priority: priority.clamp(-100, 100),
            limit,
            grant,
        })
        .map_err(|_| unavailable())?;
    let mut waiting = WaitingPermit {
        sender,
        receiver,
        id,
        granted: false,
    };
    let permit = (&mut waiting.receiver).await.map_err(|_| unavailable())?;
    waiting.granted = true;
    Ok(permit)
}

#[cfg(test)]
mod waiter_cleanup_tests {
    use super::*;

    #[test]
    fn abandonment_removes_one_waiting_entry_without_reordering_other_waiters() {
        let mut waiters = Waiters::default();
        let (blocked, gone) = oneshot::channel();
        let (urgent, _urgent_rx) = oneshot::channel();
        let (first, _first_rx) = oneshot::channel();
        let (second, _second_rx) = oneshot::channel();
        let (low, _low_rx) = oneshot::channel();
        waiters.push(0, 15, first);
        waiters.push(1, 15, blocked);
        waiters.push(2, 15, second);
        waiters.push(3, 40, urgent);
        waiters.push(4, 0, low);
        drop(gone);
        waiters.cancel(1);
        assert_eq!(waiters.by_priority.len(), 4);
        assert_eq!(waiters.by_id.len(), 4);
        for id in [3, 0, 2, 4] {
            assert!(waiters.by_id.contains_key(&id));
            assert!(waiters.pop().is_some());
            assert!(!waiters.by_id.contains_key(&id));
        }
        assert!(waiters.by_id.is_empty());
        assert!(waiters.by_priority.is_empty());
    }

    #[test]
    fn dropping_waiter_closes_receiver_before_sending_cancel() {
        let (sender, mut commands) = mpsc::unbounded_channel();
        let (grant, receiver) = oneshot::channel();
        drop(WaitingPermit {
            sender,
            receiver,
            id: 17,
            granted: false,
        });
        assert!(grant.is_closed());
        assert!(matches!(
            commands.try_recv().unwrap(),
            GateCommand::Cancel(17)
        ));
    }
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

const ALL_EFFORTS: &[&str] = &["off", "low", "high", "xhigh"];
const NO_EFFORTS: &[&str] = &["off"];

fn resolved_style(model: &str, base_url: &str, style: &str) -> &'static str {
    if style != "auto" {
        return match style {
            "openai" => "openai",
            "deepseek" => "deepseek",
            "dashscope" => "dashscope",
            "compatible" => "compatible",
            "legacy" => "legacy",
            _ => "invalid",
        };
    }
    let model = model.to_ascii_lowercase();
    let host = url::Url::parse(base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_default();
    if model.starts_with("gpt-4")
        || model.starts_with("gpt-3")
        || model.starts_with("qwen2")
        || model.starts_with("llama3")
    {
        "legacy"
    } else if host == "api.deepseek.com" {
        "deepseek"
    } else if host == "aliyuncs.com" || host.ends_with(".aliyuncs.com") {
        "dashscope"
    } else if model.starts_with("gpt-5")
        || model.starts_with("gpt-6")
        || model.starts_with("o1")
        || model.starts_with("o3")
        || model.starts_with("o4")
    {
        "openai"
    } else if model.starts_with("deepseek") {
        "deepseek"
    } else if model.starts_with("qwen3")
        || model.starts_with("qwen4")
        || model.starts_with("gpt-oss")
    {
        "compatible"
    } else {
        "auto"
    }
}

pub fn reasoning_efforts(model: &str, base_url: &str, style: &str) -> &'static [&'static str] {
    let model = model.to_ascii_lowercase();
    match resolved_style(&model, base_url, style) {
        "legacy" | "invalid" => NO_EFFORTS,
        "openai" => {
            if model.starts_with("gpt-6.2")
                || model.starts_with("gpt-6.1-sol")
                || model.starts_with("gpt-6-astra")
            {
                &["low", "high", "xhigh"]
            } else if model.starts_with("o1")
                || model.starts_with("o3")
                || model.starts_with("o4")
                || model == "gpt-5"
                || model.starts_with("gpt-5-")
            {
                &["low", "high"]
            } else if model.starts_with("gpt-5.1") && !model.contains("codex") {
                &["off", "low", "high"]
            } else {
                ALL_EFFORTS
            }
        }
        "dashscope" if model.contains("glm-5.3") || model.contains("kimi-k2.7-code") => {
            &["low", "high", "xhigh"]
        }
        _ => ALL_EFFORTS,
    }
}

pub fn check_effort(
    config: &crate::settings::AiRuntimeConfig,
    effort: Option<Effort>,
) -> Result<()> {
    if let Some(effort) = effort {
        let options = reasoning_efforts(&config.model, &config.base_url, &config.reasoning_style);
        if !options.contains(&effort.as_str()) {
            return Err(bad(if effort == Effort::Off {
                "所选模型必须启用思考，请选择可用的思考强度"
            } else {
                "所选模型不支持此思考强度，请选择可用档位"
            }));
        }
    }
    Ok(())
}

fn request_body(
    config: &crate::settings::AiRuntimeConfig,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    requested: Option<Effort>,
) -> Result<(&'static str, Value, u32)> {
    check_effort(config, requested)?;
    let model = config.model.to_ascii_lowercase();
    let style = resolved_style(&model, &config.base_url, &config.reasoning_style);
    let moenet = model == "moenet-best" && style == "compatible";
    let deepseek = style == "deepseek";
    let openai = style == "openai";
    let dashscope = style == "dashscope";
    if style == "invalid" {
        return Err(bad("模型推理参数格式无效"));
    }
    let effort = requested
        .or(if moenet { Some(Effort::Off) } else { None })
        .or_else(|| (deepseek || openai || dashscope).then_some(Effort::Low));
    let enabled = effort.is_some_and(|e| e != Effort::Off);
    let budget = tokens.saturating_add(effort.map_or(0, Effort::extra_tokens));
    let effort_value = |effort: Effort| {
        if dashscope {
            if model.contains("deepseek") || model.contains("glm-5") || model.contains("kimi-k3.1")
            {
                return effort.provider_value(true);
            }
            if effort == Effort::High
                && (model.contains("qwen3.8") || model.contains("qwen3.6-flash"))
            {
                return "medium";
            }
        }
        effort.provider_value(deepseek)
    };
    // Unclassified existing services retain their original non-thinking request format.
    // An explicit compatible profile opts in to the standard disabling parameter.
    let send_effort = style != "legacy" && (style != "auto" || enabled);
    if config.protocol == "responses" {
        let mut body =
            json!({"model":config.model,"input":messages,"max_output_tokens":budget,"store":false});
        if let Some(effort) = effort.filter(|_| send_effort) {
            body["reasoning"] = json!({"effort":effort_value(effort)});
            if openai && enabled {
                body["reasoning"]["summary"] = json!("auto");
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
        if let Some(effort) = effort.filter(|_| send_effort) {
            if moenet {
                body["chat_template_kwargs"] = json!({"enable_thinking": enabled});
                body["reasoning_effort"] = json!(match effort {
                    Effort::Off => "none",
                    Effort::ExtraHigh => "max",
                    other => other.as_str(),
                });
            } else if deepseek {
                body["thinking"] = json!({"type":if enabled {"enabled"} else {"disabled"}});
                body["reasoning_effort"] = json!(effort_value(effort));
            } else if dashscope {
                body["enable_thinking"] = json!(enabled);
                if enabled {
                    if (model.starts_with("qwen3")
                        || model.starts_with("qwen-plus")
                        || model.starts_with("qwen-flash"))
                        && !model.starts_with("qwen3.8")
                        && !model.starts_with("qwen3.6-flash")
                    {
                        body["thinking_budget"] = json!(effort.extra_tokens());
                        body["max_tokens"] = json!(tokens);
                    } else {
                        body["reasoning_effort"] = json!(effort_value(effort));
                    }
                }
            } else {
                body["reasoning_effort"] = json!(effort_value(effort));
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

// Separate provider-defined reasoning envelopes while preserving literal examples in
// JSON, inline code and fenced code blocks.
pub fn split_reasoning(text: &str) -> ModelOutput {
    fn json_body(text: &str) -> bool {
        matches!(text.trim_start().as_bytes().first(), Some(b'{' | b'['))
            && serde_json::from_str::<Value>(text).is_ok()
    }

    if json_body(text) {
        return ModelOutput {
            content: text.to_owned(),
            reasoning: String::new(),
        };
    }

    let mut output = ModelOutput::default();
    let mut cursor = 0;
    let mut depth = 0usize;
    let mut code: Option<(u8, usize)> = None;
    let mut saw_tag = false;
    while cursor < text.len() {
        let rest = &text[cursor..];
        let bytes = rest.as_bytes();
        if depth == 0 && (bytes[0] == b'\x60' || bytes[0] == b'~') {
            let marker = bytes[0];
            let count = bytes.iter().take_while(|&&b| b == marker).count();
            if code.is_none() && (marker == b'\x60' || count >= 3) {
                code = Some((marker, count));
            } else if code.is_some_and(|(kind, size)| {
                kind == marker && (count == size || (size >= 3 && count >= size))
            }) {
                code = None;
            }
            output.content.push_str(&rest[..count]);
            cursor += count;
            continue;
        }
        if code.is_none() || depth > 0 {
            let starts = |tag: &[u8]| {
                bytes
                    .get(..tag.len())
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case(tag))
            };
            if starts(b"<think>") {
                if depth == 0 && !output.reasoning.is_empty() {
                    output.reasoning.push('\n');
                }
                saw_tag = true;
                depth += 1;
                cursor += 7;
                continue;
            }
            if starts(b"</think>") {
                saw_tag = true;
                if depth > 0 {
                    depth -= 1;
                } else {
                    // Some servers omit the opening tag.
                    if !output.reasoning.is_empty() {
                        output.reasoning.push('\n');
                    }
                    output
                        .reasoning
                        .push_str(&std::mem::take(&mut output.content));
                }
                cursor += 8;
                if depth == 0 && output.content.trim().is_empty() && json_body(&text[cursor..]) {
                    output.content.push_str(&text[cursor..]);
                    break;
                }
                continue;
            }
        }
        let ch = rest.chars().next().expect("nonempty");
        if depth > 0 {
            output.reasoning.push(ch);
        } else {
            output.content.push(ch);
        }
        cursor += ch.len_utf8();
    }
    if depth > 0 {
        output.content.clear();
    } else if saw_tag {
        output.content = output.content.trim().to_owned();
    }
    output.reasoning = output.reasoning.trim().to_owned();
    output
}

fn parse_output(protocol: &str, value: &Value) -> std::result::Result<ModelOutput, &'static str> {
    let mut output = ModelOutput::default();
    if !value["error"].is_null() {
        return Err("upstream_error");
    }
    if protocol == "responses" {
        if value["status"] != "completed" {
            return Err("incomplete_response");
        }
        if let Some(items) = value["output"].as_array() {
            for item in items {
                match item["type"].as_str() {
                    Some("reasoning") => {
                        let mut reasoning = String::new();
                        for field in ["content", "summary"] {
                            if let Some(parts) = item[field].as_array() {
                                for part in parts {
                                    if matches!(
                                        part["type"].as_str(),
                                        Some("summary_text" | "reasoning_text" | "text")
                                    ) {
                                        append_text(&mut reasoning, &part["text"]);
                                    }
                                }
                            }
                            if !reasoning.trim().is_empty() {
                                break;
                            }
                        }
                        if !reasoning.trim().is_empty() {
                            append_text(&mut output.reasoning, &Value::String(reasoning));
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
        if let Some(text) = message["content"].as_str() {
            output.content.push_str(text);
        } else if let Some(parts) = message["content"].as_array() {
            for part in parts {
                match part["type"].as_str() {
                    Some("text" | "output_text") => {
                        if let Some(text) = part["text"].as_str() {
                            output.content.push_str(text);
                        }
                    }
                    Some("reasoning_text" | "thinking") => {
                        append_text(&mut output.reasoning, &part["text"]);
                    }
                    Some("refusal") => return Err("model_refusal"),
                    _ => {}
                }
            }
        }
        for field in ["reasoning_content", "reasoning", "thinking"] {
            if let Some(text) = message[field].as_str().filter(|s| !s.trim().is_empty()) {
                output.reasoning = text.to_owned();
                break;
            }
        }
    }
    if protocol != "responses" && output.reasoning.is_empty() {
        output.reasoning = reasoning_details(&value["choices"][0]["message"]["reasoning_details"]);
    }
    let separated = split_reasoning(&output.content);
    output.content = separated.content;
    if output.reasoning.is_empty() {
        output.reasoning = separated.reasoning;
    } else if !separated.reasoning.is_empty() && output.reasoning.trim() != separated.reasoning {
        output.reasoning.push('\n');
        output.reasoning.push_str(&separated.reasoning);
    }
    if output.content.trim().is_empty() {
        return Err("empty_answer");
    }
    Ok(output)
}

fn reasoning_details(parts: &Value) -> String {
    let mut result = String::new();
    if let Some(parts) = parts.as_array() {
        for part in parts {
            match part["type"].as_str() {
                Some("reasoning.text") => {
                    if let Some(text) = part["text"].as_str() {
                        result.push_str(text);
                    }
                }
                Some("reasoning.summary") => {
                    if let Some(text) = part["summary"].as_str() {
                        result.push_str(text);
                    }
                }
                _ => {}
            }
        }
    }
    result
}

fn parse_sse(protocol: &str, bytes: &[u8]) -> std::result::Result<Value, &'static str> {
    use std::collections::BTreeMap;

    let text = std::str::from_utf8(bytes).map_err(|_| "invalid_stream")?;
    let mut lines = Vec::new();
    let mut event_name = "";
    let mut content = String::new();
    let mut reasoning = String::new();
    let mut detail_reasoning = String::new();
    let mut refusal = String::new();
    let mut finish = None;
    let mut usage = Value::Null;
    let mut terminal = None;
    let mut response_text = BTreeMap::<(u64, u64), String>::new();
    let mut response_reasoning = BTreeMap::<(u64, u64), String>::new();
    let mut response_summaries = BTreeMap::<(u64, u64), String>::new();
    let mut response_refused = false;
    for line in text
        .trim_start_matches('\u{feff}')
        .lines()
        .chain(std::iter::once(""))
    {
        if let Some(data) = line.strip_prefix("data:") {
            lines.push(data.strip_prefix(' ').unwrap_or(data));
            continue;
        }
        if let Some(name) = line.strip_prefix("event:") {
            event_name = name.trim();
            continue;
        }
        if !line.is_empty() {
            continue;
        }
        let name = std::mem::take(&mut event_name);
        if lines.is_empty() {
            continue;
        }
        let raw = lines.join("\n");
        lines.clear();
        if raw == "[DONE]" {
            break;
        }
        let event: Value = serde_json::from_str(&raw).map_err(|_| "invalid_stream")?;
        let kind = event["type"].as_str().unwrap_or(name);
        if !event["error"].is_null() || kind == "error" {
            return Err("upstream_stream_error");
        }
        if protocol == "responses" {
            let output_index = event["output_index"].as_u64().unwrap_or(0);
            let content_index = event["content_index"].as_u64().unwrap_or(0);
            let summary_index = event["summary_index"].as_u64().unwrap_or(0);
            match kind {
                "response.output_text.delta" => {
                    if let Some(delta) = event["delta"].as_str() {
                        response_text
                            .entry((output_index, content_index))
                            .or_default()
                            .push_str(delta);
                    }
                }
                "response.reasoning_text.delta" | "response.reasoning_summary_text.delta" => {
                    if let Some(delta) = event["delta"].as_str() {
                        if kind == "response.reasoning_text.delta" {
                            response_reasoning
                                .entry((output_index, content_index))
                                .or_default()
                                .push_str(delta);
                        } else {
                            response_summaries
                                .entry((output_index, summary_index))
                                .or_default()
                                .push_str(delta);
                        }
                    }
                }
                "response.refusal.delta" | "response.refusal.done" => response_refused = true,
                "response.incomplete"
                | "response.failed"
                | "response.cancelled"
                | "response.completed" => {
                    let mut response = event["response"].clone();
                    if !response.is_object() {
                        return Err("invalid_stream");
                    }
                    if kind != "response.completed" || response["status"].is_null() {
                        response["status"] = json!(kind.trim_start_matches("response."));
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
                detail_reasoning.push_str(&reasoning_details(&delta["reasoning_details"]));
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
        let mut result = terminal.ok_or("incomplete_response")?;
        if response_refused {
            result["error"] = json!({"code":"model_refusal"});
        }
        if result["status"] != "completed" || !result["error"].is_null() {
            return Ok(result);
        }
        let mut items = result["output"].as_array().cloned().unwrap_or_default();
        let has_text = items.iter().any(|item| {
            item["type"] == "message"
                && item["content"].as_array().is_some_and(|parts| {
                    parts.iter().any(|part| {
                        part["type"] == "output_text"
                            && part["text"].as_str().is_some_and(|t| !t.is_empty())
                    })
                })
        });
        let has_reasoning = items.iter().any(|item| {
            item["type"] == "reasoning"
                && ["summary", "content"].iter().any(|field| {
                    item[*field].as_array().is_some_and(|parts| {
                        parts
                            .iter()
                            .any(|part| part["text"].as_str().is_some_and(|t| !t.is_empty()))
                    })
                })
        });
        if !has_text && !response_text.is_empty() {
            items.push(json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":response_text.into_values().collect::<String>()}]}));
        }
        if !has_reasoning {
            let raw_items = response_reasoning
                .keys()
                .map(|(index, _)| *index)
                .collect::<std::collections::BTreeSet<_>>();
            for (key, summary) in response_summaries {
                if !raw_items.contains(&key.0) {
                    response_reasoning.insert(key, summary);
                }
            }
            if !response_reasoning.is_empty() {
                items.push(json!({"type":"reasoning","content":[{"type":"reasoning_text","text":response_reasoning.into_values().collect::<Vec<_>>().join("\n")}]}));
            }
        }
        result["output"] = json!(items);
        return Ok(result);
    }
    let finish = finish.ok_or("incomplete_response")?;
    if reasoning.trim().is_empty() {
        reasoning = detail_reasoning;
    }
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
    complete_output_stream(
        app, messages, json_mode, tokens, priority, retry_of, effort, None,
    )
    .await
}

// Decode complete SSE records only. Keep partial UTF-8 sequences until the next chunk.
#[derive(Default)]
struct Preview {
    offset: usize,
    data: Vec<u8>,
    in_band: bool,
}

impl Preview {
    async fn update(
        &mut self,
        bytes: &[u8],
        protocol: &str,
        sender: &tokio::sync::mpsc::Sender<ModelOutput>,
    ) {
        while let Some(end) = bytes[self.offset..].iter().position(|b| *b == b'\n') {
            let line = &bytes[self.offset..self.offset + end];
            self.offset += end + 1;
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if let Some(data) = line.strip_prefix(b"data:") {
                self.data.extend_from_slice(data);
                self.data.push(b'\n');
            }
            if !line.is_empty() || self.data.is_empty() {
                continue;
            }
            let parsed = serde_json::from_slice::<Value>(&self.data);
            self.data.clear();
            let Ok(event) = parsed else { continue };
            let mut part = ModelOutput::default();
            if protocol == "responses" {
                let Some(text) = event["delta"].as_str() else {
                    continue;
                };
                match event["type"].as_str() {
                    Some("response.output_text.delta") => part.content = text.to_owned(),
                    Some("response.reasoning_summary_text.delta") => {
                        part.reasoning = text.to_owned()
                    }
                    _ => continue,
                }
            } else {
                let choice = &event["choices"][0];
                if choice["index"].as_u64().unwrap_or(0) != 0 {
                    continue;
                }
                let delta = &choice["delta"];
                part.content = delta["content"].as_str().unwrap_or_default().to_owned();
                for field in ["reasoning_content", "reasoning", "thinking"] {
                    if let Some(text) = delta[field].as_str().filter(|v| !v.is_empty()) {
                        part.reasoning = text.to_owned();
                        break;
                    }
                }
                if part.content.contains("<think") || part.content.contains("</think") {
                    self.in_band = true;
                }
                if self.in_band {
                    part.content.clear();
                }
            }
            if (!part.content.is_empty() || !part.reasoning.is_empty())
                && sender.send(part).await.is_err()
            {
                return;
            }
        }
    }
}

pub async fn complete_output_stream(
    app: &App,
    messages: Vec<Value>,
    json_mode: bool,
    tokens: u32,
    priority: i32,
    retry_of: Option<uuid::Uuid>,
    effort: Option<Effort>,
    previews: Option<tokio::sync::mpsc::Sender<ModelOutput>>,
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
    let (endpoint, mut body, budget) = request_body(&config, messages, json_mode, tokens, effort)?;
    if previews.is_some()
        && config.reasoning_style != "legacy"
        && config.reasoning_style != "deepseek"
    {
        body["stream"] = json!(true);
        if config.protocol == "chat_completions" {
            body["stream_options"] = json!({"include_usage":true});
        }
    }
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
        let mut preview = Preview::default();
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
            if is_sse && let Some(sender) = &previews {
                preview.update(&bytes, &config.protocol, sender).await;
            }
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
            &config("chat_completions", "auto"),
            vec![],
            false,
            100,
            Some(Effort::Off),
        )
        .unwrap();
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
    fn provider_capabilities_match_known_model_families() {
        let mut cfg = config("chat_completions", "openai");
        for (model, options) in [
            ("gpt-5", &["low", "high"][..]),
            ("gpt-5-mini", &["low", "high"][..]),
            ("o3", &["low", "high"][..]),
            ("gpt-5.1", &["off", "low", "high"][..]),
            ("gpt-5.2", ALL_EFFORTS),
            ("gpt-6.2-sol", &["low", "high", "xhigh"][..]),
        ] {
            cfg.model = model.into();
            assert_eq!(reasoning_efforts(model, &cfg.base_url, "openai"), options);
            for effort in [Effort::Off, Effort::Low, Effort::High, Effort::ExtraHigh] {
                assert_eq!(
                    request_body(&cfg, vec![], false, 100, Some(effort)).is_ok(),
                    options.contains(&effort.as_str())
                );
            }
        }
        cfg.reasoning_style = "dashscope".into();
        cfg.model = "qwen3.8-max".into();
        let (_, high, _) = request_body(&cfg, vec![], false, 100, Some(Effort::High)).unwrap();
        let (_, xhigh, _) =
            request_body(&cfg, vec![], false, 100, Some(Effort::ExtraHigh)).unwrap();
        assert_eq!(high["reasoning_effort"], "medium");
        assert_eq!(xhigh["reasoning_effort"], "xhigh");
        cfg.model = "qwen3-32b".into();
        let (_, old, _) = request_body(&cfg, vec![], false, 100, Some(Effort::High)).unwrap();
        assert_eq!(old["thinking_budget"], 16384);
        assert_eq!(old["max_tokens"], 100);
        assert!(old.get("reasoning_effort").is_none());
    }

    #[test]
    fn literal_markup_and_nested_reasoning_are_separated() {
        let literal = r#"{"explanation":"示例 <think>文本</think>"}"#;
        assert_eq!(split_reasoning(literal).content, literal);
        let example = "代码示例：\n\x60\x60\x60xml\n<think>例子</think>\n\x60\x60\x60\n以及 \x60<think>\x60。";
        assert_eq!(split_reasoning(example).content, example);
        let output = split_reasoning("<think>outer<THINK>nested</THINK>tail</think>\nanswer");
        assert_eq!(output.content, "answer");
        assert_eq!(output.reasoning, "outernestedtail");
        assert_eq!(
            split_reasoning(&format!("<think>work</think>\n{literal}")).content,
            literal
        );
        assert!(parse_output("chat_completions", &json!({"choices":[{"finish_reason":"stop","message":{"content":"partial<think>unfinished"}}]})).is_err());
        assert!(parse_output("responses", &json!({"output":[{"type":"message","content":[{"type":"output_text","text":"partial"}]}]})).is_err());
    }

    #[test]
    fn streaming_details_and_sparse_completed_responses() {
        let chat = [
            json!({"choices":[{"index":0,"delta":{"reasoning_details":[{"type":"reasoning.text","text":"one"}]}}]}),
            json!({"choices":[{"index":0,"delta":{"reasoning_details":[{"type":"reasoning.text","text":" two"},{"type":"reasoning.encrypted","data":"opaque"}]}}]}),
            json!({"choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}]}),
        ];
        let stream = chat
            .iter()
            .map(|v| format!("data: {v}\n\n"))
            .collect::<String>();
        let output = parse_output(
            "chat_completions",
            &parse_sse("chat_completions", stream.as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(output.reasoning, "one two");
        assert_eq!(output.content, "answer");
        let events = [
            json!({"type":"response.reasoning_summary_text.delta","output_index":0,"summary_index":0,"delta":"reasoning"}),
            json!({"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"an"}),
            json!({"type":"response.output_text.delta","output_index":1,"content_index":0,"delta":"swer"}),
            json!({"type":"response.completed","response":{"status":"completed","output":[],"usage":{"total_tokens":9}}}),
        ];
        let stream = events
            .iter()
            .map(|v| format!("data: {v}\n\n"))
            .collect::<String>();
        let value = parse_sse("responses", stream.as_bytes()).unwrap();
        let output = parse_output("responses", &value).unwrap();
        assert_eq!(output.content, "answer");
        assert_eq!(output.reasoning, "reasoning");
        assert_eq!(value["usage"]["total_tokens"], 9);
        let failed = parse_sse("responses",b"event: response.failed\ndata: {\"response\":{\"status\":\"completed\",\"usage\":{\"total_tokens\":42}}}\n\n").unwrap();
        assert_eq!(failed["usage"]["total_tokens"], 42);
        assert!(parse_output("responses", &failed).is_err());
        let incomplete = parse_sse("responses", b"data: {\"type\":\"response.incomplete\",\"response\":{\"usage\":{\"total_tokens\":7}}}\n\n").unwrap();
        assert_eq!(incomplete["usage"]["total_tokens"], 7);
        assert!(parse_output("responses", &incomplete).is_err());
    }

    #[test]
    fn mandatory_reasoning_models_reject_off() {
        let mut cfg = config("responses", "openai");
        cfg.model = "gpt-6.2-sol".into();
        assert!(request_body(&cfg, vec![], false, 100, Some(Effort::Off)).is_err());
        assert!(request_body(&cfg, vec![], false, 100, Some(Effort::Low)).is_ok());
    }
}
