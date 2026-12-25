mod administration;
mod ai_calls;
mod ai_management;
mod api;
mod assessment;
mod asset_compat_events;
mod assets;
mod assistant;
mod assistant_management;
mod attendance;
mod attendance_network;
mod auth;
mod branding;
mod classroom;
mod construction;
mod content;
mod course_image_urls;
mod course_templates;
mod dify;
mod direct_uploads;
mod discussion;
mod domain;
mod email_preferences;
mod encoder;
mod evaluation;
mod features;
mod federation;
mod grade_calculation;
mod identity;
mod insight_advice;
mod insights;
mod integration;
mod integration_schema;
mod job_events;
mod judging;
mod knowledge;
mod knowledge_admin;
mod learning;
mod learning_blocks;
mod llm;
mod local_accounts;
mod mail;
mod maintenance;
mod managed_templates;
mod management;
mod mcp;
mod media;
mod mfa;
mod migration_check;
mod notifications;
mod openapi;
mod origins;
mod passkey_login;
mod process;
mod profile;
mod profile_completion;
mod profile_email_link;
mod quality;
mod question_data;
mod rbac;
mod recycle;
mod runtime_settings;
mod s3;
mod scheduler;
mod security;
mod settings;
mod similarity;
mod statistics;
mod storage;
mod storage_settings;
mod storage_usage;
mod tasks;
mod teaching;
mod teaching_reports;
mod timescale_backend;
mod uploads;
mod worker;
mod workspace_events;

use axum::{Json, Router, routing::get};
use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use std::{path::PathBuf, sync::Arc};
use tower_http::{
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

#[derive(Clone)]
pub struct App {
    pub db: sqlx::PgPool,
    pub(crate) job_events: job_events::Hub,
    pub(crate) assistant_shutdown: tokio::sync::watch::Sender<bool>,
    pub storage: storage::FileStorage,
    pub http: reqwest::Client,
    pub public_url: String,
    pub allowed_origins: origins::AllowedOrigins,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    if std::env::args().nth(1).as_deref() == Some("encoder") {
        return encoder::serve().await;
    }
    if std::env::args().nth(1).as_deref() == Some("openapi") {
        println!("{}", serde_json::to_string_pretty(&openapi::spec())?);
        return Ok(());
    }
    let db = PgPoolOptions::new()
        .max_connections(30)
        .acquire_timeout(std::time::Duration::from_secs(10))
        .connect(&std::env::var("DATABASE_URL")?)
        .await?;
    timescale_backend::require(&db).await?;
    if std::env::args().nth(1).as_deref() == Some("db-check") {
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("db-migration-check") {
        return migration_check::check(&db).await;
    }
    migration_check::MIGRATOR.run(&db).await?;
    let storage = PathBuf::from(std::env::var("STORAGE_PATH").unwrap_or("storage".into()));
    let storage = storage::FileStorage::new(storage)
        .await?
        .with_db(db.clone());
    let public_url = std::env::var("PUBLIC_URL").unwrap_or("http://localhost:5173".into());
    let allowed_origins = origins::AllowedOrigins::parse(
        &public_url,
        &std::env::var("ALLOWED_ORIGINS").unwrap_or_default(),
    )?;
    let app = Arc::new(App {
        db,
        job_events: job_events::Hub::default(),
        assistant_shutdown: tokio::sync::watch::channel(false).0,
        storage,
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()?,
        public_url,
        allowed_origins,
    });
    auth::bootstrap(&app).await?;
    if std::env::args().nth(1).as_deref() == Some("mfa-reset") {
        let username = std::env::args()
            .nth(2)
            .ok_or_else(|| anyhow::anyhow!("Usage: smartcourse mfa-reset <username>"))?;
        return mfa::reset(&app, &username).await;
    }
    if std::env::args().any(|x| x == "worker") {
        return worker::run(app).await;
    }
    let event_listener = app.job_events.start(app.db.clone()).await?;
    let background = [
        tokio::spawn(insights::schedule(app.clone())),
        tokio::spawn(mail::schedule(app.clone())),
        tokio::spawn(security::schedule(app.clone())),
        tokio::spawn(uploads::schedule_workspace_cleanup(app.clone())),
    ];
    let router = Router::new()
        .route(
            "/api/v1/health",
            get(|| async { Json(json!({"status":"ok"})) }),
        )
        .route(
            "/api/v1/attendance/network-proof",
            axum::routing::post(attendance_network::network_proof)
                .options(attendance_network::preflight)
                .layer(axum::extract::DefaultBodyLimit::max(2048))
                .with_state(app.clone()),
        )
        .nest("/api/v1", api::routes(app.clone()))
        .fallback(frontend)
        .layer(axum::middleware::from_fn(browser_isolation))
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &axum::extract::Request| {
                let route = request
                    .extensions()
                    .get::<axum::extract::MatchedPath>()
                    .map(axum::extract::MatchedPath::as_str)
                    .unwrap_or("unmatched");
                tracing::debug_span!("http_request", method = %request.method(), route, version = ?request.version())
            }),
        );
    let address = std::env::var("BIND_ADDRESS").unwrap_or("127.0.0.1:18300".into());
    tracing::info!(%address, "SmartCourse is ready");
    let listener = tokio::net::TcpListener::bind(address).await?;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = async {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .with_graceful_shutdown(async {
            let _ = stopped.await;
        })
        .await
    };
    tokio::pin!(server);
    let result = tokio::select! {
        result = &mut server => result,
        _ = process::shutdown_signal() => {
            for task in &background { task.abort(); }
            event_listener.abort();
            // Wake long-lived SSE responses before waiting for HTTP drain.
            app.job_events.set_listening(false);
            app.assistant_shutdown.send_replace(true);
            let _ = stop.send(());
            match tokio::time::timeout(std::time::Duration::from_secs(20), &mut server).await {
                Ok(result) => result,
                Err(_) => {
                    tracing::info!("HTTP shutdown grace period completed");
                    Ok(())
                }
            }
        }
    };
    event_listener.abort();
    let _ = event_listener.await;
    for task in &background {
        task.abort();
    }
    for task in background {
        let _ = task.await;
    }
    app.job_events.set_listening(false);
    result?;
    Ok(())
}

async fn frontend(mut request: axum::extract::Request) -> axum::response::Response {
    use axum::{http::header, response::IntoResponse};
    use tower::ServiceExt;

    let path = request.uri().path();
    let navigation = !path.starts_with("/assets/")
        && !path.starts_with("/@")
        && !path.starts_with("/src/")
        && !path.starts_with("/api/")
        && !path.rsplit('/').next().unwrap_or_default().contains('.')
        && request
            .headers()
            .get("sec-fetch-dest")
            .is_none_or(|dest| dest == "document" || dest == "iframe" || dest == "frame");
    let entry = navigation || path.ends_with(".html") || path == "/browser-capability.js";
    if entry {
        request.headers_mut().remove(header::IF_MODIFIED_SINCE);
        request.headers_mut().remove(header::IF_NONE_MATCH);
    }
    let files = ServeDir::new("frontend/dist");
    let mut response = if navigation {
        files
            .fallback(ServeFile::new("frontend/dist/index.html"))
            .oneshot(request)
            .await
    } else {
        files.oneshot(request).await
    }
    .unwrap_or_else(|never| match never {})
    .into_response();
    if entry || !response.status().is_success() {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
    }
    response
}

async fn browser_isolation(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        "cross-origin-opener-policy",
        axum::http::HeaderValue::from_static("same-origin"),
    );
    response.headers_mut().insert(
        "cross-origin-embedder-policy",
        axum::http::HeaderValue::from_static("require-corp"),
    );
    response
}
