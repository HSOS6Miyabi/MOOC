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
use serde_json::{Value, json};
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
    if filter.summary {
        return Ok(Json(summary(&app, class, &filter).await?));
    }
    let rows:Vec<Value>=sqlx::query_scalar("WITH ranked AS (SELECT t.*,a.title,a.mode,a.config,u.display_name,u.username,u.student_no,u.avatar_asset_id,row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN t.score END DESC NULLS LAST,t.submitted_at DESC,t.started_at DESC,t.id DESC) AS rank FROM attempts t JOIN assessments a ON a.id=t.assessment_id JOIN users u ON u.id=t.user_id WHERE a.class_id=$1 AND NOT a.deleted AND t.status<>'working' AND ($2::uuid IS NULL OR a.id=$2) AND ($3::uuid IS NULL OR u.id=$3) AND ($4::timestamptz IS NULL OR t.submitted_at>=$4) AND ($5::timestamptz IS NULL OR t.submitted_at<=$5)) SELECT jsonb_build_object('id',id,'assessment_id',assessment_id,'title',title,'mode',mode,'student_id',user_id,'name',display_name,'username',username,'avatar_asset_id',avatar_asset_id,'student_no',student_no,'status',status,'late',CASE WHEN config->>'closes_at' IS NULL THEN false ELSE submitted_at>(config->>'closes_at')::timestamptz END,'score',score,'max_score',(SELECT sum((q->>'points')::double precision) FROM jsonb_array_elements(questions) q),'selected',rank=1,'started_at',started_at,'submitted_at',submitted_at,'duration_seconds',EXTRACT(EPOCH FROM submitted_at-started_at),'grading',grading,'questions',(SELECT jsonb_agg(jsonb_build_object('id',q->'id','type',q->'type','topics',q->'topics','points',q->'points','prompt',q->'prompt')) FROM jsonb_array_elements(questions) q)) FROM ranked ORDER BY submitted_at DESC")
 .bind(class).bind(filter.assessment_id).bind(filter.student_id).bind(filter.from).bind(filter.until).fetch_all(&app.db).await?;
    let events:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('kind',e.kind,'count',count(*),'students',count(DISTINCT t.user_id)) FROM exam_events e JOIN attempts t ON t.id=e.attempt_id JOIN assessments a ON a.id=t.assessment_id WHERE a.class_id=$1 AND NOT a.deleted AND ($2::uuid IS NULL OR a.id=$2) AND ($3::uuid IS NULL OR t.user_id=$3) AND ($4::timestamptz IS NULL OR e.created_at>=$4) AND ($5::timestamptz IS NULL OR e.created_at<=$5) GROUP BY e.kind ORDER BY e.kind")
 .bind(class).bind(filter.assessment_id).bind(filter.student_id).bind(filter.from).bind(filter.until).fetch_all(&app.db).await?;
    let assessments:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'title',a.title,'mode',a.mode,'expected_students',(SELECT count(*) FROM members m WHERE m.class_id=a.class_id AND m.status='active' AND m.role='student' AND ($3::uuid IS NULL OR m.user_id=$3) AND (a.mode<>'exam' OR NOT EXISTS(SELECT 1 FROM secure_exams s WHERE s.assessment_id=a.id AND s.enabled) OR EXISTS(SELECT 1 FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id WHERE s.assessment_id=a.id AND s.enabled AND p.user_id=m.user_id) OR EXISTS(SELECT 1 FROM attempts t WHERE t.assessment_id=a.id AND t.user_id=m.user_id)))) FROM assessments a WHERE a.class_id=$1 AND NOT a.deleted AND a.published AND ($2::uuid IS NULL OR a.id=$2) ORDER BY a.created_at")
        .bind(class)
        .bind(filter.assessment_id)
        .bind(filter.student_id)
        .fetch_all(&app.db)
        .await?;
    Ok(Json(
        json!({"attempts":rows,"events":events,"assessments":assessments}),
    ))
}

async fn summary(app: &App, class: Uuid, filter: &Filters) -> Result<Value> {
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
