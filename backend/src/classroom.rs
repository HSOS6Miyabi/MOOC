use crate::{
    App, auth,
    domain::{Result, bad, forbidden, required},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{id}/settings", patch(update))
        .route("/classes/{id}/members", get(members).post(set_member))
        .route("/classes/{id}/invites", get(invites).post(create_invite))
        .route("/classes/{id}/invites/{token}", patch(update_invite))
        .route("/join/{token}", post(join))
        .route("/admin/users", get(users).post(update_role))
}

fn optional_field<T: DeserializeOwned>(body: &Value, key: &str) -> Result<Option<T>> {
    if !body.is_object() {
        return Err(bad("请求参数必须为 JSON 对象"));
    }
    match body.get(key) {
        None => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|_| bad(&format!("{key} 参数格式无效"))),
    }
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let name = required(&body, "name")?;
    if name.chars().count() > 200 {
        return Err(bad("名称过长"));
    }
    let description = optional_field::<String>(&body, "description")?;
    let archived = optional_field::<bool>(&body, "archived")?;
    let attachment_limit = body
        .get("attachment_max_mib")
        .map(crate::security::attachment_limit)
        .transpose()?;
    let mut tx = app.db.begin().await?;
    let before: Value =
        sqlx::query_scalar("SELECT to_jsonb(classes) FROM classes WHERE id=$1 FOR UPDATE")
            .bind(class)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(crate::domain::missing)?;
    let value:Value=sqlx::query_scalar("UPDATE classes SET name=$2,description=COALESCE($3,description),archived=COALESCE($4,archived),attachment_max_mib=CASE WHEN $5 THEN $6 ELSE attachment_max_mib END WHERE id=$1 AND deleted_at IS NULL RETURNING to_jsonb(classes)")
      .bind(class).bind(name).bind(description).bind(archived).bind(attachment_limit.is_some()).bind(attachment_limit.flatten().map(|n| n as i32)).fetch_optional(&mut *tx).await?.ok_or(crate::domain::missing())?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'class_settings_updated',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).bind(json!({"before":before,"after":value})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(value))
}

async fn members(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,'role',m.role,'status',m.status) FROM members m JOIN users u ON u.id=m.user_id WHERE class_id=$1 ORDER BY u.username")
      .bind(class).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn set_member(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let username = required(&body, "username")?;
    let target: Option<Uuid> = sqlx::query_scalar("SELECT id FROM users WHERE username=$1")
        .bind(username)
        .fetch_optional(&app.db)
        .await?;
    let target = target.ok_or(bad("账号尚未登录系统"))?;
    let role = optional_field::<String>(&body, "role")?.unwrap_or_else(|| "student".into());
    let status = optional_field::<String>(&body, "status")?.unwrap_or_else(|| "active".into());
    let role = role.as_str();
    let status = status.as_str();
    if !["teacher", "student"].contains(&role)
        || !["active", "pending", "removed"].contains(&status)
    {
        return Err(bad("成员角色或状态无效"));
    }
    if !crate::rbac::legacy_manager(&app, user.id, class).await? {
        sqlx::query_scalar::<_, Value>(
            "SELECT management_command_scoped($1,'members_bulk',$2,$3,true)",
        )
        .bind(user.id)
        .bind(class)
        .bind(json!({"rows":[{"username":username,"role":role,"status":status}]}))
        .fetch_one(&app.db)
        .await?;
        return Ok(Json(json!({"id":target,"role":role,"status":status})));
    }
    let mut tx = app.db.begin().await?;
    let owner: Uuid = sqlx::query_scalar(
        "SELECT owner_id FROM classes WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(forbidden)?;
    let manager: bool = sqlx::query_scalar("SELECT authorization_legacy_manager($1,$2)")
        .bind(user.id)
        .bind(class)
        .fetch_one(&mut *tx)
        .await?;
    if !manager {
        return Err(forbidden());
    }
    let (target_role, target_enabled): (String, bool) = sqlx::query_as(
        "SELECT platform_role,enabled FROM users WHERE id=$1 AND username=$2 FOR NO KEY UPDATE",
    )
    .bind(target)
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| bad("账号尚未登录系统"))?;
    if (role == "teacher" && !matches!(target_role.as_str(), "teacher" | "admin"))
        || (status == "active" && !target_enabled)
    {
        return Err(bad("成员角色或状态无效"));
    }
    if target == owner && (role != "teacher" || status != "active") {
        return Err(bad("不能移除或降级教学班所有者"));
    }
    sqlx::query("INSERT INTO members(class_id,user_id,role,status) VALUES($1,$2,$3,$4) ON CONFLICT(class_id,user_id) DO UPDATE SET role=$3,status=$4")
      .bind(class).bind(target).bind(role).bind(status).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":target,"role":role,"status":status})))
}

async fn invites(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(i) FROM invites i WHERE class_id=$1 ORDER BY expires_at DESC NULLS FIRST",
    )
    .bind(class)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":rows})))
}

async fn create_invite(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let expiry =
        optional_field::<Option<chrono::DateTime<chrono::Utc>>>(&body, "expires_at")?.flatten();
    let max = optional_field::<Option<i32>>(&body, "max_uses")?.flatten();
    let approval = optional_field::<bool>(&body, "approval")?.unwrap_or(false);
    if max.is_some_and(|v| v <= 0) {
        return Err(bad("人数上限无效"));
    }
    let token = Uuid::new_v4().simple().to_string();
    sqlx::query(
        "INSERT INTO invites(token,class_id,expires_at,max_uses,approval) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(&token)
    .bind(class)
    .bind(expiry)
    .bind(max)
    .bind(approval)
    .execute(&app.db)
    .await?;
    Ok(Json(
        json!({"token":token,"url":format!("{}/join/{}",app.public_url.trim_end_matches('/'),token)}),
    ))
}

async fn update_invite(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, token)): Path<(Uuid, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let enabled = body["enabled"]
        .as_bool()
        .ok_or_else(|| bad("请指定有效的邀请启用状态"))?;
    let updated = sqlx::query("UPDATE invites SET enabled=$3 WHERE class_id=$1 AND token=$2")
        .bind(class)
        .bind(token)
        .bind(enabled)
        .execute(&app.db)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(crate::domain::missing());
    }
    Ok(Json(json!({"ok":true})))
}

async fn join(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    use sqlx::Row;
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间不可加入教学班".into(),
        ));
    }
    let mut tx = app.db.begin().await?;
    let invite=sqlx::query("SELECT i.class_id,i.approval,c.archived,(i.max_uses IS NULL OR i.uses<i.max_uses) AS has_capacity FROM invites i JOIN classes c ON c.id=i.class_id WHERE i.token=$1 AND c.deleted_at IS NULL AND i.enabled AND (i.expires_at IS NULL OR i.expires_at>now()) FOR UPDATE OF i FOR SHARE OF c")
      .bind(&token).fetch_optional(&mut *tx).await?.ok_or(bad("入班链接已失效或人数已满"))?;
    if invite.get::<bool, _>("archived") {
        return Err(bad("教学班已归档"));
    }
    let class: Uuid = invite.get("class_id");
    let status = if invite.get::<bool, _>("approval") {
        "pending"
    } else {
        "active"
    };
    let existing: Option<String> =
        sqlx::query_scalar("SELECT status FROM members WHERE class_id=$1 AND user_id=$2")
            .bind(class)
            .bind(user.id)
            .fetch_optional(&mut *tx)
            .await?;
    if existing.as_deref() == Some("active") || existing.as_deref() == Some("pending") {
        return Ok(Json(json!({"class_id":class,"status":existing})));
    }
    if !invite.get::<bool, _>("has_capacity") {
        return Err(bad("入班链接已失效或人数已满"));
    }
    let joined: Option<String> = sqlx::query_scalar(
        "INSERT INTO members(class_id,user_id,role,status) VALUES($1,$2,'student',$3)
         ON CONFLICT(class_id,user_id) DO UPDATE SET role='student',status=EXCLUDED.status
         WHERE members.status='removed' RETURNING status",
    )
    .bind(class)
    .bind(user.id)
    .bind(status)
    .fetch_optional(&mut *tx)
    .await?;
    let actual_status = if let Some(joined) = joined {
        sqlx::query("UPDATE invites SET uses=uses+1 WHERE token=$1")
            .bind(token)
            .execute(&mut *tx)
            .await?;
        joined
    } else {
        sqlx::query_scalar("SELECT status FROM members WHERE class_id=$1 AND user_id=$2")
            .bind(class)
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?
    };
    tx.commit().await?;
    Ok(Json(json!({"class_id":class,"status":actual_status})))
}

async fn users(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<crate::domain::DirectoryQuery>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    let (limit, offset) = crate::domain::directory_page(query.page_size, query.offset)?;
    let rows:Vec<auth::User>=sqlx::query_as("SELECT id,username,display_name,email,student_no,department,platform_role,avatar_asset_id FROM users ORDER BY username,id LIMIT $1 OFFSET $2").bind(limit).bind(offset).fetch_all(&app.db).await?;
    Ok(Json(crate::domain::directory_result(rows, limit, offset)))
}

async fn update_role(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    let target = crate::domain::id(&body, "user_id")?;
    let role = required(&body, "role")?;
    if !["teacher", "student", "admin"].contains(&role) {
        return Err(bad("角色无效"));
    }
    if target == user.id {
        return Err(bad("不能修改自身管理员权限"));
    }
    let policy = crate::security::load(&app).await?;
    let mut tx = app.db.begin().await?;
    let old: Option<(String, String)> =
        sqlx::query_as("SELECT username,platform_role FROM users WHERE id=$1 FOR UPDATE")
            .bind(target)
            .fetch_optional(&mut *tx)
            .await?;
    let (username, old_role) = old.ok_or(crate::domain::missing())?;
    if username == "admin" {
        return Err(bad("不能修改系统初始管理员权限"));
    }
    if let Some(expected) = body["expected_role"].as_str() {
        if expected != old_role {
            return Err(crate::domain::Error(
                axum::http::StatusCode::CONFLICT,
                "目标账号的角色已变更，请刷新后重试".into(),
            ));
        }
    }
    if old_role != role
        && (role == "admin" || policy.confirm_all_roles)
        && body["confirm_username"].as_str() != Some(username.as_str())
    {
        return Err(bad("请确认目标账号及新的系统角色"));
    }
    let result = sqlx::query("UPDATE users SET platform_role=$2 WHERE id=$1")
        .bind(target)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    if result.rows_affected() == 0 {
        return Err(crate::domain::missing());
    }
    if old_role != role && (old_role == "admin" || role == "admin") {
        crate::local_accounts::revoke_access(&mut tx, target).await?;
    } else if old_role != role {
        sqlx::query("UPDATE integration_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL")
            .bind(target)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_role_updated',$3)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(json!({"user_id":target,"username":username,"from":old_role,"to":role,"before":{"platform_role":old_role},"after":{"platform_role":role}}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_fields_distinguish_omission_from_invalid_types() {
        assert_eq!(
            optional_field::<bool>(&json!({}), "archived").unwrap(),
            None
        );
        assert_eq!(
            optional_field::<bool>(&json!({"archived":false}), "archived").unwrap(),
            Some(false)
        );
        assert!(optional_field::<bool>(&json!({"approval":"true"}), "approval").is_err());
        assert!(optional_field::<i32>(&json!({"max_uses":1.5}), "max_uses").is_err());
        assert!(optional_field::<i32>(&json!({"max_uses":2147483648_i64}), "max_uses").is_err());
        assert_eq!(
            optional_field::<Option<i32>>(&json!({"max_uses":null}), "max_uses").unwrap(),
            Some(None)
        );
        assert!(
            optional_field::<chrono::DateTime<chrono::Utc>>(
                &json!({"expires_at":123}),
                "expires_at"
            )
            .is_err()
        );
        assert!(optional_field::<bool>(&json!({"approval":null}), "approval").is_err());
        assert!(optional_field::<String>(&json!({"status":null}), "status").is_err());
        assert!(optional_field::<i32>(&json!([]), "max_uses").is_err());
        assert!(optional_field::<String>(&json!({"role":true}), "role").is_err());
    }
}
