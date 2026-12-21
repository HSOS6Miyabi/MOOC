use crate::{
    App, auth,
    domain::{Error, Result},
};
use axum::http::{HeaderMap, StatusCode};
use chrono::{DateTime, Utc};
use sqlx::{PgPool, postgres::PgListener};
use std::{
    collections::HashMap,
    future::pending,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};
use tokio::sync::{broadcast, watch};
use uuid::Uuid;

pub(crate) const CHANNEL: &str = "smartcourse_job_event_v1";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SecurityJobAlertSignal {
    Failed(Uuid),
    Reconcile,
}
type Signal = watch::Sender<()>;
type Topics = Arc<Mutex<HashMap<Uuid, Weak<Signal>>>>;

#[derive(Clone, Copy, Default)]
struct Connection {
    epoch: u64,
    listening: bool,
}

#[derive(Clone)]
pub(crate) struct Hub {
    connection: watch::Sender<Connection>,
    users: Topics,
    jobs: Topics,
    attempts: Topics,
    attendance: Topics,
    assessments: Topics,
    workspace: Topics,
    insights: Topics,
    assets: Topics,
    notifications: Topics,
    admin_alerts: Signal,
    security_job_alerts: broadcast::Sender<SecurityJobAlertSignal>,
    admin_scheduler: Signal,
    admin_knowledge: Signal,
    encoders: Signal,
    branding: Signal,
    features: Signal,
    access_policy: Signal,
    jobs_policy: Signal,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            connection: watch::channel(Connection::default()).0,
            users: Topics::default(),
            jobs: Topics::default(),
            attempts: Topics::default(),
            attendance: Topics::default(),
            assessments: Topics::default(),
            workspace: Topics::default(),
            insights: Topics::default(),
            assets: Topics::default(),
            notifications: Topics::default(),
            admin_alerts: watch::channel(()).0,
            security_job_alerts: broadcast::channel(128).0,
            admin_scheduler: watch::channel(()).0,
            admin_knowledge: watch::channel(()).0,
            encoders: watch::channel(()).0,
            branding: watch::channel(()).0,
            features: watch::channel(()).0,
            access_policy: watch::channel(()).0,
            jobs_policy: watch::channel(()).0,
        }
    }
}

pub(crate) struct Signals {
    connection: watch::Receiver<Connection>,
    epoch: u64,
    access_policy: watch::Receiver<()>,
    jobs_policy: Option<watch::Receiver<()>>,
    user: Subscription,
    job: Option<Subscription>,
    attempt: Option<Subscription>,
    attendance: Option<Subscription>,
    domain_topic: Option<Subscription>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SiteSignal {
    Notifications,
    AdminAlerts,
    AdminScheduler,
    AdminKnowledge,
    Encoders,
    Branding,
    Features,
}

// Separate topic receivers keep a commit that changes both Branding and Features
// from overwriting one cache invalidation with the other.
pub(crate) struct SiteSignals {
    connection: watch::Receiver<Connection>,
    epoch: u64,
    notifications: Subscription,
    admin_alerts: Option<watch::Receiver<()>>,
    admin_scheduler: Option<watch::Receiver<()>>,
    admin_knowledge: Option<watch::Receiver<()>>,
    encoders: watch::Receiver<()>,
    branding: watch::Receiver<()>,
    features: watch::Receiver<()>,
}

impl SiteSignals {
    pub(crate) fn ensure_connected(&self) -> Result<()> {
        let connection = *self.connection.borrow();
        if connection.listening && connection.epoch == self.epoch {
            Ok(())
        } else {
            Err(unavailable())
        }
    }

    pub(crate) async fn changed(&mut self) -> Result<SiteSignal> {
        self.ensure_connected()?;
        let signal = tokio::select! {
            _ = self.connection.changed() => return Err(unavailable()),
            _ = self.notifications.receiver.changed() => SiteSignal::Notifications,
            _ = wait_topic(self.admin_alerts.as_mut()) => SiteSignal::AdminAlerts,
            _ = wait_topic(self.admin_scheduler.as_mut()) => SiteSignal::AdminScheduler,
            _ = wait_topic(self.admin_knowledge.as_mut()) => SiteSignal::AdminKnowledge,
            _ = self.encoders.changed() => SiteSignal::Encoders,
            _ = self.branding.changed() => SiteSignal::Branding,
            _ = self.features.changed() => SiteSignal::Features,
        };
        self.ensure_connected()?;
        Ok(signal)
    }
}

struct Subscription {
    topics: Topics,
    key: Uuid,
    sender: Arc<Signal>,
    receiver: watch::Receiver<()>,
}

impl Subscription {
    fn new(topics: &Topics, key: Uuid) -> Self {
        let mut entries = topics.lock().expect("job event topics lock poisoned");
        let sender = entries
            .get(&key)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                let sender = Arc::new(watch::channel(()).0);
                entries.insert(key, Arc::downgrade(&sender));
                sender
            });
        let receiver = sender.subscribe();
        Self {
            topics: topics.clone(),
            key,
            sender,
            receiver,
        }
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        let mut entries = self.topics.lock().expect("job event topics lock poisoned");
        if Arc::strong_count(&self.sender) == 1 {
            entries.remove(&self.key);
        }
    }
}

fn notify_topic(topics: &Topics, key: Uuid) {
    // Keep the topic lock while looking up/using a borrowed weak handle to
    // serialize detach/subscribe. A watch signal coalesces multiple commits.
    let entries = topics.lock().expect("job event topics lock poisoned");
    if let Some(sender) = entries.get(&key).and_then(Weak::upgrade) {
        sender.send_replace(());
    }
}

fn unavailable() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "状态推送暂不可用，请稍后重试".into(),
    )
}

async fn wait_topic<T>(receiver: Option<&mut watch::Receiver<T>>) {
    match receiver {
        Some(receiver) => {
            let _ = receiver.changed().await;
        }
        None => pending().await,
    }
}

impl Signals {
    pub(crate) fn ensure_connected(&self) -> Result<()> {
        let connection = *self.connection.borrow();
        if connection.listening && connection.epoch == self.epoch {
            Ok(())
        } else {
            Err(unavailable())
        }
    }

    pub(crate) async fn changed(&mut self) -> Result<()> {
        self.ensure_connected()?;
        tokio::select! {
            biased;
            _ = self.connection.changed() => (),
            _ = self.access_policy.changed() => (),
            _ = wait_topic(self.jobs_policy.as_mut()) => (),
            _ = self.user.receiver.changed() => (),
            _ = wait_topic(self.job.as_mut().map(|sub| &mut sub.receiver)) => (),
            _ = wait_topic(self.attempt.as_mut().map(|sub| &mut sub.receiver)) => (),
            _ = wait_topic(self.attendance.as_mut().map(|sub| &mut sub.receiver)) => (),
            _ = wait_topic(self.domain_topic.as_mut().map(|sub| &mut sub.receiver)) => (),
        }
        self.ensure_connected()
    }
}

impl Hub {
    fn subscribe(&self, user: Uuid, job: Option<Uuid>, attempt: Option<Uuid>) -> Signals {
        let connection = self.connection.subscribe();
        let epoch = connection.borrow().epoch;
        Signals {
            connection,
            epoch,
            access_policy: self.access_policy.subscribe(),
            jobs_policy: job.map(|_| self.jobs_policy.subscribe()),
            user: Subscription::new(&self.users, user),
            job: job.map(|id| Subscription::new(&self.jobs, id)),
            attempt: attempt.map(|id| Subscription::new(&self.attempts, id)),
            attendance: None,
            domain_topic: None,
        }
    }

    pub(crate) fn subscribe_access(&self, user_id: Uuid) -> Signals {
        self.subscribe(user_id, None, None)
    }

    pub(crate) fn subscribe_job(&self, user_id: Uuid, job: Uuid, attempt: Option<Uuid>) -> Signals {
        self.subscribe(user_id, Some(job), attempt)
    }

    pub(crate) fn subscribe_attendance(&self, user_id: Uuid, class: Uuid) -> Signals {
        let mut signals = self.subscribe_access(user_id);
        signals.jobs_policy = Some(self.jobs_policy.subscribe());
        signals.attendance = Some(Subscription::new(&self.attendance, class));
        signals
    }

    fn subscribe_domain(&self, user_id: Uuid, topics: &Topics, object: Uuid) -> Signals {
        let mut signals = self.subscribe_access(user_id);
        signals.jobs_policy = Some(self.jobs_policy.subscribe());
        signals.domain_topic = Some(Subscription::new(topics, object));
        signals
    }

    pub(crate) fn subscribe_attempt(
        &self,
        user_id: Uuid,
        attempt: Uuid,
        assessment: Uuid,
    ) -> Signals {
        let mut signals = self.subscribe_domain(user_id, &self.assessments, assessment);
        signals.attempt = Some(Subscription::new(&self.attempts, attempt));
        signals
    }

    pub(crate) fn subscribe_workspace(&self, user_id: Uuid) -> Signals {
        self.subscribe_domain(user_id, &self.workspace, user_id)
    }

    pub(crate) fn subscribe_insights(&self, user_id: Uuid, class: Uuid) -> Signals {
        self.subscribe_domain(user_id, &self.insights, class)
    }

    pub(crate) fn subscribe_asset(&self, user_id: Uuid, source_asset: Uuid) -> Signals {
        self.subscribe_domain(user_id, &self.assets, source_asset)
    }

    // is_admin is the authenticated platform role, not a client parameter.
    // The caller must enforce current role/exam policy again before sending.
    pub(crate) fn subscribe_site(&self, user_id: Uuid, is_admin: bool) -> SiteSignals {
        let connection = self.connection.subscribe();
        let epoch = connection.borrow().epoch;
        SiteSignals {
            connection,
            epoch,
            notifications: Subscription::new(&self.notifications, user_id),
            admin_alerts: is_admin.then(|| self.admin_alerts.subscribe()),
            admin_scheduler: is_admin.then(|| self.admin_scheduler.subscribe()),
            admin_knowledge: is_admin.then(|| self.admin_knowledge.subscribe()),
            encoders: self.encoders.subscribe(),
            branding: self.branding.subscribe(),
            features: self.features.subscribe(),
        }
    }

    pub(crate) fn subscribe_security_job_alerts(
        &self,
    ) -> broadcast::Receiver<SecurityJobAlertSignal> {
        self.security_job_alerts.subscribe()
    }

    pub(crate) fn notify(&self, payload: &str) {
        match payload {
            "access_policy" => {
                self.access_policy.send_replace(());
            }
            "jobs_policy" => {
                self.jobs_policy.send_replace(());
            }
            "admin_alerts" => {
                self.admin_alerts.send_replace(());
            }
            "security_job_alert_policy" => {
                let _ = self
                    .security_job_alerts
                    .send(SecurityJobAlertSignal::Reconcile);
            }
            "admin_scheduler" => {
                self.admin_scheduler.send_replace(());
            }
            "admin_knowledge" => {
                self.admin_knowledge.send_replace(());
            }
            "encoders" => {
                self.encoders.send_replace(());
            }
            "branding" => {
                self.branding.send_replace(());
            }
            "features" => {
                self.features.send_replace(());
            }
            _ => {
                let Some((kind, id)) = payload.split_once(':') else {
                    return;
                };
                let Ok(id) = Uuid::parse_str(id) else { return };
                match kind {
                    "job" => notify_topic(&self.jobs, id),
                    "security_job_failed" => {
                        let _ = self
                            .security_job_alerts
                            .send(SecurityJobAlertSignal::Failed(id));
                    }
                    "user" => notify_topic(&self.users, id),
                    "attempt" => notify_topic(&self.attempts, id),
                    "attendance" => notify_topic(&self.attendance, id),
                    "assessment" => notify_topic(&self.assessments, id),
                    "workspace" => notify_topic(&self.workspace, id),
                    "insights" => notify_topic(&self.insights, id),
                    "asset" => notify_topic(&self.assets, id),
                    "notification" => notify_topic(&self.notifications, id),
                    _ => (),
                }
            }
        }
    }

    async fn connect(db: &PgPool) -> sqlx::Result<PgListener> {
        let mut listener = PgListener::connect_with(db).await?;
        // Do not silently re-LISTEN across a gap: existing clients must close
        // and re-authenticate with a new state snapshot.
        listener.eager_reconnect(false);
        listener.listen(CHANNEL).await?;
        Ok(listener)
    }

    pub(crate) fn set_listening(&self, listening: bool) {
        self.connection.send_modify(|state| {
            if !listening {
                state.epoch = state.epoch.wrapping_add(1);
            }
            state.listening = listening;
        });
        if listening {
            let _ = self
                .security_job_alerts
                .send(SecurityJobAlertSignal::Reconcile);
        }
    }

    pub(crate) async fn start(&self, db: PgPool) -> sqlx::Result<tokio::task::JoinHandle<()>> {
        let mut listener = Self::connect(&db).await?;
        self.set_listening(true);
        let hub = self.clone();
        let task = tokio::spawn(async move {
            loop {
                match listener.try_recv().await {
                    Ok(Some(note)) => hub.notify(note.payload()),
                    Ok(None) | Err(_) => {
                        hub.set_listening(false);
                        drop(listener);
                        if db.is_closed() {
                            return;
                        }
                        tracing::warn!("state notification listener disconnected");
                        let mut delay = Duration::from_millis(250);
                        listener = loop {
                            tokio::time::sleep(delay).await;
                            match Self::connect(&db).await {
                                Ok(listener) => break listener,
                                Err(_) if db.is_closed() => return,
                                Err(_) => delay = (delay * 2).min(Duration::from_secs(10)),
                            }
                        };
                        hub.set_listening(true);
                    }
                }
            }
        });
        Ok(task)
    }
}

// All values remain server-side. Re-check the exact caller's policy on the
// real calendar edge rather than performing idle auth queries at an interval.
pub(crate) async fn access_deadline(
    app: &App,
    headers: &HeaderMap,
    user_id: Uuid,
) -> Result<Option<DateTime<Utc>>> {
    let credential_deadline: Option<DateTime<Utc>> = if headers.contains_key("authorization") {
        let hash = headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
            .map(|(_, token)| crate::integration::hash(token))
            .ok_or_else(unavailable)?;
        sqlx::query_scalar(
            "SELECT LEAST(expires_at, created_at + make_interval(days => COALESCE((SELECT (value->>'token_max_days')::integer FROM system_settings WHERE key='security'),90))) \
             FROM integration_tokens WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL",
        )
        .bind(hash)
        .bind(user_id)
        .fetch_optional(&app.db)
        .await?
    } else {
        sqlx::query_scalar("SELECT expires_at FROM sessions WHERE token=$1 AND user_id=$2")
            .bind(auth::session_token(headers))
            .bind(user_id)
            .fetch_optional(&app.db)
            .await?
    };
    let credential_deadline =
        credential_deadline.ok_or_else(|| Error(StatusCode::UNAUTHORIZED, "请先登录".into()))?;
    let (next_exam_change, db_now): (Option<DateTime<Utc>>, DateTime<Utc>) = sqlx::query_as(
        r#"SELECT (SELECT min(boundary) FROM (
              SELECT candidate.boundary
                FROM secure_exams s
                JOIN secure_exam_participants p ON p.policy_id=s.id AND p.user_id=$1
                JOIN assessments a ON a.id=s.assessment_id
                JOIN members m ON m.class_id=a.class_id AND m.user_id=$1 AND m.status='active'
                CROSS JOIN LATERAL (VALUES (s.starts_at), (s.ends_at)) AS candidate(boundary)
               WHERE s.enabled AND a.mode='exam' AND a.published AND NOT a.deleted
              UNION ALL
              SELECT t.deadline
                FROM attempts t JOIN assessments a ON a.id=t.assessment_id
               WHERE t.user_id=$1 AND t.status='working' AND a.mode='exam' AND NOT a.deleted
                 AND a.config->'restrict_browser' IS DISTINCT FROM 'false'::jsonb
            ) AS boundaries WHERE boundary > now()), now()"#,
    )
    .bind(user_id)
    .fetch_one(&app.db)
    .await?;
    let next = next_exam_change.map_or(credential_deadline, |edge| edge.min(credential_deadline));
    // Convert the database's time basis to the local time basis so minor clock
    // skew cannot create an immediate, repeated deadline probe.
    Ok(Some(
        Utc::now() + (next - db_now).max(chrono::Duration::zero()),
    ))
}

pub(crate) fn earlier(
    left: Option<DateTime<Utc>>,
    right: Option<DateTime<Utc>>,
) -> Option<DateTime<Utc>> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.min(right)),
        (one, None) | (None, one) => one,
    }
}

pub(crate) async fn wait(signals: &mut Signals, edge: Option<DateTime<Utc>>) -> Result<()> {
    match edge {
        Some(edge) => {
            let duration = (edge - Utc::now()).to_std().unwrap_or(Duration::ZERO);
            tokio::select! {
                biased;
                update = signals.changed() => update,
                _ = tokio::time::sleep(duration) => signals.ensure_connected(),
            }
        }
        None => signals.changed().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn subscriptions_are_targeted_and_released() {
        let hub = Hub::default();
        hub.set_listening(true);
        let user = Uuid::new_v4();
        let job = Uuid::new_v4();
        let attempt = Uuid::new_v4();
        let mut access = hub.subscribe_access(user);
        let class = Uuid::new_v4();
        let mut attendance = hub.subscribe_attendance(user, class);
        hub.notify(&format!("attendance:{class}"));
        assert!(attendance.changed().now_or_never().unwrap().is_ok());
        assert!(access.changed().now_or_never().is_none());
        let mut specific = hub.subscribe_job(user, job, Some(attempt));
        hub.notify(&format!("job:{}", Uuid::new_v4()));
        assert!(specific.changed().now_or_never().is_none());
        hub.notify(&format!("job:{job}"));
        assert!(specific.changed().now_or_never().unwrap().is_ok());
        assert!(access.changed().now_or_never().is_none());
        hub.notify("jobs_policy");
        assert!(specific.changed().now_or_never().unwrap().is_ok());
        assert!(access.changed().now_or_never().is_none());
        hub.notify(&format!("user:{user}"));
        assert!(specific.changed().now_or_never().unwrap().is_ok());
        assert!(access.changed().now_or_never().unwrap().is_ok());
        drop(specific);
        assert!(hub.jobs.lock().unwrap().is_empty());
        assert!(hub.attempts.lock().unwrap().is_empty());
        drop(access);
        drop(attendance);
        assert!(hub.attendance.lock().unwrap().is_empty());
        assert!(hub.users.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn repeated_disconnects_reclaim_topics_while_shared_subscribers_remain_live() {
        let hub = Hub::default();
        hub.set_listening(true);
        let shared_user = Uuid::new_v4();
        let shared_asset = Uuid::new_v4();
        let mut remaining = hub.subscribe_asset(shared_user, shared_asset);

        for _ in 0..256 {
            let shared = hub.subscribe_asset(shared_user, shared_asset);
            let transient = hub.subscribe_asset(Uuid::new_v4(), Uuid::new_v4());
            drop(shared);
            drop(transient);
            assert_eq!(hub.users.lock().unwrap().len(), 1);
            assert_eq!(hub.assets.lock().unwrap().len(), 1);
        }

        hub.notify(&format!("asset:{shared_asset}"));
        assert!(remaining.changed().now_or_never().unwrap().is_ok());
        drop(remaining);
        assert!(hub.users.lock().unwrap().is_empty());
        assert!(hub.assets.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn existing_streams_do_not_survive_a_listen_gap() {
        let hub = Hub::default();
        hub.set_listening(true);
        let user = Uuid::new_v4();
        let mut old = hub.subscribe_access(user);
        hub.set_listening(false);
        hub.set_listening(true);
        assert!(old.changed().await.is_err());
        assert!(hub.subscribe_access(user).ensure_connected().is_ok());
    }

    #[tokio::test]
    async fn domain_topics_are_keyed_and_keep_the_existing_authorization_signals() {
        let hub = Hub::default();
        hub.set_listening(true);
        let user = Uuid::new_v4();
        let class_or_asset = Uuid::new_v4();
        let attempt = Uuid::new_v4();
        let assessment = Uuid::new_v4();
        let mut grades = hub.subscribe_attempt(user, attempt, assessment);
        let mut workspace = hub.subscribe_workspace(user);
        let mut insights = hub.subscribe_insights(user, class_or_asset);
        let mut asset = hub.subscribe_asset(user, class_or_asset);
        let mut access = hub.subscribe_access(user);
        hub.notify(&format!("assessment:{assessment}"));
        assert!(grades.changed().now_or_never().unwrap().is_ok());
        hub.notify(&format!("attempt:{attempt}"));
        assert!(grades.changed().now_or_never().unwrap().is_ok());
        hub.notify(&format!("workspace:{}", Uuid::new_v4()));
        assert!(workspace.changed().now_or_never().is_none());
        hub.notify(&format!("workspace:{user}"));
        assert!(workspace.changed().now_or_never().unwrap().is_ok());
        hub.notify(&format!("insights:{class_or_asset}"));
        assert!(insights.changed().now_or_never().unwrap().is_ok());
        assert!(asset.changed().now_or_never().is_none());
        hub.notify(&format!("asset:{class_or_asset}"));
        assert!(asset.changed().now_or_never().unwrap().is_ok());
        assert!(insights.changed().now_or_never().is_none());
        assert!(access.changed().now_or_never().is_none());
        hub.notify(&format!("user:{user}"));
        for stream in [
            &mut grades,
            &mut workspace,
            &mut insights,
            &mut asset,
            &mut access,
        ] {
            assert!(stream.changed().now_or_never().unwrap().is_ok());
        }
        drop(grades);
        drop(workspace);
        drop(insights);
        drop(asset);
        assert!(hub.assessments.lock().unwrap().is_empty());
        assert!(hub.workspace.lock().unwrap().is_empty());
        assert!(hub.insights.lock().unwrap().is_empty());
        assert!(hub.assets.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn site_topics_do_not_cross_user_role_or_access_stream_boundary() {
        let hub = Hub::default();
        hub.set_listening(true);
        let alice = Uuid::new_v4();
        let bob = Uuid::new_v4();
        let mut alice_only = hub.subscribe_site(alice, false);
        let mut bob_admin = hub.subscribe_site(bob, true);
        let mut plain_access = hub.subscribe_access(alice);
        hub.notify(&format!("notification:{alice}"));
        assert_eq!(
            alice_only.changed().await.unwrap(),
            SiteSignal::Notifications
        );
        assert!(bob_admin.changed().now_or_never().is_none());
        assert!(plain_access.changed().now_or_never().is_none());
        hub.notify("admin_alerts");
        assert_eq!(bob_admin.changed().await.unwrap(), SiteSignal::AdminAlerts);
        assert!(alice_only.changed().now_or_never().is_none());
        hub.notify("branding");
        hub.notify("features");
        let first = alice_only.changed().await.unwrap();
        let second = alice_only.changed().await.unwrap();
        assert!(matches!(
            (first, second),
            (SiteSignal::Branding, SiteSignal::Features)
                | (SiteSignal::Features, SiteSignal::Branding)
        ));
        assert!(plain_access.changed().now_or_never().is_none());
        hub.set_listening(false);
        hub.set_listening(true);
        assert!(alice_only.changed().await.is_err());
        assert!(bob_admin.changed().await.is_err());
    }

    #[tokio::test]
    async fn operational_domains_are_independent_and_admin_only_except_encoders() {
        let hub = Hub::default();
        hub.set_listening(true);
        let mut member = hub.subscribe_site(Uuid::new_v4(), false);
        let mut admin = hub.subscribe_site(Uuid::new_v4(), true);
        for (topic, expected) in [
            ("admin_scheduler", SiteSignal::AdminScheduler),
            ("admin_knowledge", SiteSignal::AdminKnowledge),
            ("admin_alerts", SiteSignal::AdminAlerts),
        ] {
            hub.notify(topic);
            assert_eq!(admin.changed().await.unwrap(), expected);
            assert!(member.changed().now_or_never().is_none());
        }
        hub.notify("encoders");
        assert_eq!(admin.changed().await.unwrap(), SiteSignal::Encoders);
        assert_eq!(member.changed().await.unwrap(), SiteSignal::Encoders);
    }

    #[tokio::test]
    #[ignore = "requires the deliberately marked disposable loopback PostgreSQL fixture"]
    async fn site_signals_real_postgres() {
        use std::time::Duration;
        let dsn = std::env::var("SMARTCOURSE_SYNTHETIC_SITE_EVENT_DB").expect("isolated test DSN");
        let url = url::Url::parse(&dsn).expect("valid specified fixture DSN");
        assert_eq!(url.scheme(), "postgres");
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        assert_eq!(url.username(), "sc_site_fixture");
        assert!(url.password().is_none() && url.query().is_none() && url.fragment().is_none());
        assert!(url.port().is_some_and(|port| port >= 49152));
        assert!(url.path().starts_with("/sc_site_fixture_"));
        let db = sqlx::postgres::PgPoolOptions::new()
            .max_connections(5)
            .connect(&dsn)
            .await
            .unwrap();
        let marker: String =
            sqlx::query_scalar("SELECT purpose FROM sc_exact_disposable_site_fixture")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(marker, "synthetic smartcourse site notifications only");
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let hub = Hub::default();
        hub.start(db.clone()).await.unwrap();
        let alice = Uuid::new_v4();
        let bob = Uuid::new_v4();
        let admin = Uuid::new_v4();
        for (id, role) in [(alice, "student"), (bob, "student"), (admin, "admin")] {
            sqlx::query("INSERT INTO users(id,username,display_name,platform_role) VALUES($1,$2,'synthetic',$3)")
                .bind(id).bind(format!("site-{id}")).bind(role).execute(&db).await.unwrap();
        }
        let mut first = hub.subscribe_site(alice, false);
        let mut second = hub.subscribe_site(bob, false);
        let mut staff = hub.subscribe_site(admin, true);
        let mut access = hub.subscribe_access(alice);
        async fn next(sub: &mut SiteSignals) -> SiteSignal {
            tokio::time::timeout(Duration::from_secs(3), sub.changed())
                .await
                .unwrap()
                .unwrap()
        }
        async fn quiet(sub: &mut SiteSignals) {
            assert!(
                tokio::time::timeout(Duration::from_millis(150), sub.changed())
                    .await
                    .is_err()
            );
        }
        let mut tx = db.begin().await.unwrap();
        sqlx::query("INSERT INTO user_notifications(user_id,event_key,kind,title,body) VALUES($1,'fixture:new','announcement','synthetic title','synthetic private body')")
            .bind(alice).execute(&mut *tx).await.unwrap();
        quiet(&mut first).await;
        tx.commit().await.unwrap();
        assert_eq!(next(&mut first).await, SiteSignal::Notifications);
        quiet(&mut second).await;
        quiet(&mut staff).await;
        sqlx::query(
            "UPDATE user_notifications SET email_status='sent',read_at=read_at WHERE user_id=$1",
        )
        .bind(alice)
        .execute(&db)
        .await
        .unwrap();
        quiet(&mut first).await;
        sqlx::query("UPDATE user_notifications SET read_at=now() WHERE user_id=$1")
            .bind(alice)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(next(&mut first).await, SiteSignal::Notifications);

        sqlx::query("INSERT INTO security_alerts(kind,dedup_key,message) VALUES('fixture','site-smoke','synthetic alert body')")
            .execute(&db).await.unwrap();
        assert_eq!(next(&mut staff).await, SiteSignal::AdminAlerts);
        quiet(&mut first).await;
        sqlx::query("UPDATE security_alerts SET last_seen=now() WHERE dedup_key='site-smoke'")
            .execute(&db)
            .await
            .unwrap();
        quiet(&mut staff).await;

        sqlx::query("INSERT INTO system_settings(key,value) VALUES('runtime','{\"SYNTHETIC_OTHER_SETTING\":\"unused\"}') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")
            .execute(&db).await.unwrap();
        quiet(&mut first).await;
        sqlx::query("INSERT INTO system_settings(key,value) VALUES('features','{\"workspace\":true}') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")
            .execute(&db).await.unwrap();
        quiet(&mut first).await;
        let mut tx = db.begin().await.unwrap();
        sqlx::query("UPDATE system_settings SET value=value||'{\"SITE_NAME\":\"Synthetic name\"}'::jsonb WHERE key='runtime'")
            .execute(&mut *tx).await.unwrap();
        sqlx::query("UPDATE system_settings SET value=value||'{\"workspace\":false}'::jsonb WHERE key='features'")
            .execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        let signals = (next(&mut first).await, next(&mut first).await);
        assert!(matches!(
            signals,
            (SiteSignal::Branding, SiteSignal::Features)
                | (SiteSignal::Features, SiteSignal::Branding)
        ));
        let signals = (next(&mut second).await, next(&mut second).await);
        assert!(matches!(
            signals,
            (SiteSignal::Branding, SiteSignal::Features)
                | (SiteSignal::Features, SiteSignal::Branding)
        ));
        // Normal access subscribers do not receive the separate site cache contract.
        assert!(
            tokio::time::timeout(Duration::from_millis(150), access.changed())
                .await
                .is_err()
        );
        db.close().await;
    }
}
