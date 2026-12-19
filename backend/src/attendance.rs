use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use futures_util::{Stream, stream};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::{FromRow, Postgres, Transaction};
use std::{
    collections::{HashSet, VecDeque},
    convert::Infallible,
    net::IpAddr,
    sync::Arc,
};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/attendance", get(list).post(create))
        .route("/classes/{class}/attendance/summary", get(summary))
        .route("/classes/{class}/attendance/events", get(attendance_events))
        .route(
            "/classes/{class}/attendance/network-probe",
            post(crate::attendance_network::teacher_probe),
        )
        .route(
            "/classes/{class}/attendance/{id}",
            get(detail).patch(update).delete(remove),
        )
        .route("/classes/{class}/attendance/{id}/records", post(records))
        .route("/classes/{class}/attendance/{id}/code", get(code))
        .route(
            "/classes/{class}/attendance/{id}/challenge",
            post(challenge),
        )
        .route("/classes/{class}/attendance/{id}/submit", post(submit))
        .layer(DefaultBodyLimit::max(512 * 1024))
}

#[derive(FromRow)]
struct Attendance {
    id: Uuid,
    title: String,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    code_enabled: bool,
    location_enabled: bool,
    network_enabled: bool,
    network_cidr: Option<String>,
    network_key: Uuid,
    code_secret: String,
    rotation_seconds: i32,
    latitude: Option<f64>,
    longitude: Option<f64>,
    radius_m: i32,
    max_accuracy_m: i32,
    version: i64,
}

impl Attendance {
    fn open(&self, now: DateTime<Utc>) -> bool {
        self.starts_at <= now && now < self.ends_at
    }

    fn public(&self) -> Value {
        json!({
            "id": self.id, "title": self.title, "starts_at": self.starts_at,
            "ends_at": self.ends_at, "code_enabled": self.code_enabled,
            "location_enabled": self.location_enabled, "version": self.version,
            "network_enabled":self.network_enabled,"network_cidr":self.network_cidr,
            "latitude": self.latitude, "longitude": self.longitude,
            "rotation_seconds": self.rotation_seconds, "radius_m": self.radius_m,
            "max_accuracy_m": self.max_accuracy_m
        })
    }

    fn slot(&self, now: DateTime<Utc>) -> i64 {
        (now.timestamp_millis() - self.starts_at.timestamp_millis())
            / (i64::from(self.rotation_seconds) * 1000)
    }

    fn valid_code(&self, now: DateTime<Utc>, submitted: &str) -> bool {
        if !self.open(now) || submitted.len() != 4 || !submitted.bytes().all(|b| b.is_ascii_digit())
        {
            return false;
        }
        let slot = self.slot(now);
        submitted == rotating_code(&self.code_secret, slot)
            || (slot > 0 && submitted == rotating_code(&self.code_secret, slot - 1))
    }
}

// A keyed permutation of the four-digit domain avoids repeated codes within an
// attendance session (at most 8640 slots). The secret never leaves the server.
fn rotating_code(secret: &str, slot: i64) -> String {
    let n = slot.rem_euclid(10000) as u32;
    let (mut left, mut right) = (n / 100, n % 100);
    for round in 0..8u8 {
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("valid HMAC key");
        mac.update(&[round, right as u8]);
        let digest = mac.finalize().into_bytes();
        let f = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 100;
        (left, right) = (right, (left + f) % 100);
    }
    format!("{:04}", left * 100 + right)
}

fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn coordinates(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
}

fn distance_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let a = (dlat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    2.0 * 6_371_008.8 * a.clamp(0.0, 1.0).sqrt().asin()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    title: String,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    code_enabled: bool,
    location_enabled: bool,
    #[serde(default)]
    network_enabled: bool,
    network_cidr: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    version: Option<i64>,
}

impl Settings {
    fn network_range(&self) -> Result<Option<String>> {
        if self.network_enabled {
            let range = self
                .network_cidr
                .as_deref()
                .and_then(crate::attendance_network::NetworkRange::parse)
                .ok_or_else(|| bad("请输入有效的考勤网段 CIDR"))?;
            Ok(Some(range.normalized()))
        } else if self.network_cidr.is_some() {
            Err(bad("未启用内网考勤时不得设置网段"))
        } else {
            Ok(None)
        }
    }

    fn validate(&self) -> Result<()> {
        self.network_range()?;
        if self.title.trim().is_empty() || self.title.trim().chars().count() > 200 {
            return Err(bad("考勤名称须为 1 至 200 个字符"));
        }
        if self.ends_at <= self.starts_at
            || (self.code_enabled && self.ends_at - self.starts_at > Duration::hours(12))
        {
            return Err(bad(
                "考勤结束时间必须晚于开始时间，动态码考勤最长为 12 小时",
            ));
        }
        if self.location_enabled {
            if !matches!((self.latitude, self.longitude), (Some(lat), Some(lon)) if coordinates(lat, lon))
            {
                return Err(bad("请设置有效的考勤地点"));
            }
        } else if self.latitude.is_some() || self.longitude.is_some() {
            return Err(bad("未启用定位考勤时不得设置地点"));
        }
        Ok(())
    }
}

async fn browser(app: &App, headers: &HeaderMap, class: Uuid, manage: bool) -> Result<auth::User> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(app, headers).await?;
    auth::class_access(app, &user, class, manage).await?;
    Ok(user)
}

async fn event(
    tx: &mut Transaction<'_, Postgres>,
    class: Uuid,
    id: Uuid,
    write: bool,
) -> Result<Attendance> {
    let lock = if write {
        "FOR UPDATE OF a"
    } else {
        "FOR SHARE OF a"
    };
    let sql = format!(
        "SELECT a.* FROM attendance_sessions a JOIN classes c ON c.id=a.class_id
         WHERE a.class_id=$1 AND a.id=$2 AND c.deleted_at IS NULL {lock}"
    );
    sqlx::query_as(&sql)
        .bind(class)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(missing)
}

async fn audit(
    tx: &mut Transaction<'_, Postgres>,
    actor: Uuid,
    class: Uuid,
    action: &str,
    details: Value,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(actor)
    .bind(class)
    .bind(action)
    .bind(details)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, false).await?;
    let manage = auth::class_access(&app, &user, class, true).await.is_ok();
    Ok(Json(list_snapshot(&app, class, user.id, manage).await?))
}

async fn list_snapshot(app: &App, class: Uuid, user: Uuid, manage: bool) -> Result<Value> {
    let read_start = Utc::now();
    let items: Vec<Value> = if manage {
        sqlx::query_scalar(
            "SELECT jsonb_build_object('id',a.id,'title',a.title,'starts_at',a.starts_at,
             'ends_at',a.ends_at,'code_enabled',a.code_enabled,'location_enabled',a.location_enabled,'network_enabled',a.network_enabled,
             'version',a.version,'expected',count(r.user_id),'present_count',count(r.user_id) FILTER(WHERE r.present))
             FROM attendance_sessions a LEFT JOIN attendance_records r ON r.attendance_id=a.id
             WHERE a.class_id=$1 GROUP BY a.id ORDER BY a.starts_at DESC,a.id",
        )
        .bind(class)
        .fetch_all(&app.db)
        .await?
    } else {
        sqlx::query_scalar(
            "SELECT jsonb_build_object('id',a.id,'title',a.title,'starts_at',a.starts_at,
             'ends_at',a.ends_at,'code_enabled',a.code_enabled,'location_enabled',a.location_enabled,'network_enabled',a.network_enabled,
             'present',r.present,'source',r.source,'updated_at',r.updated_at,
             'can_submit',r.source IS DISTINCT FROM 'manual' AND NOT r.present
                AND (a.code_enabled OR a.location_enabled OR a.network_enabled) AND a.starts_at<=now() AND now()<a.ends_at
                AND EXISTS(SELECT 1 FROM classes c WHERE c.id=a.class_id AND NOT c.archived))
             FROM attendance_sessions a JOIN attendance_records r ON r.attendance_id=a.id
             WHERE a.class_id=$1 AND r.user_id=$2 ORDER BY a.starts_at DESC,a.id",
        )
        .bind(class)
        .bind(user)
        .fetch_all(&app.db)
        .await?
    };
    Ok(json!({"items":items,"server_time":read_start}))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Settings>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, true).await?;
    body.validate()?;
    let mut tx = app.db.begin().await?;
    let active: Option<bool> = sqlx::query_scalar(
        "SELECT NOT archived FROM classes WHERE id=$1 AND deleted_at IS NULL FOR SHARE",
    )
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?;
    if active != Some(true) {
        return Err(bad("教学班已归档或不可用"));
    }
    let config = crate::runtime_settings::load_on(&mut *tx).await?;
    let network_cidr = body.network_range()?;
    if body.network_enabled {
        crate::attendance_network::NetworkConfig::from_runtime(&config, &app.public_url)?;
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO attendance_sessions(id,class_id,created_by,title,starts_at,ends_at,
         code_enabled,location_enabled,code_secret,rotation_seconds,latitude,longitude,radius_m,max_accuracy_m,network_enabled,network_cidr)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
    )
    .bind(id)
    .bind(class)
    .bind(user.id)
    .bind(body.title.trim())
    .bind(body.starts_at)
    .bind(body.ends_at)
    .bind(body.code_enabled)
    .bind(body.location_enabled)
    .bind(secret())
    .bind(config.number("ATTENDANCE_CODE_ROTATION_SECONDS") as i32)
    .bind(body.latitude)
    .bind(body.longitude)
    .bind(config.number("ATTENDANCE_RADIUS_METERS") as i32)
    .bind(config.number("ATTENDANCE_MAX_ACCURACY_METERS") as i32)
    .bind(body.network_enabled)
    .bind(network_cidr)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO attendance_records(attendance_id,user_id)
         SELECT $1,m.user_id FROM members m JOIN users u ON u.id=m.user_id
         WHERE m.class_id=$2 AND m.role='student' AND m.status='active' AND u.enabled",
    )
    .bind(id)
    .bind(class)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        user.id,
        class,
        "attendance_created",
        json!({"attendance_id":id}),
    )
    .await?;
    signal_attendance(&mut tx, class).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    browser(&app, &headers, class, true).await?;
    let (a, items) = detail_snapshot(&app, class, id).await?;
    Ok(Json(
        json!({"attendance":a.public(),"items":items,"server_time":Utc::now()}),
    ))
}

async fn detail_snapshot(app: &App, class: Uuid, id: Uuid) -> Result<(Attendance, Vec<Value>)> {
    let mut tx = app.db.begin().await?;
    let a = event(&mut tx, class, id, false).await?;
    let items: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',u.id,'username',u.username,'display_name',u.display_name,
         'student_no',u.student_no,'present',r.present,'source',r.source,
         'updated_at',r.updated_at,'version',r.version)
         FROM attendance_records r JOIN users u ON u.id=r.user_id
         WHERE r.attendance_id=$1 ORDER BY u.student_no,u.username,u.id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((a, items))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AttendanceEvents {
    attendance_id: Option<Uuid>,
}

async fn stream_viewer(
    app: &App,
    headers: &HeaderMap,
    class: Uuid,
    detail: bool,
) -> Result<(auth::User, bool)> {
    // Attendance is a browser-only surface, not a campus ticket/bearer API.
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let path = format!("/classes/{class}/attendance/events");
    let identity = crate::api::stream_identity(app, headers, &path).await?;
    if identity.exam.is_some() {
        return Err(Error(StatusCode::LOCKED, "安全考试期间不能读取考勤".into()));
    }
    auth::class_access(app, &identity.user, class, detail).await?;
    let enabled: bool = sqlx::query_scalar("SELECT feature_enabled('attendance',$1)")
        .bind(class)
        .fetch_one(&app.db)
        .await?;
    if !enabled {
        return Err(forbidden());
    }
    let manage = detail
        || auth::class_access(app, &identity.user, class, true)
            .await
            .is_ok();
    Ok((identity.user, manage))
}

fn next_list_boundary(snapshot: &Value, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    snapshot["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| {
            item["present"].as_bool() == Some(false)
                && item["source"].as_str() != Some("manual")
                && ["code_enabled", "location_enabled", "network_enabled"]
                    .into_iter()
                    .any(|key| item[key].as_bool() == Some(true))
        })
        .flat_map(|item| {
            ["starts_at", "ends_at"].into_iter().filter_map(move |key| {
                item[key]
                    .as_str()
                    .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                    .map(|value| value.with_timezone(&Utc))
            })
        })
        .filter(|&time| time > now)
        .min()
}

fn display_snapshot(a: &Attendance, now: DateTime<Utc>) -> (Value, Option<DateTime<Utc>>) {
    let (code, valid_until, next) = if !a.code_enabled || now >= a.ends_at {
        (None, None, None)
    } else if now < a.starts_at {
        (None, None, Some(a.starts_at))
    } else {
        let slot = a.slot(now);
        let interval = i64::from(a.rotation_seconds) * 1000;
        let next = (a.starts_at + Duration::milliseconds((slot + 1) * interval)).min(a.ends_at);
        (
            Some(rotating_code(&a.code_secret, slot)),
            Some(next),
            Some(next),
        )
    };
    (
        json!({"attendance_id":a.id,"version":a.version,"code":code,
            "valid_until":valid_until,"server_time":now}),
        next,
    )
}

async fn sleep_until(deadline: Option<DateTime<Utc>>) {
    if let Some(deadline) = deadline {
        tokio::time::sleep((deadline - Utc::now()).to_std().unwrap_or_default()).await;
    } else {
        std::future::pending::<()>().await;
    }
}

struct AttendanceStream {
    app: Arc<App>,
    headers: HeaderMap,
    class: Uuid,
    attendance: Option<Uuid>,
    user: Uuid,
    signals: crate::job_events::Signals,
    first: bool,
    finished: bool,
    next_view: Option<DateTime<Utc>>,
    access: Option<DateTime<Utc>>,
    queued: VecDeque<Event>,
    snapshot_key: Option<Value>,
    display_key: Option<Value>,
    display_settings: Option<Attendance>,
}

impl AttendanceStream {
    async fn fill(&mut self, boundary_only: bool) -> Result<()> {
        self.signals.ensure_connected()?;
        let detail = self.attendance.is_some();
        let (viewer, manage) = stream_viewer(&self.app, &self.headers, self.class, detail).await?;
        if viewer.id != self.user {
            return Err(forbidden());
        }
        self.access =
            crate::job_events::access_deadline(&self.app, &self.headers, self.user).await?;
        match self.attendance {
            Some(id) => {
                if !boundary_only || self.display_settings.is_none() {
                    let (a, items) = detail_snapshot(&self.app, self.class, id).await?;
                    let payload =
                        json!({"attendance":a.public(),"items":items,"server_time":Utc::now()});
                    self.push_snapshot("attendance-detail", payload);
                    self.display_settings = Some(a);
                }
                // Classroom settings are refreshed by committed notifications.
                // A true rotation edge computes with the authorized private state;
                // it does not read attendance rows or roster data again.
                let a = self.display_settings.as_ref().ok_or_else(missing)?;
                let (payload, next) = display_snapshot(a, Utc::now());
                self.next_view = next;
                let key = json!([payload["version"], payload["code"], payload["valid_until"]]);
                if self.display_key.as_ref() != Some(&key) {
                    self.display_key = Some(key);
                    self.queued.push_back(
                        Event::default()
                            .event("attendance-code")
                            .data(payload.to_string()),
                    );
                }
            }
            None => {
                let payload = list_snapshot(&self.app, self.class, viewer.id, manage).await?;
                // Only students use server-calculated can_submit around a real
                // start/end boundary. Teacher list time labels use the local clock.
                let read_start = payload["server_time"]
                    .as_str()
                    .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
                    .map(|time| time.with_timezone(&Utc))
                    .unwrap_or_else(Utc::now);
                self.next_view = (!manage)
                    .then(|| next_list_boundary(&payload, read_start))
                    .flatten();
                self.push_snapshot("attendance-list", payload);
            }
        }
        self.signals.ensure_connected()?;
        Ok(())
    }

    fn push_snapshot(&mut self, name: &'static str, mut payload: Value) {
        // Availability/time fields are per recipient. Suppress unchanged
        // snapshots so another person's attendance does not expose row data
        // or generate an observable event to unrelated student subscribers.
        let mut time = payload["server_time"].take();
        if self.snapshot_key.as_ref() == Some(&payload) {
            return;
        }
        std::mem::swap(&mut time, &mut payload["server_time"]);
        let message = payload.to_string();
        payload["server_time"] = Value::Null;
        self.snapshot_key = Some(payload);
        self.queued
            .push_back(Event::default().event(name).data(message));
    }

    fn unavailable(&mut self, error: Error) -> Event {
        self.finished = true;
        self.queued.clear();
        self.display_settings = None;
        self.display_key = None;
        self.snapshot_key = None;
        let status = error.0;
        let message = match status {
            StatusCode::UNAUTHORIZED
            | StatusCode::FORBIDDEN
            | StatusCode::NOT_FOUND
            | StatusCode::LOCKED => "考勤权限或该项考勤已变更，请刷新查看。",
            _ => "实时考勤状态不可用，请重试。",
        };
        Event::default()
            .event("attendance-unavailable")
            .data(json!({"status":status.as_u16(),"error":message}).to_string())
    }
}

async fn attendance_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(query): Query<AttendanceEvents>,
) -> Result<Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>> {
    let (viewer, _) = stream_viewer(&app, &headers, class, query.attendance_id.is_some()).await?;
    let signals = app.job_events.subscribe_attendance(viewer.id, class);
    let state = AttendanceStream {
        app,
        headers,
        class,
        attendance: query.attendance_id,
        user: viewer.id,
        signals,
        first: true,
        finished: false,
        next_view: None,
        access: None,
        queued: VecDeque::new(),
        snapshot_key: None,
        display_key: None,
        display_settings: None,
    };
    let events = stream::unfold(state, |mut state| async move {
        while !state.finished {
            if let Err(error) = state.signals.ensure_connected() {
                let event = state.unavailable(error);
                return Some((Ok(event), state));
            }
            if let Some(event) = state.queued.pop_front() {
                return Some((Ok(event), state));
            }
            let boundary_only = if std::mem::take(&mut state.first) {
                false
            } else {
                let wake = crate::job_events::earlier(state.next_view, state.access);
                tokio::select! {
                    biased;
                    notice = state.signals.changed() => {
                        if let Err(error) = notice {
                            let event = state.unavailable(error);
                            return Some((Ok(event), state));
                        }
                        false
                    }
                    () = sleep_until(wake) => {
                        let now = Utc::now();
                        state.attendance.is_some() && state.next_view.is_some_and(|time| time <= now)
                            && state.access.is_none_or(|time| time > now)
                    }
                }
            };
            if let Err(error) = state.fill(boundary_only).await {
                let event = state.unavailable(error);
                return Some((Ok(event), state));
            }
        }
        None
    });
    Ok(Sse::new(events).keep_alive(
        KeepAlive::new()
            .interval(std::time::Duration::from_secs(10))
            .text("keep-alive"),
    ))
}

async fn signal_attendance(tx: &mut Transaction<'_, Postgres>, class: Uuid) -> Result<()> {
    // Only an opaque scope ID crosses the PostgreSQL channel. NOTIFY is
    // delivered after the same attendance transaction (including its audit).
    sqlx::query("SELECT smartcourse_signal_scope('attendance',$1)")
        .bind(class)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn conflict() -> Error {
    Error(StatusCode::CONFLICT, "记录已更新，请刷新后重试".into())
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(body): Json<Settings>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, true).await?;
    body.validate()?;
    let mut tx = app.db.begin().await?;
    let before = event(&mut tx, class, id, true).await?;
    if body.version != Some(before.version) {
        return Err(conflict());
    }
    let network_cidr = body.network_range()?;
    if body.network_enabled {
        let config = crate::runtime_settings::load_on(&mut *tx).await?;
        crate::attendance_network::NetworkConfig::from_runtime(&config, &app.public_url)?;
    }
    // Keep the policy associated with this activity stable while rotating its
    // secret whenever the attendance conditions are changed.
    sqlx::query(
        "UPDATE attendance_sessions SET title=$2,starts_at=$3,ends_at=$4,code_enabled=$5,
         location_enabled=$6,latitude=$7,longitude=$8,code_secret=$9,
         network_enabled=$10,network_cidr=$11,
         version=version+1,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .bind(body.title.trim())
    .bind(body.starts_at)
    .bind(body.ends_at)
    .bind(body.code_enabled)
    .bind(body.location_enabled)
    .bind(body.latitude)
    .bind(body.longitude)
    .bind(secret())
    .bind(body.network_enabled)
    .bind(network_cidr)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE attendance_records SET challenge_hash=NULL,challenge_session_id=NULL,challenge_issued_at=NULL WHERE attendance_id=$1")
        .bind(id).execute(&mut *tx).await?;
    audit(
        &mut tx,
        user.id,
        class,
        "attendance_updated",
        json!({"attendance_id":id}),
    )
    .await?;
    signal_attendance(&mut tx, class).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn remove(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, true).await?;
    let mut tx = app.db.begin().await?;
    event(&mut tx, class, id, true).await?;
    sqlx::query("DELETE FROM attendance_sessions WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        user.id,
        class,
        "attendance_deleted",
        json!({"attendance_id":id}),
    )
    .await?;
    signal_attendance(&mut tx, class).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordChange {
    user_id: Uuid,
    present: bool,
    version: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    rows: Vec<RecordChange>,
}

async fn records(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(body): Json<Batch>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, true).await?;
    if body.rows.is_empty() || body.rows.len() > 5000 {
        return Err(bad("每次须提交 1 至 5000 条考勤记录"));
    }
    let mut seen = HashSet::new();
    if !body.rows.iter().all(|row| seen.insert(row.user_id)) {
        return Err(bad("考勤名单包含重复学生"));
    }
    let mut tx = app.db.begin().await?;
    event(&mut tx, class, id, true).await?;
    let ids: Vec<_> = body.rows.iter().map(|row| row.user_id).collect();
    let states: Vec<_> = body.rows.iter().map(|row| row.present).collect();
    let versions: Vec<_> = body.rows.iter().map(|row| row.version).collect();
    let updated = sqlx::query(
        "UPDATE attendance_records r SET present=c.present,source='manual',updated_at=now(),
         version=r.version+1,challenge_hash=NULL,challenge_session_id=NULL,challenge_issued_at=NULL
         FROM unnest($2::uuid[],$3::boolean[],$4::bigint[]) c(user_id,present,version)
         WHERE r.attendance_id=$1 AND r.user_id=c.user_id AND r.version=c.version",
    )
    .bind(id)
    .bind(&ids)
    .bind(&states)
    .bind(&versions)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != body.rows.len() as u64 {
        return Err(conflict());
    }
    let changes: Vec<_> = body
        .rows
        .iter()
        .map(|row| json!({"user_id":row.user_id,"present":row.present}))
        .collect();
    audit(
        &mut tx,
        user.id,
        class,
        "attendance_records_updated",
        json!({"attendance_id":id,"changes":changes}),
    )
    .await?;
    signal_attendance(&mut tx, class).await?;
    tx.commit().await?;
    Ok(Json(json!({"updated":changes.len()})))
}

async fn code(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    browser(&app, &headers, class, true).await?;
    let mut tx = app.db.begin().await?;
    let a = event(&mut tx, class, id, false).await?;
    let now = Utc::now();
    if !a.code_enabled || !a.open(now) {
        return Err(bad("动态码考勤当前未开放"));
    }
    let slot = a.slot(now);
    let elapsed = now.timestamp_millis() - a.starts_at.timestamp_millis();
    let interval = i64::from(a.rotation_seconds) * 1000;
    let refresh_after_ms = (interval - elapsed.rem_euclid(interval))
        .min((a.ends_at - now).num_milliseconds())
        .max(1);
    let current = rotating_code(&a.code_secret, slot);
    tx.commit().await?;
    Ok(Json(
        json!({"code":current,"refresh_after_ms":refresh_after_ms}),
    ))
}

#[derive(FromRow)]
struct StudentRecord {
    present: bool,
    source: Option<String>,
    challenge_hash: Option<String>,
    challenge_session_id: Option<Uuid>,
    challenge_issued_at: Option<DateTime<Utc>>,
    attempts: i32,
    attempt_window: Option<DateTime<Utc>>,
}

async fn student_record(
    tx: &mut Transaction<'_, Postgres>,
    class: Uuid,
    id: Uuid,
    user: Uuid,
) -> Result<StudentRecord> {
    sqlx::query_as(
        "SELECT r.present,r.source,r.challenge_hash,r.challenge_session_id,r.challenge_issued_at,
         r.attempts,r.attempt_window FROM attendance_records r
         JOIN members m ON m.user_id=r.user_id AND m.class_id=$1
         JOIN classes c ON c.id=m.class_id JOIN users u ON u.id=m.user_id
         WHERE r.attendance_id=$2 AND r.user_id=$3 AND m.role='student'
         AND m.status='active' AND u.enabled AND NOT c.archived AND c.deleted_at IS NULL
         FOR UPDATE OF r FOR SHARE OF m,c,u",
    )
    .bind(class)
    .bind(id)
    .bind(user)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(forbidden)
}

fn attempt_count(r: &StudentRecord, now: DateTime<Utc>) -> i32 {
    if r.attempt_window
        .is_some_and(|t| now - t < Duration::seconds(60))
    {
        r.attempts
    } else {
        0
    }
}

pub(crate) fn student_failure() -> Error {
    bad("考勤未通过，请重试或联系教师")
}

fn rate_limit() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "考勤未通过，请稍后重试或联系教师".into(),
    )
}

async fn challenge(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, false).await?;
    let mut tx = app.db.begin().await?;
    let a = event(&mut tx, class, id, false).await?;
    let r = student_record(&mut tx, class, id, user.id).await?;
    let now = Utc::now();
    if r.present {
        return Ok(Json(json!({"present":true})));
    }
    if !a.open(now)
        || (!a.code_enabled && !a.location_enabled && !a.network_enabled)
        || r.source.as_deref() == Some("manual")
    {
        return Err(student_failure());
    }
    if attempt_count(&r, now) >= 5 {
        return Err(rate_limit());
    }
    let session_id = live_session(&mut *tx, &headers, user.id).await?;
    let token = secret();
    let network_url = if a.network_enabled {
        let config = crate::runtime_settings::load_on(&mut *tx).await?;
        let config =
            crate::attendance_network::NetworkConfig::from_runtime(&config, &app.public_url)
                .map_err(|_| student_failure())?;
        Some(config.url)
    } else {
        None
    };
    sqlx::query(
        "UPDATE attendance_records SET challenge_hash=$3,challenge_session_id=$4,
         challenge_issued_at=$5 WHERE attendance_id=$1 AND user_id=$2",
    )
    .bind(id)
    .bind(user.id)
    .bind(crate::integration::hash(&token))
    .bind(session_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"challenge":token,"network_url":network_url})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Position {
    latitude: f64,
    longitude: f64,
    accuracy: f64,
    observed_at: DateTime<Utc>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Submission {
    pub challenge: String,
    pub code: Option<String>,
    pub position: Option<Position>,
}

fn location_valid(a: &Attendance, p: &Position, issued: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    coordinates(p.latitude, p.longitude)
        && p.accuracy.is_finite()
        && p.accuracy > 0.0
        && p.accuracy <= f64::from(a.max_accuracy_m)
        && p.observed_at >= issued - Duration::seconds(5)
        && p.observed_at >= now - Duration::seconds(30)
        && p.observed_at <= now + Duration::seconds(5)
        && matches!((a.latitude, a.longitude), (Some(lat), Some(lon))
            if distance_m(lat, lon, p.latitude, p.longitude) <= f64::from(a.radius_m))
}

async fn live_session<'e>(
    executor: impl sqlx::Executor<'e, Database = Postgres>,
    headers: &HeaderMap,
    user: Uuid,
) -> Result<Uuid> {
    sqlx::query_scalar(
        "SELECT id FROM sessions WHERE token=$1 AND user_id=$2 AND expires_at>clock_timestamp()",
    )
    .bind(auth::session_token(headers))
    .bind(user)
    .fetch_optional(executor)
    .await?
    .ok_or_else(student_failure)
}

async fn submit(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(body): Json<Submission>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, false).await?;
    let session = live_session(&app.db, &headers, user.id).await?;
    Ok(Json(
        record_submission(&app, class, id, user.id, session, None, body).await?,
    ))
}

pub(crate) async fn campus_submit(app: &App, ip: IpAddr, body: Submission) -> Result<Value> {
    if body.challenge.len() != 64 || !body.challenge.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(student_failure());
    }
    let hash = crate::integration::hash(&body.challenge);
    let (class, id, user, session): (Uuid, Uuid, Uuid, Uuid) = sqlx::query_as(
        "SELECT a.class_id,r.attendance_id,r.user_id,r.challenge_session_id
         FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id
         WHERE r.challenge_hash=$1 AND r.challenge_session_id IS NOT NULL
         AND a.network_enabled",
    )
    .bind(hash)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(student_failure)?;
    let identity: auth::IdentityWithExam = sqlx::query_as(
        "SELECT u.id,u.username,u.display_name,u.email,u.student_no,u.department,u.platform_role,u.avatar_asset_id,
         active_restricted_exam(u.id) AS exam, EXISTS(SELECT 1 FROM mfa_factors f WHERE f.user_id=u.id) AS has_mfa,
         cardinality(authorization_codes(u.id))>0 AS delegated,s.mfa_verified_at
         FROM users u JOIN sessions s ON s.user_id=u.id
         WHERE s.id=$1 AND s.user_id=$2 AND s.expires_at>clock_timestamp() AND u.enabled",
    )
    .bind(session)
    .bind(user)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(student_failure)?;
    if identity.exam.is_some() {
        return Err(student_failure());
    }
    let path = format!("/classes/{class}/attendance/{id}/submit");
    crate::api::session_policy(app, &identity, &path, &axum::http::Method::POST, false)
        .await
        .map_err(|_| student_failure())?;
    record_submission(app, class, id, user, session, Some(ip), body).await
}

async fn record_submission(
    app: &App,
    class: Uuid,
    id: Uuid,
    user: Uuid,
    session: Uuid,
    ip: Option<IpAddr>,
    body: Submission,
) -> Result<Value> {
    let mut tx = app.db.begin().await?;
    let a = event(&mut tx, class, id, false).await?;
    let r = student_record(&mut tx, class, id, user).await?;
    let live: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM sessions WHERE id=$1 AND user_id=$2 AND expires_at>clock_timestamp() FOR SHARE",
    )
    .bind(session)
    .bind(user)
    .fetch_optional(&mut *tx)
    .await?;
    let enabled: bool = sqlx::query_scalar("SELECT feature_enabled('attendance',$1)")
        .bind(class)
        .fetch_one(&mut *tx)
        .await?;
    if live.is_none()
        || !enabled
        || auth::restricted_exam_on(&mut tx, user).await?.is_some()
        || a.network_enabled != ip.is_some()
    {
        return Err(student_failure());
    }
    let now = Utc::now();
    if r.present {
        return Ok(json!({"present":true}));
    }
    if !a.open(now)
        || (!a.code_enabled && !a.location_enabled && !a.network_enabled)
        || r.source.as_deref() == Some("manual")
    {
        return Err(student_failure());
    }
    let count = attempt_count(&r, now);
    if count >= 5 {
        return Err(rate_limit());
    }
    let issued = r.challenge_issued_at.ok_or_else(student_failure)?;
    let challenge_hash = crate::integration::hash(&body.challenge);
    if body.challenge.len() != 64
        || r.challenge_hash.as_deref() != Some(challenge_hash.as_str())
        || r.challenge_session_id != Some(session)
        || now - issued >= Duration::seconds(90)
    {
        return Err(student_failure());
    }
    let valid_code = !a.code_enabled
        || body
            .code
            .as_deref()
            .is_some_and(|value| a.valid_code(now, value));
    let valid_location = !a.location_enabled
        || body
            .position
            .as_ref()
            .is_some_and(|p| location_valid(&a, p, issued, now));
    let mut network_valid = !a.network_enabled;
    if a.network_enabled && valid_code && valid_location {
        if let Some(ip) = ip.filter(|ip| {
            a.network_cidr
                .as_deref()
                .and_then(crate::attendance_network::NetworkRange::parse)
                .is_some_and(|range| range.contains(*ip))
        }) {
            let claim = crate::attendance_network::ip_claim(a.network_key, ip);
            let claimed = sqlx::query(
                "INSERT INTO attendance_network_claims(attendance_id,user_id,ip_hash)
                 VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(user)
            .bind(claim)
            .execute(&mut *tx)
            .await?;
            network_valid = claimed.rows_affected() == 1;
        }
    }
    let accepted = valid_code && valid_location && network_valid;
    sqlx::query(
        "UPDATE attendance_records SET attempts=$3,attempt_window=$4,
         challenge_hash=NULL,challenge_session_id=NULL,challenge_issued_at=NULL,
         present=$5,source=CASE WHEN $5 THEN 'self' ELSE source END,
         updated_at=CASE WHEN $5 THEN $6 ELSE updated_at END,
         version=version+CASE WHEN $5 THEN 1 ELSE 0 END
         WHERE attendance_id=$1 AND user_id=$2",
    )
    .bind(id)
    .bind(user)
    .bind(count + 1)
    .bind(if count == 0 {
        now
    } else {
        r.attempt_window.unwrap_or(now)
    })
    .bind(accepted)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if accepted {
        audit(
            &mut tx,
            user,
            class,
            "attendance_self_recorded",
            json!({"attendance_id":id}),
        )
        .await?;
    } else {
        audit(
            &mut tx,
            user,
            class,
            "attendance_self_rejected",
            json!({"attendance_id":id,"reason":if !valid_code {"code"} else if !valid_location {"location"} else {"network"}}),
        )
        .await?;
    }
    if accepted {
        signal_attendance(&mut tx, class).await?;
    }
    tx.commit().await?;
    if !accepted {
        return Err(student_failure());
    }
    Ok(json!({"present":true}))
}

async fn summary(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = browser(&app, &headers, class, false).await?;
    let manage = auth::class_access(&app, &user, class, true).await.is_ok();
    let only = if manage { None } else { Some(user.id) };
    let value: Value = sqlx::query_scalar(include_str!("attendance_summary.sql"))
        .bind(class)
        .bind(only)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> Attendance {
        let starts_at = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        Attendance {
            id: Uuid::nil(),
            title: "test".into(),
            starts_at,
            ends_at: starts_at + Duration::hours(1),
            code_enabled: true,
            location_enabled: true,
            network_enabled: false,
            network_cidr: None,
            network_key: Uuid::nil(),
            code_secret: "attendance-test-secret".into(),
            rotation_seconds: 7,
            latitude: Some(35.0),
            longitude: Some(139.0),
            radius_m: 100,
            max_accuracy_m: 50,
            version: 1,
        }
    }

    #[test]
    fn attendance_sse_uses_exact_display_boundaries() {
        let mut a = session();
        a.ends_at = a.starts_at + Duration::seconds(9);
        let before = a.starts_at - Duration::milliseconds(1);
        let edge = a.starts_at + Duration::seconds(7);
        let (value, next) = display_snapshot(&a, before);
        assert!(value["code"].is_null());
        assert_eq!(next, Some(a.starts_at));
        let (value, next) = display_snapshot(&a, a.starts_at);
        assert!(value["code"].as_str().is_some_and(|value| value.len() == 4));
        assert_eq!(next, Some(edge));
        assert_eq!(value["valid_until"], json!(edge));
        let (_, next) = display_snapshot(&a, edge);
        assert_eq!(next, Some(a.ends_at));
        let (value, next) = display_snapshot(&a, a.ends_at);
        assert!(value["code"].is_null());
        assert!(value["valid_until"].is_null());
        assert_eq!(next, None);
        a.code_enabled = false;
        assert_eq!(display_snapshot(&a, before).1, None);
    }

    #[test]
    fn attendance_sse_only_wakes_student_between_eligible_session_boundaries() {
        let now = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        let begin = now + Duration::seconds(7);
        let end = now + Duration::seconds(13);
        let earlier = now + Duration::seconds(1);
        let rows = json!({"items":[
            {"present":false,"source":"manual","code_enabled":true,"starts_at":earlier,"ends_at":end},
            {"present":false,"source":null,"starts_at":earlier,"ends_at":end},
            {"present":true,"source":"self","code_enabled":true,"starts_at":earlier,"ends_at":end},
            {"present":false,"source":null,"location_enabled":true,"starts_at":begin,"ends_at":end}
        ]});
        assert_eq!(next_list_boundary(&rows, now), Some(begin));
        assert_eq!(next_list_boundary(&rows, begin), Some(end));
        assert_eq!(next_list_boundary(&rows, end), None);
    }

    #[test]
    fn codes_are_unique_and_accept_only_current_and_previous_slot() {
        let a = session();
        let codes: HashSet<_> = (0..10000)
            .map(|slot| rotating_code(&a.code_secret, slot))
            .collect();
        assert_eq!(codes.len(), 10000);
        let now = a.starts_at + Duration::seconds(14);
        assert!(a.valid_code(now, &rotating_code(&a.code_secret, 2)));
        assert!(a.valid_code(now, &rotating_code(&a.code_secret, 1)));
        assert!(!a.valid_code(now, &rotating_code(&a.code_secret, 0)));
        assert!(!a.valid_code(now, "12345"));
        assert!(!a.valid_code(a.ends_at, &rotating_code(&a.code_secret, a.slot(a.ends_at))));
        assert!(!a.valid_code(
            a.starts_at - Duration::milliseconds(1),
            &rotating_code(&a.code_secret, 0)
        ));
        assert!(!a.valid_code(a.starts_at, &rotating_code(&a.code_secret, -1)));
    }

    #[test]
    fn location_requires_fresh_precise_coordinates_within_radius() {
        let a = session();
        let now = a.starts_at + Duration::seconds(10);
        let mut p = Position {
            latitude: 35.0,
            longitude: 139.0,
            accuracy: 20.0,
            observed_at: now,
        };
        assert!(location_valid(&a, &p, a.starts_at, now));
        p.accuracy = 51.0;
        assert!(!location_valid(&a, &p, a.starts_at, now));
        p.accuracy = 20.0;
        p.latitude = 35.01;
        assert!(!location_valid(&a, &p, a.starts_at, now));
        p.latitude = f64::NAN;
        assert!(!location_valid(&a, &p, a.starts_at, now));
        p.latitude = 35.0;
        p.observed_at = now - Duration::seconds(31);
        assert!(!location_valid(&a, &p, a.starts_at, now));
        assert!(distance_m(0.0, 179.9999, 0.0, -179.9999) < 25.0);
    }
}
