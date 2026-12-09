use crate::{
    App,
    domain::{Result, bad},
};
use axum::{Json, extract::State, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::Write, sync::Arc, time::Duration};
use tokio::io::AsyncWriteExt;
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

pub async fn send_verification_code(app: &App, to: &str, code: &str) -> Result<()> {
    let config = load(app).await?;
    config.validate()?;
    if !config.enabled {
        return Err(bad("邮件服务尚未启用"));
    }
    let plain = format!("您的邮箱验证码为 {code}，10 分钟内有效。请勿向他人透露验证码。");
    let content = crate::managed_templates::MailContent {
        subject: "电子邮箱验证".to_owned(),
        html: format!("<p>{plain}</p>"),
        plain,
    };
    send(&config, to, &content)
        .await
        .map_err(|_| bad("验证码发送失败，请检查邮箱地址或联系系统管理员"))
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

async fn deliver(app: &App, config: &Config) -> Result<bool> {
    let lease = Uuid::new_v4();
    let row: Option<(i64,String,String,String,bool,String)> = sqlx::query_as("WITH next AS (SELECT id FROM user_notifications WHERE email_status IN ('pending','sending') AND email_available_at<=now() AND email_attempts<5 ORDER BY email_available_at,id FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE user_notifications n SET email_status='sending',email_attempts=email_attempts+1,email_lease=$1,email_available_at=now()+interval '2 minutes' FROM next,users u WHERE n.id=next.id AND u.id=n.user_id RETURNING n.id,u.email,n.title,n.body,u.enabled,n.kind")
        .bind(lease).fetch_optional(&app.db).await?;
    let Some((id, to, title, body, enabled, kind)) = row else {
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
    .execute(&app.db)
    .await?;
    Ok(true)
}

pub async fn schedule(app: Arc<App>) {
    loop {
        let result = async {
            let config = load(&app).await?;
            if !config.enabled {
                return Ok(false);
            }
            config.validate()?;
            sqlx::query("UPDATE user_notifications SET email_status='failed',email_lease=NULL WHERE email_status='sending' AND email_attempts>=5 AND email_available_at<=now()").execute(&app.db).await?;
            deliver(&app, &config).await
        }
        .await;
        crate::scheduler::observe(&app, "mail_delivery", result.is_ok()).await;
        match result {
            Ok(true) => continue,
            Ok(false) => (),
            Err(error) => tracing::warn!(?error, "notification delivery failed"),
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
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
