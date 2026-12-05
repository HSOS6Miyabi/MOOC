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
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',c.id,'author_id',c.author_id,'author_name',u.display_name,'author_avatar_asset_id',u.avatar_asset_id,'parent_id',c.parent_id,'body',CASE WHEN c.deleted THEN '' ELSE c.body END,'deleted',c.deleted,'purged',c.purged_at IS NOT NULL,'created_at',c.created_at,'images',CASE WHEN c.deleted THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'url','/api/v1/assets/'||a.id::text,'metadata',a.metadata) ORDER BY x.position) FROM comment_images x JOIN assets a ON a.id=x.asset_id WHERE x.comment_id=c.id),'[]'::jsonb) END) FROM comments c JOIN users u ON u.id=c.author_id WHERE c.class_id=$1 AND c.target_kind=$2 AND c.item_id IS NOT DISTINCT FROM $3 ORDER BY c.created_at,c.id LIMIT $4 OFFSET $5")
 .bind(class).bind(&context.target_kind).bind(context.item_id).bind(context.limit.unwrap_or(100).clamp(1,200)).bind(context.offset.unwrap_or(0).max(0)).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn images(app: &App, user: &auth::User, body: &Value) -> Result<Vec<Uuid>> {
    let values = match body.get("images") {
        None => return Ok(Vec::new()),
        Some(v) => v.as_array().ok_or(bad("图片列表无效"))?,
    };
    if values.len() > 8 {
        return Err(bad("每条评论最多上传 8 张图片"));
    }
    let mut out = Vec::new();
    for value in values {
        let id = value
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .ok_or(bad("图片编号无效"))?;
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND owner_id=$2 AND media_type='image/webp' AND state='ready' AND recycle_at IS NULL)").bind(id).bind(user.id).fetch_one(&app.db).await?;
        if !valid {
            return Err(bad("图片不可用或没有使用权限"));
        }
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}

fn validate_body(body: &Value, images: &[Uuid]) -> Result<String> {
    let text = body["body"].as_str().unwrap_or("").trim();
    if text.len() > 20000 {
        return Err(bad("评论内容过长"));
    }
    if text.is_empty() && images.is_empty() {
        return Err(bad("请填写内容或添加图片"));
    }
    Ok(text.into())
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let kind = body["target_kind"].as_str().unwrap_or("class");
    let item = body["item_id"]
        .as_str()
        .map(|s| s.parse::<Uuid>())
        .transpose()
        .map_err(|_| bad("课程编号无效"))?;
    check(&app, &user, class, kind, item).await?;
    let archived: bool = sqlx::query_scalar("SELECT archived FROM classes WHERE id=$1")
        .bind(class)
        .fetch_one(&app.db)
        .await?;
    if archived {
        return Err(bad("教学班已归档"));
    }
    let images = images(&app, &user, &body).await?;
    let text = validate_body(&body, &images)?;
    let parent = body["parent_id"]
        .as_str()
        .map(|s| s.parse::<Uuid>())
        .transpose()
        .map_err(|_| bad("回复编号无效"))?;
    if let Some(parent) = parent {
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM comments WHERE id=$1 AND class_id=$2 AND target_kind=$3 AND item_id IS NOT DISTINCT FROM $4 AND NOT deleted)").bind(parent).bind(class).bind(kind).bind(item).fetch_one(&app.db).await?;
        if !valid {
            return Err(bad("不能回复其他讨论区或已删除的评论"));
        }
    }
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO comments(id,class_id,item_id,author_id,parent_id,body,target_kind) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(class).bind(item).bind(user.id).bind(parent).bind(text).bind(kind).execute(&mut *tx).await?;
    for (position, image) in images.iter().enumerate() {
        sqlx::query("INSERT INTO comment_images(comment_id,asset_id,position) VALUES($1,$2,$3)")
            .bind(id)
            .bind(image)
            .bind(position as i32)
            .execute(&mut *tx)
            .await?;
    }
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
    if let Some(deleted) = body["deleted"].as_bool() {
        if user.id != author {
            auth::class_access(&app, &user, class, true).await?;
        }
        sqlx::query("UPDATE comments SET deleted=$2 WHERE id=$1")
            .bind(id)
            .bind(deleted)
            .execute(&app.db)
            .await?;
    } else {
        if user.id != author {
            return Err(forbidden());
        }
        let images = images(&app, &user, &body).await?;
        let text = validate_body(&body, &images)?;
        let mut tx = app.db.begin().await?;
        sqlx::query("UPDATE comments SET body=$2 WHERE id=$1")
            .bind(id)
            .bind(text)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM comment_images WHERE comment_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        for (position, image) in images.iter().enumerate() {
            sqlx::query(
                "INSERT INTO comment_images(comment_id,asset_id,position) VALUES($1,$2,$3)",
            )
            .bind(id)
            .bind(image)
            .bind(position as i32)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }
    Ok(Json(json!({"ok":true})))
}
