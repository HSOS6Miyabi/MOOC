use super::*;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::time::{sleep, timeout};

#[tokio::test]
async fn idle_wait_is_only_event_driven() {
    let (change, mut events) = watch::channel(true);
    assert!(
        timeout(Duration::from_millis(45), wake(&mut events, None))
            .await
            .is_err()
    );
    change.send_replace(true);
    assert!(wake(&mut events, None).await);
    assert!(wake(&mut events, Some(Duration::from_millis(5))).await);
    drop(change);
    assert!(!wake(&mut events, None).await);
}

async fn fixture_pool() -> PgPool {
    let dsn = std::env::var("SC_MAIL_TEST_DB").expect("explicit disposable mail fixture required");
    let url = url::Url::parse(&dsn).unwrap();
    assert_eq!(url.scheme(), "postgres");
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    assert_eq!(url.username(), "sc_mail_fixture");
    assert!(url.password().is_none() && url.query().is_none() && url.fragment().is_none());
    assert!(url.port().is_some_and(|port| port >= 49152));
    assert!(url.path().starts_with("/sc_mail_fixture_"));
    let password = std::env::var("SC_MAIL_TEST_PG_PASSWORD").expect("synthetic fixture password");
    let options = dsn.parse::<PgConnectOptions>().unwrap().password(&password);
    let db = PgPoolOptions::new()
        .max_connections(7)
        .connect_with(options)
        .await
        .unwrap();
    let marker: String = sqlx::query_scalar("SELECT purpose FROM sc_exact_disposable_mail_fixture")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(marker, "synthetic smartcourse mail queue only");
    db
}

async fn receive(events: &mut watch::Receiver<bool>) -> bool {
    timeout(Duration::from_secs(3), events.changed())
        .await
        .unwrap()
        .unwrap();
    *events.borrow_and_update()
}

async fn quiet(events: &mut watch::Receiver<bool>) {
    assert!(
        timeout(Duration::from_millis(110), events.changed())
            .await
            .is_err()
    );
}

async fn status(db: &PgPool, id: i64) -> (String, i32, Option<Uuid>) {
    sqlx::query_as(
        "SELECT email_status,email_attempts,email_lease FROM user_notifications WHERE id=$1",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .unwrap()
}

// A new, explicitly marked loopback fixture only. No real users or mail transport.
#[tokio::test]
#[ignore = "requires a dedicated local PostgreSQL fixture"]
async fn postgres_mail_transitions_are_transactional() {
    let db = fixture_pool().await;
    let user: Uuid =
        sqlx::query_scalar("SELECT id FROM users WHERE email='mail-fixture@example.invalid'")
            .fetch_one(&db)
            .await
            .unwrap();
    let (change, mut events) = watch::channel(false);
    let listen_db = db.clone();
    let listener = tokio::spawn(async move { listen(&listen_db, change).await });
    assert!(receive(&mut events).await);
    assert_eq!(next_ready(&db).await.unwrap(), None);

    // SMTP metadata/no-op, ordinary read state, scheduler heartbeats and
    // application achievements are deliberately not a mail queue signal.
    sqlx::query("INSERT INTO system_settings(key,value) VALUES ('features','{}')")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE scheduled_tasks SET last_finished_at=now() WHERE task_key='mail_delivery'")
        .execute(&db)
        .await
        .unwrap();
    quiet(&mut events).await;
    let mut tx = db.begin().await.unwrap();
    sqlx::query("INSERT INTO system_settings(key,value) VALUES ('smtp','{\"enabled\":true}')")
        .execute(&mut *tx)
        .await
        .unwrap();
    quiet(&mut events).await;
    tx.commit().await.unwrap();
    assert!(receive(&mut events).await);
    sqlx::query("UPDATE system_settings SET value=value,updated_at=now() WHERE key='smtp'")
        .execute(&db)
        .await
        .unwrap();
    quiet(&mut events).await;

    let mut tx = db.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO user_notifications(user_id,event_key,kind,title,body,email_status)
         VALUES($1,'rollback','announcement','fixture','fixture','pending')",
    )
    .bind(user)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.rollback().await.unwrap();
    quiet(&mut events).await;
    assert_eq!(next_ready(&db).await.unwrap(), None);

    let mut tx = db.begin().await.unwrap();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO user_notifications(user_id,event_key,kind,title,body,email_status,email_available_at)
         VALUES($1,'future','announcement','fixture','fixture','pending',now()+interval '2 seconds')
         RETURNING id",
    ).bind(user).fetch_one(&mut *tx).await.unwrap();
    quiet(&mut events).await;
    tx.commit().await.unwrap();
    assert!(receive(&mut events).await);
    let deadline = next_ready(&db).await.unwrap().unwrap();
    assert!(!deadline.is_zero() && deadline <= Duration::from_secs(2));
    assert!(claim(&db, Uuid::new_v4()).await.unwrap().is_none());
    assert!(wake(&mut events, Some(deadline + Duration::from_millis(10))).await);
    // Known contention must wait for an unrelated releasing transaction even
    // though a rollback cannot notify, without stealing the row meanwhile.
    let mut row_lock = db.begin().await.unwrap();
    sqlx::query("SELECT id FROM user_notifications WHERE id=$1 FOR UPDATE")
        .bind(id)
        .execute(&mut *row_lock)
        .await
        .unwrap();
    assert!(claim(&db, Uuid::new_v4()).await.unwrap().is_none());
    assert_eq!(next_ready(&db).await.unwrap(), Some(Duration::ZERO));
    let unlock_db = db.clone();
    let pending = tokio::spawn(async move { wait_for_due_unlock(&unlock_db).await.unwrap() });
    sleep(Duration::from_millis(100)).await;
    assert!(!pending.is_finished());
    row_lock.rollback().await.unwrap();
    timeout(Duration::from_secs(1), pending)
        .await
        .unwrap()
        .unwrap();

    let lease1 = Uuid::new_v4();
    let lease2 = Uuid::new_v4();
    let (a, b) = tokio::join!(claim(&db, lease1), claim(&db, lease2));
    let lease = match (a.unwrap(), b.unwrap()) {
        (Some(row), None) if row.0 == id => lease1,
        (None, Some(row)) if row.0 == id => lease2,
        result => panic!("one lease expected, got {result:?}"),
    };
    assert_eq!(status(&db, id).await, ("sending".into(), 1, Some(lease)));
    let delay = next_ready(&db).await.unwrap().unwrap();
    assert!(delay > Duration::from_secs(110) && delay <= Duration::from_secs(120));
    quiet(&mut events).await;

    finish(&db, id, Uuid::new_v4(), "sent").await.unwrap(); // stale lease cannot mutate
    assert_eq!(status(&db, id).await, ("sending".into(), 1, Some(lease)));
    finish(&db, id, lease, "pending").await.unwrap();
    assert!(receive(&mut events).await); // earlier retry than stranded lease
    assert_eq!(status(&db, id).await, ("pending".into(), 1, None));
    let delay = next_ready(&db).await.unwrap().unwrap();
    assert!(delay > Duration::from_secs(50) && delay <= Duration::from_secs(60));

    sqlx::query("UPDATE user_notifications SET email_status='sending',email_attempts=5,email_available_at=now()-interval '1 second',email_lease=$2 WHERE id=$1")
        .bind(id).bind(Uuid::new_v4()).execute(&db).await.unwrap();
    assert!(receive(&mut events).await);
    assert_eq!(next_ready(&db).await.unwrap(), Some(Duration::ZERO));
    assert!(claim(&db, Uuid::new_v4()).await.unwrap().is_none());
    assert_eq!(finalize_expired(&db).await.unwrap(), 1);
    assert_eq!(status(&db, id).await, ("failed".into(), 5, None));
    quiet(&mut events).await;
    assert_eq!(next_ready(&db).await.unwrap(), None);
    listener.abort();
    assert!(listener.await.unwrap_err().is_cancelled());
    db.close().await;
}

// The supplied server must be a disposable loopback STARTTLS fixture with a
// synthetic trust root in CURL_CA_BUNDLE, never a real SMTP account.
#[tokio::test]
#[ignore = "requires a dedicated local SMTP STARTTLS fixture"]
async fn sends_real_synthetic_multipart_smtp() {
    let port: u16 = std::env::var("SC_MAIL_TEST_SMTP_PORT")
        .unwrap()
        .parse()
        .unwrap();
    assert!(port >= 49152);
    let config = Config {
        enabled: true,
        url: format!("smtp://127.0.0.1:{port}"),
        from: "noreply@example.invalid".into(),
        ..Config::default()
    };
    config.validate().unwrap();
    let message = crate::managed_templates::MailContent {
        subject: "合成通知 fixture".into(),
        plain: "synthetic plain only".into(),
        html: "<p>synthetic html only</p>".into(),
    };
    send(&config, "mail-fixture@example.invalid", &message)
        .await
        .unwrap();
}
