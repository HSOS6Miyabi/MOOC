use crate::{
    App, auth,
    domain::{Error, Result, bad},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};
use uuid::Uuid;

// The final flag indicates whether a classroom may override the site setting.
const MODULES: &[(&str, &str, bool)] = &[
    ("content", "课程与资料", true),
    ("knowledge", "课程知识库", true),
    ("discussion", "讨论", true),
    ("assessments", "作业、实验与考试", true),
    ("attendance", "考勤", true),
    ("statistics", "学习与成绩统计", true),
    ("insights", "智慧学情", true),
    ("evaluation", "多主体评价", true),
    ("assistant", "AI 助教", true),
    ("teaching", "AI 教师工作台", true),
    ("construction", "建设指标", true),
    ("workspace", "事务中心", false),
    ("notifications", "站内消息", false),
    ("integrations", "外部接入", false),
    ("recycle", "回收站", false),
    ("templates", "课程模板", false),
    ("reports", "教学报表", false),
];

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/features", get(site_read))
        .route("/admin/features", get(admin_read).patch(admin_save))
        .route("/classes/{id}/features", get(class_read).patch(class_save))
}

fn flag(value: &Value, key: &str) -> bool {
    value[key].as_bool().unwrap_or(true)
}

fn dependency(key: &str) -> Option<&'static str> {
    match key {
        "evaluation" => Some("assessments"),
        "knowledge" | "teaching" => Some("content"),
        _ => None,
    }
}

fn validate(patch: &BTreeMap<String, bool>, classroom: bool) -> Result<()> {
    if patch.is_empty()
        || patch.keys().any(|key| {
            !MODULES
                .iter()
                .any(|(id, _, local)| *id == key.as_str() && (!classroom || *local))
        })
    {
        return Err(bad("功能模块或设置范围无效"));
    }
    Ok(())
}

async fn snapshot(app: &App, class: Option<Uuid>) -> Result<Value> {
    let (site, local): (Value, Value) = sqlx::query_as("SELECT COALESCE((SELECT value FROM system_settings WHERE key='features'),'{}'::jsonb),COALESCE((SELECT features FROM class_feature_settings WHERE class_id=$1),'{}'::jsonb)")
        .bind(class).fetch_one(&app.db).await?;
    let modules = MODULES
        .iter()
        .filter(|(_, _, classroom)| class.is_none() || *classroom)
        .map(|&(id, label, classroom)| {
            let parent = dependency(id);
            let site_enabled = flag(&site, id);
            let class_enabled = flag(&local, id);
            let effective = site_enabled
                && class_enabled
                && parent.is_none_or(|key| flag(&site, key) && flag(&local, key));
            json!({"id":id,"label":label,"classroom":classroom,"site_enabled":site_enabled,"class_enabled":class_enabled,"enabled":effective,"requires":parent})
        })
        .collect::<Vec<_>>();
    Ok(json!({"modules":modules}))
}

async fn site_read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let mut value = snapshot(&app, None).await?;
    if !crate::integration::eligible(&user) {
        if let Some(modules) = value["modules"].as_array_mut() {
            modules.retain(|module| module["id"] != "integrations");
        }
    }
    Ok(Json(value))
}

async fn admin_read(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    Ok(Json(snapshot(&app, None).await?))
}

async fn class_read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    Ok(Json(snapshot(&app, Some(class)).await?))
}

async fn admin_save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(patch): Json<BTreeMap<String, bool>>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    validate(&patch, false)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO system_settings(key,value,updated_by) VALUES('features',$1,$2) ON CONFLICT(key) DO UPDATE SET value=system_settings.value||EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()")
        .bind(json!(patch)).bind(user.id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'site_features_updated',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!(patch)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(snapshot(&app, None).await?))
}

async fn class_save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(patch): Json<BTreeMap<String, bool>>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    validate(&patch, true)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO class_feature_settings(class_id,features,updated_by) VALUES($1,$2,$3) ON CONFLICT(class_id) DO UPDATE SET features=class_feature_settings.features||EXCLUDED.features,updated_by=EXCLUDED.updated_by,updated_at=now()")
        .bind(class).bind(json!(patch)).bind(user.id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'class_features_updated',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).bind(json!(patch)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(snapshot(&app, Some(class)).await?))
}

pub async fn enabled(app: &App, key: &str, class: Option<Uuid>) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT feature_enabled($1,$2)")
        .bind(key)
        .bind(class)
        .fetch_one(&app.db)
        .await?)
}

pub async fn require(app: &App, key: &str, class: Option<Uuid>) -> Result<()> {
    if enabled(app, key, class).await? {
        Ok(())
    } else {
        Err(Error(StatusCode::FORBIDDEN, "该功能模块已停用".into()))
    }
}

pub(crate) fn module_keys() -> Vec<&'static str> {
    MODULES.iter().map(|(key, _, _)| *key).collect()
}

pub(crate) fn module_for_path(path: &str) -> Option<&'static str> {
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    classify(&parts)
}

fn classify(parts: &[&str]) -> Option<&'static str> {
    Some(match parts {
        ["classes", _, "collections" | "items" | "progress", ..]
        | ["collections", ..]
        | ["admin", "collections", ..] => "content",
        ["classes", _, "knowledge" | "faq", ..] => "knowledge",
        ["classes", _, "comments", ..] => "discussion",
        ["classes", _, "attendance", ..] => "attendance",
        ["assessments", _, "evaluation", ..] => "evaluation",
        ["classes", _, "assessments" | "questions" | "proctoring", ..]
        | ["assessments", ..]
        | ["attempts", ..] => "assessments",
        [
            "classes",
            _,
            "statistics" | "assessment-statistics" | "gradebook" | "grade-calculation",
            ..,
        ] => "statistics",
        ["classes", _, "insights", ..] => "insights",
        [
            "classes",
            _,
            "assistant" | "assistant-conversations" | "assistant-usage" | "dify",
            ..,
        ]
        | ["assistant", ..] => "assistant",
        ["classes", _, "teaching-drafts" | "teaching-render", ..] => "teaching",
        ["classes", _, "construction", ..] => "construction",
        ["workspace", "tasks"] => "workspace",
        ["notifications", ..] => "notifications",
        ["integrations", ..] | ["mcp"] | ["openapi.json"] => "integrations",
        ["recycle-bin", ..]
        | ["admin", "recycle-bin", ..]
        | ["assets", "recycle"]
        | ["assets", _, "restore"] => "recycle",
        ["course-templates", ..] => "templates",
        ["admin", "reports" | "report-schedules", ..] => "reports",
        _ => return None,
    })
}

pub async fn guard(app: &App, path: &str, bearer: bool, exam: Option<Uuid>) -> Result<()> {
    if bearer {
        require(app, "integrations", None).await?;
    }
    // A restricted exam session must remain able to finish its permitted examination.
    if exam.is_some() {
        return Ok(());
    }
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    let Some(key) = classify(&parts) else {
        return Ok(());
    };
    let class = match parts.as_slice() {
        ["classes", id, ..] => id.parse::<Uuid>().ok(),
        ["assessments", id, ..] => {
            if let Ok(id) = id.parse::<Uuid>() {
                sqlx::query_scalar("SELECT class_id FROM assessments WHERE id=$1")
                    .bind(id)
                    .fetch_optional(&app.db)
                    .await?
            } else {
                None
            }
        }
        ["attempts", id, ..] => {
            if let Ok(id) = id.parse::<Uuid>() {
                sqlx::query_scalar("SELECT a.class_id FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE t.id=$1")
                    .bind(id).fetch_optional(&app.db).await?
            } else {
                None
            }
        }
        _ => None,
    };
    require(app, key, class).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn course_routes_resolve_to_modules() {
        assert_eq!(classify(&["classes", "id", "features"]), None);
        assert_eq!(classify(&["classes", "id", "comments"]), Some("discussion"));
        assert_eq!(
            classify(&["assessments", "id", "regrade"]),
            Some("assessments")
        );
        assert_eq!(
            classify(&["assessments", "id", "evaluation"]),
            Some("evaluation")
        );
        assert_eq!(classify(&["attempts", "id", "grade"]), Some("assessments"));
        assert_eq!(classify(&["admin", "features"]), None);
        assert_eq!(classify(&["admin", "collections"]), Some("content"));
        assert_eq!(
            classify(&["admin", "recycle-bin", "cleanup"]),
            Some("recycle")
        );
        assert!(validate(&BTreeMap::from([("discussion".into(), false)]), true).is_ok());
        assert!(validate(&BTreeMap::from([("reports".into(), false)]), true).is_err());
    }
}
