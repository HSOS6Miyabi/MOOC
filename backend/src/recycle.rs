use crate::{
    App, auth,
    domain::{Error, Result, bad, missing},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/recycle-bin", get(list))
        .route("/recycle-bin/{kind}/{id}/restore", post(restore))
        .route("/recycle-bin/restore-batch", post(restore_batch))
        .route("/admin/recycle-bin/cleanup", post(cleanup))
}

const VISIBLE: &str = r#"
    (
        (r.kind IN ('asset','class') AND (r.owner_id=$1 OR $2))
        OR (r.kind='conversation' AND r.owner_id=$1 AND ($2 OR EXISTS(
            SELECT 1 FROM members m WHERE m.class_id=r.class_id AND m.user_id=$1 AND m.status='active'
        )))
        OR (r.collection_id IS NOT NULL AND ($2 OR r.owner_id=$1 OR EXISTS(
            SELECT 1 FROM collaborators x WHERE x.collection_id=r.collection_id AND x.user_id=$1
        )))
        OR (r.class_id IS NOT NULL AND r.kind NOT IN ('conversation','class') AND ($2 OR EXISTS(
            SELECT 1 FROM members m WHERE m.class_id=r.class_id AND m.user_id=$1 AND m.status='active'
                AND (m.role='teacher' OR (r.kind='comment' AND r.owner_id=$1))
        )))
    )
"#;

const KINDS: &[&str] = &[
    "class",
    "collection",
    "item",
    "comment",
    "assessment",
    "question",
    "faq",
    "draft",
    "conversation",
    "asset",
];

async fn user(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if auth::restricted_exam(app, user.id).await?.is_some() {
        return Err(Error(
            StatusCode::LOCKED,
            "安全考试期间不能访问回收站".into(),
        ));
    }
    Ok(user)
}

#[derive(Deserialize)]
struct Options {
    kind: Option<String>,
    offset: Option<i64>,
    search: Option<String>,
    page_size: Option<i64>,
    sort: Option<String>,
    direction: Option<String>,
    restorable: Option<bool>,
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(options): Query<Options>,
) -> Result<Json<Value>> {
    let user = user(&app, &headers).await?;
    let kind = options.kind.as_deref().filter(|value| !value.is_empty());
    if kind.is_some_and(|value| !KINDS.contains(&value)) {
        return Err(bad("回收站内容类型无效"));
    }
    let days = crate::runtime_settings::load(&app)
        .await?
        .number("ASSET_RECYCLE_DAYS");
    let conversation_allowed = match crate::assistant::permitted(&app, &user).await {
        Ok(()) => true,
        Err(Error(StatusCode::BAD_REQUEST | StatusCode::FORBIDDEN, _)) => false,
        Err(error) => return Err(error),
    };
    let offset = options.offset.unwrap_or(0).max(0);
    let search: String = options
        .search
        .unwrap_or_default()
        .trim()
        .chars()
        .take(200)
        .collect();
    let page_size = options.page_size.unwrap_or(50).clamp(1, 100);
    let column = match options.sort.as_deref() {
        Some("title") => "r.title",
        Some("kind") => "r.kind",
        Some("scope") => "COALESCE(c.name,k.name,'个人资源')",
        _ => "r.deleted_at",
    };
    let direction = if options.sort.is_some() && options.direction.as_deref() == Some("asc") {
        "ASC"
    } else {
        "DESC"
    };
    let query = format!(
        r#"SELECT jsonb_build_object(
            'kind',r.kind,'id',r.id,'title',r.title,
            'scope',COALESCE(c.name,k.name,'个人资源'),
            'deleted_at',r.deleted_at,
            'purge_after',r.deleted_at+make_interval(days=>$5::integer),
            'restorable',r.restorable
        )
        FROM content_recycle_entries r
        LEFT JOIN classes c ON c.id=r.class_id
        LEFT JOIN collections k ON k.id=r.collection_id
        WHERE ({VISIBLE}) AND ($3::text IS NULL OR r.kind=$3)
            AND ($6 OR r.kind<>'conversation')
            AND strpos(lower(concat_ws(' ',r.title,c.name,k.name)),lower($7))>0
            AND ($8::boolean IS NULL OR r.restorable=$8)
        ORDER BY {column} {direction},r.kind,r.id LIMIT $9 OFFSET $4"#
    );
    let items: Vec<Value> = sqlx::query_scalar(&query)
        .bind(user.id)
        .bind(user.platform_role == "admin")
        .bind(kind)
        .bind(offset)
        .bind(days)
        .bind(conversation_allowed)
        .bind(search)
        .bind(options.restorable)
        .bind(page_size + 1)
        .fetch_all(&app.db)
        .await?;
    Ok(Json(json!({
        "has_more":items.len()>page_size as usize,
        "items":items.into_iter().take(page_size as usize).collect::<Vec<_>>(),
        "retention_days":days
    })))
}

async fn restore(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((kind, id)): Path<(String, Uuid)>,
) -> Result<Json<Value>> {
    let user = user(&app, &headers).await?;
    restore_one(&app, &user, kind, id).await
}

#[derive(Deserialize)]
struct Entry {
    kind: String,
    id: Uuid,
}

#[derive(Deserialize)]
struct Selection {
    #[serde(default)]
    items: Vec<Entry>,
}

async fn restore_batch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(mut selection): Json<Selection>,
) -> Result<Json<Value>> {
    let user = user(&app, &headers).await?;
    if selection.items.is_empty() || selection.items.len() > 100 {
        return Err(bad("请选择 1 至 100 项内容"));
    }
    let mut seen = std::collections::HashSet::new();
    selection
        .items
        .retain(|entry| seen.insert((entry.kind.clone(), entry.id)));
    selection
        .items
        .sort_by_key(|entry| match entry.kind.as_str() {
            "class" | "collection" => 0,
            "item" => 1,
            _ => 2,
        });
    let mut results = Vec::new();
    for entry in selection.items {
        let result = restore_one(&app, &user, entry.kind.clone(), entry.id).await;
        results.push(match result {
            Ok(_) => json!({"kind":entry.kind,"id":entry.id,"ok":true}),
            Err(error) => json!({"kind":entry.kind,"id":entry.id,"ok":false,"error":error.1}),
        });
    }
    Ok(Json(json!({"items":results})))
}

async fn cleanup(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(selection): Json<Selection>,
) -> Result<Json<Value>> {
    let user = user(&app, &headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(crate::domain::forbidden());
    }
    if selection.items.len() > 100 {
        return Err(bad("每次最多清理 100 项内容"));
    }
    if selection
        .items
        .iter()
        .any(|entry| entry.kind == "conversation")
    {
        crate::assistant::permitted(&app, &user).await?;
    }
    let entries: Vec<Value> = selection
        .items
        .iter()
        .map(|e| json!({"kind":e.kind,"id":e.id}))
        .collect();
    let mut tx = app.db.begin().await?;
    sqlx::query("LOCK TABLE system_settings,course_template_assets IN EXCLUSIVE MODE NOWAIT")
        .execute(&mut *tx)
        .await?;
    let runtime = crate::runtime_settings::load_on(&mut *tx).await?;
    sqlx::query("SELECT admin_clean_recycle($1,$2,$3,$4)")
        .bind(user.id)
        .bind(json!(entries))
        .bind(runtime.number("ORPHAN_ASSET_GRACE_HOURS"))
        .bind(runtime.number("ASSET_RECYCLE_DAYS"))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'admin_recycle_cleanup',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"items":entries}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn restore_one(app: &App, user: &auth::User, kind: String, id: Uuid) -> Result<Json<Value>> {
    let admin = user.platform_role == "admin";
    if kind == "conversation" {
        crate::assistant::permitted(app, user).await?;
    }
    if kind == "class" {
        let restored: bool = sqlx::query_scalar("SELECT restore_teaching_class($1,$2,$3)")
            .bind(id)
            .bind(user.id)
            .bind(admin)
            .fetch_one(&app.db)
            .await?;
        if !restored {
            return Err(missing());
        }
        return Ok(Json(json!({"ok":true})));
    }
    if kind == "asset" {
        let restored: bool = sqlx::query_scalar("SELECT restore_asset_tree($1,$2,$3)")
            .bind(id)
            .bind(user.id)
            .bind(admin)
            .fetch_one(&app.db)
            .await?;
        if !restored {
            return Err(missing());
        }
        return Ok(Json(json!({"ok":true})));
    }
    let (table, update, deleted) = match kind.as_str() {
        "collection" => (
            "collections",
            "deleted=false",
            "t.deleted AND t.purged_at IS NULL",
        ),
        "item" => (
            "items",
            "deleted=false",
            "t.deleted AND t.purged_at IS NULL",
        ),
        "comment" => (
            "comments",
            "deleted=false",
            "t.deleted AND t.purged_at IS NULL",
        ),
        "assessment" => (
            "assessments",
            "deleted=false",
            "t.deleted AND t.purged_at IS NULL",
        ),
        "question" => (
            "question_bank",
            "deleted_at=NULL",
            "t.deleted_at IS NOT NULL",
        ),
        "faq" => (
            "class_faq",
            "deleted_at=NULL,updated_at=now()",
            "t.deleted_at IS NOT NULL",
        ),
        "draft" => (
            "teaching_drafts",
            "deleted_at=NULL,version=version+1,updated_at=now()",
            "t.deleted_at IS NOT NULL",
        ),
        "conversation" => (
            "ai_conversations",
            "deleted_at=NULL,updated_at=now()",
            "t.deleted_at IS NOT NULL AND t.purged_at IS NULL",
        ),
        _ => return Err(bad("回收站内容类型无效")),
    };
    let visible = format!(
        "SELECT r.restorable FROM content_recycle_entries r WHERE ({VISIBLE}) AND r.kind=$3 AND r.id=$4"
    );
    let restorable: bool = sqlx::query_scalar(&visible)
        .bind(user.id)
        .bind(admin)
        .bind(&kind)
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)?;
    if !restorable {
        return Err(bad("请先恢复所属集合或内容，并确认教学班仍关联该集合"));
    }
    // The visibility and state predicates are repeated in the mutation itself.
    // An expired or concurrently restored record cannot be restored twice.
    let query = format!(
        "UPDATE {table} t SET {update} WHERE t.id=$4 AND ({deleted}) AND EXISTS(
            SELECT 1 FROM content_recycle_entries r WHERE ({VISIBLE})
                AND r.kind=$3 AND r.id=t.id AND r.restorable
        )"
    );
    if sqlx::query(&query)
        .bind(user.id)
        .bind(admin)
        .bind(&kind)
        .bind(id)
        .execute(&app.db)
        .await?
        .rows_affected()
        == 0
    {
        return Err(missing());
    }
    Ok(Json(json!({"ok":true})))
}
