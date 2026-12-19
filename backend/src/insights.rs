use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/insights", get(overview))
        .route(
            "/classes/{class}/insights/events",
            get(crate::workspace_events::learning_insight_events),
        )
        .route(
            "/classes/{class}/insights/rules",
            get(read_rules).patch(save_rules),
        )
        .route("/classes/{class}/insights/scan", post(manual_scan))
        .route(
            "/classes/{class}/insights/alerts/{alert}",
            get(alert_detail).patch(intervene),
        )
        .route(
            "/classes/{class}/insights/alerts/{alert}/ack",
            post(acknowledge),
        )
        .route("/classes/{class}/insights/advice", post(advice))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Rules {
    enabled: bool,
    observation_days: u32,
    grace_days: u32,
    inactivity_days: u32,
    min_completion_pct: u32,
    min_activity_minutes: u32,
    min_grade_pct: u32,
    #[serde(default)]
    min_attendance_pct: u32,
    missed_threshold: u32,
    min_topic_samples: u32,
    min_topic_pct: u32,
    response_hours: u32,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            enabled: false,
            observation_days: 30,
            grace_days: 7,
            inactivity_days: 7,
            min_completion_pct: 60,
            min_activity_minutes: 0,
            min_grade_pct: 60,
            min_attendance_pct: 0,
            missed_threshold: 1,
            min_topic_samples: 3,
            min_topic_pct: 60,
            response_hours: 48,
        }
    }
}

impl Rules {
    fn validate(&self) -> Result<()> {
        if !(1..=366).contains(&self.observation_days)
            || self.grace_days > 90
            || self.inactivity_days > 366
            || self.min_completion_pct > 100
            || self.min_activity_minutes > 100000
            || self.min_grade_pct > 100
            || self.min_attendance_pct > 100
            || self.missed_threshold > 1000
            || !(1..=1000).contains(&self.min_topic_samples)
            || self.min_topic_pct > 100
            || !(1..=2160).contains(&self.response_hours)
        {
            return Err(bad("学情预警规则超出允许范围"));
        }
        Ok(())
    }
}

fn decode_rules(value: Value) -> Result<Rules> {
    serde_json::from_value(value).map_err(|_| bad("学情预警配置无效"))
}

async fn configured(
    app: &App,
    class: Uuid,
) -> Result<(Rules, Option<chrono::DateTime<chrono::Utc>>)> {
    let row =
        sqlx::query("SELECT rules,last_scan_at FROM class_insight_settings WHERE class_id=$1")
            .bind(class)
            .fetch_optional(&app.db)
            .await?;
    match row {
        Some(row) => Ok((decode_rules(row.get("rules"))?, row.get("last_scan_at"))),
        None => Ok((Rules::default(), None)),
    }
}

async fn profiles(
    connection: &mut PgConnection,
    class: Uuid,
    rules: &Rules,
    manage: bool,
    student: Option<Uuid>,
) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar(include_str!("insight_profiles.sql"))
        .bind(class)
        .bind(rules.observation_days as i32)
        .bind(rules.grace_days as i32)
        .bind(manage)
        .bind(student)
        .fetch_all(connection)
        .await?)
}

fn number(profile: &Value, key: &str) -> f64 {
    profile[key].as_f64().unwrap_or(0.0)
}

fn risk(kind: &str, actual: f64, threshold: f64, high: bool, suggestion: &str) -> Value {
    json!({"kind":kind,"actual":actual,"threshold":threshold,"severity":if high {"high"} else {"moderate"},"suggestion":suggestion})
}

fn diagnoses(profile: &Value, rules: &Rules) -> Vec<Value> {
    let mut results = Vec::new();
    if number(profile, "observed_days") < rules.grace_days as f64 {
        return results;
    }
    let inactive = number(profile, "inactive_days");
    let days = rules.inactivity_days as f64;
    if days > 0.0 && inactive >= days {
        results.push(risk(
            "inactivity",
            inactive,
            days,
            inactive >= days * 2.0,
            "联系学生确认学习困难，约定近期学习计划。",
        ));
    }
    let completion = rules.min_completion_pct as f64;
    if let Some(actual) = profile["completion_pct"].as_f64() {
        if completion > 0.0 && actual < completion {
            results.push(risk(
                "completion",
                actual,
                completion,
                actual < completion / 2.0,
                "核对未完成课程，安排补学任务和复查时间。",
            ));
        }
    }
    let activity = rules.min_activity_minutes as f64;
    let minutes = number(profile, "activity_minutes");
    if activity > 0.0
        && number(profile, "expected") > 0.0
        && number(profile, "observed_days") >= rules.observation_days as f64
        && minutes < activity
    {
        results.push(risk(
            "activity",
            minutes,
            activity,
            minutes < activity / 2.0,
            "与学生商定合理的学习时间，检查资源访问问题。",
        ));
    }
    let grade = rules.min_grade_pct as f64;
    if let Some(actual) = profile["grade_pct"].as_f64() {
        if grade > 0.0 && actual < grade {
            results.push(risk(
                "grade",
                actual,
                grade,
                actual < grade / 2.0,
                "分析失分题目，安排针对性的辅导与练习。",
            ));
        }
    }
    let attendance = rules.min_attendance_pct as f64;
    if let Some(actual) = profile["attendance_pct"].as_f64() {
        if attendance > 0.0 && actual < attendance {
            results.push(risk(
                "attendance",
                actual,
                attendance,
                actual < attendance / 2.0,
                "核实缺勤记录及原因，与学生商定后续出勤安排。",
            ));
        }
    }
    let missed = number(profile, "missed");
    let threshold = rules.missed_threshold as f64;
    if threshold > 0.0 && missed >= threshold {
        results.push(risk(
            "missed",
            missed,
            threshold,
            missed >= threshold * 2.0,
            "核实缺交原因，确认补交安排及下一次任务截止时间。",
        ));
    }
    let threshold = rules.min_topic_pct as f64;
    if threshold > 0.0 {
        let weak: Vec<Value> = profile["topics"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|topic| {
                number(topic, "samples") >= rules.min_topic_samples as f64
                    && topic["rate"].as_f64().is_some_and(|rate| rate < threshold)
            })
            .cloned()
            .collect();
        if !weak.is_empty() {
            let lowest = weak
                .iter()
                .map(|topic| number(topic, "rate"))
                .fold(100.0, f64::min);
            let mut value = risk(
                "topic",
                lowest,
                threshold,
                lowest < threshold / 2.0,
                "根据薄弱知识点安排复习资源和专项练习，随后检查学习效果。",
            );
            value["topics"] = json!(weak);
            results.push(value);
        }
    }
    results
}

async fn event(
    connection: &mut PgConnection,
    alert: Uuid,
    actor: Option<Uuid>,
    action: &str,
    note: &str,
    message: &str,
    profile: &Value,
) -> Result<()> {
    sqlx::query("INSERT INTO learning_interventions(id,alert_id,actor_id,action,note,student_message,profile) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(Uuid::new_v4()).bind(alert).bind(actor).bind(action).bind(note).bind(message).bind(profile)
        .execute(connection).await?;
    Ok(())
}

async fn scan(app: &App, class: Uuid, automatic: bool) -> Result<usize> {
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT s.rules,s.enabled,s.last_scan_at FROM class_insight_settings s JOIN classes c ON c.id=s.class_id WHERE s.class_id=$1 AND NOT c.archived FOR UPDATE OF s")
        .bind(class).fetch_optional(&mut *tx).await?;
    let Some(row) = row else {
        return Ok(0);
    };
    if !row.get::<bool, _>("enabled") {
        return Ok(0);
    }
    let last: Option<chrono::DateTime<chrono::Utc>> = row.get("last_scan_at");
    if automatic
        && last.is_some_and(|last| chrono::Utc::now() - last < chrono::Duration::minutes(5))
    {
        return Ok(0);
    }
    let rules = decode_rules(row.get("rules"))?;
    let profiles = profiles(&mut tx, class, &rules, true, None).await?;
    let mut conditions = Vec::new();
    for profile in &profiles {
        let student = crate::domain::id(profile, "id")?;
        for reason in diagnoses(profile, &rules) {
            conditions.push(json!({
                "student_id":student,
                "kind":reason["kind"],
                "severity":reason["severity"],
                "reason":reason
            }));
        }
    }
    let profiles = Value::Array(profiles);
    let conditions = Value::Array(conditions);
    sqlx::query(
        "INSERT INTO learning_profile_snapshots(class_id,student_id,day,profile)
         SELECT $1,(p->>'id')::uuid,CURRENT_DATE,p FROM jsonb_array_elements($2::jsonb) p
         ON CONFLICT(class_id,student_id,day) DO UPDATE SET profile=EXCLUDED.profile",
    )
    .bind(class)
    .bind(&profiles)
    .execute(&mut *tx)
    .await?;
    let created: i64 = sqlx::query_scalar(
        "WITH profiles AS (
             SELECT (p->>'id')::uuid AS id,p AS profile FROM jsonb_array_elements($2::jsonb) p
         ), opened AS (
             INSERT INTO learning_alerts(id,class_id,student_id,kind,severity,reason,initial_profile,latest_profile,due_at)
             SELECT gen_random_uuid(),$1,r.student_id,r.kind,r.severity,r.reason,p.profile,p.profile,now()+make_interval(hours=>$4::int)
             FROM jsonb_to_recordset($3::jsonb) r(student_id uuid,kind text,severity text,reason jsonb)
             JOIN profiles p ON p.id=r.student_id
             ON CONFLICT(class_id,student_id,kind) WHERE cleared_at IS NULL DO NOTHING
             RETURNING id,latest_profile
         ), history AS (
             INSERT INTO learning_interventions(id,alert_id,action,note,profile)
             SELECT gen_random_uuid(),id,'opened','系统检测到符合预警条件的学习记录。',latest_profile FROM opened
             RETURNING id
         ) SELECT count(*) FROM history",
    )
    .bind(class)
    .bind(&profiles)
    .bind(&conditions)
    .bind(rules.response_hours as i32)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "WITH profiles AS (
             SELECT (p->>'id')::uuid AS id,p AS profile FROM jsonb_array_elements($2::jsonb) p
         )
         UPDATE learning_alerts a SET severity=r.severity,reason=r.reason,latest_profile=p.profile,updated_at=now()
         FROM jsonb_to_recordset($3::jsonb) r(student_id uuid,kind text,severity text,reason jsonb)
         JOIN profiles p ON p.id=r.student_id
         WHERE a.class_id=$1 AND a.student_id=r.student_id AND a.kind=r.kind AND a.cleared_at IS NULL
             AND (a.severity,a.reason,a.latest_profile) IS DISTINCT FROM (r.severity,r.reason,p.profile)",
    )
    .bind(class)
    .bind(&profiles)
    .bind(&conditions)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "WITH profiles AS (
             SELECT (p->>'id')::uuid AS id,p AS profile FROM jsonb_array_elements($2::jsonb) p
         ), conditions AS (
             SELECT student_id,kind FROM jsonb_to_recordset($3::jsonb) r(student_id uuid,kind text)
         ), recovered AS (
             UPDATE learning_alerts a SET cleared_at=now(),latest_profile=COALESCE(
                 (SELECT profile FROM profiles p WHERE p.id=a.student_id),a.latest_profile
             ),updated_at=now()
             WHERE a.class_id=$1 AND a.cleared_at IS NULL AND NOT EXISTS(
                 SELECT 1 FROM conditions r WHERE r.student_id=a.student_id AND r.kind=a.kind
             )
             RETURNING id,latest_profile
         )
         INSERT INTO learning_interventions(id,alert_id,action,note,profile)
         SELECT gen_random_uuid(),id,'recovered','当前数据已不再触发该预警条件，请教师确认干预结果。',latest_profile FROM recovered",
    )
    .bind(class)
    .bind(&profiles)
    .bind(&conditions)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE class_insight_settings SET last_scan_at=now() WHERE class_id=$1")
        .bind(class)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(created as usize)
}

pub async fn schedule(app: Arc<App>) {
    let poll_seconds = std::env::var("INSIGHTS_POLL_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(60)
        .clamp(1, 60);
    loop {
        crate::scheduler::tick(&app, "learning_insights", poll_seconds as i32, async {
            let classes = sqlx::query_scalar::<_,Uuid>("SELECT s.class_id FROM class_insight_settings s JOIN classes c ON c.id=s.class_id WHERE s.enabled AND NOT c.archived AND feature_enabled('insights',s.class_id) AND (s.last_scan_at IS NULL OR s.last_scan_at<now()-interval '5 minutes') ORDER BY s.last_scan_at NULLS FIRST LIMIT 100").fetch_all(&app.db).await?;
            let mut failed = false;
            for class in classes {
                if let Err(error) = scan(&app, class, true).await {
                    failed = true;
                    tracing::warn!(?error,%class,"learning insight scan failed");
                }
            }
            anyhow::ensure!(!failed, "learning insight scan failed");
            Ok(())
        })
        .await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

async fn teacher(app: &App, headers: &HeaderMap, class: Uuid) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    auth::class_access(app, &user, class, true).await?;
    Ok(user)
}

async fn read_rules(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    teacher(&app, &headers, class).await?;
    let (rules, last) = configured(&app, class).await?;
    Ok(Json(json!({"rules":rules,"last_scan_at":last})))
}

async fn save_rules(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(rules): Json<Rules>,
) -> Result<Json<Value>> {
    let user = teacher(&app, &headers, class).await?;
    rules.validate()?;
    let value = json!(rules);
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO class_insight_settings(class_id,enabled,rules) VALUES($1,$2,$3) ON CONFLICT(class_id) DO UPDATE SET enabled=$2,rules=$3,last_scan_at=NULL,updated_at=now()")
        .bind(class).bind(rules.enabled).bind(&value).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'insight_rules_updated',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).bind(value).execute(&mut *tx).await?;
    tx.commit().await?;
    read_rules(State(app), headers, Path(class)).await
}

async fn manual_scan(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    teacher(&app, &headers, class).await?;
    if !configured(&app, class).await?.0.enabled {
        return Err(bad("请先启用自动预警"));
    }
    Ok(Json(json!({"created":scan(&app,class,false).await?})))
}

pub(crate) async fn overview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let manage = auth::class_access(&app, &user, class, true).await.is_ok();
    let (rules, last) = configured(&app, class).await?;
    let mut connection = app.db.acquire().await?;
    let profiles = profiles(
        &mut connection,
        class,
        &rules,
        manage,
        if manage { None } else { Some(user.id) },
    )
    .await?;
    let alerts: Vec<Value> = if manage {
        sqlx::query_scalar("SELECT to_jsonb(a)-'initial_profile'-'latest_profile'||jsonb_build_object('name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,'overdue',a.responded_at IS NULL AND a.due_at<now()) FROM learning_alerts a JOIN users u ON u.id=a.student_id WHERE a.class_id=$1 ORDER BY (a.status IN ('open','in_progress')) DESC,(a.severity='high') DESC,a.opened_at DESC")
            .bind(class).fetch_all(&mut *connection).await?
    } else {
        sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'opened_at',a.opened_at,'message',i.student_message) FROM learning_alerts a JOIN LATERAL (SELECT student_message FROM learning_interventions WHERE alert_id=a.id AND student_message<>'' ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE a.class_id=$1 AND a.student_id=$2 ORDER BY a.opened_at DESC")
            .bind(class).bind(user.id).fetch_all(&mut *connection).await?
    };
    let trends: Vec<Value> = if manage {
        sqlx::query_scalar("SELECT jsonb_build_object('day',day,'students',count(*),'completion_pct',avg((profile->>'completion_pct')::double precision),'grade_pct',avg((profile->>'grade_pct')::double precision),'activity_minutes',sum((profile->>'activity_minutes')::double precision),'attendance_pct',100.0*sum((profile->>'attendance_present')::double precision)/NULLIF(sum((profile->>'attendance_expected')::double precision),0)) FROM learning_profile_snapshots WHERE class_id=$1 AND day>=CURRENT_DATE-$2::int GROUP BY day ORDER BY day")
            .bind(class).bind(rules.observation_days as i32).fetch_all(&mut *connection).await?
    } else {
        vec![]
    };
    let courses: Vec<Value> = if manage {
        sqlx::query_scalar(include_str!("insight_courses.sql"))
            .bind(class)
            .bind(rules.observation_days as i32)
            .fetch_all(&mut *connection)
            .await?
    } else {
        vec![]
    };
    let teachers: Vec<Value> = if manage {
        sqlx::query_scalar(include_str!("insight_teachers.sql"))
            .bind(class)
            .bind(rules.observation_days as i32)
            .fetch_all(&mut *connection)
            .await?
    } else {
        vec![]
    };
    drop(connection);
    let reasoning_efforts = if manage {
        crate::ai_management::feature_reasoning_efforts(&app, "insights").await
    } else {
        &["off"][..]
    };
    Ok(Json(
        json!({"reasoning_efforts":reasoning_efforts,"can_manage":manage,"profiles":profiles,"alerts":alerts,"trends":trends,"courses":courses,"teachers":teachers,"last_scan_at":last,"observation_days":rules.observation_days,"enabled":rules.enabled}),
    ))
}

async fn alert_detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, alert)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let manage = auth::class_access(&app, &user, class, true).await.is_ok();
    if manage {
        let item: Value = sqlx::query_scalar(
            "SELECT to_jsonb(a)||jsonb_build_object('name',u.display_name,'username',u.username,'student_no',u.student_no,'avatar_asset_id',u.avatar_asset_id) FROM learning_alerts a JOIN users u ON u.id=a.student_id WHERE a.id=$1 AND a.class_id=$2",
        )
        .bind(alert)
        .bind(class)
        .fetch_optional(&app.db)
        .await?
        .ok_or(missing())?;
        let events:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(i)||jsonb_build_object('actor',u.display_name,'actor_username',u.username,'actor_avatar_asset_id',u.avatar_asset_id) FROM learning_interventions i LEFT JOIN users u ON u.id=i.actor_id WHERE i.alert_id=$1 ORDER BY i.created_at,i.id").bind(alert).fetch_all(&app.db).await?;
        return Ok(Json(json!({"alert":item,"events":events})));
    }
    let item:Value=sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at) FROM learning_alerts a WHERE id=$1 AND class_id=$2 AND student_id=$3 AND EXISTS(SELECT 1 FROM learning_interventions WHERE alert_id=a.id AND student_message<>'')").bind(alert).bind(class).bind(user.id).fetch_optional(&app.db).await?.ok_or(missing())?;
    let events:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'student_message',student_message,'created_at',created_at) FROM learning_interventions WHERE alert_id=$1 AND student_message<>'' ORDER BY created_at,id").bind(alert).fetch_all(&app.db).await?;
    Ok(Json(json!({"alert":item,"events":events})))
}

fn transition(status: &str, action: &str) -> Option<&'static str> {
    match (status, action) {
        ("open", "start") | ("open", "record") | ("in_progress", "record") => Some("in_progress"),
        ("open" | "in_progress", "resolve") => Some("resolved"),
        ("open" | "in_progress", "dismiss") => Some("dismissed"),
        _ => None,
    }
}

async fn intervene(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, alert)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = teacher(&app, &headers, class).await?;
    let action = crate::domain::required(&body, "action")?;
    let note = crate::domain::required(&body, "note")?;
    let message = body["student_message"].as_str().unwrap_or("").trim();
    if note.chars().count() > 4000 || message.chars().count() > 4000 {
        return Err(bad("干预记录和学生通知不得超过 4000 个字符"));
    }
    let mut tx = app.db.begin().await?;
    let row = sqlx::query(
        "SELECT status,latest_profile FROM learning_alerts WHERE id=$1 AND class_id=$2 FOR UPDATE",
    )
    .bind(alert)
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(missing())?;
    let status: String = row.get("status");
    let next = transition(&status, action).ok_or(bad("当前状态不允许该操作"))?;
    let profile: Value = row.get("latest_profile");
    sqlx::query("UPDATE learning_alerts SET status=$3,responded_at=COALESCE(responded_at,now()),closed_at=CASE WHEN $3 IN ('resolved','dismissed') THEN now() ELSE closed_at END,acknowledged_at=CASE WHEN $4 THEN NULL ELSE acknowledged_at END,updated_at=now() WHERE id=$1 AND class_id=$2")
        .bind(alert).bind(class).bind(next).bind(!message.is_empty()).execute(&mut *tx).await?;
    event(
        &mut tx,
        alert,
        Some(user.id),
        action,
        note,
        message,
        &profile,
    )
    .await?;
    tx.commit().await?;
    alert_detail(State(app), headers, Path((class, alert))).await
}

async fn acknowledge(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, alert)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let mut tx = app.db.begin().await?;
    let row=sqlx::query("SELECT acknowledged_at FROM learning_alerts a WHERE id=$1 AND class_id=$2 AND student_id=$3 AND EXISTS(SELECT 1 FROM learning_interventions WHERE alert_id=a.id AND student_message<>'') FOR UPDATE").bind(alert).bind(class).bind(user.id).fetch_optional(&mut *tx).await?.ok_or(forbidden())?;
    if row
        .get::<Option<chrono::DateTime<chrono::Utc>>, _>("acknowledged_at")
        .is_none()
    {
        sqlx::query("UPDATE learning_alerts SET acknowledged_at=now() WHERE id=$1")
            .bind(alert)
            .execute(&mut *tx)
            .await?;
        event(
            &mut tx,
            alert,
            Some(user.id),
            "acknowledge",
            "学生已确认阅读通知。",
            "",
            &json!({}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn advice(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = teacher(&app, &headers, class).await?;
    let student = crate::domain::id(&body, "student_id")?;
    let (rules, _) = configured(&app, class).await?;
    let mut connection = app.db.acquire().await?;
    let profile = profiles(&mut connection, class, &rules, true, Some(student))
        .await?
        .pop()
        .ok_or(missing())?;
    drop(connection);
    let risks = diagnoses(&profile, &rules);
    let observed_at = chrono::Utc::now();
    let mut notes = Vec::new();
    if number(&profile, "observed_days") < rules.grace_days as f64 {
        notes.push("学生仍处于新成员宽限期，暂不生成风险建议。");
    }
    if profile["completion_pct"].is_null() {
        notes.push("暂无超过宽限期的课程，暂无法计算课程完成率。");
    }
    if profile["grade_pct"].is_null() {
        notes.push("暂无已评分成绩，暂无法评估得分率。");
    }
    if !profile["topics"].as_array().is_some_and(|topics| {
        topics.iter().any(|topic| {
            number(topic, "samples") >= rules.min_topic_samples as f64
                && topic["rate"].as_f64().is_some()
        })
    }) {
        notes.push("知识点的已评分题数不足，暂不判定薄弱知识点。");
    }
    let effort = crate::llm::Effort::from_body(&body)?;
    let mut reasoning = String::new();
    let selected = if risks.is_empty() || !crate::ai_management::configured(&app, "insights").await
    {
        None
    } else {
        crate::ai_management::validate_effort(&app, "insights", effort).await?;
        let input = crate::insight_advice::model_input(&risks, rules.observation_days);
        let managed_prompt =
            crate::managed_templates::prompt(&app, "insights", String::new()).await?;
        let generated = crate::ai_management::scoped(
            crate::ai_management::Context::new("insights",Some(user.id),Some(class),vec![]),
            crate::llm::complete_output(
            &app,
            vec![
                json!({"role":"system","content":format!("你是教学数据分析助手。只从 candidates 中为每个 kind 选择一个适用的辅导措施 A 或 B，并按辅导优先顺序返回。每个 kind 必须出现且只出现一次。只返回 JSON 对象，例如 {{\"plan\":[{{\"kind\":\"grade\",\"choice\":\"A\"}}]}}。不要输出其他字段、文字或数值，不得新增风险。机构补充要求（须遵循上述规则）：{managed_prompt}")}),
                json!({"role":"user","content":input.to_string()}),
            ],
            true,
            800,
            0,
            None,
            effort,
        ))
        .await;
        match generated {
            Ok((answer, _)) => crate::llm::object(&answer.content).ok().map(|parsed| {
                reasoning = answer.reasoning;
                parsed
            }),
            Err(_) => None,
        }
    };
    let mut result =
        crate::insight_advice::render(&risks, selected.as_ref(), rules.observation_days, &notes);
    result["attendance_expected"] = profile["attendance_expected"].clone();
    result["attendance_present"] = profile["attendance_present"].clone();
    result["attendance_absent"] = profile["attendance_absent"].clone();
    result["attendance_pct"] = profile["attendance_pct"].clone();
    if result["source"] == "model" {
        result["reasoning"] = json!(reasoning);
    }
    result["student_id"] = json!(student);
    result["observed_at"] = json!(observed_at);
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_distinguish_missing_data_and_grace_period() {
        let rules = Rules::default();
        assert!(
            diagnoses(
                &json!({"observed_days":2,"inactive_days":20,"completion_pct":0}),
                &rules
            )
            .is_empty()
        );
        assert!(diagnoses(&json!({"observed_days":20,"inactive_days":1,"grade_pct":null,"completion_pct":null}),&rules).is_empty());
        let result = diagnoses(
            &json!({"observed_days":20,"inactive_days":8,"completion_pct":20,"grade_pct":55,"missed":1,"topics":[{"topic":"循环","samples":3,"rate":40}]}),
            &rules,
        );
        assert_eq!(result.len(), 5);
        assert_eq!(result[1]["severity"], "high");
    }

    #[test]
    fn validates_rules_and_intervention_transitions() {
        assert!(Rules::default().validate().is_ok());
        assert!(
            Rules {
                min_grade_pct: 101,
                ..Rules::default()
            }
            .validate()
            .is_err()
        );
        assert_eq!(transition("open", "start"), Some("in_progress"));
        assert_eq!(transition("in_progress", "resolve"), Some("resolved"));
        assert_eq!(transition("resolved", "record"), None);
    }
}
