use crate::{
    App, auth,
    domain::{Result, bad, forbidden, required},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
};
use futures_util::{Stream, stream};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{convert::Infallible, sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes(app: Arc<App>) -> Router {
    Router::new()
        .route("/auth/admin", post(login))
        .route("/auth/logout", post(logout))
        .route("/me", get(me))
        .route("/access-events", get(access_events))
        .route("/openapi.json", get(crate::openapi::document))
        .route(
            "/mcp",
            post(crate::mcp::handle).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .merge(crate::integration::routes())
        .route("/classes", get(classes).post(create_class))
        .route("/workspace/tasks", get(workspace_tasks))
        .route(
            "/workspace/tasks/events",
            get(crate::workspace_events::workspace_tasks_events),
        )
        .route("/classes/{id}", get(class_detail))
        .merge(crate::classroom::routes())
        .merge(crate::attendance::routes())
        .merge(crate::identity::routes())
        .merge(crate::teaching_reports::routes())
        .merge(crate::course_templates::routes())
        .merge(crate::local_accounts::routes())
        .merge(crate::federation::routes())
        .merge(crate::mfa::routes())
        .merge(crate::passkey_login::routes())
        .merge(crate::branding::routes())
        .merge(crate::profile::routes())
        .merge(crate::profile_completion::routes())
        .merge(crate::content::routes())
        .merge(crate::assets::routes())
        .merge(crate::recycle::routes())
        .merge(crate::discussion::routes())
        .merge(crate::tasks::routes())
        .merge(crate::uploads::routes())
        .merge(crate::direct_uploads::routes())
        .merge(crate::learning::routes())
        .merge(crate::assessment::routes())
        .merge(crate::assistant::routes())
        .merge(crate::assistant_management::routes())
        .merge(crate::evaluation::routes())
        .merge(crate::dify::routes())
        .merge(crate::knowledge::routes())
        .merge(crate::knowledge_admin::routes())
        .merge(crate::insights::routes())
        .merge(crate::quality::routes())
        .merge(crate::statistics::routes())
        .merge(crate::similarity::routes())
        .merge(crate::settings::routes())
        .merge(crate::runtime_settings::routes())
        .merge(crate::storage_settings::routes())
        .merge(crate::teaching::routes())
        .merge(crate::administration::routes())
        .merge(crate::scheduler::routes())
        .merge(crate::grade_calculation::routes())
        .merge(crate::notifications::routes())
        .merge(crate::email_preferences::routes())
        .merge(crate::features::routes())
        .merge(crate::ai_calls::routes())
        .merge(crate::managed_templates::routes())
        .merge(crate::ai_management::routes())
        .merge(crate::security::routes())
        .merge(crate::management::routes())
        .merge(crate::rbac::routes())
        .fallback(|| async { (StatusCode::NOT_FOUND, Json(json!({"error":"接口不存在"}))) })
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            write_guard,
        ))
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            crate::security::observe,
        ))
        .with_state(app)
}

pub(crate) async fn session_policy(
    app: &App,
    identity: &auth::IdentityWithExam,
    path: &str,
    method: &axum::http::Method,
    bearer: bool,
) -> Result<()> {
    crate::mfa::guard(app, identity, path, method, bearer).await?;
    let security = crate::security::load(app).await?;
    if security.effective_maintenance(&identity.user.platform_role, identity.exam.is_some())
        != "off"
    {
        security.maintenance(&identity.user.platform_role, path, method)?;
    }
    crate::profile_completion::guard(app, identity, path, method, bearer).await?;
    Ok(())
}

pub(crate) async fn stream_identity(
    app: &App,
    headers: &HeaderMap,
    path: &str,
) -> Result<auth::IdentityWithExam> {
    let identity = auth::current_with_exam(app, headers).await?;
    let bearer = headers.contains_key("authorization");
    session_policy(app, &identity, path, &axum::http::Method::GET, bearer).await?;
    if bearer
        && (identity.exam.is_some()
            || !crate::integration::allowed_request(path, "GET", &identity.user.platform_role))
    {
        return Err(forbidden());
    }
    crate::features::guard(app, path, bearer, identity.exam).await?;
    Ok(identity)
}

async fn write_guard(
    State(app): State<Arc<App>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response> {
    if !matches!(
        *request.method(),
        axum::http::Method::GET | axum::http::Method::HEAD | axum::http::Method::OPTIONS
    ) {
        check_origin(&app, request.headers())?;
    }
    let path = request
        .uri()
        .path()
        .strip_prefix("/api/v1")
        .unwrap_or(request.uri().path());
    let public = path.starts_with("/auth/");
    let bearer = request.headers().contains_key("authorization");
    if public && bearer {
        return Err(forbidden());
    }
    let mut grant = None;
    if !public {
        let identity = auth::current_with_exam(&app, request.headers()).await?;
        session_policy(&app, &identity, path, request.method(), bearer).await?;
        let pending_mfa =
            crate::mfa::required(&app, &identity) && identity.mfa_verified_at.is_none();
        let auth::IdentityWithExam { user, exam, .. } = identity;
        if bearer
            && path != "/mcp"
            && !matches!(
                *request.method(),
                axum::http::Method::GET | axum::http::Method::HEAD | axum::http::Method::OPTIONS
            )
            && crate::integration::token_read_only(&app, request.headers()).await?
        {
            return Err(forbidden());
        }
        if bearer || path == "/openapi.json" || path == "/mcp" || path.starts_with("/integrations/")
        {
            crate::integration::require_staff(&user)?;
        }
        if bearer
            && !crate::integration::allowed_request(
                path,
                request.method().as_str(),
                &user.platform_role,
            )
        {
            return Err(forbidden());
        }
        if path == "/mcp" {
            check_origin(&app, request.headers())?;
            if !bearer {
                return Err(forbidden());
            }
        }
        grant = crate::rbac::request_grant(&app, &user, request.method(), path, bearer).await?;
        if let Some(exam) = exam {
            if bearer {
                return Err(crate::domain::Error(
                    StatusCode::LOCKED,
                    "安全考试期间禁止外部接入".into(),
                ));
            }
            let mut allowed = path == "/me"
                || path == "/access-events"
                || path == format!("/assessments/{exam}")
                || path == format!("/assessments/{exam}/start");
            allowed = allowed
                || path == format!("/assessments/{exam}/attempts")
                || (pending_mfa && (path == "/me/mfa" || path.starts_with("/me/mfa/verify/")));
            let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
            if parts.len() >= 2 && parts[0] == "attempts" {
                if let Ok(attempt) = parts[1].parse::<Uuid>() {
                    allowed=sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM attempts WHERE id=$1 AND assessment_id=$2 AND user_id=$3)").bind(attempt).bind(exam).bind(user.id).fetch_one(&app.db).await?;
                }
            }
            if !allowed {
                return Err(crate::domain::Error(
                    StatusCode::LOCKED,
                    "安全考试期间仅可访问指定考试".into(),
                ));
            }
        }
        crate::features::guard(&app, path, bearer, exam).await?;
    }
    let _body_slot = crate::storage::upload_body_slot(request.method(), path).await?;
    let mut response = crate::rbac::scoped(grant, !bearer, next.run(request)).await;
    let event_stream = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(';').next() == Some("text/event-stream"));
    let headers = response.headers_mut();
    if event_stream {
        headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    }
    headers.insert(
        "cache-control",
        HeaderValue::from_static(if event_stream {
            "private, no-store, no-transform"
        } else {
            "private, no-store"
        }),
    );
    Ok(response)
}

async fn login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    check_origin(&app, &headers)?;
    let remember = crate::identity::remember_login_from_body(&body)?.unwrap_or(true);
    let expected = std::env::var("ADMIN_TOKEN").unwrap_or_default();
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut expected_mac =
        Hmac::<Sha256>::new_from_slice(b"smartcourse-admin-login").expect("HMAC key");
    expected_mac.update(expected.as_bytes());
    let mut supplied_mac =
        Hmac::<Sha256>::new_from_slice(b"smartcourse-admin-login").expect("HMAC key");
    supplied_mac.update(body["token"].as_str().unwrap_or("").as_bytes());
    if expected.len() < 32
        || supplied_mac
            .verify_slice(&expected_mac.finalize().into_bytes())
            .is_err()
    {
        return Err(crate::domain::invalid_login());
    }
    let user: auth::User=sqlx::query_as("SELECT id,username,display_name,email,student_no,department,platform_role,avatar_asset_id FROM users WHERE username='admin'").fetch_one(&app.db).await?;
    crate::identity::session(&app, user, &headers, remember).await
}

fn check_origin(app: &App, headers: &HeaderMap) -> Result<()> {
    if headers.contains_key("origin") && app.allowed_origins.browser_origin(headers).is_none() {
        return Err(forbidden());
    }
    Ok(())
}

async fn logout(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<(HeaderMap, StatusCode)> {
    check_origin(&app, &headers)?;
    if let Some(token) = auth::cookie_value(&headers, "smartcourse_session") {
        sqlx::query("DELETE FROM sessions WHERE token=$1")
            .bind(token)
            .execute(&app.db)
            .await?;
    }
    let mut out = HeaderMap::new();
    out.insert(
        "set-cookie",
        HeaderValue::from_static("smartcourse_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"),
    );
    Ok((out, StatusCode::NO_CONTENT))
}

async fn me(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let identity = auth::current_with_exam(&app, &headers).await?;
    let mfa = crate::mfa::session_status(&app, &identity);
    let auth::IdentityWithExam { user, exam, .. } = identity;
    let security = crate::security::load(&app).await?;
    let maintenance_mode = security.effective_maintenance(&user.platform_role, exam.is_some());
    let completion = crate::profile_completion::status(&app, user.id).await?;
    let mut user_data = serde_json::to_value(&user).map_err(anyhow::Error::from)?;
    user_data["permission_codes"] = json!(if headers.contains_key("authorization") {
        Vec::<String>::new()
    } else {
        crate::rbac::codes(&app, user.id).await?
    });
    Ok(Json(
        json!({"user":user_data,"upload_max_mib":security.upload_max_mib,"access_mode":if exam.is_some(){"exam"}else{"normal"},"required_exam_id":exam,"mfa":mfa,"profile_completion":completion,"maintenance_mode":maintenance_mode,"maintenance_message":if maintenance_mode=="off"{""}else{&security.maintenance_message}}),
    ))
}

#[derive(Clone, Copy, Deserialize)]
struct AccessEventOptions {
    #[serde(default)]
    permissions: bool,
    #[serde(default)]
    site: bool,
}

async fn access_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(options): Query<AccessEventOptions>,
) -> Result<(
    HeaderMap,
    Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>,
)> {
    use crate::job_events::SiteSignal;
    enum Wake {
        Access,
        Site(SiteSignal),
    }
    let user = auth::current(&app, &headers).await?;
    // Subscribe before the first snapshot so a concurrent session or exam change
    // cannot fall in the gap between the database read and the subscription.
    let signals = app.job_events.subscribe_access(user.id);
    signals.ensure_connected()?;
    let site_signals = options.site.then(|| {
        app.job_events
            .subscribe_site(user.id, user.platform_role == "admin")
    });
    if let Some(site) = site_signals.as_ref() {
        site.ensure_connected()?;
    }
    let updates = stream::unfold(
        (
            app,
            headers,
            user.id,
            signals,
            site_signals,
            None::<chrono::DateTime<chrono::Utc>>,
            None::<Option<Uuid>>,
            true,
            false,
        ),
        move |(
            app,
            headers,
            user_id,
            mut signals,
            mut site_signals,
            mut deadline,
            mut previous,
            initial,
            finished,
        )| async move {
            if finished {
                return None;
            }
            let mut next = initial.then_some(Wake::Access);
            loop {
                let wake = if let Some(wake) = next.take() {
                    wake
                } else {
                    let result = tokio::select! {
                        biased;
                        result = signals.changed() => result.map(|_| Wake::Access),
                        _ = async {
                            if let Some(at) = deadline {
                                let delay = (at - chrono::Utc::now()).to_std().unwrap_or_default();
                                tokio::time::sleep(delay).await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        } => Ok(Wake::Access),
                        result = async {
                            match site_signals.as_mut() {
                                Some(site) => site.changed().await,
                                None => std::future::pending().await,
                            }
                        } => result.map(Wake::Site),
                    };
                    // A lost listener can miss a committed change. Close the stream
                    // so the client reconnects and receives an authoritative snapshot.
                    match result {
                        Ok(wake) => wake,
                        Err(_) => return None,
                    }
                };
                let result = match wake {
                    Wake::Access => {
                        async {
                            let exam = auth::session_exam(&app, &headers).await?;
                            let at =
                                crate::job_events::access_deadline(&app, &headers, user_id).await?;
                            deadline = at;
                            let changed = previous != Some(exam);
                            previous = Some(exam);
                            if !changed && !options.permissions {
                                return Ok(None);
                            }
                            let kind = if changed { "access" } else { "permissions" };
                            Ok::<_, crate::domain::Error>(Some(
                            Event::default().event(kind).data(
                                json!({
                                    "access_mode": if exam.is_some() { "exam" } else { "normal" },
                                    "required_exam_id": exam,
                                })
                                .to_string(),
                            ),
                        ))
                        }
                        .await
                    }
                    Wake::Site(signal) => {
                        async {
                            let identity = auth::current_with_exam(&app, &headers).await?;
                            if identity.user.id != user_id || identity.exam.is_some() {
                                return Ok(None);
                            }
                            let topic = match signal {
                                SiteSignal::Notifications => "notifications",
                                SiteSignal::AdminAlerts
                                    if identity.user.platform_role == "admin" =>
                                {
                                    "admin_alerts"
                                }
                                SiteSignal::AdminAlerts => return Ok(None),
                                SiteSignal::Branding => "branding",
                                SiteSignal::Features => "features",
                                SiteSignal::Encoders => "encoders",
                                SiteSignal::AdminScheduler
                                    if identity.user.platform_role == "admin" =>
                                {
                                    "admin_scheduler"
                                }
                                SiteSignal::AdminKnowledge
                                    if identity.user.platform_role == "admin" =>
                                {
                                    "admin_knowledge"
                                }
                                SiteSignal::AdminScheduler | SiteSignal::AdminKnowledge => {
                                    return Ok(None);
                                }
                            };
                            Ok(Some(
                                Event::default()
                                    .event("site")
                                    .data(json!({"topic":topic}).to_string()),
                            ))
                        }
                        .await
                    }
                };
                let (event, finished) = match result {
                    Ok(Some(event)) => (event, false),
                    Ok(None) => continue,
                    Err(error) if error.0 == StatusCode::UNAUTHORIZED => {
                        (Event::default().event("session").data("{}"), true)
                    }
                    Err(_) => return None,
                };
                return Some((
                    Ok(event),
                    (
                        app,
                        headers,
                        user_id,
                        signals,
                        site_signals,
                        deadline,
                        previous,
                        false,
                        finished,
                    ),
                ));
            }
        },
    );
    let mut stream_headers = HeaderMap::new();
    stream_headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok((
        stream_headers,
        Sse::new(updates).keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(10))
                .text("keep-alive"),
        ),
    ))
}

#[derive(Deserialize)]
struct ClassDirectory {
    page_size: Option<i64>,
    offset: Option<i64>,
}

async fn classes(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<ClassDirectory>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间仅可访问指定考试".into(),
        ));
    }
    let (limit, offset) = crate::domain::directory_page(query.page_size, query.offset)?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(c)||jsonb_build_object('my_role',CASE WHEN $2 THEN 'admin' WHEN m.role IS NOT NULL THEN m.role ELSE 'delegate' END,'permissions',CASE WHEN $3 THEN authorization_class_codes($1,c.id) ELSE ARRAY[]::text[] END,'owner_name',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'assistant_enabled',feature_enabled('assistant',c.id)) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id LEFT JOIN members m ON m.class_id=c.id AND m.user_id=$1 AND m.status='active' WHERE c.deleted_at IS NULL AND ($2 OR m.user_id IS NOT NULL OR ($3 AND cardinality(authorization_class_codes($1,c.id))>0)) ORDER BY c.created_at DESC,c.id DESC LIMIT $4 OFFSET $5")
        .bind(user.id).bind(user.platform_role=="admin").bind(!headers.contains_key("authorization")).bind(limit).bind(offset).fetch_all(&app.db).await?;
    Ok(Json(crate::domain::directory_result(rows, limit, offset)))
}

pub(crate) async fn workspace_tasks(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间仅可访问指定考试".into(),
        ));
    }
    let result: Value = sqlx::query_scalar(include_str!("workspace_tasks.sql"))
        .bind(user.id)
        .bind(user.platform_role == "admin")
        .fetch_one(&app.db)
        .await?;
    Ok(Json(result))
}

async fn create_class(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    check_origin(&app, &headers)?;
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间仅可访问指定考试".into(),
        ));
    }
    if !["teacher", "admin"].contains(&user.platform_role.as_str()) {
        return Err(forbidden());
    }
    let name = required(&body, "name")?;
    if name.chars().count() > 200 {
        return Err(bad("教学班名称不能超过 200 个字符"));
    }
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO classes(id,owner_id,name,description) VALUES($1,$2,$3,$4)")
        .bind(id)
        .bind(user.id)
        .bind(name)
        .bind(body["description"].as_str().unwrap_or(""))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO members(class_id,user_id,role) VALUES($1,$2,'teacher')")
        .bind(id)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"id":id,"name":name}))))
}

async fn class_detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, id, false).await?;
    let data:Option<Value>=sqlx::query_scalar("SELECT to_jsonb(c)||jsonb_build_object('my_role',COALESCE((SELECT role FROM members WHERE class_id=c.id AND user_id=$2 AND status='active'),CASE WHEN $3 AND cardinality(authorization_class_codes($2,c.id))>0 THEN 'delegate' ELSE '' END),'permissions',CASE WHEN $3 THEN authorization_class_codes($2,c.id) ELSE ARRAY[]::text[] END,'owner_name',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'assistant_enabled',feature_enabled('assistant',c.id)) FROM classes c JOIN users u ON u.id=c.owner_id WHERE c.id=$1").bind(id).bind(user.id).bind(!headers.contains_key("authorization")).fetch_optional(&app.db).await?;
    let mut data = data.ok_or(crate::domain::missing())?;
    data["upload_max_mib"] = json!(crate::security::load(&app).await?.upload_max_mib);
    Ok(Json(data))
}
