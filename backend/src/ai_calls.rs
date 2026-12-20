use crate::{
    App,
    domain::{Result, UtcLogDays, bad, missing},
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
        .route("/admin/ai-calls", get(list))
        .route("/admin/ai-calls/{id}", get(detail))
}

const FIELDS: &str = "(to_jsonb(r)-'job_lease')||jsonb_build_object(
    'user_name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'class_name',c.name,
    'elapsed_ms',CASE WHEN r.finished_at IS NULL THEN NULL ELSE GREATEST(0,EXTRACT(EPOCH FROM (r.finished_at-r.created_at))*1000)::bigint END,
    'display_status',CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)";

#[derive(Deserialize)]
struct Filters {
    search: Option<String>,
    status: Option<String>,
    feature: Option<String>,
    days: Option<i32>,
    page: Option<i64>,
    page_size: Option<i64>,
    #[serde(flatten)]
    dates: UtcLogDays,
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<Filters>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let search = query.search.unwrap_or_default();
    let status = query.status.unwrap_or_default();
    let feature = query.feature.unwrap_or_default();
    let days = query.days.unwrap_or(30);
    let page = query.page.unwrap_or(1);
    let page_size = query.page_size.unwrap_or(50).clamp(1, 100);
    if search.chars().count() > 200
        || !["", "pending", "interrupted", "success", "failed"].contains(&status.as_str())
        || ![
            "",
            "default",
            "assistant",
            "teaching",
            "quality",
            "insights",
        ]
        .contains(&feature.as_str())
        || !(1..=365).contains(&days)
        || !(1..=100000).contains(&page)
    {
        return Err(bad("调用记录查询条件无效"));
    }
    let range = query.dates.bounds()?;
    let default_dates = if range.from.is_none() && range.until.is_none() {
        "r.created_at>=now()-make_interval(days=>$1)"
    } else {
        "$1::integer IS NOT NULL"
    };
    let total_dates = range.sql("r.created_at", 5);
    let page_dates = range.sql("r.created_at", 7);
    let from = format!(
        "FROM ai_model_usage r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE {default_dates} AND ($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2) AND ($3='' OR r.feature=$3) AND strpos(lower(concat_ws(' ',r.id::text,r.request_group::text,r.job_id::text,r.provider_name,r.model,u.username,u.display_name,c.name,r.error_code)),lower($4))>0"
    );
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) {from} AND {total_dates}"))
        .bind(days)
        .bind(&status)
        .bind(&feature)
        .bind(&search)
        .bind(range.from)
        .bind(range.until)
        .fetch_one(&app.db)
        .await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT {FIELDS} {from} AND {page_dates} ORDER BY r.created_at DESC,r.id DESC LIMIT $6 OFFSET $5"
    ))
    .bind(days)
    .bind(status)
    .bind(feature)
    .bind(search)
    .bind((page - 1) * page_size)
    .bind(page_size)
    .bind(range.from)
    .bind(range.until)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let item: Value = sqlx::query_scalar(&format!("SELECT {FIELDS} FROM ai_model_usage r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE r.id=$1"))
        .bind(id).fetch_optional(&app.db).await?.ok_or_else(missing)?;
    let related: Vec<Value> = sqlx::query_scalar(&format!("SELECT {FIELDS} FROM ai_model_usage r JOIN ai_model_usage origin ON origin.id=$1 LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE r.id<>origin.id AND (r.request_group=origin.request_group OR r.job_id=origin.job_id) ORDER BY r.created_at,r.id LIMIT 200"))
        .bind(id).fetch_all(&app.db).await?;
    Ok(Json(json!({"item":item,"related":related})))
}
