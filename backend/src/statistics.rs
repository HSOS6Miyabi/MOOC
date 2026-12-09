use crate::{
    App, auth,
    domain::{Result, bad},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::get,
};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use uuid::Uuid;
#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum StatisticsView {
    #[default]
    Overview,
    Attempts,
    Export,
}

#[derive(Deserialize)]
struct Filters {
    assessment_id: Option<Uuid>,
    student_id: Option<Uuid>,
    from: Option<chrono::DateTime<chrono::Utc>>,
    until: Option<chrono::DateTime<chrono::Utc>>,
    #[serde(default)]
    summary: bool,
    #[serde(default)]
    view: StatisticsView,
    selected_only: Option<bool>,
    search: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
}
pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/classes/{class}/assessment-statistics", get(exams))
}
async fn exams(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(filter): Query<Filters>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    if filter
        .from
        .zip(filter.until)
        .is_some_and(|(from, until)| from > until)
    {
        return Err(bad("统计开始时间不能晚于结束时间"));
    }
    Ok(Json(statistics(&app, class, &filter).await?))
}

async fn statistics(app: &App, class: Uuid, filter: &Filters) -> Result<Value> {
    if !filter.summary {
        let sql = concat!(
            include_str!("assessment_statistics_base.sql"),
            include_str!("assessment_statistics_detail.sql")
        );
        return Ok(sqlx::query_scalar(sql)
            .bind(class)
            .bind(filter.assessment_id)
            .bind(filter.student_id)
            .bind(filter.from)
            .bind(filter.until)
            .bind("")
            .bind(false)
            .fetch_one(&app.db)
            .await?);
    }
    let search: String = filter
        .search
        .as_deref()
        .unwrap_or_default()
        .trim()
        .chars()
        .take(200)
        .collect();
    let offset = filter.offset.unwrap_or(0);
    let limit = filter.limit.unwrap_or(50);
    if offset < 0 || !(1..=200).contains(&limit) {
        return Err(bad("统计分页参数无效"));
    }
    let tail = match filter.view {
        StatisticsView::Overview => include_str!("assessment_statistics_overview.sql"),
        StatisticsView::Attempts => {
            "SELECT jsonb_build_object('attempt_count',(SELECT count(*) FROM attempt_rows),
             'attempts',COALESCE((SELECT jsonb_agg(to_jsonb(p)-'percent' ORDER BY p.submitted_at DESC,p.id DESC)
             FROM (SELECT * FROM attempt_rows ORDER BY submitted_at DESC,id DESC LIMIT $9 OFFSET $8) p),'[]'::jsonb))"
        }
        StatisticsView::Export => {
            "SELECT jsonb_build_object('attempts',COALESCE(jsonb_agg(to_jsonb(p)-'percent' ORDER BY p.submitted_at DESC,p.id DESC),'[]'::jsonb)) FROM attempt_rows p"
        }
    };
    let sql = format!("{}\n{tail}", include_str!("assessment_statistics_base.sql"));
    let query = sqlx::query_scalar(&sql)
        .bind(class)
        .bind(filter.assessment_id)
        .bind(filter.student_id)
        .bind(filter.from)
        .bind(filter.until)
        .bind(search)
        .bind(filter.selected_only.unwrap_or(true));
    let value = match filter.view {
        StatisticsView::Export => query.fetch_one(&app.db).await?,
        _ => query.bind(offset).bind(limit).fetch_one(&app.db).await?,
    };
    Ok(value)
}
