use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::get,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/assistant", get(read).patch(update))
        .route(
            "/classes/{class}/assistant-conversations",
            get(conversations),
        )
        .route("/classes/{class}/assistant-usage", get(usage))
}

pub async fn settings(app: &App, class: Uuid) -> Result<Value> {
    let value:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('enabled',COALESCE(s.enabled,true),'name',COALESCE(s.name,'课程 AI 助教'),'welcome',COALESCE(s.welcome,''),'instructions',COALESCE(s.instructions,'')) FROM classes c LEFT JOIN class_assistant_settings s ON s.class_id=c.id WHERE c.id=$1").bind(class).fetch_optional(&app.db).await?;
    value.ok_or(missing())
}

pub async fn require_enabled(app: &App, class: Uuid) -> Result<()> {
    if settings(app, class).await?["enabled"] != true {
        return Err(bad("教师已暂停本教学班的 AI 助教"));
    }
    Ok(())
}

async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let mut value = settings(&app, class).await?;
    let manager = auth::class_access(&app, &user, class, true).await.is_ok();
    if !manager {
        value.as_object_mut().unwrap().remove("instructions");
    }
    let configured = crate::ai_management::configured(&app, "assistant").await;
    value["configured"] = json!(configured);
    value["available"] = json!(
        configured
            && value["enabled"] == true
            && crate::assistant::permitted(&app, &user).await.is_ok()
    );
    value["history_available"] = json!(crate::assistant::permitted(&app, &user).await.is_ok());
    let dify = crate::dify::active(&app, class).await?;
    value["reasoning_efforts"] =
        json!(match dify.as_ref().filter(|config| config.mode == "chat") {
            Some(config) => config.reasoning_efforts(),
            None => crate::ai_management::feature_reasoning_efforts(&app, "assistant").await,
        });
    value["dify_mode"] = json!(dify.map(|c| c.mode));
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
    settings(&app, class).await?;
    let enabled = body["enabled"].as_bool().ok_or(bad("请选择助教状态"))?;
    let name = crate::domain::required(&body, "name")?;
    let welcome = body["welcome"].as_str().unwrap_or("").trim();
    let instructions = body["instructions"].as_str().unwrap_or("").trim();
    if name.chars().count() > 80
        || welcome.chars().count() > 500
        || instructions.chars().count() > 2000
    {
        return Err(bad("助教名称、欢迎语或教学要求过长"));
    }
    sqlx::query("INSERT INTO class_assistant_settings(class_id,enabled,name,welcome,instructions) VALUES($1,$2,$3,$4,$5) ON CONFLICT(class_id) DO UPDATE SET enabled=$2,name=$3,welcome=$4,instructions=$5,updated_at=now()").bind(class).bind(enabled).bind(name).bind(welcome).bind(instructions).execute(&app.db).await?;
    read(State(app), headers, Path(class)).await
}

#[derive(Deserialize)]
struct ConversationFilter {
    item_id: Option<Uuid>,
    assessment_id: Option<Uuid>,
    #[serde(default)]
    offset: i64,
}

async fn conversations(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(query): Query<ConversationFilter>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    crate::assistant::permitted(&app, &user).await?;
    auth::class_access(&app, &user, class, false).await?;
    if let Some(item) = query.item_id {
        crate::assistant::course(&app, &user, class, item).await?;
    }
    if let Some(assessment) = query.assessment_id {
        crate::assistant::homework(&app, &user, class, assessment).await?;
    }
    let offset = query.offset.clamp(0, 100000);
    let mut rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',c.id,'created_at',c.created_at,'title',COALESCE(NULLIF(c.title,''),'新对话'),'updated_at',c.updated_at) AS item FROM ai_conversations c WHERE c.class_id=$1 AND c.user_id=$2 AND c.deleted_at IS NULL AND c.item_id IS NOT DISTINCT FROM $3 AND c.assessment_id IS NOT DISTINCT FROM $4 ORDER BY c.updated_at DESC,c.id DESC LIMIT 31 OFFSET $5").bind(class).bind(user.id).bind(query.item_id).bind(query.assessment_id).bind(offset).fetch_all(&app.db).await?;
    let more = rows.len() > 30;
    rows.truncate(30);
    Ok(Json(json!({"items":rows,"more":more})))
}

#[derive(Deserialize)]
struct UsageFilter {
    days: Option<i32>,
}

async fn usage(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(query): Query<UsageFilter>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if auth::class_access(&app, &user, class, true).await.is_err() {
        return Err(forbidden());
    }
    settings(&app, class).await?;
    let days = query.days.unwrap_or(30);
    if ![7, 30, 90].contains(&days) {
        return Err(bad("统计时段必须为 7、30 或 90 天"));
    }
    let data: Value = sqlx::query_scalar(include_str!("assistant_usage.sql"))
        .bind(class)
        .bind(days)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(data))
}
