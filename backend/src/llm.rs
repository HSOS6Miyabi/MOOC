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
    let mut body =
        json!({"model":config.model,"messages":messages,"max_tokens":tokens,"temperature":0.2});
    if json_mode {
        body["response_format"] = json!({"type":"json_object"});
    }
    let reservation = (body.to_string().len() as i64)
        .saturating_add(i64::from(tokens))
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
                "{}/chat/completions",
                config.base_url.trim_end_matches('/')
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
        if response.content_length().is_some_and(|n| n > 1024 * 1024) {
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
            if bytes.len() + chunk.len() > 1024 * 1024 {
                error_code = Some("response_too_large");
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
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
    let answer = value["choices"][0]["message"]["content"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(unavailable);
    crate::ai_management::finish(
        app,
        usage_id,
        answer.is_ok(),
        &value["usage"],
        answer.is_err().then_some("empty_answer"),
        upstream_status,
    )
    .await?;
    answer.map(|text| (text, usage_id))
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
