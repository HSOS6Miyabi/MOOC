use crate::{App, auth, domain::{Result, bad, forbidden, required}};
use axum::{Router, Json, extract::{State, Path}, http::{HeaderMap, HeaderValue, StatusCode}, routing::{get, post}};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes(app: Arc<App>) -> Router {
    Router::new().route("/auth/admin",post(login)).route("/auth/logout",post(logout))
        .route("/me",get(me)).route("/classes",get(classes).post(create_class))
        .route("/classes/{id}",get(class_detail)).with_state(app)
}

async fn login(State(app): State<Arc<App>>, headers: HeaderMap, Json(body): Json<Value>) -> Result<(HeaderMap,Json<Value>)> {
    check_origin(&app,&headers)?;
    let expected = std::env::var("ADMIN_TOKEN").unwrap_or_default();
    if expected.len()<32 || body["token"].as_str()!=Some(expected.as_str()) { return Err(forbidden()); }
    let user: auth::User=sqlx::query_as("SELECT id,username,display_name,email,student_no,department,platform_role FROM users WHERE username='admin'").fetch_one(&app.db).await?;
    let token=format!("{}{}",Uuid::new_v4().simple(),Uuid::new_v4().simple());
    sqlx::query("INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')").bind(&token).bind(user.id).execute(&app.db).await?;
    let secure=if app.public_url.starts_with("https://") { "; Secure" } else { "" };
    let mut out=HeaderMap::new();
    out.insert("set-cookie",HeaderValue::from_str(&format!("smartcourse_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800{secure}")).map_err(|_|bad("会话创建失败"))?);
    out.insert("cache-control",HeaderValue::from_static("no-store"));
    Ok((out,Json(json!({"user":user}))))
}

fn check_origin(app: &App, headers: &HeaderMap) -> Result<()> {
    if let Some(origin)=headers.get("origin") { if origin.to_str().ok()!=Some(app.public_url.trim_end_matches('/')) { return Err(forbidden()); } }
    Ok(())
}

async fn logout(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<(HeaderMap,StatusCode)> {
    check_origin(&app,&headers)?;
    if let Some(token)=headers.get("cookie").and_then(|v|v.to_str().ok()).and_then(|v|v.split(';').find_map(|v|v.trim().strip_prefix("smartcourse_session="))) {
        sqlx::query("DELETE FROM sessions WHERE token=$1").bind(token).execute(&app.db).await?;
    }
    let mut out=HeaderMap::new(); out.insert("set-cookie",HeaderValue::from_static("smartcourse_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"));
    Ok((out,StatusCode::NO_CONTENT))
}

async fn me(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user=auth::current(&app,&headers).await?;
    let exam=auth::restricted_exam(&app,user.id).await?;
    Ok(Json(json!({"user":user,"access_mode":if exam.is_some(){"exam"}else{"normal"},"required_exam_id":exam})))
}

async fn classes(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user=auth::current(&app,&headers).await?;
    if auth::restricted_exam(&app,user.id).await?.is_some() { return Err(crate::domain::Error(StatusCode::LOCKED,"安全考试期间仅可访问指定考试".into())); }
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(c) FROM classes c WHERE $2 OR EXISTS(SELECT 1 FROM members m WHERE m.class_id=c.id AND m.user_id=$1 AND m.status='active') ORDER BY c.created_at DESC LIMIT 200")
        .bind(user.id).bind(user.platform_role=="admin").fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn create_class(State(app): State<Arc<App>>, headers: HeaderMap, Json(body): Json<Value>) -> Result<(StatusCode,Json<Value>)> {
    check_origin(&app,&headers)?;
    let user=auth::current(&app,&headers).await?;
    if auth::restricted_exam(&app,user.id).await?.is_some() { return Err(crate::domain::Error(StatusCode::LOCKED,"安全考试期间仅可访问指定考试".into())); }
    if !["teacher","admin"].contains(&user.platform_role.as_str()) { return Err(forbidden()); }
    let name=required(&body,"name")?; if name.chars().count()>200 { return Err(bad("教学班名称不能超过 200 个字符")); }
    let id=Uuid::new_v4(); let mut tx=app.db.begin().await?;
    sqlx::query("INSERT INTO classes(id,owner_id,name,description) VALUES($1,$2,$3,$4)").bind(id).bind(user.id).bind(name).bind(body["description"].as_str().unwrap_or("")).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO members(class_id,user_id,role) VALUES($1,$2,'teacher')").bind(id).bind(user.id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED,Json(json!({"id":id,"name":name}))))
}

async fn class_detail(State(app): State<Arc<App>>, headers: HeaderMap, Path(id): Path<Uuid>) -> Result<Json<Value>> {
    let user=auth::current(&app,&headers).await?; auth::class_access(&app,&user,id,false).await?;
    let data:Option<Value>=sqlx::query_scalar("SELECT to_jsonb(c) FROM classes c WHERE id=$1").bind(id).fetch_optional(&app.db).await?;
    Ok(Json(data.ok_or(crate::domain::missing())?))
}
