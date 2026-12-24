use crate::{
    App, auth, course_image_urls,
    domain::{Result, bad, forbidden, required},
    learning_blocks,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, patch},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::Arc};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/collections", get(list).post(create))
        .route("/collections/{id}", patch(update))
        .route(
            "/collections/{id}/collaborators",
            get(collaborators).post(collaborator),
        )
        .route("/collections/{id}/run", axum::routing::post(run_code))
        .route("/collections/{id}/items", get(items).post(create_item))
        .route("/collections/{id}/items/{item}", patch(update_item))
        .route("/collections/{id}/items/{item}/revisions", get(revisions))
        .route(
            "/classes/{id}/collections",
            get(class_collections).post(link),
        )
        .route(
            "/classes/{id}/collections/{collection}",
            axum::routing::delete(unlink),
        )
}

async fn run_code(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    use crate::assessment::{Language, validate_language_files};
    use crate::domain::Error;
    use axum::http::StatusCode;

    let user = auth::current(&app, &headers).await?;
    if !matches!(user.platform_role.as_str(), "admin" | "teacher") {
        return Err(forbidden());
    }
    manage(&app, &user, id).await?;
    let lang = Language::of(&body)?;
    validate_language_files(&body["files"], lang)?;
    let entry = required(&body, "entrypoint")?;
    if !lang.valid_entry(entry) {
        return Err(bad("请检查程序入口名称"));
    }
    let stdin = body["stdin"].as_str().ok_or(bad("运行输入格式无效"))?;
    if stdin.len() > 65536 {
        return Err(bad("运行输入不能超过 64 KiB"));
    }
    let runtime = crate::judging::answer_runtime(&json!({"language":lang.id()}), &body, false)?.key;
    let files: Vec<_> = body["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| json!({"name":f["name"],"content":f["content"]}))
        .collect();
    let payload = json!({
        "collection_id":id, "language":lang.id(), "jdk_target":21, "files":files,
        "entrypoint":entry, "stdin":stdin, "judge_runtimes":[runtime],
        "time_limit_ms":3000, "memory_limit_mb":512
    });
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let active: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND NOT deleted AND purged_at IS NULL)")
        .bind(id).fetch_one(&mut *tx).await?;
    if !active {
        return Err(forbidden());
    }
    if !crate::judging::compatible_worker(&mut tx, "java_run", &[runtime]).await? {
        return Err(Error(
            StatusCode::SERVICE_UNAVAILABLE,
            "所选运行环境暂时不可用。".into(),
        ));
    }
    let queued:i64=sqlx::query_scalar("SELECT count(*) FROM jobs WHERE owner_id=$1 AND kind IN ('java_run','teacher_trial') AND status IN ('queued','running')").bind(user.id).fetch_one(&mut *tx).await?;
    if queued >= 3 {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "请等待已有运行任务完成".into(),
        ));
    }
    let job = Uuid::new_v4();
    sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,'java_run',$2,$3)")
        .bind(job)
        .bind(payload)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"job_id":job})))
}

pub async fn manage(app: &App, user: &auth::User, collection: Uuid) -> Result<()> {
    manage_in_class(app, user, collection, None).await
}

async fn manage_in_class(
    app: &App,
    user: &auth::User,
    collection: Uuid,
    class: Option<Uuid>,
) -> Result<()> {
    if auth::restricted_exam(app, user.id).await?.is_some() {
        return Err(forbidden());
    }
    let yes:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM collections c WHERE c.id=$1 AND c.purged_at IS NULL AND ((c.exclusive_class_id IS NULL AND ($3 OR c.owner_id=$2 OR EXISTS(SELECT 1 FROM collaborators x WHERE x.collection_id=c.id AND x.user_id=$2))) OR (c.exclusive_class_id IS NOT NULL AND ($4::uuid IS NULL OR c.exclusive_class_id=$4) AND EXISTS(SELECT 1 FROM classes cl WHERE cl.id=c.exclusive_class_id AND cl.deleted_at IS NULL) AND authorization_legacy_manager($2,c.exclusive_class_id))))")
 .bind(collection).bind(user.id).bind(user.platform_role=="admin").bind(class).fetch_one(&app.db).await?;
    if yes { Ok(()) } else { Err(forbidden()) }
}

pub async fn read(
    app: &App,
    user: &auth::User,
    collection: Uuid,
    class: Option<Uuid>,
) -> Result<()> {
    crate::features::require(app, "content", class).await?;
    if manage_in_class(app, user, collection, class).await.is_ok() {
        return Ok(());
    }
    let class = class.ok_or(forbidden())?;
    auth::class_access(app, user, class, false).await?;
    let yes:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM class_collections cc JOIN collections c ON c.id=cc.collection_id WHERE cc.class_id=$1 AND c.id=$2 AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()))")
 .bind(class).bind(collection).fetch_one(&app.db).await?;
    if yes { Ok(()) } else { Err(forbidden()) }
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(options): Query<Context>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(forbidden());
    }
    let (limit, offset) = crate::domain::directory_page(options.page_size, options.offset)?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(c)||jsonb_build_object('owner_name',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id) FROM collections c JOIN users u ON u.id=c.owner_id WHERE c.purged_at IS NULL AND (NOT c.deleted OR $3) AND ((c.exclusive_class_id IS NULL AND ($2 OR c.owner_id=$1 OR EXISTS(SELECT 1 FROM collaborators x WHERE x.collection_id=c.id AND x.user_id=$1))) OR (c.exclusive_class_id IS NOT NULL AND EXISTS(SELECT 1 FROM classes cl WHERE cl.id=c.exclusive_class_id AND cl.deleted_at IS NULL) AND authorization_legacy_manager($1,c.exclusive_class_id))) ORDER BY c.created_at DESC,c.id DESC LIMIT $4 OFFSET $5")
 .bind(user.id).bind(user.platform_role=="admin").bind(options.include_deleted.unwrap_or(false)).bind(limit).bind(offset).fetch_all(&app.db).await?;
    Ok(Json(crate::domain::directory_result(rows, limit, offset)))
}

fn optional_text<'a>(body: &'a Value, key: &str) -> Result<Option<&'a str>> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_str()
            .filter(|s| !s.contains('\0'))
            .map(Some)
            .ok_or_else(|| bad(&format!("{key} 必须为字符串"))),
    }
}

fn optional_bool(body: &Value, key: &str) -> Result<Option<bool>> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_bool()
            .map(Some)
            .ok_or_else(|| bad(&format!("{key} 必须为布尔值"))),
    }
}

fn optional_uuid(body: &Value, key: &str) -> Result<Option<Uuid>> {
    optional_text(body, key)?
        .map(str::parse::<Uuid>)
        .transpose()
        .map_err(|_| bad(&format!("{key} 文件编号无效")))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if !["admin", "teacher"].contains(&user.platform_role.as_str())
        || auth::restricted_exam(&app, user.id).await?.is_some()
    {
        return Err(forbidden());
    }
    let kind = required(&body, "kind")?;
    if !["course", "resource"].contains(&kind) {
        return Err(bad("集合类型无效"));
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO collections(id,owner_id,kind,name,description) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(id)
    .bind(user.id)
    .bind(kind)
    .bind(required(&body, "name")?)
    .bind(optional_text(&body, "description")?.unwrap_or(""))
    .execute(&app.db)
    .await?;
    Ok(Json(json!({"id":id})))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    manage(&app, &user, id).await?;
    let name = if body.get("name").is_some() {
        Some(required(&body, "name")?)
    } else {
        None
    };
    let description = optional_text(&body, "description")?;
    let published = optional_bool(&body, "published")?;
    let deleted = optional_bool(&body, "deleted")?;
    if name.is_none() && description.is_none() && published.is_none() && deleted.is_none() {
        return Err(bad("请选择需要修改的集合设置"));
    }
    let changed = sqlx::query("UPDATE collections SET name=COALESCE($2,name),description=COALESCE($3,description),published=COALESCE($4,published),deleted=COALESCE($5,deleted) WHERE id=$1 AND purged_at IS NULL")
        .bind(id)
        .bind(name)
        .bind(description)
        .bind(published)
        .bind(deleted)
        .execute(&app.db)
        .await?;
    if changed.rows_affected() != 1 {
        return Err(crate::domain::missing());
    }
    Ok(Json(json!({"ok":true})))
}

async fn collaborator(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let owner: Option<Uuid> = sqlx::query_scalar(
        "SELECT owner_id FROM collections WHERE id=$1 AND exclusive_class_id IS NULL",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?;
    if owner != Some(user.id) && user.platform_role != "admin" {
        return Err(forbidden());
    }
    manage(&app, &user, id).await?;
    let target: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE username=$1 AND platform_role IN ('teacher','admin')",
    )
    .bind(required(&body, "username")?)
    .fetch_optional(&app.db)
    .await?;
    let target = target.ok_or(bad("教师账号不存在"))?;
    if optional_bool(&body, "remove")?.unwrap_or(false) {
        sqlx::query("DELETE FROM collaborators WHERE collection_id=$1 AND user_id=$2")
            .bind(id)
            .bind(target)
            .execute(&app.db)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO collaborators(collection_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(target)
        .execute(&app.db)
        .await?;
    }
    Ok(Json(json!({"ok":true})))
}

async fn collaborators(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    manage(&app, &user, id).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id) FROM collaborators x JOIN users u ON u.id=x.user_id WHERE x.collection_id=$1 ORDER BY u.display_name").bind(id).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn revisions(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((collection, item)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    manage(&app, &user, collection).await?;
    let ordinary_course = allows_external_course_images(&app.db, collection).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(r) FROM item_revisions r JOIN items i ON i.id=r.item_id WHERE i.collection_id=$1 AND i.id=$2 AND i.purged_at IS NULL ORDER BY r.revision DESC").bind(collection).bind(item).fetch_all(&app.db).await?;
    let rows = rows
        .into_iter()
        .map(|mut row| {
            if let Some(blocks) = row["snapshot"].get_mut("blocks") {
                learning_blocks::render_read(blocks, ordinary_course);
            }
            row
        })
        .collect::<Vec<_>>();
    Ok(Json(json!({"items":rows})))
}

#[derive(Deserialize)]
struct Context {
    class_id: Option<Uuid>,
    include_deleted: Option<bool>,
    page_size: Option<i64>,
    offset: Option<i64>,
}
#[derive(Deserialize)]
struct ItemContext {
    class_id: Option<Uuid>,
    include_deleted: Option<bool>,
    item_id: Option<Uuid>,
    // Keep previous list query parsing behavior without changing pagination semantics.
    #[serde(rename = "page_size")]
    _page_size: Option<i64>,
    #[serde(rename = "offset")]
    _offset: Option<i64>,
}
async fn items(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(context): Query<ItemContext>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    read(&app, &user, id, context.class_id).await?;
    let trash = context.include_deleted.unwrap_or(false) && manage(&app, &user, id).await.is_ok();
    let ordinary_course = allows_external_course_images(&app.db, id).await?;
    let rows: Vec<Value> = if let Some(item) = context.item_id {
        sqlx::query_scalar(
            "SELECT to_jsonb(i) FROM items i WHERE collection_id=$1 AND purged_at IS NULL AND (NOT deleted OR $2) AND id=$3",
        )
        .bind(id)
        .bind(trash)
        .bind(item)
        .fetch_all(&app.db)
        .await?
    } else {
        sqlx::query_scalar(
            "SELECT to_jsonb(i) FROM items i WHERE collection_id=$1 AND purged_at IS NULL AND (NOT deleted OR $2) ORDER BY position,id",
        )
        .bind(id)
        .bind(trash)
        .fetch_all(&app.db)
        .await?
    };
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|mut row| {
            let ordinary_markdown = ordinary_course && row["kind"] == "content";
            row["body_html"] = Value::String(course_image_urls::render(
                row["body_markdown"].as_str().unwrap_or(""),
                ordinary_markdown,
            ));
            if let Some(blocks) = row.get_mut("blocks") {
                learning_blocks::render_read(blocks, ordinary_course);
            }
            row
        })
        .collect();
    Ok(Json(json!({"items":rows})))
}

pub fn render(markdown: &str) -> String {
    course_image_urls::render(markdown, false)
}

async fn allows_external_course_images<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    collection: Uuid,
) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND kind='course' AND purged_at IS NULL)",
    )
    .bind(collection)
    .fetch_one(executor)
    .await?)
}

pub(crate) async fn validate_images_on<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    user: &auth::User,
    collection: Uuid,
    body: &Value,
) -> Result<Vec<Uuid>> {
    // Bulk teaching, generic editors and other reused entry points remain internal-only.
    validate_images_with_policy(executor, user, collection, body, false).await
}

async fn validate_images_with_policy<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    user: &auth::User,
    collection: Uuid,
    body: &Value,
    ordinary_course: bool,
) -> Result<Vec<Uuid>> {
    use pulldown_cmark::{Event, Options, Parser, Tag};
    let mut images = Vec::new();
    let mut seen = BTreeSet::new();
    let markdown = body["body_markdown"].as_str().unwrap_or("");
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    for event in Parser::new_ext(markdown, options) {
        if let Event::Start(Tag::Image { dest_url, .. }) = event {
            if let Some(id) = course_image_urls::internal_image_id(&dest_url) {
                if seen.insert(id) {
                    images.push(id);
                }
            } else if !ordinary_course || course_image_urls::external_image_url(&dest_url).is_none()
            {
                return Err(bad(if ordinary_course {
                    "普通课程正文只支持本站图片或安全的 HTTPS 图片链接"
                } else {
                    "正文图片必须先上传到本站"
                }));
            }
        }
    }
    if !images.is_empty() {
        let available: i64 = sqlx::query_scalar("SELECT count(*) FROM assets a WHERE a.id=ANY($1) AND a.media_type IN ('image/avif','image/webp') AND a.state='ready' AND a.recycle_at IS NULL AND (a.owner_id=$2 OR $3 OR EXISTS(SELECT 1 FROM item_images x JOIN items i ON i.id=x.item_id WHERE x.asset_id=a.id AND i.collection_id=$4) OR EXISTS(SELECT 1 FROM item_revision_images x JOIN items i ON i.id=x.item_id WHERE x.asset_id=a.id AND i.collection_id=$4))")
            .bind(&images).bind(user.id).bind(user.platform_role=="admin").bind(collection).fetch_one(executor).await?;
        if available != images.len() as i64 {
            return Err(bad("正文图片不可用或没有使用权限"));
        }
    }
    Ok(images)
}

pub(crate) async fn insert_item_images(
    connection: &mut sqlx::PgConnection,
    item: Uuid,
    images: &[Uuid],
) -> Result<()> {
    if images.is_empty() {
        return Ok(());
    }
    sqlx::query("INSERT INTO item_revision_images(item_id,revision,asset_id) SELECT i.id,i.content_revision,x.asset_id FROM items i CROSS JOIN unnest($2::uuid[]) AS x(asset_id) WHERE i.id=$1 ON CONFLICT DO NOTHING")
        .bind(item).bind(images).execute(&mut *connection).await?;
    sqlx::query("INSERT INTO item_images(item_id,asset_id) SELECT $1,x.asset_id FROM unnest($2::uuid[]) AS x(asset_id)")
        .bind(item).bind(images).execute(&mut *connection).await?;
    Ok(())
}

async fn validate_item_on(
    conn: &mut sqlx::PgConnection,
    user: &auth::User,
    collection: Uuid,
    body: &Value,
) -> Result<(Option<Uuid>, Option<Uuid>)> {
    let kind = required(body, "kind")?;
    if !["content", "video", "document", "file"].contains(&kind) {
        return Err(bad("课程类型无效"));
    }
    let asset = optional_uuid(body, "asset_id")?;
    let subtitle = optional_uuid(body, "subtitle_asset_id")?;
    optional_bool(body, "deleted")?;
    optional_text(body, "description")?;
    if subtitle.is_some() && kind != "video" {
        return Err(bad("只有视频课程可以配置字幕"));
    }
    if let Some(subtitle) = subtitle {
        let yes:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets a WHERE a.id=$1 AND a.media_type='text/vtt' AND a.state='ready' AND a.recycle_at IS NULL AND (a.owner_id=$2 OR $3 OR EXISTS(SELECT 1 FROM items i WHERE i.collection_id=$4 AND i.subtitle_asset_id=a.id) OR EXISTS(SELECT 1 FROM item_revisions r JOIN items i ON i.id=r.item_id WHERE i.collection_id=$4 AND r.snapshot->>'subtitle_asset_id'=$1::text)))").bind(subtitle).bind(user.id).bind(user.platform_role=="admin").bind(collection).fetch_one(&mut *conn).await?;
        if !yes {
            return Err(bad("字幕文件不可用或没有使用权限"));
        }
    }
    let markdown = optional_text(body, "body_markdown")?.unwrap_or("");
    if markdown.len() > 1_000_000 {
        return Err(bad("正文过长"));
    }
    if kind == "content" && markdown.trim().is_empty() {
        return Err(bad("正文不能为空"));
    }
    if kind != "content" && asset.is_none() {
        return Err(bad("请选择主要文件"));
    }
    if let Some(asset) = asset {
        let yes:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets a WHERE a.id=$1 AND (a.owner_id=$2 OR $3 OR EXISTS(SELECT 1 FROM items i WHERE i.collection_id=$4 AND (i.asset_id=a.id OR EXISTS(SELECT 1 FROM item_revisions r WHERE r.item_id=i.id AND r.asset_id=a.id)))) AND a.state='ready' AND a.recycle_at IS NULL AND ($5 IN ('file','content') OR ($5='video' AND a.media_type LIKE 'video/%') OR ($5='document' AND (a.media_type='application/pdf' OR a.media_type LIKE 'application/vnd.openxmlformats-officedocument.%'))))").bind(asset).bind(user.id).bind(user.platform_role=="admin").bind(collection).bind(kind).fetch_one(&mut *conn).await?;
        if !yes {
            return Err(bad("文件尚未就绪或没有访问权限"));
        }
    }
    completion_conditions(body)?;
    Ok((asset, subtitle))
}

fn completion_conditions(body: &Value) -> Result<(i32, f32)> {
    let seconds = match body.get("reading_seconds") {
        None | Some(Value::Null) => 60,
        Some(value) => value.as_i64().ok_or_else(|| bad("阅读时长必须为整数"))?,
    };
    let ratio = match body.get("completion_ratio") {
        None | Some(Value::Null) => 0.9,
        Some(value) => value.as_f64().ok_or_else(|| bad("完成比例必须为数值"))?,
    };
    if !(0..=86400).contains(&seconds) || !ratio.is_finite() || !(0.0..=1.0).contains(&ratio) {
        return Err(bad("完成条件无效"));
    }
    Ok((seconds as i32, ratio as f32))
}

pub(crate) async fn item_location_on<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    collection: Uuid,
    body: &Value,
) -> Result<String> {
    let kind: String =
        sqlx::query_scalar("SELECT kind FROM collections WHERE id=$1 AND NOT deleted")
            .bind(collection)
            .fetch_optional(executor)
            .await?
            .ok_or(crate::domain::missing())?;
    let raw = optional_text(body, "chapter")?.unwrap_or("").trim();
    if kind != "resource" {
        if raw.chars().count() > 200 {
            return Err(bad("章节名称过长"));
        }
        return Ok(raw.to_string());
    }
    let normalized = raw.replace('\\', "/");
    let mut segments = Vec::new();
    for segment in normalized
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        if segment == "." || segment == ".." {
            return Err(bad("资料目录不能包含 . 或 .."));
        }
        if segment.chars().count() > 100 {
            return Err(bad("资料目录名称过长"));
        }
        segments.push(segment);
    }
    let path = segments.join("/");
    if path.chars().count() > 500 {
        return Err(bad("资料目录路径过长"));
    }
    Ok(path)
}

fn optional_position(body: &Value) -> Result<Option<i32>> {
    match body.get("position") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .map(Some)
            .ok_or_else(|| bad("排序值必须为 32 位整数")),
    }
}

fn position(body: &Value) -> Result<i32> {
    Ok(optional_position(body)?.unwrap_or(0))
}

struct ItemWrite {
    kind: String,
    asset: Option<Uuid>,
    subtitle: Option<Uuid>,
    markdown: String,
    blocks: Option<Value>,
    images: Vec<Uuid>,
}

async fn prepare_item_write(
    conn: &mut sqlx::PgConnection,
    user: &auth::User,
    collection: Uuid,
    item: Uuid,
    incoming: &Value,
    prior: Option<&Value>,
    blocks: Option<learning_blocks::Blocks>,
) -> Result<ItemWrite> {
    if let Some(blocks) = blocks {
        let media = learning_blocks::validate_assets(conn, user, collection, &blocks).await?;
        let bridge = blocks.bridge(&media);
        let mut images = std::collections::BTreeSet::new();
        if let Some(entries) = blocks.value.as_array() {
            let ordinary_course = if entries.iter().any(|block| block["kind"] == "markdown") {
                allows_external_course_images(&mut *conn, collection).await?
            } else {
                false
            };
            for block in entries {
                if let Some(markdown) = block.get("markdown") {
                    images.extend(
                        validate_images_with_policy(
                            &mut *conn,
                            user,
                            collection,
                            &json!({"body_markdown": markdown}),
                            ordinary_course,
                        )
                        .await?,
                    );
                }
            }
        }
        let images = images.into_iter().collect();
        return Ok(ItemWrite {
            kind: bridge.kind.to_owned(),
            asset: bridge.asset,
            subtitle: bridge.subtitle,
            markdown: bridge.markdown,
            blocks: Some(blocks.value),
            images,
        });
    }
    if let Some(old) = prior.filter(|row| row["blocks"].is_array()) {
        // A request from an old client must never erase or replace already-authored blocks.
        for key in ["kind", "asset_id", "subtitle_asset_id", "body_markdown"] {
            if let Some(new_value) = incoming.get(key) {
                if new_value != &old[key] {
                    return Err(bad("此内容已使用板块，请在新版编辑器修改正文或文件"));
                }
            }
        }
        let images: Vec<Uuid> =
            sqlx::query_scalar("SELECT asset_id FROM item_images WHERE item_id=$1")
                .bind(item)
                .fetch_all(&mut *conn)
                .await?;
        return Ok(ItemWrite {
            kind: required(old, "kind")?.to_owned(),
            asset: optional_uuid(old, "asset_id")?,
            subtitle: optional_uuid(old, "subtitle_asset_id")?,
            markdown: old["body_markdown"].as_str().unwrap_or("").to_owned(),
            blocks: Some(old["blocks"].clone()),
            images,
        });
    }
    let (asset, subtitle) = validate_item_on(conn, user, collection, incoming).await?;
    let ordinary_markdown = incoming["kind"] == "content"
        && allows_external_course_images(&mut *conn, collection).await?;
    let images =
        validate_images_with_policy(&mut *conn, user, collection, incoming, ordinary_markdown)
            .await?;
    Ok(ItemWrite {
        kind: required(incoming, "kind")?.to_owned(),
        asset,
        subtitle,
        markdown: incoming["body_markdown"].as_str().unwrap_or("").to_owned(),
        blocks: None,
        images,
    })
}

async fn create_item(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(collection): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    manage(&app, &user, collection).await?;
    let blocks = learning_blocks::input(&body)?;
    let id = Uuid::new_v4();
    let mut tx = app.db.begin().await?;
    let selected = prepare_item_write(&mut tx, &user, collection, id, &body, None, blocks).await?;
    let location = item_location_on(&mut *tx, collection, &body).await?;
    let (seconds, ratio) = completion_conditions(&body)?;
    let description = optional_text(&body, "description")?.unwrap_or("");
    sqlx::query::<sqlx::Postgres>("INSERT INTO items(id,collection_id,title,description,kind,asset_id,subtitle_asset_id,body_markdown,chapter,position,reading_seconds,completion_ratio,blocks) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)")
        .bind(id).bind(collection).bind(required(&body,"title")?).bind(description)
        .bind(&selected.kind).bind(selected.asset).bind(selected.subtitle).bind(&selected.markdown)
        .bind(&location).bind(position(&body)?).bind(seconds).bind(ratio).bind(&selected.blocks).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot) SELECT id,content_revision,asset_id,body_markdown,to_jsonb(items) FROM items WHERE id=$1")
        .bind(id).execute(&mut *tx).await?;
    insert_item_images(&mut tx, id, &selected.images).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn update_item(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((collection, item)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    manage(&app, &user, collection).await?;
    if body.get("ordered_ids").is_some() {
        if body.get("blocks").is_some() {
            return Err(bad("不能同时重排内容和修改板块"));
        }
        let parse = |key: &str| {
            serde_json::from_value::<Vec<Uuid>>(body[key].clone()).map_err(|_| bad("内容顺序无效"))
        };
        let ordered = parse("ordered_ids")?;
        let expected = parse("expected_ids")?;
        let ids: std::collections::HashSet<_> = ordered.iter().copied().collect();
        if ids.len() != ordered.len() || !ids.contains(&item) {
            return Err(bad("内容顺序无效"));
        }
        let mut tx = app.db.begin().await?;
        sqlx::query("SELECT id FROM collections WHERE id=$1 FOR UPDATE")
            .bind(collection)
            .execute(&mut *tx)
            .await?;
        let current: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM items WHERE collection_id=$1 AND NOT deleted AND purged_at IS NULL ORDER BY position,id FOR UPDATE",
        ).bind(collection).fetch_all(&mut *tx).await?;
        if current != expected {
            return Err(crate::domain::Error(
                axum::http::StatusCode::CONFLICT,
                "内容顺序已变化，请刷新后重试".into(),
            ));
        }
        if current.len() != ordered.len() || current.iter().any(|id| !ids.contains(id)) {
            return Err(bad("请仅排列当前集合中的有效内容"));
        }
        sqlx::query("UPDATE items i SET position=(o.n-1)::int FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id,n) WHERE i.collection_id=$1 AND i.id=o.id AND i.position IS DISTINCT FROM (o.n-1)::int")
            .bind(collection).bind(&ordered).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(Json(json!({"ok":true})));
    }
    if let Some(deleted) = optional_bool(&body, "deleted")?.filter(|_| {
        body.get("title").is_none()
            && body.get("blocks").is_none()
            && body.get("expected_content_revision").is_none()
    }) {
        let count = sqlx::query("UPDATE items SET deleted=$3 WHERE id=$1 AND collection_id=$2")
            .bind(item)
            .bind(collection)
            .bind(deleted)
            .execute(&app.db)
            .await?;
        if count.rows_affected() == 0 {
            return Err(crate::domain::missing());
        }
        return Ok(Json(json!({"ok":true})));
    }
    let mut tx = app.db.begin().await?;
    let prior: Value = sqlx::query_scalar("SELECT to_jsonb(i) FROM items i WHERE i.id=$1 AND i.collection_id=$2 AND i.purged_at IS NULL FOR UPDATE")
        .bind(item).bind(collection).fetch_optional(&mut *tx).await?.ok_or(crate::domain::missing())?;
    if let Some(expected) = body.get("expected_content_revision") {
        let expected = expected
            .as_i64()
            .filter(|n| *n >= 1)
            .ok_or(bad("预期内容修订号无效"))?;
        if prior["content_revision"].as_i64() != Some(expected) {
            return Err(crate::domain::Error(
                axum::http::StatusCode::CONFLICT,
                "内容已有更新，请刷新后再保存".into(),
            ));
        }
    }
    // Legacy GETs and revision snapshots include blocks:null. Only a still-legacy
    // row, checked under FOR UPDATE, may round-trip that sentinel on PATCH.
    let blocks =
        if body.get("blocks") == Some(&Value::Null) && prior.get("blocks") == Some(&Value::Null) {
            None
        } else {
            learning_blocks::input(&body)?
        };
    let mut meta = body.clone();
    if blocks.is_some() || prior["blocks"].is_array() {
        for key in [
            "title",
            "description",
            "chapter",
            "position",
            "reading_seconds",
            "completion_ratio",
        ] {
            if meta.get(key).is_none() {
                meta[key] = prior[key].clone();
            }
        }
    }
    let selected = prepare_item_write(
        &mut tx,
        &user,
        collection,
        item,
        &body,
        Some(&prior),
        blocks,
    )
    .await?;
    let location = item_location_on(&mut *tx, collection, &meta).await?;
    let (seconds, ratio) = completion_conditions(&meta)?;
    let title = required(&meta, "title")?;
    let description = optional_text(&meta, "description")?.unwrap_or("");
    let changed=sqlx::query::<sqlx::Postgres>("UPDATE items SET content_revision=content_revision+CASE WHEN asset_id IS DISTINCT FROM $3 OR subtitle_asset_id IS DISTINCT FROM $4 OR body_markdown IS DISTINCT FROM $5 OR title IS DISTINCT FROM $6 OR description IS DISTINCT FROM $7 OR chapter IS DISTINCT FROM $8 OR position IS DISTINCT FROM $9 OR reading_seconds IS DISTINCT FROM $10 OR completion_ratio IS DISTINCT FROM $11 OR kind IS DISTINCT FROM $12 OR deleted IS DISTINCT FROM COALESCE($13,deleted) OR blocks IS DISTINCT FROM $14 THEN 1 ELSE 0 END,revision=revision+CASE WHEN asset_id IS DISTINCT FROM $3 OR kind IS DISTINCT FROM $12 OR (kind='content' AND body_markdown IS DISTINCT FROM $5) OR reading_seconds IS DISTINCT FROM $10 OR completion_ratio IS DISTINCT FROM $11 OR blocks IS DISTINCT FROM $14 THEN 1 ELSE 0 END,asset_id=$3,subtitle_asset_id=$4,body_markdown=$5,title=$6,description=$7,chapter=$8,position=$9,reading_seconds=$10,completion_ratio=$11,kind=$12,deleted=COALESCE($13,deleted),blocks=$14 WHERE id=$1 AND collection_id=$2 AND purged_at IS NULL")
        .bind(item).bind(collection).bind(selected.asset).bind(selected.subtitle).bind(&selected.markdown)
        .bind(title).bind(description).bind(&location).bind(position(&meta)?).bind(seconds).bind(ratio)
        .bind(&selected.kind).bind(optional_bool(&meta,"deleted")?).bind(&selected.blocks).execute(&mut *tx).await?;
    if changed.rows_affected() == 0 {
        return Err(crate::domain::missing());
    }
    sqlx::query("INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot) SELECT id,content_revision,asset_id,body_markdown,to_jsonb(items) FROM items WHERE id=$1 ON CONFLICT DO NOTHING")
        .bind(item).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM item_images WHERE item_id=$1")
        .bind(item)
        .execute(&mut *tx)
        .await?;
    insert_item_images(&mut tx, item, &selected.images).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn class_collections(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let teacher = crate::rbac::legacy_manager(&app, user.id, class).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(c)||jsonb_build_object('position',cc.position,'open_at',cc.open_at,'allow_download',cc.allow_download,'owner_name',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id) FROM class_collections cc JOIN collections c ON c.id=cc.collection_id JOIN users u ON u.id=c.owner_id WHERE cc.class_id=$1 AND NOT c.deleted AND ($2 OR (c.published AND (cc.open_at IS NULL OR cc.open_at<=now()))) ORDER BY cc.position,c.name")
 .bind(class).bind(teacher).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn link(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    if optional_bool(&body, "create_exclusive")?.unwrap_or(false) {
        return create_exclusive_collection(&app, &user, class, &body).await;
    }
    let collection = crate::domain::id(&body, "collection_id")?;
    let linked:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM class_collections cc JOIN collections c ON c.id=cc.collection_id WHERE cc.class_id=$1 AND cc.collection_id=$2 AND NOT c.deleted)").bind(class).bind(collection).fetch_one(&app.db).await?;
    if !linked {
        manage(&app, &user, collection).await?;
    }
    let deleted: bool = sqlx::query_scalar("SELECT deleted FROM collections WHERE id=$1")
        .bind(collection)
        .fetch_one(&app.db)
        .await?;
    if deleted {
        return Err(bad("请先恢复集合再关联教学班"));
    }
    let open = optional_text(&body, "open_at")?
        .map(str::parse::<chrono::DateTime<chrono::Utc>>)
        .transpose()
        .map_err(|_| bad("开放时间无效"))?;
    let position = optional_position(&body)?;
    let download = optional_bool(&body, "allow_download")?;
    sqlx::query("INSERT INTO class_collections(class_id,collection_id,position,open_at,allow_download) VALUES($1,$2,COALESCE($3,0),$4,COALESCE($5,true)) ON CONFLICT(class_id,collection_id) DO UPDATE SET position=COALESCE($3,class_collections.position),open_at=CASE WHEN $6 THEN $4 ELSE class_collections.open_at END,allow_download=COALESCE($5,class_collections.allow_download)")
        .bind(class).bind(collection).bind(position).bind(open).bind(download).bind(body.get("open_at").is_some()).execute(&app.db).await?;
    Ok(Json(json!({"ok":true})))
}

// A dedicated collection is created and linked atomically under the existing class roster.
async fn create_exclusive_collection(
    app: &App,
    user: &auth::User,
    class: Uuid,
    body: &Value,
) -> Result<Json<Value>> {
    if body.get("collection_id").is_some() {
        return Err(bad("创建专属集合时不得指定已有共享集合"));
    }
    crate::features::require(app, "content", Some(class)).await?;
    let kind = required(body, "kind")?;
    if !["course", "resource"].contains(&kind) {
        return Err(bad("集合类型无效"));
    }
    let name = required(body, "name")?;
    let description = optional_text(body, "description")?.unwrap_or("");
    if name.chars().count() > 200 || name.contains('\0') || description.chars().count() > 4000 {
        return Err(bad("集合名称或说明过长"));
    }
    let mut tx = app.db.begin().await?;
    let owner: Uuid = sqlx::query_scalar("SELECT owner_id FROM classes WHERE id=$1 AND deleted_at IS NULL AND authorization_legacy_manager($2,id) FOR UPDATE")
        .bind(class).bind(user.id).fetch_optional(&mut *tx).await?.ok_or_else(forbidden)?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO collections(id,owner_id,kind,name,description,exclusive_class_id) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(id).bind(owner).bind(kind).bind(name).bind(description).bind(class).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO class_collections(class_id,collection_id) VALUES($1,$2)")
        .bind(class)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"id":id})))
}

async fn unlink(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, collection)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let exclusive: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND exclusive_class_id=$2)",
    )
    .bind(collection)
    .bind(class)
    .fetch_one(&app.db)
    .await?;
    if exclusive {
        return Err(bad("课程专属集合不可解除关联；如需删除请使用内容库回收站"));
    }
    sqlx::query("DELETE FROM class_collections WHERE class_id=$1 AND collection_id=$2")
        .bind(class)
        .bind(collection)
        .execute(&app.db)
        .await?;
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::{completion_conditions, optional_bool, optional_uuid, position};
    use serde_json::json;

    #[test]
    fn completion_and_optional_fields_validate_types() {
        assert_eq!(completion_conditions(&json!({})).unwrap(), (60, 0.9));
        assert_eq!(
            completion_conditions(&json!({"reading_seconds":0,"completion_ratio":1})).unwrap(),
            (0, 1.0)
        );
        for value in [
            json!("60"),
            json!(true),
            json!(1.5),
            json!(-1),
            json!(86401),
        ] {
            assert!(completion_conditions(&json!({"reading_seconds":value})).is_err());
        }
        for value in [json!("0.9"), json!(false), json!(-0.1), json!(1.1)] {
            assert!(completion_conditions(&json!({"completion_ratio":value})).is_err());
        }
        assert!(optional_uuid(&json!({"asset_id":12}), "asset_id").is_err());
        assert!(optional_uuid(&json!({"asset_id":"invalid"}), "asset_id").is_err());
        assert_eq!(
            optional_uuid(&json!({"asset_id":null}), "asset_id").unwrap(),
            None
        );
        assert!(optional_bool(&json!({"allow_download":"false"}), "allow_download").is_err());
    }

    #[test]
    fn position_validates_integer_type_and_range() {
        assert_eq!(position(&json!({})).unwrap(), 0);
        assert_eq!(position(&json!({"position": null})).unwrap(), 0);
        assert_eq!(position(&json!({"position": i32::MIN})).unwrap(), i32::MIN);
        assert_eq!(position(&json!({"position": i32::MAX})).unwrap(), i32::MAX);
        for value in [
            json!(i64::from(i32::MIN) - 1),
            json!(i64::from(i32::MAX) + 1),
            json!(u64::MAX),
            json!(1.5),
            json!("1"),
            json!(true),
        ] {
            assert_eq!(
                position(&json!({"position": value})).unwrap_err().0,
                axum::http::StatusCode::BAD_REQUEST
            );
        }
    }
}
