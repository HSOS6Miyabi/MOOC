use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/me/profile", get(get_own).patch(update_own))
        .route(
            "/admin/users/{user}/profile",
            get(get_admin).patch(update_admin),
        )
}

const SELECT_PROFILE: &str = "SELECT jsonb_build_object('id',id,'username',username,'display_name',display_name,'email',email,'student_no',student_no,'department',department,'phone',phone,'bio',bio,'platform_role',platform_role,'identity_source',identity_source) FROM users WHERE id=$1";

async fn profile(app: &App, user: Uuid) -> Result<Json<Value>> {
    let value = sqlx::query_scalar(SELECT_PROFILE)
        .bind(user)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)?;
    Ok(Json(value))
}

async fn get_own(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    profile(&app, user.id).await
}

async fn administrator(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    Ok(user)
}

async fn get_admin(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    profile(&app, target).await
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProfileUpdate {
    display_name: Option<String>,
    email: Option<String>,
    student_no: Option<String>,
    department: Option<String>,
    phone: Option<String>,
    bio: Option<String>,
}

fn checked(
    value: Option<String>,
    limit: usize,
    label: &str,
    required: bool,
) -> Result<Option<String>> {
    value
        .map(|value| {
            let value = value.trim().to_string();
            if value.chars().count() > limit
                || (required && value.is_empty())
                || value
                    .chars()
                    .any(|c| c.is_control() && c != '\n' && c != '\t')
            {
                return Err(bad(&format!("{label} 无效或过长")));
            }
            if label != "个人简介" && value.chars().any(char::is_control) {
                return Err(bad(&format!("{label} 不得包含控制字符")));
            }
            Ok(value)
        })
        .transpose()
}

async fn update(
    app: &App,
    actor: Uuid,
    target: Uuid,
    body: ProfileUpdate,
    admin: bool,
) -> Result<Json<Value>> {
    if !admin && (body.student_no.is_some() || body.department.is_some()) {
        return Err(forbidden());
    }
    let name = checked(body.display_name, 200, "姓名", true)?;
    let email = checked(body.email, 254, "电子邮箱", false)?;
    if let Some(value) = &email {
        if !value.is_empty()
            && (!value.split_once('@').is_some_and(|(local, domain)| {
                !local.is_empty() && !domain.is_empty() && !domain.contains('@')
            }) || value.chars().any(char::is_whitespace))
        {
            return Err(bad("电子邮箱格式无效"));
        }
    }
    let student_no = checked(body.student_no, 100, "学号或工号", false)?;
    let department = checked(body.department, 200, "院系或部门", false)?;
    let phone = checked(body.phone, 80, "联系电话", false)?;
    let bio = checked(body.bio, 2000, "个人简介", false)?;
    let fields: Vec<String> = [
        ("display_name", &name),
        ("email", &email),
        ("student_no", &student_no),
        ("department", &department),
        ("phone", &phone),
        ("bio", &bio),
    ]
    .into_iter()
    .filter_map(|(key, value)| value.as_ref().map(|_| key.to_string()))
    .collect();
    if fields.is_empty() {
        return profile(app, target).await;
    }
    let mut tx = app.db.begin().await?;
    let before: Value = sqlx::query_scalar(SELECT_PROFILE)
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    let updated = sqlx::query("UPDATE users SET display_name=COALESCE($2,display_name),email=COALESCE($3,email),student_no=COALESCE($4,student_no),department=COALESCE($5,department),phone=COALESCE($6,phone),bio=COALESCE($7,bio),profile_overrides=ARRAY(SELECT DISTINCT unnest(profile_overrides || $8::text[])) WHERE id=$1")
        .bind(target)
        .bind(name)
        .bind(email)
        .bind(student_no)
        .bind(department)
        .bind(phone)
        .bind(bio)
        .bind(&fields)
        .execute(&mut *tx)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(missing());
    }
    let after: Value = sqlx::query_scalar(SELECT_PROFILE)
        .bind(target)
        .fetch_one(&mut *tx)
        .await?;
    let action = if admin {
        "admin_profile_updated"
    } else {
        "profile_updated"
    };
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(actor)
        .bind(action)
        .bind(json!({"user_id":target,"fields":fields,"before":before,"after":after}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    profile(app, target).await
}

async fn update_own(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<ProfileUpdate>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    update(&app, user.id, user.id, body, false).await
}

async fn update_admin(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
    Json(body): Json<ProfileUpdate>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    update(&app, user.id, target, body, true).await
}
