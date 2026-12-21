use crate::{
    App,
    domain::{Result, bad, missing},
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
    date_from: Option<chrono::NaiveDate>,
    date_to: Option<chrono::NaiveDate>,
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
    match (query.date_from, query.date_to) {
        (None, None) => {}
        (Some(from), Some(to)) if from <= to && (to - from).num_days() < 365 => {}
        _ => {
            return Err(bad(
                "自定义日期须填写两端，开始不能晚于结束，最多365个UTC日",
            ));
        }
    }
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
    // The count needs identity joins only when the search predicate actually uses them.
    // The same time/status/feature predicate is also used by the item query below.
    let predicate = "r.created_at>=CASE WHEN $4::date IS NULL THEN now()-make_interval(days=>$1) ELSE ($4::date::timestamp AT TIME ZONE 'UTC') END AND ($5::date IS NULL OR r.created_at<(($5::date+1)::timestamp AT TIME ZONE 'UTC')) AND ($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2) AND ($3='' OR r.feature=$3)";
    let from = format!(
        "FROM ai_model_usage r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE {predicate} AND strpos(lower(concat_ws(' ',r.id::text,r.request_group::text,r.job_id::text,r.provider_name,r.model,u.username,u.display_name,c.name,r.error_code)),lower($6))>0"
    );
    let count_sql = if search.is_empty() {
        format!("SELECT count(*) FROM ai_model_usage r WHERE {predicate}")
    } else {
        format!("SELECT count(*) {from}")
    };
    let count = sqlx::query_scalar(&count_sql)
        .bind(days)
        .bind(&status)
        .bind(&feature)
        .bind(query.date_from)
        .bind(query.date_to);
    let count = if search.is_empty() {
        count
    } else {
        count.bind(&search)
    };
    let total: i64 = count.fetch_one(&app.db).await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT {FIELDS} {from} ORDER BY r.created_at DESC,r.id DESC LIMIT $8 OFFSET $7"
    ))
    .bind(days)
    .bind(status)
    .bind(feature)
    .bind(query.date_from)
    .bind(query.date_to)
    .bind(search)
    .bind((page - 1) * page_size)
    .bind(page_size)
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
