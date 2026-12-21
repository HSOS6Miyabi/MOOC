use crate::{
    App,
    domain::{Result, bad, missing, required},
    local_accounts::{admin, audit},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::get,
};
use chrono::{Datelike, Duration, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/admin/report-schedules",
            get(schedules).post(create_schedule),
        )
        .route(
            "/admin/report-schedules/{id}",
            axum::routing::patch(update_schedule),
        )
        .route("/admin/reports", get(list).post(generate_custom))
        .route("/admin/reports/{id}", get(detail))
}

#[derive(sqlx::FromRow)]
struct Schedule {
    id: Uuid,
    name: String,
    period: String,
    class_id: Option<Uuid>,
    time_zone: String,
    next_start: NaiveDate,
    next_end: NaiveDate,
}

fn date(body: &Value, key: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(required(body, key)?, "%Y-%m-%d")
        .map_err(|_| bad("日期格式应为 YYYY-MM-DD"))
}

fn next_end(period: &str, start: NaiveDate) -> Result<NaiveDate> {
    match period {
        "weekly" if start.weekday() == chrono::Weekday::Mon => {
            start.checked_add_signed(Duration::days(7))
        }
        "monthly" if start.day() == 1 => start.checked_add_months(chrono::Months::new(1)),
        _ => None,
    }
    .ok_or_else(|| bad("周报从星期一开始，月报从每月第一天开始"))
}

fn bounds(body: &Value, period: &str) -> Result<(NaiveDate, NaiveDate)> {
    let start = date(body, "starts_on")?;
    let end = match period {
        "weekly" | "monthly" => next_end(period, start)?,
        "semester" | "custom" => date(body, "ends_on")?,
        _ => return Err(bad("报表周期无效")),
    };
    let days = (end - start).num_days();
    if !(1..=366).contains(&days) || start.year() < 2000 || end.year() > 2100 {
        return Err(bad("报表统计周期须为 1 至 366 天"));
    }
    Ok((start, end))
}

fn scope(body: &Value) -> Result<Option<Uuid>> {
    match &body["class_id"] {
        Value::Null => Ok(None),
        value => value
            .as_str()
            .and_then(|s| s.parse().ok())
            .map(Some)
            .ok_or_else(|| bad("教学班编号无效")),
    }
}

async fn validate_scope(app: &App, class: Option<Uuid>, zone: &str) -> Result<()> {
    let valid: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=$1) AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM classes WHERE id=$2 AND deleted_at IS NULL))")
        .bind(zone).bind(class).fetch_one(&app.db).await?;
    if !valid || zone.len() > 100 {
        return Err(bad("时区或教学班无效"));
    }
    Ok(())
}

async fn schedules(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(s)||jsonb_build_object('class_name',c.name,'completed',s.period='semester' AND EXISTS(SELECT 1 FROM teaching_reports r WHERE r.schedule_id=s.id),'due',s.enabled AND (s.class_id IS NULL OR (c.id IS NOT NULL AND c.deleted_at IS NULL)) AND (s.next_end::timestamp AT TIME ZONE s.time_zone)<=now()) FROM teaching_report_schedules s LEFT JOIN classes c ON c.id=s.class_id ORDER BY s.created_at DESC,s.id")
        .fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn create_schedule(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let name = required(&body, "name")?;
    let period = required(&body, "period")?;
    if name.chars().count() > 200 || !matches!(period, "weekly" | "monthly" | "semester") {
        return Err(bad("报表名称或周期无效"));
    }
    let (start, end) = bounds(&body, period)?;
    let class = scope(&body)?;
    let zone = body["time_zone"].as_str().unwrap_or("Asia/Shanghai");
    validate_scope(&app, class, zone).await?;
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO teaching_report_schedules(id,name,period,class_id,time_zone,next_start,next_end,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(name).bind(period).bind(class).bind(zone).bind(start).bind(end).bind(actor.id).execute(&mut *tx).await?;
    audit(
        &mut tx,
        actor.id,
        "teaching_report_schedule_created",
        json!({"schedule_id":id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn update_schedule(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let enabled = body["enabled"]
        .as_bool()
        .ok_or_else(|| bad("请选择是否启用定期报表"))?;
    let mut tx = app.db.begin().await?;
    let result = sqlx::query("UPDATE teaching_report_schedules SET enabled=$2 WHERE id=$1 AND (NOT $2 OR class_id IS NULL OR EXISTS(SELECT 1 FROM classes c WHERE c.id=class_id AND c.deleted_at IS NULL)) AND (period<>'semester' OR NOT $2 OR NOT EXISTS(SELECT 1 FROM teaching_reports r WHERE r.schedule_id=$1))")
        .bind(id).bind(enabled).execute(&mut *tx).await?;
    if result.rows_affected() != 1 {
        return Err(bad("计划不存在或该学期报表已生成"));
    }
    audit(
        &mut tx,
        actor.id,
        "teaching_report_schedule_updated",
        json!({"schedule_id":id,"enabled":enabled}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct Filter {
    page: Option<i64>,
    period: Option<String>,
    page_size: Option<i64>,
    search: Option<String>,
    scope: Option<String>,
    sort: Option<String>,
    direction: Option<String>,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    if filter
        .date_from
        .zip(filter.date_to)
        .is_some_and(|(from, to)| from > to)
    {
        return Err(bad("生成开始日期不能晚于结束日期"));
    }
    let page = filter.page.unwrap_or(1).clamp(1, 100000);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 100);
    let period = filter.period.unwrap_or_default();
    let search: String = filter
        .search
        .unwrap_or_default()
        .chars()
        .take(200)
        .collect();
    let scope = filter.scope.unwrap_or_default();
    let column = match filter.sort.as_deref() {
        Some("name") => "r.name",
        Some("period") => "r.period",
        Some("scope") => "COALESCE(r.payload->>'scope_name',c.name,'全校')",
        Some("starts") => "r.starts_on",
        _ => "r.generated_at",
    };
    let direction = if filter.sort.is_some() && filter.direction.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };
    let predicate = "($1='' OR r.period=$1)
        AND ($2='' OR strpos(lower(concat_ws(' ',r.name,r.payload->>'scope_name',c.name)),lower($2))>0)
        AND ($3='' OR $3=CASE
            WHEN r.payload ? 'scope_class_id' THEN
                CASE WHEN r.payload->>'scope_class_id' IS NULL THEN 'school' ELSE 'class' END
            WHEN r.class_id IS NOT NULL OR COALESCE(r.payload->>'scope_name','全校')<>'全校' THEN 'class'
            ELSE 'school' END)
        AND ($6::date IS NULL OR r.generated_at>=($6::date::timestamp AT TIME ZONE 'UTC'))
        AND ($7::date IS NULL OR r.generated_at<(($7::date+1)::timestamp AT TIME ZONE 'UTC'))";
    let result: Value = sqlx::query_scalar(&format!(
        "WITH matching AS MATERIALIZED (
            SELECT r.id,{column} AS sort_value FROM teaching_reports r LEFT JOIN classes c ON c.id=r.class_id WHERE {predicate}
        ), page_rows AS (
            SELECT id,sort_value FROM matching ORDER BY sort_value {direction},id LIMIT $5 OFFSET $4
        ), totals AS (
            SELECT count(*) AS total FROM matching
        )
        SELECT jsonb_build_object(
            'total',total,'has_more',total>$4+$5,
            'items',COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id',r.id,'name',r.name,'schedule_id',r.schedule_id,'period',r.period,
                    'class_id',r.class_id,'class_name',COALESCE(r.payload->>'scope_name',c.name),
                    'starts_on',r.starts_on,'ends_on',r.ends_on,'time_zone',r.time_zone,
                    'generated_at',r.generated_at,'overview',r.payload->'overview'
                ) ORDER BY p.sort_value {direction},p.id)
                FROM page_rows p JOIN teaching_reports r ON r.id=p.id LEFT JOIN classes c ON c.id=r.class_id
            ),'[]'::jsonb)
        ) FROM totals"
    ))
    .bind(period)
    .bind(search)
    .bind(scope)
    .bind((page - 1) * page_size)
    .bind(page_size)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(result))
}

async fn detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let mut row: Value = sqlx::query_scalar("SELECT to_jsonb(r)||jsonb_build_object('class_name',COALESCE(r.payload->>'scope_name',c.name)) FROM teaching_reports r LEFT JOIN classes c ON c.id=r.class_id WHERE r.id=$1")
        .bind(id).fetch_optional(&app.db).await?.ok_or_else(missing)?;
    // Resolve current avatars without changing the historical report snapshot.
    let mut users = Vec::<Uuid>::new();
    for (section, key) in [
        ("students", "user_id"),
        ("attendance_students", "user_id"),
        ("teachers", "id"),
        ("classes", "owner_id"),
    ] {
        if let Some(entries) = row["payload"][section].as_array() {
            users.extend(
                entries
                    .iter()
                    .filter_map(|entry| entry[key].as_str())
                    .filter_map(|id| Uuid::parse_str(id).ok()),
            );
        }
    }
    users.sort_unstable();
    users.dedup();
    let (avatars, usernames): (Value, Value) = sqlx::query_as(
        "SELECT COALESCE(jsonb_object_agg(id::text,avatar_asset_id) FILTER (WHERE avatar_asset_id IS NOT NULL),'{}'::jsonb),
                COALESCE(jsonb_object_agg(id::text,username),'{}'::jsonb)
         FROM users WHERE id=ANY($1)",
    )
    .bind(&users)
    .fetch_one(&app.db)
    .await?;
    row["avatar_assets"] = avatars;
    row["usernames"] = usernames;
    Ok(Json(row))
}

async fn payload(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    start: NaiveDate,
    end: NaiveDate,
    zone: &str,
    class: Option<Uuid>,
) -> Result<Value> {
    let (from, until): (chrono::DateTime<Utc>, chrono::DateTime<Utc>) = sqlx::query_as(
        "SELECT $1::date::timestamp AT TIME ZONE $3,$2::date::timestamp AT TIME ZONE $3",
    )
    .bind(start)
    .bind(end)
    .bind(zone)
    .fetch_one(&mut **tx)
    .await?;
    if until > Utc::now() {
        return Err(bad("统计结束时间尚未到达"));
    }
    let data = sqlx::query_scalar(include_str!("teaching_report.sql"))
        .bind(from)
        .bind(until)
        .bind(class)
        .bind(zone)
        .fetch_one(&mut **tx)
        .await?;
    Ok(data)
}

async fn generate_custom(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let name = required(&body, "name")?;
    if name.chars().count() > 200 {
        return Err(bad("报表名称过长"));
    }
    let (start, end) = bounds(&body, "custom")?;
    let class = scope(&body)?;
    let zone = body["time_zone"].as_str().unwrap_or("Asia/Shanghai");
    validate_scope(&app, class, zone).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let data = payload(&mut tx, start, end, zone, class).await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO teaching_reports(id,name,period,class_id,time_zone,starts_on,ends_on,payload) VALUES($1,$2,'custom',$3,$4,$5,$6,$7)")
        .bind(id).bind(name).bind(class).bind(zone).bind(start).bind(end).bind(data).execute(&mut *tx).await?;
    audit(
        &mut tx,
        actor.id,
        "teaching_report_generated",
        json!({"report_id":id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

// Multiple media workers may invoke this concurrently. Row locks and the unique
// report period constraint guarantee at most one immutable snapshot per period.
pub async fn generate_due(app: &App) -> Result<()> {
    if !crate::features::enabled(app, "reports", None).await? {
        return Ok(());
    }
    for _ in 0..4 {
        let mut tx = app.db.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
        let schedule: Option<Schedule> = sqlx::query_as("SELECT id,name,period,class_id,time_zone,next_start,next_end FROM teaching_report_schedules WHERE enabled AND (class_id IS NULL OR EXISTS(SELECT 1 FROM classes c WHERE c.id=class_id AND c.deleted_at IS NULL)) AND (next_end::timestamp AT TIME ZONE time_zone)<=now() ORDER BY next_end,id FOR UPDATE SKIP LOCKED LIMIT 1")
            .fetch_optional(&mut *tx).await?;
        let Some(schedule) = schedule else {
            tx.rollback().await?;
            break;
        };
        let data = payload(
            &mut tx,
            schedule.next_start,
            schedule.next_end,
            &schedule.time_zone,
            schedule.class_id,
        )
        .await?;
        sqlx::query("INSERT INTO teaching_reports(id,schedule_id,name,period,class_id,time_zone,starts_on,ends_on,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(schedule_id,starts_on,ends_on) DO NOTHING")
            .bind(Uuid::new_v4()).bind(schedule.id).bind(&schedule.name).bind(&schedule.period).bind(schedule.class_id).bind(&schedule.time_zone).bind(schedule.next_start).bind(schedule.next_end).bind(data).execute(&mut *tx).await?;
        if schedule.period == "semester" {
            sqlx::query("UPDATE teaching_report_schedules SET enabled=false WHERE id=$1")
                .bind(schedule.id)
                .execute(&mut *tx)
                .await?;
        } else {
            let end = next_end(&schedule.period, schedule.next_end)?;
            sqlx::query(
                "UPDATE teaching_report_schedules SET next_start=$2,next_end=$3 WHERE id=$1",
            )
            .bind(schedule.id)
            .bind(schedule.next_end)
            .bind(end)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_boundaries() {
        let january = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        assert_eq!(
            next_end("monthly", january).unwrap(),
            NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()
        );
        let monday = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();
        assert_eq!(
            next_end("weekly", monday).unwrap(),
            NaiveDate::from_ymd_opt(2027, 1, 4).unwrap()
        );
        assert!(next_end("weekly", january).is_err());
        assert!(
            bounds(
                &json!({"starts_on":"2026-09-01","ends_on":"2026-08-31"}),
                "semester"
            )
            .is_err()
        );
    }
}
