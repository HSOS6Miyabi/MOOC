use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing, required},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/notifications", get(inbox))
        .route("/notifications/read-all", post(read_all))
        .route("/notifications/{id}/read", post(read_one))
        .route("/admin/announcements", get(announcements).post(publish))
        .route("/admin/announcement-audiences", get(audiences))
        .route(
            "/admin/smtp",
            get(crate::mail::read).patch(crate::mail::save),
        )
        .route("/admin/smtp/test", post(crate::mail::test))
        .route("/admin/users/{user}/details", get(user_details))
}

pub async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

#[derive(Deserialize, Default)]
struct Page {
    before: Option<i64>,
    unread: Option<bool>,
    count_only: Option<bool>,
}

async fn inbox(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if page.count_only.unwrap_or(false) {
        let unread: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM user_notifications WHERE user_id=$1 AND read_at IS NULL",
        )
        .bind(user.id)
        .fetch_one(&app.db)
        .await?;
        return Ok(Json(json!({"unread":unread})));
    }
    let cursor_filter = if page.before.is_some() {
        " AND n.id<$2"
    } else {
        ""
    };
    let unread_filter = if page.unread.unwrap_or(false) {
        " AND n.read_at IS NULL"
    } else {
        ""
    };
    let sql = format!(
        "WITH page_rows AS (SELECT n.id,jsonb_build_object('id',n.id,'kind',n.kind,'title',n.title,'body',n.body,'class_id',n.class_id,'assessment_id',target.id,'attempt_id',CASE WHEN target.id IS NOT NULL THEN t.id END,'created_at',n.created_at,'read_at',n.read_at,'author',u.display_name,'author_username',u.username,'author_avatar_asset_id',u.avatar_asset_id) AS item FROM user_notifications n LEFT JOIN site_announcements a ON a.id=n.announcement_id LEFT JOIN comments c ON n.kind='discussion' AND n.event_key LIKE 'reply:%' AND c.id=retention_uuid(substr(n.event_key,7)) AND NOT c.deleted LEFT JOIN users u ON u.id=COALESCE(a.author_id,c.author_id) LEFT JOIN attempts t ON n.kind='grade' AND n.event_key LIKE 'grade:%' AND t.id=retention_uuid(split_part(n.event_key,':',2)) AND t.user_id=n.user_id LEFT JOIN assessments target ON target.id=CASE WHEN n.kind='assessment' AND n.event_key LIKE 'assessment:%' THEN retention_uuid(split_part(n.event_key,':',2)) WHEN n.kind='grade' THEN t.assessment_id END AND target.class_id=n.class_id AND target.published AND NOT target.deleted WHERE n.user_id=$1{cursor_filter}{unread_filter} ORDER BY n.id DESC LIMIT 51)
         SELECT jsonb_build_object(
             'items',COALESCE((SELECT jsonb_agg(item ORDER BY id DESC) FROM (SELECT id,item FROM page_rows ORDER BY id DESC LIMIT 50) visible_rows),'[]'::jsonb),
             'more',(SELECT count(*)>50 FROM page_rows),
             'unread',(SELECT count(*) FROM user_notifications WHERE user_id=$1 AND read_at IS NULL))"
    );
    let query = sqlx::query_scalar(&sql).bind(user.id);
    let result: Value = if let Some(before) = page.before {
        query.bind(before).fetch_one(&app.db).await?
    } else {
        query.fetch_one(&app.db).await?
    };
    Ok(Json(result))
}

async fn read_one(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let result = sqlx::query(
        "UPDATE user_notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2",
    )
    .bind(id)
    .bind(user.id)
    .execute(&app.db)
    .await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"ok":true})))
}

async fn read_all(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let result = sqlx::query(
        "UPDATE user_notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL",
    )
    .bind(user.id)
    .execute(&app.db)
    .await?;
    Ok(Json(json!({"updated":result.rows_affected()})))
}

#[derive(Deserialize)]
struct Audience {
    #[serde(default)]
    roles: Vec<String>,
    #[serde(default)]
    departments: Vec<String>,
    #[serde(default)]
    classes: Vec<Uuid>,
}

async fn audiences(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let departments: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT department FROM users WHERE enabled AND department<>'' ORDER BY department",
    )
    .fetch_all(&app.db)
    .await?;
    let classes: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',id,'name',name) FROM classes WHERE NOT archived AND deleted_at IS NULL ORDER BY name,id")
        .fetch_all(&app.db).await?;
    Ok(Json(json!({"departments":departments,"classes":classes})))
}

#[derive(Deserialize)]
struct AnnouncementFilter {
    page: Option<i64>,
    page_size: Option<i64>,
    search: Option<String>,
    email: Option<bool>,
    sort: Option<String>,
    direction: Option<String>,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
}

async fn announcements(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(q): Query<AnnouncementFilter>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    if q.date_from
        .zip(q.date_to)
        .is_some_and(|(from, to)| from > to)
    {
        return Err(bad("发布开始日期不能晚于结束日期"));
    }
    let page = q.page.unwrap_or(1).clamp(1, 100000);
    let size = q.page_size.unwrap_or(100).clamp(1, 100);
    let search: String = q.search.unwrap_or_default().chars().take(200).collect();
    let column = match q.sort.as_deref() {
        Some("title") => "a.title",
        Some("author") => "u.display_name",
        Some("recipients") => "s.recipients",
        Some("read") => "s.read",
        Some("sent") => "s.sent",
        _ => "a.created_at",
    };
    let direction = if q.sort.is_some() && q.direction.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };
    let predicate = "strpos(lower(concat_ws(' ',a.title,a.body,u.display_name,u.username)),lower($1))>0 AND ($2::boolean IS NULL OR a.send_email=$2)
        AND ($3::date IS NULL OR a.created_at>=($3::date::timestamp AT TIME ZONE 'UTC'))
        AND ($4::date IS NULL OR a.created_at<(($4::date+1)::timestamp AT TIME ZONE 'UTC'))";
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM site_announcements a JOIN users u ON u.id=a.author_id WHERE {predicate}"))
        .bind(&search).bind(q.email).bind(q.date_from).bind(q.date_to).fetch_one(&app.db).await?;
    let projection = "SELECT to_jsonb(a)||jsonb_build_object('author',u.display_name,'author_username',u.username,'author_avatar_asset_id',u.avatar_asset_id,'recipients',s.recipients,'read',s.read,'emails_sent',s.sent,'emails_failed',s.failed,'emails_pending',s.pending,'emails_disabled',s.disabled)";
    let statistics = "CROSS JOIN LATERAL (SELECT count(*) AS recipients,count(*) FILTER(WHERE read_at IS NOT NULL) AS read,count(*) FILTER(WHERE email_status='sent') AS sent,count(*) FILTER(WHERE email_status IN ('failed','skipped')) AS failed,count(*) FILTER(WHERE email_status IN ('pending','sending')) AS pending,count(*) FILTER(WHERE email_status='disabled') AS disabled FROM user_notifications WHERE announcement_id=a.id) s";
    let order = format!("{column} {direction},a.id");
    let sql = if matches!(q.sort.as_deref(), Some("recipients" | "read" | "sent")) {
        format!(
            "{projection} FROM site_announcements a JOIN users u ON u.id=a.author_id {statistics} WHERE {predicate} ORDER BY {order} LIMIT $5 OFFSET $6"
        )
    } else {
        format!(
            "{projection} FROM (SELECT a.* FROM site_announcements a JOIN users u ON u.id=a.author_id WHERE {predicate} ORDER BY {order} LIMIT $5 OFFSET $6) a JOIN users u ON u.id=a.author_id {statistics} ORDER BY {order}"
        )
    };
    let rows: Vec<Value> = sqlx::query_scalar(&sql)
        .bind(search)
        .bind(q.email)
        .bind(q.date_from)
        .bind(q.date_to)
        .bind(size)
        .bind((page - 1) * size)
        .fetch_all(&app.db)
        .await?;
    Ok(Json(json!({"items":rows,"total":total})))
}

async fn publish(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let title = required(&body, "title")?;
    let content = body["body"].as_str().unwrap_or("").trim();
    if content.is_empty() || title.chars().count() > 200 || content.chars().count() > 10000 {
        return Err(bad("公告标题或正文过长"));
    }
    let audience: Audience =
        serde_json::from_value(body["audience"].clone()).map_err(|_| bad("公告发布范围无效"))?;
    if audience
        .roles
        .iter()
        .any(|role| !["admin", "teacher", "student"].contains(&role.as_str()))
        || audience.roles.len() > 3
        || audience.departments.len() > 500
        || audience
            .departments
            .iter()
            .any(|v| v.is_empty() || v.len() > 1000)
        || audience.classes.len() > 500
    {
        return Err(bad("公告发布范围无效"));
    }
    let no_filters =
        audience.roles.is_empty() && audience.departments.is_empty() && audience.classes.is_empty();
    if no_filters != (body["all_users"] == true) {
        return Err(bad("请选择发布对象，或明确选择全站发布"));
    }
    let email = body["send_email"].as_bool().unwrap_or(false);
    if email && !crate::mail::configured(&app).await? {
        return Err(bad("请先配置并启用 SMTP 服务"));
    }
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO site_announcements(id,author_id,title,body,audience,send_email) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(id).bind(user.id).bind(title).bind(content).bind(json!({"roles":audience.roles,"departments":audience.departments,"classes":audience.classes})).bind(email)
        .execute(&mut *tx).await?;
    let result = sqlx::query("INSERT INTO user_notifications(user_id,announcement_id,event_key,kind,title,body,email_status) SELECT u.id,$1,'announcement:'||$1::uuid,'announcement',$2,$3,CASE WHEN $7 THEN 'pending' ELSE 'disabled' END FROM users u WHERE u.enabled AND (cardinality($4::text[])=0 OR u.platform_role=ANY($4)) AND (cardinality($5::text[])=0 OR u.department=ANY($5)) AND (cardinality($6::uuid[])=0 OR EXISTS(SELECT 1 FROM members m WHERE m.user_id=u.id AND m.status='active' AND m.class_id=ANY($6) AND EXISTS(SELECT 1 FROM classes c WHERE c.id=m.class_id AND c.deleted_at IS NULL)))")
        .bind(id).bind(title).bind(content).bind(&audience.roles).bind(&audience.departments).bind(&audience.classes).bind(email)
        .execute(&mut *tx).await?;
    if result.rows_affected() == 0 {
        return Err(bad("没有符合条件的接收者"));
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'announcement_published',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"announcement_id":id,"recipients":result.rows_affected()})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"recipients":result.rows_affected()})))
}

async fn user_details(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(user): Path<Uuid>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let profile: Value = sqlx::query_scalar("SELECT jsonb_build_object('id',id,'username',username,'display_name',display_name,'avatar_asset_id',avatar_asset_id,'department',department,'email',email,'student_no',student_no,'platform_role',platform_role,'enabled',enabled,'created_at',created_at) FROM users WHERE id=$1")
        .bind(user).fetch_optional(&app.db).await?.ok_or_else(missing)?;
    let classes: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',c.id,'name',c.name,'role',m.role,'status',m.status,'owner',c.owner_id=$1,'archived',c.archived) FROM members m JOIN classes c ON c.id=m.class_id WHERE m.user_id=$1 AND c.deleted_at IS NULL ORDER BY c.name,c.id")
        .bind(user).fetch_all(&app.db).await?;
    let counts: Value = sqlx::query_scalar("SELECT jsonb_build_object('sessions',(SELECT count(*) FROM sessions WHERE user_id=$1 AND expires_at>now()),'collections',(SELECT count(*) FROM collections WHERE owner_id=$1 AND NOT deleted),'attempts',(SELECT count(*) FROM attempts WHERE user_id=$1 AND status<>'working'),'learning_items',(SELECT count(*) FROM progress WHERE user_id=$1 AND completed),'attendance_expected',(SELECT count(*) FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id JOIN classes c ON c.id=a.class_id WHERE r.user_id=$1 AND a.ends_at<=now() AND c.deleted_at IS NULL),'attendance_present',(SELECT count(*) FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id JOIN classes c ON c.id=a.class_id WHERE r.user_id=$1 AND r.present AND a.ends_at<=now() AND c.deleted_at IS NULL),'assistant_questions',(SELECT count(*) FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id WHERE c.user_id=$1 AND m.role='user'),'unread',(SELECT count(*) FROM user_notifications WHERE user_id=$1 AND read_at IS NULL),'ai_requests',(SELECT count(*) FROM ai_model_usage WHERE user_id=$1),'ai_tokens',(SELECT COALESCE(sum(total_tokens),0) FROM ai_model_usage WHERE user_id=$1),'ai_unknown_tokens',(SELECT count(*) FROM ai_model_usage WHERE user_id=$1 AND total_tokens IS NULL))")
        .bind(user).fetch_one(&app.db).await?;
    Ok(Json(
        json!({"profile":profile,"classes":classes,"counts":counts}),
    ))
}
