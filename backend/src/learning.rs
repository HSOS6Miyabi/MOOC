use crate::{
    App, auth, content,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Deserialize, Default)]
struct ProgressFilters {
    item_id: Option<Uuid>,
}

#[derive(Deserialize, Default)]
struct StatisticsFilters {
    from: Option<chrono::DateTime<chrono::Utc>>,
    until: Option<chrono::DateTime<chrono::Utc>>,
    collection_id: Option<Uuid>,
    item_id: Option<Uuid>,
    student_id: Option<Uuid>,
    timezone: Option<String>,
    chapter: Option<String>,
    search: Option<String>,
    #[serde(default)]
    summary: bool,
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/items/{item}/learning", post(record))
        .route("/classes/{class}/progress", get(progress))
        .route("/classes/{class}/statistics", get(statistics))
}

async fn item_access(
    app: &App,
    user: &auth::User,
    class: Uuid,
    item: Uuid,
) -> Result<sqlx::postgres::PgRow> {
    auth::class_access(app, user, class, false).await?;
    let row=sqlx::query("SELECT i.collection_id,i.revision,i.kind,i.reading_seconds,i.completion_ratio,CASE WHEN jsonb_typeof(a.metadata->'duration')='number' THEN (a.metadata->>'duration')::double precision END AS duration FROM items i JOIN class_collections cc ON cc.collection_id=i.collection_id LEFT JOIN assets a ON a.id=i.asset_id WHERE i.id=$1 AND cc.class_id=$2 AND NOT i.deleted")
 .bind(item).bind(class).fetch_optional(&app.db).await?.ok_or(forbidden())?;
    content::read(app, user, row.get("collection_id"), Some(class)).await?;
    Ok(row)
}

fn watched_ratio(watched: &[[f64; 2]], duration: f64) -> f64 {
    if duration > 0.0 {
        (watched.iter().map(|p| p[1] - p[0]).sum::<f64>() / duration).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

async fn record(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, item)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let course = item_access(&app, &user, class, item).await?;
    let event = crate::domain::id(&body, "event_id")?;
    let revision: i32 = course.get("revision");
    if body["revision"].as_i64() != Some(revision as i64) {
        return Err(crate::domain::Error(
            axum::http::StatusCode::CONFLICT,
            "课程已更新，请刷新后继续学习".into(),
        ));
    }
    let seconds = body["active_seconds"].as_f64().unwrap_or(0.0);
    if !seconds.is_finite() || !(0.0..=60.0).contains(&seconds) {
        return Err(bad("学习时长无效"));
    }
    let mut tx = app.db.begin().await?;
    let current_revision: Option<i32> = sqlx::query_scalar("SELECT i.revision FROM items i JOIN class_collections cc ON cc.collection_id=i.collection_id WHERE i.id=$1 AND cc.class_id=$2 AND NOT i.deleted FOR SHARE OF i,cc")
        .bind(item).bind(class).fetch_optional(&mut *tx).await?;
    if current_revision != Some(revision) {
        return Err(crate::domain::Error(
            axum::http::StatusCode::CONFLICT,
            "课程已更新，请刷新后继续学习".into(),
        ));
    }
    // Most learning events update an existing progress row. Lock it first, and
    // retain the original INSERT/unique-key/re-read path when it does not exist.
    let lock_progress = "SELECT * FROM progress WHERE class_id=$1 AND user_id=$2 AND item_id=$3 AND revision=$4 FOR UPDATE";
    let prior = match sqlx::query(lock_progress)
        .bind(class)
        .bind(user.id)
        .bind(item)
        .bind(revision)
        .fetch_optional(&mut *tx)
        .await?
    {
        Some(row) => row,
        None => {
            sqlx::query("INSERT INTO progress(class_id,user_id,item_id,revision) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING")
                .bind(class).bind(user.id).bind(item).bind(revision).execute(&mut *tx).await?;
            // A concurrent first event may own the row; the unique-key conflict
            // waits for that transaction, and this read locks the committed row.
            sqlx::query(lock_progress)
                .bind(class)
                .bind(user.id)
                .bind(item)
                .bind(revision)
                .fetch_one(&mut *tx)
                .await?
        }
    };
    let previous_time: chrono::DateTime<chrono::Utc> = prior.get("updated_at");
    let recorded_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(&mut *tx)
        .await?;
    let recorded_at = recorded_at.max(previous_time);
    let elapsed = (recorded_at - previous_time).num_milliseconds() as f64 / 1000.0;
    let accepted = seconds.min(elapsed.clamp(0.0, 30.0));
    let kind: String = course.get("kind");
    let duration = course.get::<Option<f64>, _>("duration").unwrap_or(0.0);
    let mut watched: Vec<[f64; 2]> =
        serde_json::from_value(prior.get("watched")).unwrap_or_default();
    let from = body["from"].as_f64().unwrap_or(0.0);
    let to = body["to"].as_f64().unwrap_or(0.0);
    let ranges: Vec<[f64; 2]> = if let Some(ranges) = body.get("ranges") {
        serde_json::from_value(ranges.clone()).map_err(|_| bad("观看区间无效"))?
    } else if to > from {
        vec![[from, to]]
    } else {
        Vec::new()
    };
    if ranges.len() > 32 {
        return Err(bad("观看区间数量过多"));
    }
    if kind == "video"
        && duration > 0.0
        && accepted > 0.0
        && ranges.iter().all(|p| {
            p[0].is_finite()
                && p[1].is_finite()
                && p[0] >= 0.0
                && p[1] > p[0]
                && p[1] <= duration + 0.5
        })
        && ranges.iter().map(|p| p[1] - p[0]).sum::<f64>()
            <= accepted * 3.0 + (accepted * 0.5).min(0.5)
    {
        if !ranges.is_empty() {
            watched = crate::domain::merge_intervals(
                watched,
                ranges
                    .into_iter()
                    .map(|range| [range[0], range[1].min(duration)]),
            );
        }
    }
    let active = prior.get::<f64, _>("active_seconds") + accepted;
    let ratio = watched_ratio(&watched, duration);
    let completed = prior.get::<bool, _>("completed")
        || if kind == "video" {
            duration > 0.0 && ratio >= course.get::<f32, _>("completion_ratio") as f64
        } else {
            active >= course.get::<i32, _>("reading_seconds") as f64
                && body["confirm"].as_bool().unwrap_or(false)
        };
    let position = body["last_position"]
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or_else(|| prior.get::<f64, _>("last_position"))
        .min(if duration > 0.0 { duration } else { 0.0 });
    let inserted=sqlx::query("INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING").bind(event).bind(class).bind(user.id).bind(item).bind(revision).bind(json!({"active_seconds":accepted,"completed":completed,"position":position})).bind(recorded_at).execute(&mut *tx).await?;
    if inserted.rows_affected() > 0 {
        sqlx::query("UPDATE progress SET watched=$5,active_seconds=$6,completed=$7,last_position=$8,updated_at=$9 WHERE class_id=$1 AND user_id=$2 AND item_id=$3 AND revision=$4")
 .bind(class).bind(user.id).bind(item).bind(revision).bind(json!(watched)).bind(active).bind(completed).bind(position).bind(recorded_at).execute(&mut *tx).await?;
    } else {
        let same_record: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM learning_events WHERE id=$1 AND class_id=$2 AND user_id=$3 AND item_id=$4 AND revision=$5)",
        )
        .bind(event)
        .bind(class)
        .bind(user.id)
        .bind(item)
        .bind(revision)
        .fetch_one(&mut *tx)
        .await?;
        if !same_record {
            return Err(crate::domain::Error(
                axum::http::StatusCode::CONFLICT,
                "学习事件编号已用于其他学习记录".into(),
            ));
        }
    }
    tx.commit().await?;
    let saved = inserted.rows_affected() > 0;
    let prior_watched: Vec<[f64; 2]> =
        serde_json::from_value(prior.get("watched")).unwrap_or_default();
    Ok(Json(
        json!({"completed":if saved{completed}else{prior.get::<bool,_>("completed")},"active_seconds":if saved{active}else{prior.get::<f64,_>("active_seconds")},"watched_ratio":if saved{ratio}else{watched_ratio(&prior_watched,duration)},"last_position":if saved{position}else{prior.get::<f64,_>("last_position")} }),
    ))
}

async fn progress(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(filters): Query<ProgressFilters>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let rows: Vec<(Value, Option<f64>)> = sqlx::query_as(
        "SELECT to_jsonb(p),CASE WHEN jsonb_typeof(a.metadata->'duration')='number' THEN (a.metadata->>'duration')::double precision END
         FROM progress p JOIN items i ON i.id=p.item_id AND i.revision=p.revision
         JOIN collections c ON c.id=i.collection_id
         JOIN class_collections cc ON cc.collection_id=c.id AND cc.class_id=p.class_id
         LEFT JOIN assets a ON a.id=i.asset_id AND i.kind='video'
         WHERE p.class_id=$1 AND p.user_id=$2 AND ($3::uuid IS NULL OR p.item_id=$3)
         AND NOT i.deleted AND NOT c.deleted
         AND (c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) OR $4 OR c.owner_id=$2
              OR EXISTS(SELECT 1 FROM collaborators x WHERE x.collection_id=c.id AND x.user_id=$2))",
    )
    .bind(class)
    .bind(user.id)
    .bind(filters.item_id)
    .bind(user.platform_role == "admin")
    .fetch_all(&app.db)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(mut row, duration)| {
            let ratio = duration.filter(|v| *v > 0.0).map_or(0.0, |duration| {
                let watched: Vec<[f64; 2]> =
                    serde_json::from_value(row["watched"].clone()).unwrap_or_default();
                watched_ratio(&watched, duration)
            });
            row["watched_ratio"] = json!(ratio);
            row
        })
        .collect();
    Ok(Json(json!({"items":items})))
}

async fn statistics(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(filters): Query<StatisticsFilters>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    if filters
        .from
        .as_ref()
        .zip(filters.until.as_ref())
        .is_some_and(|(from, until)| from > until)
    {
        return Err(bad("学习统计开始时间不能晚于结束时间"));
    }
    if let Some(zone) = &filters.timezone {
        sqlx::query("SELECT now() AT TIME ZONE $1::text")
            .bind(zone)
            .execute(&app.db)
            .await
            .map_err(
                |error| match error.as_database_error().and_then(|e| e.code()).as_deref() {
                    Some("22023") => bad("学习统计时区无效"),
                    _ => crate::domain::Error::from(error),
                },
            )?;
    }
    let manage = auth::class_access(&app, &user, class, true).await.is_ok();
    if filters.summary {
        let search: String = filters
            .search
            .unwrap_or_default()
            .trim()
            .chars()
            .take(200)
            .collect();
        let summary: Value = sqlx::query_scalar(include_str!("learning_statistics_summary.sql"))
            .bind(class)
            .bind(manage)
            .bind(user.id)
            .bind(filters.collection_id)
            .bind(filters.item_id)
            .bind(filters.student_id)
            .bind(filters.chapter)
            .bind(search)
            .bind(filters.from)
            .bind(filters.until)
            .bind(&filters.timezone)
            .fetch_one(&app.db)
            .await?;
        return Ok(Json(summary));
    }
    let total:i64=sqlx::query_scalar("SELECT count(DISTINCT i.id) FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now())")
 .bind(class).fetch_one(&app.db).await?;
    let students:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',u.id,'name',u.display_name,'student_no',u.student_no,'completed',count(p.item_id) FILTER(WHERE p.completed),'active_seconds',COALESCE(sum(p.active_seconds),0),'last_active',max(p.updated_at)) FROM members m JOIN users u ON u.id=m.user_id LEFT JOIN progress p ON p.user_id=u.id AND p.class_id=m.class_id AND EXISTS(SELECT 1 FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id WHERE i.id=p.item_id AND i.revision=p.revision AND NOT i.deleted AND NOT c.deleted AND c.published AND cc.class_id=m.class_id AND (cc.open_at IS NULL OR cc.open_at<=now())) WHERE m.class_id=$1 AND m.status='active' AND m.role='student' AND ($2 OR u.id=$3) GROUP BY u.id ORDER BY u.display_name")
 .bind(class).bind(manage).bind(user.id).fetch_all(&app.db).await?;
    let courses:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',i.id,'title',i.title,'kind',i.kind,'chapter',i.chapter,'collection_id',c.id,'collection_name',c.name,'completed',count(p.user_id) FILTER(WHERE p.completed),'started',count(p.user_id),'active_seconds',COALESCE(sum(p.active_seconds),0)) FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id LEFT JOIN progress p ON p.item_id=i.id AND p.revision=i.revision AND p.class_id=cc.class_id AND ($2 OR p.user_id=$3) AND EXISTS(SELECT 1 FROM members m WHERE m.user_id=p.user_id AND m.class_id=p.class_id AND m.role='student' AND m.status='active') WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) GROUP BY i.id,c.id,c.name,cc.position ORDER BY cc.position,i.position,i.title")
 .bind(class).bind(manage).bind(user.id).fetch_all(&app.db).await?;
    let activity:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('user_id',le.user_id,'item_id',le.item_id,'active_seconds',sum(COALESCE((le.payload->>'active_seconds')::double precision,0)),'last_active',max(le.created_at)) FROM learning_events le JOIN items i ON i.id=le.item_id JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id AND cc.class_id=le.class_id JOIN members m ON m.class_id=le.class_id AND m.user_id=le.user_id WHERE le.class_id=$1 AND ($2 OR le.user_id=$3) AND m.role='student' AND m.status='active' AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) AND ($4::timestamptz IS NULL OR le.created_at>=$4) AND ($5::timestamptz IS NULL OR le.created_at<=$5) AND ($6::uuid IS NULL OR c.id=$6) AND ($7::uuid IS NULL OR i.id=$7) AND ($8::uuid IS NULL OR le.user_id=$8) GROUP BY le.user_id,le.item_id")
 .bind(class).bind(manage).bind(user.id).bind(filters.from.clone()).bind(filters.until.clone()).bind(filters.collection_id).bind(filters.item_id).bind(filters.student_id).fetch_all(&app.db).await?;
    let daily: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('date',(le.created_at AT TIME ZONE COALESCE($9,current_setting('TimeZone')))::date,
                'active_seconds',sum(COALESCE((le.payload->>'active_seconds')::double precision,0)),
                'students',count(DISTINCT le.user_id))
         FROM learning_events le JOIN items i ON i.id=le.item_id JOIN collections c ON c.id=i.collection_id
         JOIN class_collections cc ON cc.collection_id=c.id AND cc.class_id=le.class_id
         JOIN members m ON m.class_id=le.class_id AND m.user_id=le.user_id
         WHERE le.class_id=$1 AND ($2 OR le.user_id=$3) AND m.role='student' AND m.status='active'
             AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now())
             AND ($4::timestamptz IS NULL OR le.created_at>=$4) AND ($5::timestamptz IS NULL OR le.created_at<=$5)
             AND ($4 IS NOT NULL OR $5 IS NOT NULL OR le.created_at>=now()-interval '30 days')
             AND ($6::uuid IS NULL OR c.id=$6) AND ($7::uuid IS NULL OR i.id=$7) AND ($8::uuid IS NULL OR le.user_id=$8)
         GROUP BY (le.created_at AT TIME ZONE COALESCE($9,current_setting('TimeZone')))::date
         ORDER BY (le.created_at AT TIME ZONE COALESCE($9,current_setting('TimeZone')))::date",
    )
    .bind(class)
    .bind(manage)
    .bind(user.id)
    .bind(filters.from)
    .bind(filters.until)
    .bind(filters.collection_id)
    .bind(filters.item_id)
    .bind(filters.student_id)
    .bind(&filters.timezone)
    .fetch_all(&app.db)
    .await?;
    let details:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(p) FROM progress p JOIN items i ON i.id=p.item_id AND i.revision=p.revision JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id AND cc.class_id=p.class_id JOIN members m ON m.class_id=p.class_id AND m.user_id=p.user_id WHERE p.class_id=$1 AND ($2 OR p.user_id=$3) AND m.status='active' AND m.role='student' AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now())").bind(class).bind(manage).bind(user.id).fetch_all(&app.db).await?;
    Ok(Json(
        json!({"total_courses":total,"students":students,"courses":courses,"activity":activity,"daily":daily,"details":details,"can_manage":manage}),
    ))
}

#[cfg(test)]
mod tests {
    use super::watched_ratio;

    #[test]
    fn calculates_watched_ratio_for_saved_progress() {
        assert_eq!(watched_ratio(&[[0.0, 10.0], [20.0, 30.0]], 100.0), 0.2);
        assert_eq!(watched_ratio(&[], 100.0), 0.0);
        assert_eq!(watched_ratio(&[[0.0, 10.0]], 0.0), 0.0);
        assert_eq!(watched_ratio(&[[0.0, 101.0]], 100.0), 1.0);
    }
}
