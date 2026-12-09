use crate::{
    App, auth, content,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, patch},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{id}/comments", get(list).post(create))
        .route("/classes/{id}/comments/{comment}", patch(update))
}
#[derive(Deserialize)]
struct Context {
    #[serde(default = "default_kind")]
    target_kind: String,
    item_id: Option<Uuid>,
    offset: Option<i64>,
    limit: Option<i64>,
    #[serde(default)]
    newest: bool,
    before_time: Option<DateTime<Utc>>,
    before_id: Option<Uuid>,
    comment_id: Option<Uuid>,
}
fn default_kind() -> String {
    "class".into()
}

async fn check(
    app: &App,
    user: &auth::User,
    class: Uuid,
    kind: &str,
    item: Option<Uuid>,
) -> Result<()> {
    auth::class_access(app, user, class, false).await?;
    if !["class", "course", "resource"].contains(&kind) {
        return Err(bad("讨论对象类型无效"));
    }
    if kind == "class" {
        if item.is_some() {
            return Err(bad("教学班讨论不能指定课程"));
        }
        return Ok(());
    }
    let item = item.ok_or(bad("请选择讨论对象"))?;
    let collection:Option<Uuid>=sqlx::query_scalar("SELECT i.collection_id FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id WHERE i.id=$1 AND cc.class_id=$2 AND c.kind=$3 AND NOT i.deleted")
 .bind(item).bind(class).bind(kind).fetch_optional(&app.db).await?;
    content::read(app, user, collection.ok_or(forbidden())?, Some(class)).await
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(context): Query<Context>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    check(&app, &user, class, &context.target_kind, context.item_id).await?;
    let offset = context.offset.unwrap_or(0).max(0);
    if context.before_time.is_some() != context.before_id.is_some()
        || (context.before_id.is_some()
            && (!context.newest || offset != 0 || context.comment_id.is_some()))
        || (context.comment_id.is_some() && offset != 0)
    {
        return Err(bad("讨论分页参数无效"));
    }
    let size = if context.comment_id.is_some() {
        1
    } else {
        context.limit.unwrap_or(100).clamp(1, 200)
    };
    let direction = if context.newest { "DESC" } else { "ASC" };
    let item_filter = if context.item_id.is_some() {
        "c.item_id=$3"
    } else {
        "c.item_id IS NULL AND $3::uuid IS NULL"
    };
    let query = format!(
        "SELECT jsonb_build_object('id',c.id,'author_id',c.author_id,'author_name',u.display_name,'author_username',u.username,'author_avatar_asset_id',u.avatar_asset_id,'parent_id',c.parent_id,'parent',CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('author_name',pu.display_name,'body',CASE WHEN p.deleted THEN '' ELSE left(p.body,100) END,'deleted',p.deleted) END,'body',CASE WHEN c.deleted THEN '' ELSE c.body END,'deleted',c.deleted,'purged',c.purged_at IS NOT NULL,'created_at',c.created_at,'images',CASE WHEN c.deleted THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'url','/api/v1/assets/'||a.id::text,'metadata',a.metadata,'name',a.name,'media_type',a.media_type,'size',a.size,'state',a.state) ORDER BY x.position) FROM comment_images x JOIN assets a ON a.id=x.asset_id WHERE x.comment_id=c.id),'[]'::jsonb) END) FROM (SELECT c.* FROM comments c WHERE c.class_id=$1 AND c.target_kind=$2 AND {item_filter} AND ($6::timestamptz IS NULL OR (c.created_at,c.id)<($6,$7)) AND ($8::uuid IS NULL OR c.id=$8) ORDER BY c.created_at {direction},c.id {direction} LIMIT $4 OFFSET $5) c JOIN users u ON u.id=c.author_id LEFT JOIN comments p ON p.id=c.parent_id AND p.class_id=c.class_id AND p.target_kind=c.target_kind AND p.item_id IS NOT DISTINCT FROM c.item_id LEFT JOIN users pu ON pu.id=p.author_id ORDER BY c.created_at {direction},c.id {direction}"
    );
    let mut rows: Vec<Value> = sqlx::query_scalar(&query)
        .bind(class)
        .bind(&context.target_kind)
        .bind(context.item_id)
        .bind(size + 1)
        .bind(offset)
        .bind(context.before_time)
        .bind(context.before_id)
        .bind(context.comment_id)
        .fetch_all(&app.db)
        .await?;
    let more = rows.len() > size as usize;
    rows.truncate(size as usize);
    let next_before = if context.newest && more {
        rows.last()
            .map(|row| json!({"time":row["created_at"],"id":row["id"]}))
    } else {
        None
    };
    let policy = crate::security::load(&app).await?;
    let limit = crate::security::class_attachment_limit(&app, class).await?;
    Ok(Json(
        json!({"items":rows,"more":more,"next_before":next_before,"attachment_max_bytes":crate::security::effective_attachment_bytes(policy.upload_max_mib,limit,None)}),
    ))
}

fn requested_images(body: &Value) -> Result<Vec<Uuid>> {
    let values = match body.get("images") {
        None => return Ok(Vec::new()),
        Some(v) => v.as_array().ok_or(bad("附件列表无效"))?,
    };
    if values.len() > 8 {
        return Err(bad("每条评论最多上传 8 个附件"));
    }
    let mut out = Vec::new();
    for value in values {
        let id = value
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .ok_or(bad("附件编号无效"))?;
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

async fn validate_new_images(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user: Uuid,
    class: Uuid,
    images: &[Uuid],
) -> Result<()> {
    if images.is_empty() {
        return Ok(());
    }
    let policy = crate::security::load_locked(tx).await?;
    let limit: Option<i32> = sqlx::query_scalar(
        "SELECT attachment_max_mib FROM classes WHERE id=$1 AND deleted_at IS NULL",
    )
    .bind(class)
    .fetch_one(&mut **tx)
    .await?;
    let maximum = crate::security::effective_attachment_bytes(
        policy.upload_max_mib,
        limit.map(|n| n as u64),
        None,
    );
    let available: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM assets WHERE id=ANY($1) AND owner_id=$2 AND (media_type IN ('image/avif','image/webp') OR media_type NOT LIKE 'image/%') AND state='ready' AND recycle_at IS NULL AND size BETWEEN 1 AND $3 ORDER BY id FOR SHARE")
        .bind(images).bind(user).bind(maximum as i64).fetch_all(&mut **tx).await?;
    if available.len() != images.len() {
        return Err(bad("附件不可用、超出大小限制或没有使用权限"));
    }
    Ok(())
}

async fn insert_images(
    connection: &mut sqlx::PgConnection,
    comment: Uuid,
    images: &[Uuid],
) -> Result<()> {
    if !images.is_empty() {
        sqlx::query("INSERT INTO comment_images(comment_id,asset_id,position) SELECT $1,x.asset_id,(x.ordinality-1)::integer FROM unnest($2::uuid[]) WITH ORDINALITY AS x(asset_id,ordinality)")
            .bind(comment).bind(images).execute(connection).await?;
    }
    Ok(())
}

fn validate_body(body: &Value, images: &[Uuid]) -> Result<String> {
    let text = match body.get("body") {
        None => "",
        Some(value) => value.as_str().ok_or_else(|| bad("评论正文必须为字符串"))?,
    }
    .trim();
    if text.len() > 20000 || text.contains('\0') {
        return Err(bad("评论内容过长"));
    }
    if text.is_empty() && images.is_empty() {
        return Err(bad("请填写内容或添加附件"));
    }
    Ok(text.into())
}

fn optional_uuid(body: &Value, key: &str, message: &str) -> Result<Option<Uuid>> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .map(Some)
            .ok_or_else(|| bad(message)),
    }
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let kind = match body.get("target_kind") {
        None | Some(Value::Null) => "class",
        Some(value) => value.as_str().ok_or_else(|| bad("讨论对象类型无效"))?,
    };
    let item = optional_uuid(&body, "item_id", "课程编号无效")?;
    let parent = optional_uuid(&body, "parent_id", "回复编号无效")?;
    check(&app, &user, class, kind, item).await?;
    let images = requested_images(&body)?;
    let text = validate_body(&body, &images)?;
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    let archived: bool = sqlx::query_scalar(
        "SELECT archived FROM classes WHERE id=$1 AND deleted_at IS NULL FOR SHARE",
    )
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(forbidden)?;
    if archived {
        return Err(bad("教学班已归档"));
    }
    validate_new_images(&mut tx, user.id, class, &images).await?;
    if let Some(parent) = parent {
        let valid: Option<Uuid> = sqlx::query_scalar("SELECT id FROM comments WHERE id=$1 AND class_id=$2 AND target_kind=$3 AND item_id IS NOT DISTINCT FROM $4 AND NOT deleted FOR SHARE").bind(parent).bind(class).bind(kind).bind(item).fetch_optional(&mut *tx).await?;
        if valid.is_none() {
            return Err(bad("不能回复其他讨论区或已删除的评论"));
        }
    }
    sqlx::query("INSERT INTO comments(id,class_id,item_id,author_id,parent_id,body,target_kind) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(class).bind(item).bind(user.id).bind(parent).bind(text).bind(kind).execute(&mut *tx).await?;
    insert_images(&mut tx, id, &images).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let comment = sqlx::query(
        "SELECT author_id,target_kind,item_id FROM comments WHERE id=$1 AND class_id=$2 AND purged_at IS NULL",
    )
    .bind(id)
    .bind(class)
    .fetch_optional(&app.db)
    .await?
    .ok_or(crate::domain::missing())?;
    check(
        &app,
        &user,
        class,
        &comment.get::<String, _>("target_kind"),
        comment.get("item_id"),
    )
    .await?;
    let author: Uuid = comment.get("author_id");
    if !body.is_object() {
        return Err(bad("评论修改参数无效"));
    }
    if let Some(deleted) = body.get("deleted") {
        let deleted = deleted
            .as_bool()
            .ok_or_else(|| bad("删除状态必须为布尔值"))?;
        if body.get("body").is_some() || body.get("images").is_some() {
            return Err(bad("请分别修改评论内容与删除状态"));
        }
        if user.id != author {
            auth::class_access(&app, &user, class, true).await?;
        }
        let updated =
            sqlx::query("UPDATE comments SET deleted=$2 WHERE id=$1 AND purged_at IS NULL")
                .bind(id)
                .bind(deleted)
                .execute(&app.db)
                .await?;
        if updated.rows_affected() != 1 {
            return Err(crate::domain::missing());
        }
    } else {
        if user.id != author {
            return Err(forbidden());
        }
        if body.get("body").is_none() && body.get("images").is_none() {
            return Err(bad("请指定需要修改的评论内容或附件"));
        }
        let mut tx = app.db.begin().await?;
        let archived: bool = sqlx::query_scalar(
            "SELECT archived FROM classes WHERE id=$1 AND deleted_at IS NULL FOR SHARE",
        )
        .bind(class)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(forbidden)?;
        if archived {
            return Err(bad("教学班已归档"));
        }
        let previous_body: String = sqlx::query_scalar(
            "SELECT body FROM comments WHERE id=$1 AND NOT deleted AND purged_at IS NULL FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(crate::domain::missing)?;
        let previous: Vec<Uuid> = sqlx::query_scalar(
            "SELECT asset_id FROM comment_images WHERE comment_id=$1 ORDER BY position,asset_id",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        let images = if body.get("images").is_some() {
            requested_images(&body)?
        } else {
            previous.clone()
        };
        let added: Vec<Uuid> = images
            .iter()
            .copied()
            .filter(|asset| !previous.contains(asset))
            .collect();
        validate_new_images(&mut tx, user.id, class, &added).await?;
        let content = if body.get("body").is_some() {
            body
        } else {
            json!({"body":previous_body})
        };
        let text = validate_body(&content, &images)?;
        sqlx::query("UPDATE comments SET body=$2 WHERE id=$1")
            .bind(id)
            .bind(text)
            .execute(&mut *tx)
            .await?;
        if previous != images {
            sqlx::query(
                "DELETE FROM comment_images WHERE comment_id=$1 AND NOT (asset_id=ANY($2))",
            )
            .bind(id)
            .bind(&images)
            .execute(&mut *tx)
            .await?;
            sqlx::query("INSERT INTO comment_images(comment_id,asset_id,position) SELECT $1,x.asset_id,(x.ordinality-1)::integer FROM unnest($2::uuid[]) WITH ORDINALITY AS x(asset_id,ordinality) WHERE NOT (x.asset_id=ANY($3))")
                .bind(id).bind(&images).bind(&previous).execute(&mut *tx).await?;
            sqlx::query("UPDATE comment_images c SET position=(x.ordinality-1)::integer FROM unnest($2::uuid[]) WITH ORDINALITY AS x(asset_id,ordinality) WHERE c.comment_id=$1 AND c.asset_id=x.asset_id")
                .bind(id).bind(&images).execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_and_body_types_are_validated() {
        let asset = Uuid::new_v4();
        assert_eq!(
            requested_images(&json!({"images":[asset,asset]})).unwrap(),
            vec![asset]
        );
        assert!(requested_images(&json!({"images":null})).is_err());
        assert!(requested_images(&json!({"images":["invalid"]})).is_err());
        assert!(validate_body(&json!({"body":false}), &[asset]).is_err());
        assert!(validate_body(&json!({"body":""}), &[]).is_err());
        assert!(validate_body(&json!({"body":""}), &[asset]).is_ok());
    }
}
