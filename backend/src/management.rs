use crate::{App, auth, domain::Result};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde_json::Value;
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/users/import", post(user_import))
        .route("/admin/users/bulk", post(user_bulk))
        .route("/academic-catalog", get(catalog_list))
        .route("/admin/academic-catalog", post(catalog))
        .route("/classes/bulk", post(classes_bulk))
        .route("/classes/{id}/members/bulk", post(members_bulk))
        .route("/classes/{id}/transfer", post(class_transfer))
        .route("/classes/{id}/academic", post(class_metadata))
        .route("/classes/{id}/copy", post(class_copy))
        .route("/classes/{id}/delete", post(class_delete))
        .route("/collections/{id}/transfer", post(collection_transfer))
        .route("/classes/{id}/gradebook", get(gradebook))
}

async fn command(
    app: &App,
    headers: &HeaderMap,
    operation: &str,
    scope: Option<Uuid>,
    body: Value,
) -> Result<Json<Value>> {
    let user = auth::current(app, headers).await?;
    if auth::restricted_exam(app, user.id).await?.is_some() {
        return Err(crate::domain::forbidden());
    }
    if operation == "user_import" {
        if user.platform_role != "admin"
            && (headers.contains_key("authorization")
                || !crate::rbac::codes(app, user.id)
                    .await?
                    .iter()
                    .any(|code| code == "directory.import"))
        {
            return Err(crate::domain::forbidden());
        }
        validate_import(&body)?;
    }
    let result = sqlx::query_scalar("SELECT management_command_scoped($1,$2,$3,$4,$5)")
        .bind(user.id)
        .bind(operation)
        .bind(scope)
        .bind(body)
        .bind(!headers.contains_key("authorization"))
        .fetch_one(&app.db)
        .await?;
    Ok(Json(result))
}

async fn catalog_list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if user.platform_role == "admin" || user.platform_role == "teacher" {
        let result = sqlx::query_scalar("SELECT management_catalog()")
            .fetch_one(&app.db)
            .await?;
        return Ok(Json(result));
    }
    if headers.contains_key("authorization") || crate::rbac::codes(&app, user.id).await?.is_empty()
    {
        return Err(crate::domain::forbidden());
    }
    let result = sqlx::query_scalar("SELECT jsonb_set(management_catalog(),'{organizations}',COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.name) FROM organization_units o WHERE EXISTS(SELECT 1 FROM authorization_assignments a WHERE a.user_id=$1 AND (a.scope_kind='global' OR (a.scope_kind='organization' AND authorization_org_contains(a.organization_id,o.id))))),'[]'::jsonb))")
        .bind(user.id)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(result))
}

async fn gradebook(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(query): Query<crate::grade_calculation::GradeQuery>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let (search, offset, limit) = query.parameters()?;
    let result = sqlx::query_scalar(include_str!("attendance_gradebook.sql"))
        .bind(class)
        .bind(search)
        .bind(offset)
        .bind(limit)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(result))
}

fn validate_import(body: &Value) -> Result<()> {
    let rows = body["rows"]
        .as_array()
        .filter(|rows| (1..=1000).contains(&rows.len()))
        .ok_or_else(|| crate::domain::bad("每次导入 1 至 1000 个账号"))?;
    for (index, row) in rows.iter().enumerate() {
        let account = row["username"].as_str().unwrap_or("").trim();
        let name = row["display_name"].as_str().unwrap_or("").trim();
        if account.is_empty()
            || account.len() > 200
            || account.chars().any(char::is_control)
            || name.is_empty()
            || name.chars().count() > 200
            || (!row["organization_id"].is_null()
                && !row["organization_id"]
                    .as_str()
                    .is_some_and(|value| value.is_empty() || Uuid::parse_str(value).is_ok()))
        {
            return Err(crate::domain::bad(&format!(
                "第 {} 条账号记录无效",
                index + 1
            )));
        }
    }
    Ok(())
}

async fn user_import(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "user_import", None, body).await
}

async fn user_bulk(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "user_bulk", None, body).await
}

async fn catalog(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "catalog", None, body).await
}

async fn classes_bulk(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "classes_bulk", None, body).await
}

async fn members_bulk(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "members_bulk", Some(scope), body).await
}

async fn class_transfer(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "class_transfer", Some(scope), body).await
}

async fn class_metadata(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "class_metadata", Some(scope), body).await
}

async fn class_copy(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "class_copy", Some(scope), body).await
}

async fn collection_transfer(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    command(&app, &headers, "collection_transfer", Some(scope), body).await
}

async fn class_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(scope): Path<Uuid>,
) -> Result<Json<Value>> {
    command(&app, &headers, "class_delete", Some(scope), Value::Null).await
}
