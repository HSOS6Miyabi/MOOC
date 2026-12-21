use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
    llm,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, patch, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/overview", get(overview))
        .route("/admin/directory", get(directory))
        .route("/admin/classrooms", get(classrooms))
        .route("/admin/collections", get(collections))
        .route("/admin/jobs", get(jobs))
        .route("/admin/files", get(files))
        .merge(crate::maintenance::routes())
        .route("/admin/files/{id}", get(file_detail).patch(rename_file))
        .route(
            "/admin/jobs/scheduling",
            get(scheduling).patch(set_scheduling),
        )
        .route("/admin/jobs/{id}/priority", patch(set_priority))
        .route("/admin/jobs/priority", patch(set_priorities))
        .route("/admin/audit", get(audit))
        .route("/admin/users/{user}/revoke-sessions", post(revoke))
        .route("/admin/ai-test", post(test_ai))
}

async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

#[derive(Deserialize, Default)]
struct Filters {
    search: Option<String>,
    filter: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<String>,
    direction: Option<String>,
    secondary_filter: Option<String>,
    priority: Option<i32>,
}

#[derive(Deserialize)]
struct DatedFilters {
    search: Option<String>,
    filter: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<String>,
    direction: Option<String>,
    secondary_filter: Option<String>,
    priority: Option<i32>,
    date_from: Option<chrono::NaiveDate>,
    date_to: Option<chrono::NaiveDate>,
}

impl DatedFilters {
    fn filters(&self) -> Filters {
        Filters {
            search: self.search.clone(),
            filter: self.filter.clone(),
            page: self.page,
            page_size: self.page_size,
            sort: self.sort.clone(),
            direction: self.direction.clone(),
            secondary_filter: self.secondary_filter.clone(),
            priority: self.priority,
        }
    }

    fn validate_dates(&self) -> Result<()> {
        if self
            .date_from
            .zip(self.date_to)
            .is_some_and(|(from, to)| from > to)
        {
            return Err(bad("开始日期不能晚于结束日期"));
        }
        Ok(())
    }
}

impl Filters {
    fn page_size(&self) -> i64 {
        self.page_size.unwrap_or(50).clamp(1, 500)
    }

    fn secondary(&self) -> String {
        self.secondary_filter
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(200)
            .collect()
    }

    fn order(&self, allowed: &[(&str, &str)], default: &str, tie: &str) -> String {
        let Some((_, column)) = allowed
            .iter()
            .find(|(key, _)| Some(*key) == self.sort.as_deref())
        else {
            return default.to_owned();
        };
        let direction = if self.direction.as_deref() == Some("desc") {
            "DESC"
        } else {
            "ASC"
        };
        format!("{column} {direction} NULLS LAST,{tie} ASC")
    }

    fn values(&self) -> (String, String, i64) {
        (
            self.search
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(200)
                .collect(),
            self.filter
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(80)
                .collect(),
            (self.page.unwrap_or(1).clamp(1, 100000) - 1) * self.page_size(),
        )
    }
}

async fn overview(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let counts: Value = sqlx::query_scalar("SELECT jsonb_build_object('users',(SELECT count(*) FROM users),'teachers',(SELECT count(*) FROM users WHERE platform_role='teacher'),'students',(SELECT count(*) FROM users WHERE platform_role='student'),'admins',(SELECT count(*) FROM users WHERE platform_role='admin'),'classes',(SELECT count(*) FROM classes WHERE deleted_at IS NULL),'active_classes',(SELECT count(*) FROM classes WHERE NOT archived),'collections',(SELECT count(*) FROM collections WHERE NOT deleted),'assets',(SELECT count(*) FROM assets WHERE recycle_at IS NULL),'asset_bytes',(SELECT COALESCE(sum(size),0) FROM assets WHERE recycle_at IS NULL),'active_sessions',(SELECT count(*) FROM sessions WHERE expires_at>now()),'attendance_sessions',(SELECT count(*) FROM attendance_sessions a JOIN classes c ON c.id=a.class_id WHERE c.deleted_at IS NULL),'attendance_expected',(SELECT count(*) FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id JOIN classes c ON c.id=a.class_id WHERE a.ends_at<=now() AND c.deleted_at IS NULL),'attendance_present',(SELECT count(*) FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id JOIN classes c ON c.id=a.class_id WHERE r.present AND a.ends_at<=now() AND c.deleted_at IS NULL),'queued_jobs',(SELECT count(*) FROM jobs WHERE status='queued'),'running_jobs',(SELECT count(*) FROM jobs WHERE status='running'),'failed_jobs',(SELECT count(*) FROM jobs WHERE status='failed'),'paused_job_kinds',(SELECT count(*) FROM job_scheduling WHERE paused),'scheduled_paused',(SELECT count(*) FROM scheduled_tasks WHERE manageable AND NOT enabled),'scheduled_failed',(SELECT count(*) FROM scheduled_tasks WHERE last_status='failed'))").fetch_one(&app.db).await?;
    let states: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('kind',kind,'status',status,'count',count(*)) FROM jobs GROUP BY kind,status ORDER BY kind,status").fetch_all(&app.db).await?;
    let (cas_configured, ldap_configured, identity_sync_mode) =
        crate::identity::service_status(&app).await?;
    Ok(Json(
        json!({"counts":counts,"jobs":states,"services":{"database":true,"ai_configured":llm::configured(&app).await,"cas_configured":cas_configured,"ldap_configured":ldap_configured,"public_url":app.public_url,"identity_sync_mode":identity_sync_mode}}),
    ))
}

async fn directory(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let (search, filter, offset) = filters.values();
    let secondary = filters.secondary();
    let order = filters.order(
        &[
            ("username", "u.username"),
            ("name", "u.display_name"),
            ("department", "u.department"),
            ("role", "u.platform_role"),
            (
                "sessions",
                "(SELECT count(*) FROM sessions ss WHERE ss.user_id=u.id AND ss.expires_at>now())",
            ),
        ],
        "u.username,u.id",
        "u.id",
    );
    let total: i64=sqlx::query_scalar("SELECT count(*) FROM users WHERE ($5 OR authorization_user($4,'directory.read',id)) AND ($2='' OR platform_role=$2) AND strpos(lower(username||' '||display_name||' '||department||' '||student_no),lower($1))>0 AND ($3='' OR enabled=($3='enabled'))").bind(&search).bind(&filter).bind(&secondary).bind(user.id).bind(user.platform_role=="admin").fetch_one(&app.db).await?;
    let items: Vec<Value>=sqlx::query_scalar(&format!("SELECT jsonb_build_object('id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'email',u.email,'department',u.department,'student_no',u.student_no,'platform_role',u.platform_role,'enabled',u.enabled,'organization_id',u.organization_id,'sessions',(SELECT count(*) FROM sessions s WHERE s.user_id=u.id AND s.expires_at>now())) FROM users u WHERE ($7 OR authorization_user($6,'directory.read',u.id)) AND ($2='' OR u.platform_role=$2) AND strpos(lower(u.username||' '||u.display_name||' '||u.department||' '||u.student_no),lower($1))>0 AND ($5='' OR enabled=($5='enabled')) ORDER BY {order} LIMIT $4 OFFSET $3")).bind(search).bind(filter).bind(offset).bind(filters.page_size()).bind(secondary).bind(user.id).bind(user.platform_role=="admin").fetch_all(&app.db).await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn classrooms(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let (search, filter, offset) = filters.values();
    let secondary = filters.secondary();
    let order = filters.order(
        &[
            ("name", "c.name"),
            ("owner", "u.display_name"),
            ("students", "(SELECT count(*) FROM members mm WHERE mm.class_id=c.id AND mm.role='student' AND mm.status='active')"),
            ("status", "c.archived"),
            ("created", "c.created_at"),
        ],
        "c.created_at DESC,c.id",
        "c.id",
    );
    let total: i64=sqlx::query_scalar("SELECT count(*) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND ($5 OR authorization_class($4,'class.directory',c.id)) AND ($2='' OR c.archived=($2='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower($1))>0 AND ($3='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower($3))>0)").bind(&search).bind(&filter).bind(&secondary).bind(user.id).bind(user.platform_role=="admin").fetch_one(&app.db).await?;
    let items: Vec<Value>=sqlx::query_scalar(&format!("SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'students',(SELECT count(*) FROM members m WHERE m.class_id=c.id AND m.role='student' AND m.status='active')) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND ($7 OR authorization_class($6,'class.directory',c.id)) AND ($2='' OR c.archived=($2='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower($1))>0 AND ($5='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower($5))>0) ORDER BY {order} LIMIT $4 OFFSET $3")).bind(search).bind(filter).bind(offset).bind(filters.page_size()).bind(secondary).bind(user.id).bind(user.platform_role=="admin").fetch_all(&app.db).await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn collections(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let (search, filter, offset) = filters.values();
    let secondary = filters.secondary();
    let order = filters.order(
        &[
            ("name", "c.name"),
            ("owner", "u.display_name"),
            ("kind", "c.kind"),
            (
                "items",
                "(SELECT count(*) FROM items ii WHERE ii.collection_id=c.id AND NOT ii.deleted)",
            ),
            ("created", "c.created_at"),
        ],
        "c.created_at DESC,c.id",
        "c.id",
    );
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM collections c JOIN users u ON u.id=c.owner_id WHERE c.purged_at IS NULL AND ($2='' OR c.kind=$2) AND strpos(lower(c.name||' '||u.display_name),lower($1))>0 AND ($3='' OR ($3='deleted' AND c.deleted) OR ($3='published' AND c.published AND NOT c.deleted) OR ($3='draft' AND NOT c.published AND NOT c.deleted))")
        .bind(&search).bind(&filter).bind(&secondary).fetch_one(&app.db).await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!("SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'class_count',(SELECT count(*) FROM class_collections cc WHERE cc.collection_id=c.id),'item_count',(SELECT count(*) FROM items i WHERE i.collection_id=c.id AND NOT i.deleted)) FROM collections c JOIN users u ON u.id=c.owner_id WHERE c.purged_at IS NULL AND ($2='' OR c.kind=$2) AND strpos(lower(c.name||' '||u.display_name),lower($1))>0 AND ($5='' OR ($5='deleted' AND c.deleted) OR ($5='published' AND c.published AND NOT c.deleted) OR ($5='draft' AND NOT c.published AND NOT c.deleted)) ORDER BY {order} LIMIT $4 OFFSET $3"))
        .bind(search).bind(filter).bind(offset).bind(filters.page_size()).bind(secondary).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn jobs(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(date): Query<DatedFilters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    date.validate_dates()?;
    let filters = date.filters();
    let (search, filter, offset) = filters.values();
    let secondary = filters.secondary();
    let order = filters.order(
        &[
            ("kind", "kind"),
            ("status", "status"),
            ("priority", "priority"),
            ("progress", "progress"),
            ("updated", "updated_at"),
            ("created", "created_at"),
        ],
        "updated_at DESC,id",
        "id",
    );
    let predicate = "($2='' OR status=$2) AND strpos(lower(id::text||' '||kind),lower($1))>0 AND ($3='' OR kind=$3) AND ($4::integer IS NULL OR priority=$4) AND ($5::date IS NULL OR updated_at>=($5::date::timestamp AT TIME ZONE 'UTC')) AND ($6::date IS NULL OR updated_at<(($6::date+1)::timestamp AT TIME ZONE 'UTC'))";
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM jobs WHERE {predicate}"))
        .bind(&search)
        .bind(&filter)
        .bind(&secondary)
        .bind(filters.priority)
        .bind(date.date_from)
        .bind(date.date_to)
        .fetch_one(&app.db)
        .await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!("SELECT jsonb_build_object('id',id,'kind',kind,'status',status,'progress',progress,'tries',tries,'priority',priority,'error',error,'updated_at',updated_at,'created_at',created_at) FROM jobs WHERE {predicate} ORDER BY {order} LIMIT $8 OFFSET $7"))
        .bind(search)
        .bind(filter)
        .bind(secondary)
        .bind(filters.priority)
        .bind(date.date_from)
        .bind(date.date_to)
        .bind(offset)
        .bind(filters.page_size())
        .fetch_all(&app.db)
        .await?;
    Ok(Json(json!({"items":items,"total":total})))
}

const JOB_KINDS: &[&str] = &[
    "*",
    "video",
    "document",
    "knowledge_index",
    "probe",
    "judge",
    "java_run",
    "quality",
    "similarity",
];

async fn scheduling(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let paused: Vec<String> =
        sqlx::query_scalar("SELECT kind FROM job_scheduling WHERE paused ORDER BY kind")
            .fetch_all(&app.db)
            .await?;
    Ok(Json(json!({"paused_kinds":paused})))
}

#[derive(Deserialize)]
struct SchedulingChange {
    kind: String,
    paused: bool,
}

async fn set_scheduling(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(change): Json<SchedulingChange>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    if !JOB_KINDS.contains(&change.kind.as_str()) {
        return Err(bad("任务类型无效"));
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187,1)")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO job_scheduling(kind,paused) VALUES($1,$2) ON CONFLICT(kind) DO UPDATE SET paused=EXCLUDED.paused")
        .bind(&change.kind)
        .bind(change.paused)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_job_scheduling_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"kind":change.kind,"paused":change.paused}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct PriorityChange {
    priority: i32,
}

async fn set_priority(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(change): Json<PriorityChange>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    if !(-10..=10).contains(&change.priority) {
        return Err(bad("任务优先级必须在 -10 至 10 之间"));
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187,1)")
        .execute(&mut *tx)
        .await?;
    if sqlx::query("UPDATE jobs SET priority=$2,updated_at=now() WHERE id=$1 AND status='queued'")
        .bind(id)
        .bind(change.priority)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 0
    {
        return Err(bad("只能修改仍在等待的任务优先级"));
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_job_priority_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"job_id":id,"priority":change.priority}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct BulkPriorityChange {
    ids: Vec<Uuid>,
    priority: i32,
}

async fn set_priorities(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(mut change): Json<BulkPriorityChange>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    if change.ids.is_empty() || change.ids.len() > 1000 || !(-10..=10).contains(&change.priority) {
        return Err(bad("请选择 1 至 1000 个任务，优先级必须在 -10 至 10 之间"));
    }
    change.ids.sort_unstable();
    change.ids.dedup();
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187,1)")
        .execute(&mut *tx)
        .await?;
    let updated = sqlx::query(
        "UPDATE jobs SET priority=$2,updated_at=now() WHERE id=ANY($1) AND status='queued'",
    )
    .bind(&change.ids)
    .bind(change.priority)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated != change.ids.len() as u64 {
        return Err(bad("部分任务已不在等待队列中，请刷新后重新选择"));
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_job_priority_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"job_ids":change.ids,"priority":change.priority}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"updated":updated})))
}

async fn audit(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(date): Query<DatedFilters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    date.validate_dates()?;
    let filters = date.filters();
    let (search, _, offset) = filters.values();
    let secondary = filters.secondary();
    let order = filters.order(
        &[
            ("action", "a.action"),
            ("actor", "u.display_name"),
            ("created", "a.created_at"),
        ],
        "a.created_at DESC,a.id",
        "a.id",
    );
    let total: i64 = if search.is_empty()
        && secondary.is_empty()
        && date.date_from.is_none()
        && date.date_to.is_none()
    {
        sqlx::query_scalar("SELECT count(*) FROM audit_log")
            .fetch_one(&app.db)
            .await?
    } else if search.is_empty() {
        sqlx::query_scalar("SELECT count(*) FROM audit_log WHERE ($1='' OR strpos(lower(action),lower($1))>0) AND ($2::date IS NULL OR created_at>=($2::date::timestamp AT TIME ZONE 'UTC')) AND ($3::date IS NULL OR created_at<(($3::date+1)::timestamp AT TIME ZONE 'UTC'))")
            .bind(&secondary)
            .bind(date.date_from)
            .bind(date.date_to)
            .fetch_one(&app.db)
            .await?
    } else {
        sqlx::query_scalar("SELECT count(*) FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id WHERE strpos(lower(a.action||' '||COALESCE(u.username,'')||' '||COALESCE(u.display_name,'')),lower($1))>0 AND ($2='' OR strpos(lower(a.action),lower($2))>0) AND ($3::date IS NULL OR a.created_at>=($3::date::timestamp AT TIME ZONE 'UTC')) AND ($4::date IS NULL OR a.created_at<(($4::date+1)::timestamp AT TIME ZONE 'UTC'))").bind(&search).bind(&secondary).bind(date.date_from).bind(date.date_to).fetch_one(&app.db).await?
    };
    let items: Vec<Value>=sqlx::query_scalar(&format!("SELECT jsonb_build_object('id',a.id,'action',a.action,'actor',COALESCE(u.display_name,'系统'),'actor_username',u.username,'actor_avatar_asset_id',u.avatar_asset_id,'class_id',a.class_id,'created_at',a.created_at,'details',CASE WHEN a.action LIKE 'management_%' OR a.action LIKE 'authorization_%' OR a.action LIKE 'admin_maintenance_%' OR a.action IN ('smtp_settings_updated','announcement_published','class_grade_rules_updated','admin_security_policy_updated','admin_account_status_updated','admin_session_revoked','admin_token_updated','admin_alert_acknowledged','admin_security_cleanup','integration_token_created','integration_token_revoked','storage_provider_created','storage_provider_updated','storage_default_updated','admin_role_updated','admin_sessions_revoked','admin_profile_updated','profile_updated','admin_runtime_settings_updated','teaching_draft_applied','admin_ai_settings_updated','class_settings_updated','attendance_created','attendance_updated','attendance_deleted','attendance_records_updated','attendance_self_recorded','attendance_self_rejected','job_cancelled','job_retried','admin_job_scheduling_updated','admin_job_priority_updated','admin_scheduled_task_updated','admin_recycle_cleanup','site_features_updated','class_features_updated','email_preferences_updated','batch_regrade','local_account_created','local_password_reset','local_password_changed','accounts_merged','identity_provider_created','identity_provider_updated','course_template_created','course_template_updated','course_template_instantiated','teaching_report_schedule_created','teaching_report_schedule_updated','teaching_report_generated','admin_file_renamed') THEN a.details ELSE '{{}}'::jsonb END) FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id WHERE strpos(lower(a.action||' '||COALESCE(u.username,'')||' '||COALESCE(u.display_name,'')),lower($1))>0 AND ($4='' OR strpos(lower(a.action),lower($4))>0) AND ($5::date IS NULL OR a.created_at>=($5::date::timestamp AT TIME ZONE 'UTC')) AND ($6::date IS NULL OR a.created_at<(($6::date+1)::timestamp AT TIME ZONE 'UTC')) ORDER BY {order} LIMIT $3 OFFSET $2")).bind(search).bind(offset).bind(filters.page_size()).bind(secondary).bind(date.date_from).bind(date.date_to).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn revoke(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    if target == user.id {
        return Err(bad("请使用退出登录结束当前会话"));
    }
    let mut tx = app.db.begin().await?;
    let found: Option<Uuid> = sqlx::query_scalar("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?;
    if found.is_none() {
        return Err(missing());
    }
    let count = sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(target)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    let tokens = sqlx::query(
        "UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
    )
    .bind(target)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_sessions_revoked',$3)").bind(Uuid::new_v4()).bind(user.id).bind(json!({"user_id":target,"sessions":count,"integration_tokens":tokens})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"revoked":count,"integration_tokens_revoked":tokens}),
    ))
}

async fn test_ai(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let effort = body
        .as_ref()
        .map_or(Ok(None), |Json(body)| llm::Effort::from_body(body))?;
    let start = std::time::Instant::now();
    let (output, _) = crate::ai_management::scoped(
        crate::ai_management::Context::new("default", Some(user.id), None, vec![]),
        llm::complete_output(
            &app,
            vec![json!({"role":"user","content":"Respond with OK."})],
            false,
            16,
            0,
            None,
            effort,
        ),
    )
    .await?;
    Ok(Json(
        json!({"ok":true,"elapsed_ms":start.elapsed().as_millis(),"reasoning":output.reasoning}),
    ))
}

#[derive(Deserialize, Default)]
struct FileFilters {
    search: Option<String>,
    state: Option<String>,
    media: Option<String>,
    provider: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<String>,
}
const FILE_WHERE: &str = " FROM assets a JOIN users u ON u.id=a.owner_id WHERE strpos(lower(concat_ws(' ',a.name,a.id::text,u.username,u.display_name)),lower($1))>0 AND ($2='' OR ($2='recycled' AND a.recycle_at IS NOT NULL) OR ($2<>'recycled' AND a.recycle_at IS NULL AND a.state=$2)) AND ($3='' OR starts_with(a.media_type,$3)) AND ($4='' OR storage_provider_key(a.path)=$4)";
const FILE_FIELDS: &str = "jsonb_build_object('id',a.id,'name',a.name,'owner_id',a.owner_id,'owner',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'media_type',a.media_type,'size',a.size,'state',a.state,'provider',storage_provider_key(a.path),'provider_name',CASE WHEN storage_provider_key(a.path)='local' THEN '本地存储' ELSE COALESCE((SELECT name FROM storage_providers p WHERE p.id::text=storage_provider_key(a.path)),'未知存储提供商') END,'created_at',a.created_at,'recycle_at',a.recycle_at,'purge_after',a.purge_after,'download_ready',a.recycle_at IS NULL AND (a.state='ready' OR a.size>0),'preview_ready',a.recycle_at IS NULL AND (a.preview_path IS NOT NULL OR (a.state='ready' AND a.media_type='application/pdf')))";

async fn files(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(f): Query<FileFilters>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let search: String = f.search.unwrap_or_default().chars().take(200).collect();
    let state = f.state.unwrap_or_default();
    let media = f.media.unwrap_or_default();
    let provider = f.provider.unwrap_or_default();
    let page_size = f.page_size.unwrap_or(50).clamp(1, 100);
    let offset = (f.page.unwrap_or(1).clamp(1, 100000) - 1) * page_size;
    let order = match f.sort.as_deref() {
        Some("name") => "a.name,a.id",
        Some("size") => "a.size DESC,a.id",
        _ => "a.created_at DESC,a.id",
    };
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*){FILE_WHERE}"))
        .bind(&search)
        .bind(&state)
        .bind(&media)
        .bind(&provider)
        .fetch_one(&app.db)
        .await?;
    let items: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT {FILE_FIELDS}{FILE_WHERE} ORDER BY {order} LIMIT $6 OFFSET $5"
    ))
    .bind(search)
    .bind(state)
    .bind(media)
    .bind(provider)
    .bind(offset)
    .bind(page_size)
    .fetch_all(&app.db)
    .await?;
    let providers: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(p) FROM (SELECT 'local'::text AS id,'本地存储'::text AS name UNION ALL SELECT id::text,name FROM storage_providers) p ORDER BY (p.id<>'local'),p.name,p.id",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(
        json!({"items":items,"total":total,"providers":providers}),
    ))
}

#[derive(Deserialize)]
struct FileDetailQuery {
    reference_page: Option<i64>,
    reference_page_size: Option<i64>,
}

async fn file_detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<FileDetailQuery>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    // This query combines indexed references and set-returning JSON/text functions.
    sqlx::query("SET LOCAL jit = off").execute(&mut *tx).await?;
    let file: Value = sqlx::query_scalar(&format!(
        "SELECT {FILE_FIELDS} FROM assets a JOIN users u ON u.id=a.owner_id WHERE a.id=$1"
    ))
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let page = query.reference_page.unwrap_or(1).clamp(1, 100000);
    let page_size = query.reference_page_size.unwrap_or(20).clamp(1, 100);
    let references: Value = sqlx::query_scalar(include_str!("admin_file_references.sql"))
        .bind(id)
        .bind((page - 1) * page_size)
        .bind(page_size)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "file":file,
        "references":references["items"],
        "reference_total":references["total"],
        "reference_page":page,
        "reference_page_size":page_size
    })))
}

#[derive(Deserialize)]
struct FileRename {
    name: String,
    expected_name: String,
}

async fn rename_file(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<FileRename>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let name = body.name.trim();
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.len() > 255
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err(bad("文件名无效"));
    }
    let mut tx = app.db.begin().await?;
    let changed =
        sqlx::query("UPDATE assets SET name=$2 WHERE id=$1 AND name=$3 AND recycle_at IS NULL")
            .bind(id)
            .bind(name)
            .bind(&body.expected_name)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    if changed == 0 {
        return Err(bad("文件已变更、已进入回收站或不存在，请刷新"));
    }
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_file_renamed',$3)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(json!({"asset_id":id,"previous_name":body.expected_name,"name":name}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
