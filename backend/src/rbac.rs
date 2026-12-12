use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, Method},
    routing::{delete, get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{future::Future, sync::Arc};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub struct Grant {
    actor: Uuid,
    code: &'static str,
    kind: &'static str,
}

tokio::task_local! {
    static REQUEST_GRANT: Option<Grant>;
    static BROWSER_REQUEST: bool;
}

fn route(method: &str, path: &str) -> Option<(&'static str, &'static str)> {
    let method = if method == "HEAD" { "GET" } else { method };
    include_str!("authorization_routes.tsv")
        .lines()
        .find_map(|line| {
            let mut fields = line.split('\t');
            let verb = fields.next()?;
            let pattern = fields.next()?;
            let code = fields.next()?;
            let kind = fields.next()?;
            let expected = pattern.split('/');
            let actual = path.split('/');
            (method == verb
                && expected.clone().count() == actual.clone().count()
                && expected.zip(actual).all(|(a, b)| {
                    a == b || (a.starts_with('{') && a.ends_with('}') && !b.is_empty())
                }))
            .then_some((code, kind))
        })
}

pub async fn request_grant(
    app: &App,
    user: &auth::User,
    method: &Method,
    path: &str,
    bearer: bool,
) -> Result<Option<Grant>> {
    if bearer || user.platform_role == "admin" {
        return Ok(None);
    }
    let Some((code, kind)) = route(method.as_str(), path) else {
        return Ok(None);
    };
    let allowed: bool = match kind {
        "global" => {
            sqlx::query_scalar("SELECT authorization_granted($1,$2,NULL,NULL)")
                .bind(user.id)
                .bind(code)
                .fetch_one(&app.db)
                .await?
        }
        _ if path.starts_with("/admin/") => {
            sqlx::query_scalar("SELECT $2=ANY(authorization_codes($1))")
                .bind(user.id)
                .bind(code)
                .fetch_one(&app.db)
                .await?
        }
        _ => true,
    };
    Ok(allowed.then_some(Grant {
        actor: user.id,
        code,
        kind,
    }))
}

pub async fn scoped<T>(
    grant: Option<Grant>,
    browser: bool,
    operation: impl Future<Output = T>,
) -> T {
    BROWSER_REQUEST
        .scope(browser, REQUEST_GRANT.scope(grant, operation))
        .await
}

pub fn browser() -> bool {
    BROWSER_REQUEST.try_with(|value| *value).unwrap_or(false)
}

pub fn request_admin(user: Uuid) -> bool {
    REQUEST_GRANT
        .try_with(|grant| {
            grant.is_some_and(|g| {
                g.actor == user
                    && (g.kind == "global"
                        || g.code == "directory.read"
                        || g.code == "class.directory")
            })
        })
        .unwrap_or(false)
}

pub async fn request_class(app: &App, user: Uuid, class: Uuid, manage: bool) -> Result<bool> {
    let grant = REQUEST_GRANT.try_with(|g| *g).ok().flatten();
    let Some(grant) = grant.filter(|g| g.actor == user && g.kind == "class") else {
        return Ok(false);
    };
    if grant.code == "class.detail" {
        return Ok(!manage
            && sqlx::query_scalar::<_, bool>(
                "SELECT cardinality(authorization_class_codes($1,$2))>0",
            )
            .bind(user)
            .bind(class)
            .fetch_one(&app.db)
            .await?);
    }
    Ok(sqlx::query_scalar("SELECT authorization_class($1,$2,$3)")
        .bind(user)
        .bind(grant.code)
        .bind(class)
        .fetch_one(&app.db)
        .await?)
}

pub async fn legacy_manager(app: &App, user: Uuid, class: Uuid) -> Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT authorization_legacy_manager($1,$2)")
            .bind(user)
            .bind(class)
            .fetch_one(&app.db)
            .await?,
    )
}

pub async fn codes(app: &App, user: Uuid) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT authorization_codes($1)")
        .bind(user)
        .fetch_one(&app.db)
        .await?)
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/roles", get(list).post(save_role))
        .route("/admin/roles/{id}", delete(remove_role))
        .route("/admin/role-assignments", post(assign))
        .route("/admin/role-assignments/{id}", delete(revoke))
        .route("/classes/{class}/proctoring", get(proctoring))
        .route(
            "/classes/{class}/staff-roles",
            get(class_staff).post(assign_class_staff),
        )
        .route(
            "/classes/{class}/staff-roles/{assignment}",
            delete(revoke_class_staff),
        )
}

async fn root(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" || headers.contains_key("authorization") {
        return Err(forbidden());
    }
    Ok(user)
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    root(&app, &headers).await?;
    let data: Value = sqlx::query_scalar("SELECT jsonb_build_object('permissions',(SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.scope_kind,p.code),'[]') FROM authorization_permissions p),'roles',(SELECT COALESCE(jsonb_agg(to_jsonb(r)||jsonb_build_object('permissions',ARRAY(SELECT permission_code FROM authorization_role_permissions WHERE role_id=r.id ORDER BY permission_code)) ORDER BY r.name),'[]') FROM authorization_roles r),'assignments',(SELECT COALESCE(jsonb_agg(to_jsonb(a)||jsonb_build_object('username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'role_name',r.name,'scope_name',COALESCE(o.name,c.name,'全校')) ORDER BY u.username,r.name),'[]') FROM authorization_assignments a JOIN users u ON u.id=a.user_id JOIN authorization_roles r ON r.id=a.role_id LEFT JOIN organization_units o ON o.id=a.organization_id LEFT JOIN classes c ON c.id=a.class_id))")
        .fetch_one(&app.db).await?;
    Ok(Json(data))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RoleInput {
    id: Option<Uuid>,
    name: String,
    #[serde(default)]
    description: String,
    permissions: Vec<String>,
}

async fn audit(
    tx: &mut sqlx::PgConnection,
    actor: Uuid,
    action: &str,
    details: Value,
) -> Result<()> {
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(actor)
        .bind(action)
        .bind(details)
        .execute(tx)
        .await?;
    Ok(())
}

async fn save_role(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<RoleInput>,
) -> Result<Json<Value>> {
    let user = root(&app, &headers).await?;
    let name = body.name.trim();
    let mut permissions = body.permissions;
    permissions.sort();
    permissions.dedup();
    if name.is_empty()
        || name.chars().count() > 100
        || body.description.chars().count() > 1000
        || permissions.is_empty()
        || permissions.len() > 200
    {
        return Err(bad("角色名称、描述或权限无效"));
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("LOCK TABLE authorization_roles IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let valid: i64 =
        sqlx::query_scalar("SELECT count(*) FROM authorization_permissions WHERE code=ANY($1)")
            .bind(&permissions)
            .fetch_one(&mut *tx)
            .await?;
    if valid != permissions.len() as i64 {
        return Err(bad("包含未知权限"));
    }
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM authorization_roles WHERE name=$1 AND id IS DISTINCT FROM $2)",
    )
    .bind(name)
    .bind(body.id)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate {
        return Err(bad("角色名称已存在"));
    }
    let id = body.id.unwrap_or_else(Uuid::new_v4);
    if body.id.is_some() {
        let changed =
            sqlx::query("UPDATE authorization_roles SET name=$2,description=$3 WHERE id=$1")
                .bind(id)
                .bind(name)
                .bind(&body.description)
                .execute(&mut *tx)
                .await?;
        if changed.rows_affected() == 0 {
            return Err(missing());
        }
    } else {
        sqlx::query("INSERT INTO authorization_roles(id,name,description) VALUES($1,$2,$3)")
            .bind(id)
            .bind(name)
            .bind(&body.description)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM authorization_role_permissions WHERE role_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO authorization_role_permissions(role_id,permission_code) SELECT $1,unnest($2::text[])")
        .bind(id).bind(&permissions).execute(&mut *tx).await?;
    audit(
        &mut tx,
        user.id,
        "authorization_role_saved",
        json!({"role_id":id,"name":name,"permissions":permissions}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn remove_role(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = root(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    if sqlx::query("DELETE FROM authorization_roles WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 0
    {
        return Err(missing());
    }
    audit(
        &mut tx,
        user.id,
        "authorization_role_deleted",
        json!({"role_id":id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignmentInput {
    username: String,
    role_id: Uuid,
    scope_kind: String,
    organization_id: Option<Uuid>,
    class_id: Option<Uuid>,
}

async fn assign(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<AssignmentInput>,
) -> Result<Json<Value>> {
    let user = root(&app, &headers).await?;
    let valid = matches!(
        (
            body.scope_kind.as_str(),
            body.organization_id,
            body.class_id
        ),
        ("global", None, None) | ("organization", Some(_), None) | ("class", None, Some(_))
    );
    if !valid {
        return Err(bad("授权范围无效"));
    }
    let mut tx = app.db.begin().await?;
    let target: Uuid = sqlx::query_scalar(
        "SELECT id FROM users WHERE username=$1 AND enabled AND platform_role<>'admin' FOR UPDATE",
    )
    .bind(body.username.trim())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(bad("请选择有效的非系统管理员账号"))?;
    let valid: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM authorization_roles WHERE id=$1) AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM organization_units WHERE id=$2)) AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM classes WHERE id=$3 AND deleted_at IS NULL))")
        .bind(body.role_id).bind(body.organization_id).bind(body.class_id).fetch_one(&mut *tx).await?;
    if !valid {
        return Err(bad("角色或授权对象不存在"));
    }
    let effective: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM authorization_role_permissions WHERE role_id=$1 AND authorization_scope_accepts($2,permission_code))")
        .bind(body.role_id).bind(&body.scope_kind).fetch_one(&mut *tx).await?;
    if !effective {
        return Err(bad("该角色在所选范围内没有可用权限"));
    }
    let id: Uuid = sqlx::query_scalar("INSERT INTO authorization_assignments(user_id,role_id,scope_kind,organization_id,class_id,created_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id")
        .bind(target).bind(body.role_id).bind(&body.scope_kind).bind(body.organization_id).bind(body.class_id).bind(user.id)
        .fetch_optional(&mut *tx).await?.ok_or(bad("该角色及范围已授权"))?;
    audit(
        &mut tx,
        user.id,
        "authorization_assignment_created",
        json!({"id":id,"user_id":target,"role_id":body.role_id,"scope_kind":body.scope_kind,"organization_id":body.organization_id,"class_id":body.class_id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn revoke(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = root(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let details: Value = sqlx::query_scalar(
        "DELETE FROM authorization_assignments a WHERE id=$1 RETURNING to_jsonb(a)",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    audit(
        &mut tx,
        user.id,
        "authorization_assignment_revoked",
        details,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn class_staff_actor(app: &App, headers: &HeaderMap, class: Uuid) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    auth::class_access(app, &user, class, true).await?;
    if !legacy_manager(app, user.id, class).await? {
        return Err(forbidden());
    }
    Ok(user)
}

async fn class_staff(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    class_staff_actor(&app, &headers, class).await?;
    let data: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'roles',(SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',r.class_staff_kind,'name',r.name) ORDER BY r.class_staff_kind),'[]')
                FROM authorization_roles r WHERE r.class_staff_kind IS NOT NULL),
            'items',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'kind',r.class_staff_kind,'role_name',r.name,
                'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'enabled',u.enabled)
                ORDER BY r.class_staff_kind,u.display_name,u.username),'[]')
                FROM authorization_assignments a JOIN authorization_roles r ON r.id=a.role_id
                JOIN users u ON u.id=a.user_id
                WHERE a.scope_kind='class' AND a.class_id=$1 AND r.class_staff_kind IS NOT NULL))",
    )
    .bind(class)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(data))
}

async fn lock_class_staff(tx: &mut sqlx::PgConnection, actor: Uuid, class: Uuid) -> Result<()> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM classes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(forbidden)?;
    let allowed: bool = sqlx::query_scalar("SELECT authorization_legacy_manager($1,$2)")
        .bind(actor)
        .bind(class)
        .fetch_one(&mut *tx)
        .await?;
    if !allowed {
        return Err(forbidden());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClassStaffInput {
    username: String,
    kind: String,
}

async fn assign_class_staff(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<ClassStaffInput>,
) -> Result<Json<Value>> {
    let user = class_staff_actor(&app, &headers, class).await?;
    if !matches!(body.kind.as_str(), "assistant" | "representative") {
        return Err(bad("教学辅助角色无效"));
    }
    let mut tx = app.db.begin().await?;
    lock_class_staff(&mut tx, user.id, class).await?;
    let role: Uuid = sqlx::query_scalar(
        "SELECT id FROM authorization_roles WHERE class_staff_kind=$1 FOR SHARE",
    )
    .bind(&body.kind)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(bad("该教学辅助角色尚未配置"))?;
    let effective: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM authorization_role_permissions WHERE role_id=$1 AND authorization_scope_accepts('class',permission_code))",
    )
    .bind(role)
    .fetch_one(&mut *tx)
    .await?;
    if !effective {
        return Err(bad("该角色没有教学班权限"));
    }
    let target: Uuid = sqlx::query_scalar(
        "SELECT id FROM users WHERE username=$1 AND enabled AND platform_role<>'admin' FOR NO KEY UPDATE",
    )
    .bind(body.username.trim())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(bad("请选择有效的非系统管理员账号"))?;
    if body.kind == "representative" {
        let member: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM members WHERE class_id=$1 AND user_id=$2 AND role='student' AND status='active')",
        )
        .bind(class)
        .bind(target)
        .fetch_one(&mut *tx)
        .await?;
        if !member {
            return Err(bad("课代表须为本教学班已加入的学生"));
        }
    }
    let restricted: bool = sqlx::query_scalar("SELECT active_restricted_exam($1) IS NOT NULL")
        .bind(target)
        .fetch_one(&mut *tx)
        .await?;
    if restricted {
        return Err(bad("不能为正在参加安全考试的账号分配教学辅助角色"));
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO authorization_assignments(user_id,role_id,scope_kind,class_id,created_by)
         VALUES($1,$2,'class',$3,$4) ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(target)
    .bind(role)
    .bind(class)
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(bad("该账号已获得此教学班角色"))?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'authorization_assignment_created',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class)
        .bind(json!({"id":id,"user_id":target,"role_id":role,"scope_kind":"class","class_id":class,"kind":body.kind}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn revoke_class_staff(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, assignment)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = class_staff_actor(&app, &headers, class).await?;
    let mut tx = app.db.begin().await?;
    lock_class_staff(&mut tx, user.id, class).await?;
    let details: Value = sqlx::query_scalar(
        "DELETE FROM authorization_assignments a USING authorization_roles r
         WHERE a.id=$1 AND a.class_id=$2 AND a.scope_kind='class'
           AND a.role_id=r.id AND r.class_staff_kind IS NOT NULL
         RETURNING to_jsonb(a)",
    )
    .bind(assignment)
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'authorization_assignment_revoked',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).bind(details)
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct ProctorFilter {
    search: Option<String>,
    status: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn proctoring(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(filter): Query<ProctorFilter>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let search = filter.search.unwrap_or_default();
    let status = filter.status.unwrap_or_default();
    if !["", "working", "submitted", "graded"].contains(&status.as_str())
        || search.chars().count() > 250
    {
        return Err(bad("监考筛选条件无效"));
    }
    let page = filter.page.unwrap_or(1).clamp(1, 100000);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 100);
    let rows: Vec<Value> = sqlx::query_scalar("WITH matched AS (SELECT t.id,t.assessment_id,t.status,t.started_at,t.deadline,t.submitted_at,a.title,u.username,u.display_name,u.student_no,u.avatar_asset_id FROM attempts t JOIN assessments a ON a.id=t.assessment_id JOIN users u ON u.id=t.user_id WHERE a.class_id=$1 AND a.mode='exam' AND NOT a.deleted AND ($2='' OR t.status=$2) AND strpos(lower(concat_ws(' ',a.title,u.username,u.display_name,u.student_no)),lower($3))>0) SELECT jsonb_build_object('id',t.id,'assessment_id',t.assessment_id,'title',t.title,'username',t.username,'display_name',t.display_name,'avatar_asset_id',t.avatar_asset_id,'student_no',t.student_no,'status',t.status,'started_at',t.started_at,'deadline',t.deadline,'submitted_at',t.submitted_at,'event_count',(SELECT count(*) FROM exam_events e WHERE e.attempt_id=t.id),'last_event',(SELECT e.kind FROM exam_events e WHERE e.attempt_id=t.id ORDER BY e.created_at DESC,e.id DESC LIMIT 1)) FROM matched t ORDER BY (t.status='working') DESC,t.started_at DESC,t.id LIMIT $4 OFFSET $5")
        .bind(class).bind(&status).bind(&search).bind(page_size+1).bind((page-1)*page_size).fetch_all(&app.db).await?;
    Ok(Json(
        json!({"items":rows.iter().take(page_size as usize).collect::<Vec<_>>(),"has_more":rows.len()>page_size as usize}),
    ))
}

#[cfg(test)]
mod tests {
    use super::route;

    #[test]
    fn permissions_distinguish_read_write_and_student_operations() {
        assert_eq!(
            route("GET", "/classes/a/members"),
            Some(("class.members.read", "class"))
        );
        assert_eq!(
            route("POST", "/classes/a/members"),
            Some(("class.members.write", "class"))
        );
        assert_eq!(
            route("POST", "/assessments/a/evaluation/reviews"),
            Some(("class.evaluation.write", "class"))
        );
        assert_eq!(route("POST", "/attempts/a/submit"), None);
        assert_eq!(route("PATCH", "/attempts/a/answers"), None);
        assert_eq!(route("POST", "/admin/roles"), None);
        assert_eq!(route("POST", "/admin/users"), None);
        assert_eq!(
            route("GET", "/classes/a/proctoring"),
            Some(("class.exam.monitor", "class"))
        );
        assert_eq!(route("GET", "/classes/a/members/extra"), None);
    }
}
