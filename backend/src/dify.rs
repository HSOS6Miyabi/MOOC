use crate::{
    App, auth,
    domain::{Error, Result, bad},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use url::Url;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/dify", get(read).patch(update))
        .route("/classes/{class}/dify/test", post(test))
}

#[derive(Clone)]
pub struct Config {
    enabled: bool,
    base_url: String,
    pub mode: String,
    dataset_id: Option<Uuid>,
    api_key: String,
    inputs: Value,
}

fn normalize(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().trim_end_matches('/').ends_with("/v1")
    {
        return None;
    }
    Some(url.as_str().trim_end_matches('/').to_owned())
}

async fn allowed_urls(app: &App) -> Result<Vec<String>> {
    Ok(crate::runtime_settings::load(app)
        .await?
        .text("DIFY_ALLOWED_BASE_URLS")
        .split([',', '\n', '\r'])
        .filter_map(normalize)
        .collect())
}

async fn stored(app: &App, class: Uuid) -> Result<Option<Config>> {
    stored_on(&app.db, class).await
}

async fn stored_on<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    class: Uuid,
) -> Result<Option<Config>> {
    let row = sqlx::query("SELECT enabled,base_url,mode,dataset_id,api_key,inputs FROM class_dify_settings WHERE class_id=$1")
        .bind(class)
        .fetch_optional(executor)
        .await?;
    Ok(row.map(|row| Config {
        enabled: row.get("enabled"),
        base_url: row.get("base_url"),
        mode: row.get("mode"),
        dataset_id: row.get("dataset_id"),
        api_key: row.get("api_key"),
        inputs: row.get("inputs"),
    }))
}

pub async fn active(app: &App, class: Uuid) -> Result<Option<Config>> {
    Ok(stored(app, class).await?.filter(|config| config.enabled))
}

async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let config = stored(&app, class).await?;
    let mut value = json!({"enabled":false,"base_url":"","mode":"dataset","dataset_id":null,"api_key_configured":false,"inputs":{}});
    if let Some(config) = config {
        value = json!({"enabled":config.enabled,"base_url":config.base_url,"mode":config.mode,"dataset_id":config.dataset_id,"api_key_configured":!config.api_key.is_empty(),"inputs":config.inputs});
    }
    value["allowed_base_urls"] = json!(allowed_urls(&app).await?);
    Ok(Json(value))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let enabled = body["enabled"]
        .as_bool()
        .ok_or(bad("请选择是否启用 Dify"))?;
    let mode = body["mode"].as_str().ok_or(bad("请选择 Dify 接入方式"))?;
    if !matches!(mode, "dataset" | "chat") {
        return Err(bad("Dify 接入方式无效"));
    }
    let allowed = allowed_urls(&app).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT id FROM classes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE")
        .bind(class)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(crate::domain::missing)?;
    let previous = stored_on(&mut *tx, class).await?;
    let raw_url = body["base_url"].as_str().unwrap_or("");
    let base_url = if !enabled && raw_url.is_empty() {
        String::new()
    } else {
        normalize(raw_url)
            .filter(|url| {
                allowed.contains(url)
                    || (!enabled && previous.as_ref().is_some_and(|old| old.base_url == *url))
            })
            .ok_or(bad("请选择管理员批准的 Dify API 地址"))?
    };
    let dataset_id = if mode == "dataset" && (enabled || !body["dataset_id"].is_null()) {
        Some(crate::domain::id(&body, "dataset_id")?)
    } else {
        None
    };
    let inputs = body.get("inputs").cloned().unwrap_or_else(|| json!({}));
    if !inputs.is_object() || inputs.to_string().len() > 16000 {
        return Err(bad("Dify 应用输入必须为 JSON 对象，且不超过 16000 字节"));
    }
    let key = body["api_key"].as_str().unwrap_or("").trim();
    let api_key = if body["clear_api_key"] == true {
        String::new()
    } else if !key.is_empty() {
        key.to_owned()
    } else {
        previous
            .filter(|old| {
                old.base_url == base_url && old.mode == mode && old.dataset_id == dataset_id
            })
            .map(|old| old.api_key)
            .unwrap_or_default()
    };
    if api_key.len() > 4096 || (enabled && api_key.is_empty()) {
        return Err(bad("启用 Dify 需要有效的 API Key"));
    }
    sqlx::query("INSERT INTO class_dify_settings(class_id,enabled,base_url,mode,dataset_id,api_key,inputs) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(class_id) DO UPDATE SET enabled=$2,base_url=$3,mode=$4,dataset_id=$5,api_key=$6,inputs=$7,updated_at=now()")
        .bind(class).bind(enabled).bind(base_url).bind(mode).bind(dataset_id).bind(api_key).bind(inputs)
        .execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action) VALUES($1,$2,$3,'dify_settings_updated')")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).execute(&mut *tx).await?;
    tx.commit().await?;
    read(State(app), headers, Path(class)).await
}

fn upstream_error(message: &str) -> Error {
    Error(StatusCode::BAD_GATEWAY, message.into())
}

#[cfg(test)]
fn chat_timeout_seconds(value: Option<&str>) -> u64 {
    value
        .and_then(|seconds| seconds.parse::<u64>().ok())
        .unwrap_or(300)
        .clamp(1, 600)
}

fn request_timeout(endpoint: &str, chat_seconds: u64) -> Duration {
    let seconds = if endpoint == "/chat-messages" {
        chat_seconds
    } else {
        90
    };
    Duration::from_secs(seconds)
}

fn http_client() -> Result<&'static reqwest::Client> {
    static CLIENT: OnceLock<std::result::Result<reqwest::Client, reqwest::Error>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
        })
        .as_ref()
        .map_err(|_| upstream_error("无法初始化 Dify 客户端"))
}

async fn call(app: &App, config: &Config, endpoint: &str, body: Value) -> Result<Value> {
    if !allowed_urls(app).await?.contains(&config.base_url) || config.api_key.is_empty() {
        return Err(bad("Dify 地址未获批准或尚未配置密钥"));
    }
    let runtime = crate::runtime_settings::load(app).await?;
    let client = http_client()?;
    let timeout = request_timeout(endpoint, runtime.number("DIFY_CHAT_TIMEOUT_SECONDS") as u64);
    let usage_id = crate::ai_management::reserve(
        app,
        None,
        "Dify",
        if endpoint == "/chat-messages" {
            "chat"
        } else {
            "dataset"
        },
        None,
    )
    .await?;
    let mut error_code = None;
    let mut upstream_status = None;
    let result: Result<Value> = async {
        let mut response = client
            .post(format!("{}{endpoint}", config.base_url))
            .timeout(timeout)
            .bearer_auth(&config.api_key)
            .json(&body)
            .send()
            .await
            .map_err(|error| {
                error_code = Some(if error.is_timeout() {
                    "timeout"
                } else {
                    "connection"
                });
                upstream_error("Dify 连接失败或超时")
            })?;
        upstream_status = Some(response.status().as_u16());
        if !response.status().is_success() {
            error_code = Some("http_status");
            return Err(upstream_error(&format!(
                "Dify 返回 HTTP {}",
                response.status().as_u16()
            )));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            error_code = Some(if error.is_timeout() {
                "timeout"
            } else {
                "response_read"
            });
            upstream_error("读取 Dify 响应失败")
        })? {
            if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
                error_code = Some("response_too_large");
                return Err(upstream_error("Dify 响应超过大小限制"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| {
            error_code = Some("invalid_json");
            upstream_error("Dify 响应格式无效")
        })?;
        if endpoint == "/chat-messages" {
            if !value["answer"]
                .as_str()
                .is_some_and(|answer| {
                    let output = crate::llm::split_reasoning(answer);
                    !output.content.trim().is_empty() && output.content.len() <= 48_000
                })
            {
                error_code = Some("empty_answer");
                return Err(upstream_error("Dify 未返回有效答案"));
            }
        } else if !value["records"].is_array() {
            error_code = Some("invalid_payload");
            return Err(upstream_error("Dify 检索响应缺少 records"));
        }
        Ok(value)
    }
    .await;
    let usage = result
        .as_ref()
        .map(|v| &v["metadata"]["usage"])
        .unwrap_or(&Value::Null);
    crate::ai_management::finish(
        app,
        usage_id,
        result.is_ok(),
        usage,
        error_code,
        upstream_status,
    )
    .await?;
    result
}

fn clipped(value: &Value, limit: usize) -> String {
    value.as_str().unwrap_or("").chars().take(limit).collect()
}

fn retrieval_sources(value: &Value) -> Result<Vec<Value>> {
    let records = value["records"]
        .as_array()
        .ok_or_else(|| upstream_error("Dify 检索响应缺少 records"))?;
    Ok(records.iter().take(8).filter_map(|record| {
        let segment = &record["segment"];
        let text = clipped(&segment["content"], 4000);
        if text.trim().is_empty() {
            return None;
        }
        Some(json!({"id":format!("dify:{}",clipped(&segment["id"],128)),"title":clipped(&segment["document"]["name"],200),"collection_name":"Dify 知识库","chapter":format!("分段 {}",segment["position"].as_u64().unwrap_or(0)),"text":text}))
    }).collect())
}

pub async fn retrieve(app: &App, config: &Config, query: &str) -> Result<Vec<Value>> {
    let dataset = config.dataset_id.ok_or(bad("尚未配置 Dify 知识库"))?;
    let query: String = query.chars().take(250).collect();
    let value = call(
        app,
        config,
        &format!("/datasets/{dataset}/retrieve"),
        json!({"query":query}),
    )
    .await?;
    retrieval_sources(&value)
}

impl Config {
    pub fn reasoning_efforts(&self) -> &'static [&'static str] {
        if self.mode == "chat" && self.inputs.get("reasoning_effort").is_some() {
            &["off", "low", "high", "xhigh"]
        } else {
            &["off"]
        }
    }

    pub fn validate_effort(&self, effort: Option<crate::llm::Effort>) -> Result<()> {
        if effort.is_some_and(|e| !self.reasoning_efforts().contains(&e.as_str())) {
            return Err(bad("当前 Dify 应用未配置思考强度输入变量"));
        }
        Ok(())
    }
}

pub async fn chat_with_reasoning(
    app: &App,
    config: &Config,
    query: &str,
    conversation: Uuid,
    effort: Option<crate::llm::Effort>,
) -> Result<(crate::llm::ModelOutput, Vec<Value>)> {
    config.validate_effort(effort)?;
    let mut inputs = config.inputs.clone();
    if let Some(effort) = effort.filter(|_| inputs.get("reasoning_effort").is_some()) {
        inputs["reasoning_effort"] = json!(effort.as_str());
    }
    let value = call(app, config, "/chat-messages", json!({"query":query,"inputs":inputs,"response_mode":"blocking","conversation_id":"","user":conversation.to_string()})).await?;
    let answer = value["answer"]
        .as_str()
        .filter(|answer| !answer.trim().is_empty())
        .ok_or_else(|| upstream_error("Dify 未返回有效答案"))?;
    let sources = value["metadata"]["retriever_resources"].as_array().map(|items| items.iter().take(8).enumerate().map(|(index,item)| json!({"item_id":format!("dify:{}",index),"title":clipped(&item["document_name"],200),"location":"Dify 知识库","excerpt":clipped(&item["content"],180)})).collect::<Vec<Value>>()).unwrap_or_default();
    let mut output = crate::llm::split_reasoning(answer);
    if output.reasoning.is_empty() {
        output.reasoning = value["reasoning_content"].as_str().unwrap_or("").to_owned();
    }
    if output.content.is_empty() {
        return Err(upstream_error("Dify 未返回有效答案"));
    }
    Ok((output, sources))
}

async fn test(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let config = stored(&app, class)
        .await?
        .ok_or(bad("请先保存 Dify 配置"))?;
    let effort = crate::llm::Effort::from_body(&body)?;
    let query = crate::domain::required(&body, "query")?;
    if config.mode == "dataset" {
        let sources = crate::ai_management::scoped(
            crate::ai_management::Context::new("assistant", Some(user.id), Some(class), vec![]),
            retrieve(&app, &config, query),
        )
        .await?;
        Ok(Json(
            json!({"ok":true,"count":sources.len(),"sources":sources.iter().map(|source| json!({"title":source["title"],"excerpt":clipped(&source["text"],180)})).collect::<Vec<_>>()}),
        ))
    } else {
        let (answer, sources) = crate::ai_management::scoped(
            crate::ai_management::Context::new("assistant", Some(user.id), Some(class), vec![]),
            chat_with_reasoning(&app, &config, query, Uuid::new_v4(), effort),
        )
        .await?;
        Ok(Json(
            json!({"ok":true,"answer":answer.content,"reasoning":answer.reasoning,"sources":sources}),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_timeout_defaults_and_limits() {
        assert_eq!(chat_timeout_seconds(None), 300);
        assert_eq!(chat_timeout_seconds(Some("invalid")), 300);
        assert_eq!(chat_timeout_seconds(Some("180")), 180);
        assert_eq!(chat_timeout_seconds(Some("0")), 1);
        assert_eq!(chat_timeout_seconds(Some("900")), 600);
        assert_eq!(
            request_timeout("/datasets/id/retrieve", 300),
            Duration::from_secs(90)
        );
    }

    #[tokio::test]
    async fn reuses_http_client() {
        assert!(std::ptr::eq(http_client().unwrap(), http_client().unwrap()));
    }

    #[test]
    fn validates_api_base_urls() {
        assert_eq!(
            normalize("https://dify.example/v1/").as_deref(),
            Some("https://dify.example/v1")
        );
        assert!(normalize("https://user:secret@dify.example/v1").is_none());
        assert!(normalize("https://dify.example/v1?key=1").is_none());
        assert!(normalize("file:///v1").is_none());
    }

    #[test]
    fn extracts_dataset_segments() {
        let result = retrieval_sources(&json!({"records":[{"segment":{"id":"s1","position":2,"content":"课程内容","document":{"name":"讲义"}}}]})).unwrap();
        assert_eq!(result[0]["text"], "课程内容");
        assert_eq!(result[0]["id"], "dify:s1");
        assert!(retrieval_sources(&json!({"error":"bad"})).is_err());
    }
}

pub async fn admin_documents(app: &App, class: Uuid, page: i64) -> Result<Value> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM classes WHERE id=$1 AND deleted_at IS NULL)",
    )
    .bind(class)
    .fetch_one(&app.db)
    .await?;
    if !exists {
        return Err(crate::domain::missing());
    }
    let config = stored(app, class)
        .await?
        .ok_or_else(|| bad("尚未配置 Dify"))?;
    if !config.enabled
        || config.mode != "dataset"
        || !allowed_urls(app).await?.contains(&config.base_url)
        || config.api_key.is_empty()
    {
        return Err(bad("Dify 知识库未启用或配置无效"));
    }
    let dataset = config
        .dataset_id
        .ok_or_else(|| bad("尚未配置 Dify 知识库"))?;
    let mut response = http_client()?
        .get(format!("{}/datasets/{dataset}/documents", config.base_url))
        .timeout(Duration::from_secs(30))
        .bearer_auth(&config.api_key)
        .query(&[("page", page), ("limit", 50)])
        .send()
        .await
        .map_err(|_| upstream_error("无法连接 Dify 知识库"))?;
    if !response.status().is_success() {
        return Err(upstream_error(&format!(
            "Dify 返回 HTTP {}",
            response.status().as_u16()
        )));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| upstream_error("读取 Dify 响应失败"))?
    {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(upstream_error("Dify 响应超过大小限制"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| upstream_error("Dify 响应格式无效"))?;
    let docs = value["data"]
        .as_array()
        .ok_or_else(|| upstream_error("Dify 文档列表格式无效"))?;
    let items:Vec<Value>=docs.iter().map(|d|json!({"id":clipped(&d["id"],100),"name":clipped(&d["name"],300),"indexing_status":clipped(&d["indexing_status"],60),"display_status":clipped(&d["display_status"],60),"enabled":d["enabled"],"error":if d["indexing_status"]=="error" || d["display_status"]=="error" {Some("Dify 文档索引失败，请在知识库控制台查看处理详情")} else {None}})).collect();
    Ok(
        json!({"items":items,"total":value["total"].as_i64().unwrap_or(items.len() as i64),"has_more":value["has_more"].as_bool().unwrap_or(false)}),
    )
}
