use crate::{
    App,
    domain::{Result, bad},
};
use axum::{Json, extract::State, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgListener};
use std::{io::Write, sync::Arc, time::Duration};
use tokio::{io::AsyncWriteExt, sync::watch};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize)]
struct Config {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    url: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    from: String,
}

async fn load(app: &App) -> Result<Config> {
    let value: Option<Value> =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='smtp'")
            .fetch_optional(&app.db)
            .await?;
    value
        .map(|value| serde_json::from_value(value).map_err(|_| bad("SMTP 配置无效")))
        .transpose()
        .map(|v| v.unwrap_or_default())
}

pub(crate) fn address(value: &str) -> bool {
    value.len() <= 254
        && value.is_ascii()
        && value.split_once('@').is_some_and(|(local, host)| {
            !local.is_empty()
                && local.len() <= 64
                && !local.starts_with('.')
                && !local.ends_with('.')
                && !local.contains("..")
                && local
                    .bytes()
                    .all(|v| v.is_ascii_alphanumeric() || b".+_-%".contains(&v))
                && host.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|v| v.is_ascii_alphanumeric() || v == b'-')
                })
        })
}

impl Config {
    fn validate(&self) -> Result<()> {
        if !self.enabled && self.url.is_empty() && self.from.is_empty() {
            return Ok(());
        }
        let url = url::Url::parse(&self.url).map_err(|_| bad("SMTP 地址无效"))?;
        if !["smtp", "smtps"].contains(&url.scheme())
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !["", "/"].contains(&url.path())
            || !address(&self.from)
            || self.username.contains(':')
            || [&self.url, &self.username, &self.password]
                .iter()
                .any(|v| v.len() > 4096 || v.chars().any(char::is_control))
        {
            return Err(bad("SMTP 地址、账号或发件人格式无效"));
        }
        Ok(())
    }

    fn public(&self) -> Value {
        json!({"enabled":self.enabled,"url":self.url,"username":self.username,"from":self.from,"password_configured":!self.password.is_empty()})
    }
}

pub async fn configured(app: &App) -> Result<bool> {
    let config = load(app).await?;
    Ok(config.enabled && config.validate().is_ok())
}

pub async fn read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    Ok(Json(load(&app).await?.public()))
}

pub async fn save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query(
        "INSERT INTO system_settings(key,value) VALUES('smtp','{}') ON CONFLICT(key) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    let value: Value =
        sqlx::query_scalar("SELECT value FROM system_settings WHERE key='smtp' FOR UPDATE")
            .fetch_one(&mut *tx)
            .await?;
    let mut config: Config = serde_json::from_value(value).map_err(|_| bad("SMTP 配置无效"))?;
    config.enabled = body["enabled"].as_bool().ok_or(bad("启用状态无效"))?;
    for (key, target) in [
        ("url", &mut config.url),
        ("username", &mut config.username),
        ("from", &mut config.from),
    ] {
        *target = body[key]
            .as_str()
            .ok_or(bad("SMTP 配置字段无效"))?
            .trim()
            .to_owned();
    }
    if body["clear_password"] == true {
        config.password.clear();
    } else if let Some(password) = body["password"].as_str().filter(|v| !v.is_empty()) {
        config.password = password.to_owned();
    }
    config.validate()?;
    sqlx::query("INSERT INTO system_settings(key,value,updated_by) VALUES('smtp',$1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()")
        .bind(json!(config)).bind(user.id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'smtp_settings_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(config.public()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(config.public()))
}

fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

struct TempMail(std::path::PathBuf);
impl Drop for TempMail {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn encoded_body(value: &str) -> String {
    STANDARD
        .encode(value.as_bytes())
        .as_bytes()
        .chunks(76)
        .map(|chunk| std::str::from_utf8(chunk).unwrap())
        .collect::<Vec<_>>()
        .join("\r\n")
}

async fn send(
    config: &Config,
    to: &str,
    content: &crate::managed_templates::MailContent,
) -> anyhow::Result<()> {
    anyhow::ensure!(address(to), "收件人地址无效");
    let title = &content.subject;
    let subject = STANDARD.encode(title.as_bytes());
    let plain = encoded_body(&content.plain);
    let html = encoded_body(&content.html);
    let boundary = format!("smartcourse-{}", Uuid::new_v4());
    // Fold the encoded subject into RFC 2047 words without splitting UTF-8 characters.
    let mut encoded_words = Vec::new();
    let mut current = String::new();
    for ch in title.chars() {
        if current.len() + ch.len_utf8() > 42 {
            encoded_words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&current)));
            current.clear();
        }
        current.push(ch);
    }
    if !current.is_empty() {
        encoded_words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(&current)));
    }
    let subject = if encoded_words.is_empty() {
        subject
    } else {
        encoded_words.join("\r\n ")
    };
    let message = format!(
        "From: <{}>\r\nTo: <{}>\r\nSubject: {}\r\nDate: {}\r\nMessage-ID: <{}@{}>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{plain}\r\n--{boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{html}\r\n--{boundary}--\r\n",
        config.from,
        to,
        subject,
        chrono::Utc::now().to_rfc2822(),
        Uuid::new_v4(),
        config.from.split_once('@').unwrap().1
    );
    let file = TempMail(std::env::temp_dir().join(format!("mooc-mail-{}.eml", Uuid::new_v4())));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&file.0)?.write_all(message.as_bytes())?;
    let mut parameters = format!(
        "url = {}\nmail-from = {}\nmail-rcpt = {}\nupload-file = {}\n",
        quoted(&config.url),
        quoted(&config.from),
        quoted(to),
        quoted(&file.0.to_string_lossy())
    );
    if !config.username.is_empty() {
        parameters.push_str(&format!(
            "user = {}\n",
            quoted(&format!("{}:{}", config.username, config.password))
        ));
    }
    // Use standard input for credentials; do not expose them in process arguments or logs.
    let mut child = tokio::process::Command::new("curl")
        .args([
            "-q",
            "--config",
            "-",
            "--ssl-reqd",
            "--connect-timeout",
            "10",
            "--max-time",
            "30",
            "--silent",
            "--fail",
            "--noproxy",
            "*",
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| anyhow::anyhow!("SMTP 进程不可用"))?;
    stdin.write_all(parameters.as_bytes()).await?;
    drop(stdin);
    let status = tokio::time::timeout(Duration::from_secs(35), child.wait()).await??;
    anyhow::ensure!(status.success(), "SMTP 发送失败");
    Ok(())
}

pub async fn send_verification_link(app: &App, to: &str, link: &str) -> Result<()> {
    let config = load(app).await?;
    config.validate()?;
    if !config.enabled {
        return Err(bad("邮件服务尚未启用"));
    }
    let hint = "验证链接 24 小时内有效。需要登录申请验证时使用的账号，请勿转发。";
    let escaped = link
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "&#39;");
    let content = crate::managed_templates::MailContent {
        subject: "电子邮箱验证".to_owned(),
        html: format!("<p><a href=\"{escaped}\">验证电子邮箱</a></p><p>{hint}</p>"),
        plain: format!("{hint}\n\n{link}"),
    };
    send(&config, to, &content)
        .await
        .map_err(|_| bad("验证链接发送失败，请检查邮箱地址或联系系统管理员"))
}

pub async fn test(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    let config = load(&app).await?;
    config.validate()?;
    if !config.enabled {
        return Err(bad("SMTP 尚未启用"));
    }
    let to = body["to"].as_str().unwrap_or(&user.email);
    if !address(to) {
        return Err(bad("请输入有效的测试收件人地址"));
    }
    let content = crate::managed_templates::render_mail(
        &app,
        body["category"].as_str().unwrap_or("announcement"),
        "邮件通知测试",
        "SMTP 邮件通知配置测试成功。",
    )
    .await?;
    send(&config, to, &content)
        .await
        .map_err(|_| bad("邮件发送失败，请检查 SMTP 配置、网络和 TLS 证书"))?;
    Ok(Json(json!({"ok":true})))
}

type MailRow = (i64, String, String, String, bool, String);

async fn claim(db: &PgPool, lease: Uuid) -> Result<Option<MailRow>> {
    Ok(sqlx::query_as("WITH next AS (SELECT id FROM user_notifications WHERE email_status IN ('pending','sending') AND email_available_at<=now() AND email_attempts<5 ORDER BY email_available_at,id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE user_notifications n SET email_status='sending',email_attempts=email_attempts+1,email_lease=$1,email_available_at=now()+interval '2 minutes' FROM next,users u WHERE n.id=next.id AND u.id=n.user_id RETURNING n.id,u.email,n.title,n.body,u.enabled,n.kind")
        .bind(lease).fetch_optional(db).await?)
}

async fn finish(db: &PgPool, id: i64, lease: Uuid, status: &str) -> Result<()> {
    sqlx::query(
        "UPDATE user_notifications SET email_status=CASE
        WHEN $3='sent' THEN 'sent'
        WHEN email_status='disabled' THEN 'disabled'
        WHEN $3='pending' AND email_attempts>=5 THEN 'failed'
        ELSE $3 END,
        email_available_at=now()+make_interval(secs=>30*power(2,email_attempts)::int),
        email_lease=NULL WHERE id=$1 AND email_lease=$2",
    )
    .bind(id)
    .bind(lease)
    .bind(status)
    .execute(db)
    .await?;
    Ok(())
}

async fn deliver(app: &App, config: &Config) -> Result<bool> {
    let lease = Uuid::new_v4();
    let Some((id, to, title, body, enabled, kind)) = claim(&app.db, lease).await? else {
        return Ok(false);
    };
    let subscribed: bool = sqlx::query_scalar("SELECT email_status='sending' AND email_preference_allows(user_id,kind) AND notification_email_status()='pending' FROM user_notifications WHERE id=$1 AND email_lease=$2")
        .bind(id).bind(lease).fetch_optional(&app.db).await?.unwrap_or(false);
    let status = if !subscribed {
        "disabled"
    } else if !enabled || !address(&to) {
        "skipped"
    } else {
        let content = crate::managed_templates::render_mail(app, &kind, &title, &body).await?;
        if send(config, &to, &content).await.is_ok() {
            "sent"
        } else {
            "pending"
        }
    };
    finish(&app.db, id, lease, status).await?;
    Ok(true)
}

const MAIL_CHANNEL: &str = "smartcourse_mail_queue_v1";
const INITIAL_LISTENER_RETRY: Duration = Duration::from_millis(250);

// One listener and a coalescing in-process signal per application process,
// regardless of number of recipients. Keep consuming events even during SMTP.
async fn listen(db: &PgPool, events: watch::Sender<bool>) {
    let mut retry = INITIAL_LISTENER_RETRY;
    while !db.is_closed() {
        let connected = async {
            let mut listener = PgListener::connect_with(db).await?;
            listener.eager_reconnect(false);
            listener.listen(MAIL_CHANNEL).await?;
            Ok::<_, sqlx::Error>(listener)
        }
        .await;
        match connected {
            Ok(mut listener) => {
                retry = INITIAL_LISTENER_RETRY;
                // LISTEN is committed before publishing this first wake. The
                // drainer must take a new authoritative snapshot after a gap.
                events.send_replace(true);
                while let Ok(Some(_)) = listener.try_recv().await {
                    events.send_replace(true);
                }
                events.send_replace(false);
                if !db.is_closed() {
                    tracing::warn!("mail queue listener disconnected");
                }
            }
            Err(_) if !db.is_closed() => tracing::warn!("mail queue listener unavailable"),
            Err(_) => break,
        }
        if !db.is_closed() {
            tokio::time::sleep(retry).await;
            retry = (retry * 2).min(Duration::from_secs(10));
        }
    }
}

// Includes final-attempt sending leases so they can be marked failed even if
// no mail can be claimed. PostgreSQL supplies the time delta, not the web clock.
async fn next_ready(db: &PgPool) -> Result<Option<Duration>> {
    let seconds: Option<f64> = sqlx::query_scalar(
        "SELECT EXTRACT(EPOCH FROM GREATEST(email_available_at-statement_timestamp(),interval '0'))::float8
         FROM user_notifications WHERE email_status IN ('pending','sending')
           AND (email_status='sending' OR email_attempts<5)
         ORDER BY email_available_at,id LIMIT 1",
    )
    .fetch_optional(db)
    .await?;
    Ok(seconds.and_then(|seconds| Duration::try_from_secs_f64(seconds).ok()))
}

async fn finalize_expired(db: &PgPool) -> Result<u64> {
    Ok(sqlx::query(
        "WITH expired AS (
             SELECT id FROM user_notifications WHERE email_status='sending'
               AND email_attempts>=5 AND email_available_at<=now()
             ORDER BY email_available_at,id FOR UPDATE SKIP LOCKED LIMIT 128
         )
         UPDATE user_notifications n SET email_status='failed',email_lease=NULL
         FROM expired WHERE n.id=expired.id",
    )
    .execute(db)
    .await?
    .rows_affected())
}

// A committed due row can temporarily be locked by another transaction,
// including one that will roll back and send no NOTIFY. Wait only on such a
// known head after the normal nonblocking SKIP LOCKED path; never spin on it.
async fn wait_for_due_unlock(db: &PgPool) -> Result<()> {
    let mut tx = db.begin().await?;
    sqlx::query("SET LOCAL lock_timeout = '2s'")
        .execute(&mut *tx)
        .await?;
    let result = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM user_notifications WHERE email_status IN ('pending','sending')
           AND (email_status='sending' OR email_attempts<5) AND email_available_at<=now()
         ORDER BY email_available_at,id FOR UPDATE LIMIT 1",
    )
    .fetch_optional(&mut *tx)
    .await;
    tx.rollback().await?;
    match result {
        Ok(_) => Ok(()),
        Err(sqlx::Error::Database(err)) if err.code().as_deref() == Some("55P03") => Ok(()),
        Err(error) => Err(error.into()),
    }
}

enum QueueState {
    Continue,
    Sleep(Option<Duration>),
    InvalidConfig,
}

async fn drain_one(app: &App) -> Result<QueueState> {
    let config = match load(app).await {
        Ok(config) => config,
        Err(error) if error.0 == axum::http::StatusCode::BAD_REQUEST => {
            return Ok(QueueState::InvalidConfig);
        }
        Err(error) => return Err(error),
    };
    if !config.enabled {
        return Ok(QueueState::Sleep(None));
    }
    if config.validate().is_err() {
        return Ok(QueueState::InvalidConfig);
    }
    let expired = finalize_expired(&app.db).await?;
    if deliver(app, &config).await? || expired == 128 {
        return Ok(QueueState::Continue);
    }
    let delay = next_ready(&app.db).await?;
    if delay == Some(Duration::ZERO) {
        wait_for_due_unlock(&app.db).await?;
        return Ok(QueueState::Continue);
    }
    Ok(QueueState::Sleep(delay))
}

async fn wake(events: &mut watch::Receiver<bool>, deadline: Option<Duration>) -> bool {
    match deadline {
        Some(delay) => tokio::select! {
            biased;
            changed = events.changed() => changed.is_ok(),
            _ = tokio::time::sleep(delay) => true,
        },
        None => events.changed().await.is_ok(),
    }
}

async fn drain(app: &App, mut events: watch::Receiver<bool>) {
    let mut retry = INITIAL_LISTENER_RETRY;
    loop {
        let listening = *events.borrow_and_update();
        if !listening {
            if !wake(&mut events, None).await {
                return;
            }
            continue;
        }
        let state = drain_one(app).await;
        let successful = matches!(&state, Ok(QueueState::Continue | QueueState::Sleep(_)));
        crate::scheduler::observe(app, "mail_delivery", successful).await;
        let deadline = match state {
            Ok(QueueState::Continue) => {
                retry = INITIAL_LISTENER_RETRY;
                continue;
            }
            Ok(QueueState::Sleep(delay)) => {
                retry = INITIAL_LISTENER_RETRY;
                delay
            }
            Ok(QueueState::InvalidConfig) => {
                tracing::warn!("mail delivery paused: invalid SMTP configuration");
                None
            }
            Err(error) => {
                tracing::warn!(?error, "notification delivery failed");
                // Recovery from an actual SQL/processing failure, never an
                // idle query. Do not retry if the listener has disconnected.
                let delay = retry;
                retry = (retry * 2).min(Duration::from_secs(10));
                Some(delay)
            }
        };
        if !wake(&mut events, deadline).await {
            return;
        }
    }
}

pub async fn schedule(app: Arc<App>) {
    let (changes, events) = watch::channel(false);
    tokio::join!(listen(&app.db, changes), drain(&app, events));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_smtp_addresses_and_escapes_configuration() {
        assert!(address("student+mooc@example.org"));
        assert!(!address("student@example.org\r\nBcc: other@example.org"));
        assert!(!address("a@b@c"));
        assert!(!address("a@."));
        assert!(!address("a@-example.org"));
        assert!(!address("a..b@example.org"));
        assert_eq!(quoted("a\"b\\c"), "\"a\\\"b\\\\c\"");
    }
}
#[cfg(test)]
#[path = "mail_queue_tests.rs"]
mod queue_tests;
