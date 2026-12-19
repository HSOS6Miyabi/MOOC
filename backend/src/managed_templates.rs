use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

const PROMPTS: &[(&str, &str)] = &[
    ("assistant", "课程助教"),
    ("quality", "代码质量审阅"),
    ("teaching", "教师备课"),
    ("insights", "学情分析"),
];
const MAIL: &[(&str, &str)] = &[
    ("announcement", "平台公告"),
    ("membership", "教学班成员通知"),
    ("assessment", "考核通知"),
    ("grade", "成绩通知"),
    ("discussion", "讨论回复"),
    ("learning", "学习提醒"),
];

fn categories(family: &str) -> Result<&'static [(&'static str, &'static str)]> {
    match family {
        "prompt" => Ok(PROMPTS),
        "mail" => Ok(MAIL),
        _ => Err(bad("模板类型无效")),
    }
}

fn validate_category(family: &str, category: &str) -> Result<()> {
    if categories(family)?.iter().any(|(key, _)| *key == category) {
        Ok(())
    } else {
        Err(bad("模板分类无效"))
    }
}

async fn template_actor(
    app: &App,
    headers: &HeaderMap,
    family: &str,
    write: bool,
) -> Result<auth::User> {
    let actor = auth::current(app, headers).await?;
    if actor.platform_role == "admin" {
        return Ok(actor);
    }
    let permission = match (family, write) {
        ("prompt", false) => "system.ai.read",
        ("prompt", true) => "system.ai.write",
        ("mail", false) => "system.smtp.read",
        ("mail", true) => "system.smtp.write",
        _ => return Err(forbidden()),
    };
    if headers.contains_key("authorization")
        || !sqlx::query_scalar::<_, bool>("SELECT authorization_granted($1,$2,NULL,NULL)")
            .bind(actor.id)
            .bind(permission)
            .fetch_one(&app.db)
            .await?
    {
        return Err(forbidden());
    }
    Ok(actor)
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/templates", get(list).post(create))
        .route("/admin/templates/activate", post(activate))
        .route("/admin/templates/preview", post(preview))
}

async fn default_body(app: &App, family: &str, category: &str) -> Result<(String, String)> {
    if family == "mail" {
        return Ok(("[{{site_name}}] {{title}}".into(), "{{body}}".into()));
    }
    let key = match category {
        "assistant" => "ASSISTANT_PROMPT_PREFIX",
        "quality" => "QUALITY_PROMPT_PREFIX",
        _ => return Ok((String::new(), String::new())),
    };
    Ok((
        String::new(),
        crate::runtime_settings::load(app).await?.text(key),
    ))
}

async fn active(app: &App, family: &str, category: &str) -> Result<Option<(String, String)>> {
    Ok(sqlx::query_as("SELECT v.subject,v.body FROM managed_template_active a JOIN managed_template_versions v USING(family,category,version) WHERE a.family=$1 AND a.category=$2")
        .bind(family).bind(category).fetch_optional(&app.db).await?)
}

pub async fn prompt(app: &App, category: &str, fallback: String) -> Result<String> {
    Ok(active(app, "prompt", category)
        .await?
        .map(|(_, body)| body)
        .unwrap_or(fallback))
}

#[derive(Deserialize)]
struct ListQuery {
    family: String,
    category: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<ListQuery>,
) -> Result<Json<Value>> {
    template_actor(&app, &headers, &query.family, false).await?;
    let choices = categories(&query.family)?;
    let category = query.category.as_deref().unwrap_or(choices[0].0);
    validate_category(&query.family, category)?;
    let page = query.page.unwrap_or(1);
    let page_size = query.page_size.unwrap_or(25).clamp(1, 100);
    if !(1..=100000).contains(&page) {
        return Err(bad("页码无效"));
    }
    let selected_template: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(v)||jsonb_build_object('author',u.display_name) FROM managed_template_active a JOIN managed_template_versions v USING(family,category,version) LEFT JOIN users u ON u.id=v.created_by WHERE a.family=$1 AND a.category=$2")
        .bind(&query.family).bind(category).fetch_optional(&app.db).await?;
    let selected = selected_template
        .as_ref()
        .and_then(|v| v["version"].as_i64());
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM managed_template_versions WHERE family=$1 AND category=$2",
    )
    .bind(&query.family)
    .bind(category)
    .fetch_one(&app.db)
    .await?;
    let versions: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(v)||jsonb_build_object('author',u.display_name) FROM managed_template_versions v LEFT JOIN users u ON u.id=v.created_by WHERE v.family=$1 AND v.category=$2 ORDER BY v.version DESC LIMIT $4 OFFSET $3")
        .bind(&query.family).bind(category).bind((page-1)*page_size).bind(page_size).fetch_all(&app.db).await?;
    let (subject, body) = default_body(&app, &query.family, category).await?;
    Ok(Json(
        json!({"categories":choices.iter().map(|(key,label)|json!({"key":key,"label":label})).collect::<Vec<_>>(),"category":category,"active_version":selected,"active_template":selected_template,"default":{"name":"系统默认","subject":subject,"body":body},"versions":versions,"total":total}),
    ))
}

#[derive(Deserialize)]
struct Template {
    family: String,
    category: String,
    name: String,
    #[serde(default)]
    subject: String,
    body: String,
    #[serde(default)]
    activate: bool,
}

fn substitute(template: &str, vars: &[(&str, &str)]) -> Result<String> {
    let mut rest = template;
    let mut result = String::new();
    while let Some(start) = rest.find("{{") {
        let before = &rest[..start];
        if before.contains("}}") {
            return Err(bad("模板变量格式无效"));
        }
        result.push_str(before);
        rest = &rest[start + 2..];
        let end = rest.find("}}").ok_or_else(|| bad("模板变量未闭合"))?;
        let key = &rest[..end];
        let (_, value) = vars
            .iter()
            .find(|(name, _)| *name == key)
            .ok_or_else(|| bad("模板包含不支持的变量"))?;
        result.push_str(value);
        rest = &rest[end + 2..];
    }
    if rest.contains("}}") {
        return Err(bad("模板变量格式无效"));
    }
    result.push_str(rest);
    Ok(result)
}

fn validate_template(value: &Template) -> Result<()> {
    validate_category(&value.family, &value.category)?;
    if value.name.trim().is_empty() || value.name.chars().count() > 100 {
        return Err(bad("请输入不超过 100 字的模板名称"));
    }
    if value.family == "prompt" {
        if !value.subject.is_empty()
            || value.body.trim().is_empty()
            || value.body.chars().count() > 4000
        {
            return Err(bad("提示词必须为 1 至 4000 字"));
        }
    } else {
        if value.subject.trim().is_empty()
            || value.subject.chars().count() > 200
            || value.subject.contains(['\r', '\n'])
            || value.body.chars().count() > 10000
            || !value.body.contains("{{body}}")
        {
            return Err(bad(
                "邮件主题最多 200 字；正文最多 10000 字且必须包含 {{body}}",
            ));
        }
        let subject_vars = [("site_name", ""), ("title", ""), ("site_url", "")];
        let body_vars = [
            ("site_name", ""),
            ("title", ""),
            ("site_url", ""),
            ("body", ""),
        ];
        substitute(&value.subject, &subject_vars)?;
        substitute(&value.body, &body_vars)?;
    }
    Ok(())
}

async fn lock(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    family: &str,
    category: &str,
) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,90172))")
        .bind(format!("{family}:{category}"))
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn set_active(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    family: &str,
    category: &str,
    version: Option<i32>,
) -> Result<()> {
    if let Some(version) = version {
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM managed_template_versions WHERE family=$1 AND category=$2 AND version=$3)")
            .bind(family).bind(category).bind(version).fetch_one(&mut **tx).await?;
        if !exists {
            return Err(missing());
        }
        sqlx::query("INSERT INTO managed_template_active(family,category,version) VALUES($1,$2,$3) ON CONFLICT(family,category) DO UPDATE SET version=EXCLUDED.version")
            .bind(family).bind(category).bind(version).execute(&mut **tx).await?;
    } else {
        sqlx::query("DELETE FROM managed_template_active WHERE family=$1 AND category=$2")
            .bind(family)
            .bind(category)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(value): Json<Template>,
) -> Result<Json<Value>> {
    let actor = template_actor(&app, &headers, &value.family, true).await?;
    validate_template(&value)?;
    let mut tx = app.db.begin().await?;
    lock(&mut tx, &value.family, &value.category).await?;
    let version: i32 = sqlx::query_scalar("SELECT COALESCE(max(version),0)+1 FROM managed_template_versions WHERE family=$1 AND category=$2")
        .bind(&value.family).bind(&value.category).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO managed_template_versions(family,category,version,name,subject,body,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(&value.family).bind(&value.category).bind(version).bind(value.name.trim()).bind(&value.subject).bind(&value.body).bind(actor.id).execute(&mut *tx).await?;
    if value.activate {
        set_active(&mut tx, &value.family, &value.category, Some(version)).await?;
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'management_template_created',$3)")
        .bind(Uuid::new_v4()).bind(actor.id).bind(json!({"family":value.family,"category":value.category,"version":version,"activated":value.activate})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"version":version})))
}

#[derive(Deserialize)]
struct Activation {
    family: String,
    category: String,
    version: Option<i32>,
}

async fn activate(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(value): Json<Activation>,
) -> Result<Json<Value>> {
    let actor = template_actor(&app, &headers, &value.family, true).await?;
    validate_category(&value.family, &value.category)?;
    let mut tx = app.db.begin().await?;
    lock(&mut tx, &value.family, &value.category).await?;
    let previous: Option<i32> = sqlx::query_scalar(
        "SELECT version FROM managed_template_active WHERE family=$1 AND category=$2",
    )
    .bind(&value.family)
    .bind(&value.category)
    .fetch_optional(&mut *tx)
    .await?;
    set_active(&mut tx, &value.family, &value.category, value.version).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'management_template_activated',$3)")
        .bind(Uuid::new_v4()).bind(actor.id).bind(json!({"family":value.family,"category":value.category,"before":previous,"after":value.version})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"active_version":value.version})))
}

pub struct MailContent {
    pub subject: String,
    pub plain: String,
    pub html: String,
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn render(
    category: &str,
    subject: &str,
    body: &str,
    site_name: &str,
    site_url: &str,
    title: &str,
    content: &str,
) -> Result<MailContent> {
    let vars = [
        ("site_name", site_name),
        ("site_url", site_url),
        ("title", title),
        ("body", content),
    ];
    let subject: String = substitute(subject, &vars)?
        .replace(['\r', '\n'], " ")
        .chars()
        .take(300)
        .collect();
    let message = substitute(body, &vars)?;
    let label = MAIL
        .iter()
        .find(|(key, _)| *key == category)
        .map(|(_, label)| *label)
        .unwrap_or("平台通知");
    let plain = format!(
        "{site_name} · {label}\n\n{title}\n\n{message}\n\n登录平台查看详情：{site_url}\n\n此邮件由系统自动发送，请勿直接回复。"
    );
    let brand = escape(site_name);
    let label = escape(label);
    let heading = escape(title);
    let message = escape(&message).replace("\r\n", "\n").replace('\n', "<br>");
    let link = url::Url::parse(site_url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some() && url.username().is_empty() && url.password().is_none())
        .map(|url| format!("<a href=\"{}\" style=\"display:inline-block;background:#175cd3;color:#ffffff;padding:13px 25px;border-radius:8px;text-decoration:none;font-weight:600\">查看通知</a>", escape(url.as_str())))
        .unwrap_or_default();
    let html = format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#f1f5f9;font-family:Arial,'Microsoft YaHei',sans-serif;color:#172033"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9"><tr><td align="center" style="padding:32px 14px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden"><tr><td style="padding:24px 30px;background:#12366c;color:#ffffff;font-size:20px;font-weight:bold">{brand}</td></tr><tr><td style="padding:32px 30px"><div style="font-size:13px;color:#175cd3;font-weight:bold;letter-spacing:1px">{label}</div><h1 style="font-size:24px;line-height:1.45;margin:12px 0 20px;overflow-wrap:anywhere">{heading}</h1><div style="font-size:15px;line-height:1.85;color:#334155;overflow-wrap:anywhere">{message}</div><div style="margin-top:28px">{link}</div></td></tr><tr><td style="padding:18px 30px;border-top:1px solid #e2e8f0;background:#f8fafc;color:#64748b;font-size:12px;line-height:1.7">此邮件由 {brand} 自动发送，请勿直接回复。<br>您可在个人设置中管理邮件通知订阅。</td></tr></table></td></tr></table></body></html>"#
    );
    Ok(MailContent {
        subject,
        plain,
        html,
    })
}

pub async fn render_mail(
    app: &App,
    category: &str,
    title: &str,
    body: &str,
) -> Result<MailContent> {
    let (subject, template) = match active(app, "mail", category).await? {
        Some(value) => value,
        None => default_body(app, "mail", category).await?,
    };
    let config = crate::runtime_settings::load(app).await?;
    render(
        category,
        &subject,
        &template,
        &config.text("SITE_NAME"),
        &app.public_url,
        title,
        body,
    )
}

async fn preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(value): Json<Template>,
) -> Result<Json<Value>> {
    template_actor(&app, &headers, &value.family, false).await?;
    validate_template(&value)?;
    if value.family != "mail" {
        return Err(bad("请选择邮件模板"));
    }
    let config = crate::runtime_settings::load(&app).await?;
    let mail = render(
        &value.category,
        &value.subject,
        &value.body,
        &config.text("SITE_NAME"),
        &app.public_url,
        "课程学习提醒",
        "您有一项新的教学活动待完成。\n请登录平台查看具体安排。",
    )?;
    Ok(Json(
        json!({"subject":mail.subject,"plain":mail.plain,"html":mail.html}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variables_are_not_recursively_expanded() {
        assert_eq!(
            substitute(
                "{{title}} / {{body}}",
                &[("title", "{{body}}"), ("body", "正文")]
            )
            .unwrap(),
            "{{body}} / 正文"
        );
        assert!(substitute("{{unknown}}", &[]).is_err());
        assert!(substitute("{{title", &[]).is_err());
    }

    #[test]
    fn mail_escapes_untrusted_content() {
        let mail = render(
            "announcement",
            "{{title}}",
            "{{body}}",
            "<品牌>",
            "https://example.org",
            "标题\r\n下一行",
            "<script>alert(1)</script>",
        )
        .unwrap();
        assert_eq!(mail.subject, "标题  下一行");
        assert!(!mail.html.contains("<script>"));
        assert!(mail.html.contains("&lt;script&gt;"));
        assert!(mail.html.contains("https://example.org/"));
        assert!(mail.plain.contains("<script>"));
    }
}
