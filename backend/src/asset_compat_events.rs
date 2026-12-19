//! Asset-scoped compatibility status. The conversion is shared by all readers
//! of the source asset, not by anyone who can guess a private job ID.
use crate::{
    App, auth,
    domain::{Error, Result, forbidden},
    job_events,
    tasks::{JobSnapshot, compatibility_value, job_state_events},
};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

fn status_payload(value: Value) -> Value {
    match value["status"].as_str() {
        Some("ready") if value["url"].is_string() => json!({
            "status": "completed", "compatibility": {"status": "ready", "url": value["url"]},
        }),
        Some("processing") => {
            json!({"status": "running", "compatibility": {"status": "processing"}})
        }
        Some("missing") => json!({"status": "cancelled", "compatibility": {"status": "missing"}}),
        // Never include the conversion owner, job's logs, or worker errors.
        _ => json!({"status": "failed", "compatibility": {"status": "failed"}}),
    }
}

async fn authorize(app: &App, headers: &HeaderMap, id: Uuid) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if auth::restricted_exam(app, user.id).await?.is_some() {
        return Err(Error(
            StatusCode::LOCKED,
            "安全考试期间任务状态推送已停止".into(),
        ));
    }
    crate::assets::access(app, &user, id).await?;
    Ok(user)
}

pub(crate) async fn events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let user_id = authorize(&app, &headers, id).await?.id;
    // Subscribe before the first snapshot and verify access again before
    // emitting it; otherwise a completion/revocation could fall in the gap.
    let signals = app.job_events.subscribe_asset(user_id, id);
    signals.ensure_connected()?;
    Ok(job_state_events(signals, move || {
        let app = Arc::clone(&app);
        let headers = headers.clone();
        async move {
            if authorize(&app, &headers, id).await?.id != user_id {
                return Err(forbidden());
            }
            let state = compatibility_value(&app, id).await?;
            let next_boundary = if state["status"] == "processing" {
                job_events::access_deadline(&app, &headers, user_id).await?
            } else {
                None
            };
            Ok(JobSnapshot {
                value: status_payload(state),
                next_boundary,
            })
        }
    }))
}

fn metadata_signal(id: Uuid, state: &str) -> Value {
    // Intentionally omit metadata, media URLs, ownership, reference kind and job IDs.
    let status = match state {
        "processing" => "running",
        "ready" => "completed",
        _ => "failed",
    };
    json!({"id":id,"status":status})
}

async fn metadata_reader(app: &App, headers: &HeaderMap, id: Uuid) -> Result<auth::User> {
    // Use the existing metadata path policy (including its exam rules), not
    // the compatibility conversion's more restrictive policy or a job owner.
    let path = format!("/assets/{id}/metadata");
    let reader = crate::api::stream_identity(app, headers, &path).await?.user;
    crate::assets::access(app, &reader, id).await?;
    Ok(reader)
}

pub(crate) async fn metadata_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let user_id = metadata_reader(&app, &headers, id).await?.id;
    let signals = app.job_events.subscribe_asset(user_id, id);
    signals.ensure_connected()?;
    Ok(job_state_events(signals, move || {
        let app = Arc::clone(&app);
        let headers = headers.clone();
        async move {
            if metadata_reader(&app, &headers, id).await?.id != user_id {
                return Err(forbidden());
            }
            let state: String = sqlx::query_scalar("SELECT state FROM assets WHERE id=$1")
                .bind(id)
                .fetch_optional(&app.db)
                .await?
                .ok_or_else(crate::domain::missing)?;
            let next_boundary = if state == "processing" {
                job_events::access_deadline(&app, &headers, user_id).await?
            } else {
                None
            };
            Ok(JobSnapshot {
                value: metadata_signal(id, &state),
                next_boundary,
            })
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_stream_contains_only_an_exact_asset_id_and_lifecycle_state() {
        let id = Uuid::nil();
        assert_eq!(
            metadata_signal(id, "processing"),
            json!({"id":id,"status":"running"})
        );
        assert_eq!(
            metadata_signal(id, "ready"),
            json!({"id":id,"status":"completed"})
        );
        assert_eq!(
            metadata_signal(id, "failed"),
            json!({"id":id,"status":"failed"})
        );
    }

    #[test]
    fn compatibility_stream_exposes_only_status_and_authorized_media_path() {
        assert_eq!(
            status_payload(
                json!({"status":"ready","url":"/api/v1/assets/public","job_id":"private","owner":"secret"})
            ),
            json!({"status":"completed","compatibility":{"status":"ready","url":"/api/v1/assets/public"}})
        );
        assert_eq!(
            status_payload(json!({"status":"processing","job_id":"private"})),
            json!({"status":"running","compatibility":{"status":"processing"}})
        );
        assert_eq!(
            status_payload(json!({"status":"failed","error":"internal paths","log":"private"})),
            json!({"status":"failed","compatibility":{"status":"failed"}})
        );
        assert_eq!(
            status_payload(json!({"status":"missing"})),
            json!({"status":"cancelled","compatibility":{"status":"missing"}})
        );
    }
}
