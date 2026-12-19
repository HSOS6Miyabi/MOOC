//! Private, invalidation-only streams for the two aggregate views.
use crate::{
    App, auth,
    domain::Result,
    job_events::{self, Signals},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
};
use chrono::{DateTime, Utc};
use futures_util::stream;
use serde_json::Value;
use std::{convert::Infallible, sync::Arc, time::Duration};
use uuid::Uuid;

#[derive(Clone, Copy)]
enum Scope {
    Workspace,
    Insights(Uuid),
}

pub(crate) async fn workspace_tasks_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Response> {
    scoped_events(app, headers, Scope::Workspace).await
}

pub(crate) async fn learning_insight_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Response> {
    scoped_events(app, headers, Scope::Insights(class)).await
}

// Reuse the exact same role-dependent query and guards as the ordinary GET.
// The projected value stays private on the server and is never written to SSE.
async fn visible_view(app: &Arc<App>, headers: &HeaderMap, scope: Scope) -> Result<Value> {
    let Json(value) = match scope {
        Scope::Workspace => {
            crate::api::workspace_tasks(State(app.clone()), headers.clone()).await?
        }
        Scope::Insights(class) => {
            crate::insights::overview(State(app.clone()), headers.clone(), Path(class)).await?
        }
    };
    Ok(comparable_view(scope, value))
}

fn comparable_view(scope: Scope, mut value: Value) -> Value {
    if let Some(view) = value.as_object_mut() {
        match scope {
            Scope::Workspace => {
                view.remove("server_time");
            }
            Scope::Insights(_) => {
                // These fields drift with now(), but are not displayed in the
                // overview. Keep the actual overdue status and every aggregate.
                if let Some(profiles) = view.get_mut("profiles").and_then(Value::as_array_mut) {
                    for profile in profiles {
                        if let Some(profile) = profile.as_object_mut() {
                            profile.remove("observed_days");
                            profile.remove("inactive_days");
                        }
                    }
                }
                // Class scan metadata is not part of the learner's visible page.
                if view.get("can_manage").and_then(Value::as_bool) == Some(false) {
                    view.remove("last_scan_at");
                }
            }
        }
    }
    value
}

struct Subscription {
    app: Arc<App>,
    headers: HeaderMap,
    user: Uuid,
    scope: Scope,
    signals: Signals,
    deadline: Option<DateTime<Utc>>,
    visible: Value,
    ready: bool,
    finished: bool,
}

fn state_event(name: &'static str) -> std::result::Result<Event, Infallible> {
    Ok(Event::default().event(name).data("{}"))
}

fn is_access_stop(code: StatusCode) -> bool {
    matches!(
        code,
        StatusCode::UNAUTHORIZED
            | StatusCode::FORBIDDEN
            | StatusCode::NOT_FOUND
            | StatusCode::GONE
            | StatusCode::LOCKED
            | StatusCode::PRECONDITION_REQUIRED
    )
}

async fn scoped_events(app: Arc<App>, headers: HeaderMap, scope: Scope) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    // Establish database observation before the initial snapshot.
    let signals = match scope {
        Scope::Workspace => app.job_events.subscribe_workspace(user.id),
        Scope::Insights(class) => app.job_events.subscribe_insights(user.id, class),
    };
    signals.ensure_connected()?;
    let visible = visible_view(&app, &headers, scope).await?;
    let deadline = job_events::access_deadline(&app, &headers, user.id).await?;
    signals.ensure_connected()?;

    let updates = stream::unfold(
        Subscription {
            app,
            headers,
            user: user.id,
            scope,
            signals,
            deadline,
            visible,
            ready: false,
            finished: false,
        },
        |mut sub| async move {
            if sub.finished {
                return None;
            }
            if !sub.ready {
                sub.ready = true;
                return Some((state_event("ready"), sub));
            }
            loop {
                // This awaits committed changes or a concrete access/expiry
                // boundary only. Keepalive comments do not run this query.
                if job_events::wait(&mut sub.signals, sub.deadline)
                    .await
                    .is_err()
                {
                    return None;
                }
                let next = async {
                    let visible = visible_view(&sub.app, &sub.headers, sub.scope).await?;
                    let deadline =
                        job_events::access_deadline(&sub.app, &sub.headers, sub.user).await?;
                    sub.signals.ensure_connected()?;
                    Ok::<_, crate::domain::Error>((visible, deadline))
                }
                .await;
                match next {
                    Ok((visible, deadline)) => {
                        sub.deadline = deadline;
                        if visible != sub.visible {
                            sub.visible = visible;
                            return Some((state_event("refresh"), sub));
                        }
                    }
                    Err(error) if is_access_stop(error.0) => {
                        sub.finished = true;
                        return Some((state_event("session"), sub));
                    }
                    Err(_) => return None,
                }
            }
        },
    );
    let mut response = Sse::new(updates)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(10))
                .text("keep-alive"),
        )
        .into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn workspace_only_keeps_authorized_visible_values_not_clock_ticks() {
        let a = json!({"server_time":"first","classes":[{"id":1}],"items":[{"status":"working"}]});
        let mut next = a.clone();
        next["server_time"] = json!("other");
        assert_eq!(
            comparable_view(Scope::Workspace, a.clone()),
            comparable_view(Scope::Workspace, next.clone())
        );
        next["items"][0]["status"] = json!("submitted");
        assert_ne!(
            comparable_view(Scope::Workspace, a),
            comparable_view(Scope::Workspace, next)
        );
    }

    #[test]
    fn insight_ignores_dynamic_times_and_nonvisible_scan_metadata_for_student_only() {
        let scope = Scope::Insights(Uuid::nil());
        let a = json!({"can_manage":false,"last_scan_at":"a","profiles":[{"id":1,"inactive_days":1.0,"observed_days":3.0,"activity_minutes":6}]});
        let mut changed = a.clone();
        changed["last_scan_at"] = json!("b");
        changed["profiles"][0]["observed_days"] = json!(3.5);
        changed["profiles"][0]["inactive_days"] = json!(1.5);
        assert_eq!(
            comparable_view(scope, a.clone()),
            comparable_view(scope, changed.clone())
        );
        changed["profiles"][0]["activity_minutes"] = json!(7);
        assert_ne!(
            comparable_view(scope, a.clone()),
            comparable_view(scope, changed.clone())
        );
        changed["can_manage"] = json!(true);
        assert_eq!(comparable_view(scope, changed)["last_scan_at"], json!("b"));
    }
}
