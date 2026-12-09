use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::HeaderMap,
    routing::{get, post, put},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::{collections::HashSet, io::ErrorKind, sync::Arc, time::Duration};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;
const CHUNK: i64 = 8 * 1024 * 1024;
const WORKSPACE_ROOT: &str = "upload-work";

fn workspace(id: Uuid) -> String {
    format!("{WORKSPACE_ROOT}/{id}")
}

async fn remove_workspace(app: &App, id: Uuid) {
    let path = match app.storage.local_path(workspace(id)) {
        Ok(path) => path,
        Err(error) => {
            tracing::warn!(error=?error,"invalid upload workspace");
            return;
        }
    };
    if let Err(error) = tokio::fs::remove_dir_all(path).await {
        if error.kind() != ErrorKind::NotFound {
            tracing::warn!(error=?error,"upload workspace cleanup deferred");
        }
    }
}

async fn cleanup_unpublished_local_file(app: &App, id: Uuid) -> anyhow::Result<()> {
    let marker = format!("{}/local-destination", workspace(id));
    let destination = match tokio::fs::read_to_string(app.storage.local_path(marker)?).await {
        Ok(destination) => destination,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let Some(extension) = destination.strip_prefix(&format!("{id}.")) else {
        return Ok(());
    };
    if !extension.bytes().all(|b| b.is_ascii_alphanumeric()) || media_type(&destination).is_none() {
        return Ok(());
    }
    let referenced: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM assets WHERE path=$1 OR preview_path=$1) OR EXISTS(SELECT 1 FROM uploads WHERE destination=$1 AND state='uploading')",
    )
    .bind(&destination)
    .fetch_one(&app.db)
    .await?;
    if !referenced {
        match app.storage.remove_file(&destination).await {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

async fn cleanup_workspace_batch(app: &App, ids: &[Uuid]) -> anyhow::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let active: HashSet<Uuid> = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM uploads WHERE id=ANY($1) AND state='uploading'",
    )
    .bind(ids)
    .fetch_all(&app.db)
    .await?
    .into_iter()
    .collect();
    for &id in ids {
        if !active.contains(&id) {
            if let Err(error) = cleanup_unpublished_local_file(app, id).await {
                tracing::warn!(error=?error,"unpublished local upload cleanup deferred");
                continue;
            }
            remove_workspace(app, id).await;
        }
    }
    Ok(())
}

async fn cleanup_workspaces(app: &App) -> anyhow::Result<()> {
    let mut entries = match tokio::fs::read_dir(app.storage.local_path(WORKSPACE_ROOT)?).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let mut ids = Vec::with_capacity(128);
    while let Some(entry) = entries.next_entry().await? {
        if !entry.file_type().await?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Ok(id) = name.parse::<Uuid>() else {
            continue;
        };
        if id.to_string() != name {
            continue;
        }
        ids.push(id);
        if ids.len() == 128 {
            cleanup_workspace_batch(app, &ids).await?;
            ids.clear();
        }
    }
    cleanup_workspace_batch(app, &ids).await
}

// Resumable-upload workspaces belong to the API's local storage, which may
// be separate from a remote media worker's local storage.
pub async fn schedule_workspace_cleanup(app: Arc<App>) {
    loop {
        let result = cleanup_workspaces(&app).await;
        crate::scheduler::observe(&app, "upload_workspaces", result.is_ok()).await;
        if let Err(error) = result {
            tracing::warn!(error=?error,"upload workspace cleanup failed");
        }
        tokio::time::sleep(Duration::from_secs(15)).await;
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/uploads", post(start))
        .route("/uploads/{id}", get(status))
        .route(
            "/uploads/{id}/chunks/{position}",
            put(chunk).layer(DefaultBodyLimit::max(CHUNK as usize)),
        )
        .route("/uploads/{id}/complete", post(complete))
}
fn media_type(name: &str) -> Option<&'static str> {
    match name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        "pdf" => Some("application/pdf"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "txt" | "java" => Some("text/plain"),
        "zip" => Some("application/zip"),
        _ => None,
    }
}
async fn start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let class = crate::security::AttachmentScope::from_body(&body)?.discussion_class_id;
    let name = crate::domain::required(&body, "name")?;
    if name.len() > 255 || media_type(name).is_none() {
        return Err(bad("文件名或格式无效"));
    }
    let size = body["size"]
        .as_i64()
        .filter(|size| *size >= 0)
        .ok_or_else(|| bad("文件大小无效"))?;
    if size == 0 {
        return Err(bad("文件不能为空"));
    }
    if size > 8 * 1024 * 1024 * 1024 {
        return Err(bad("文件不能超过 8 GiB"));
    }
    let policy = crate::security::load(&app).await?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        name,
        size as u64,
        class,
        maximum,
    )?;
    let chunks = (size + CHUNK - 1) / CHUNK;
    let id = Uuid::new_v4();
    let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let destination = app.storage.allocate(&format!("{id}.{extension}")).await?;
    sqlx::query(
        "INSERT INTO uploads(id,owner_id,name,size,chunk_size,chunks,destination,discussion_class_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(id)
    .bind(user.id)
    .bind(name)
    .bind(size)
    .bind(CHUNK as i32)
    .bind(chunks as i32)
    .bind(destination)
    .bind(class)
    .execute(&app.db)
    .await?;
    Ok(Json(
        json!({"id":id,"chunk_size":CHUNK,"chunks":chunks,"received":[]}),
    ))
}
async fn owned(app: &App, user: Uuid, id: Uuid) -> Result<sqlx::postgres::PgRow> {
    sqlx::query("SELECT u.*,EXISTS(SELECT 1 FROM assets a WHERE a.id=u.asset_id AND a.recycle_at IS NULL) AS asset_available,CASE WHEN u.state='completed' THEN ARRAY(SELECT generate_series(0,u.chunks-1)) ELSE ARRAY(SELECT position FROM upload_chunks WHERE upload_id=u.id ORDER BY position) END AS received FROM uploads u WHERE id=$1 AND owner_id=$2")
        .bind(id)
        .bind(user)
        .fetch_optional(&app.db)
        .await?
        .ok_or(forbidden())
}
async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = owned(&app, user.id, id).await?;
    if row.get::<String, _>("state") == "completed" && !row.get::<bool, _>("asset_available") {
        return Err(missing());
    }
    let received: Vec<i32> = row.get("received");
    Ok(Json(
        json!({"id":id,"size":row.get::<i64,_>("size"),"chunk_size":row.get::<i32,_>("chunk_size"),"chunks":row.get::<i32,_>("chunks"),"state":row.get::<String,_>("state"),"asset_id":row.get::<Option<Uuid>,_>("asset_id"),"received":received}),
    ))
}
async fn chunk(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, position)): Path<(Uuid, i32)>,
    data: Bytes,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let class: Option<Uuid> =
        sqlx::query_scalar("SELECT discussion_class_id FROM uploads WHERE id=$1 AND owner_id=$2")
            .bind(id)
            .bind(user.id)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(forbidden)?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut tx = app.db.begin().await?;
    let row = sqlx::query(
        "SELECT name,size,chunks,state,discussion_class_id FROM uploads WHERE id=$1 AND owner_id=$2 FOR UPDATE",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(forbidden())?;
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        row.get::<String, _>("name").as_str(),
        row.get::<i64, _>("size") as u64,
        class,
        maximum,
    )?;
    let count: i32 = row.get("chunks");
    if row.get::<String, _>("state") != "uploading" || position < 0 || position >= count {
        return Err(bad("上传状态或分片编号无效"));
    }
    let expected = if position == count - 1 {
        row.get::<i64, _>("size") - i64::from(position) * CHUNK
    } else {
        CHUNK
    };
    if data.len() as i64 != expected {
        return Err(bad("分片大小不正确"));
    }
    let previous: Option<String> =
        sqlx::query_scalar("SELECT path FROM upload_chunks WHERE upload_id=$1 AND position=$2")
            .bind(id)
            .bind(position)
            .fetch_optional(&mut *tx)
            .await?;
    let work = workspace(id);
    app.storage.create_dir(&work).await?;
    let path = format!("{work}/{position}-{}.part", Uuid::new_v4());
    app.storage.write(&path, &data).await?;
    sqlx::query("INSERT INTO upload_chunks(upload_id,position,path,size) VALUES($1,$2,$3,$4) ON CONFLICT(upload_id,position) DO UPDATE SET path=$3,size=$4").bind(id).bind(position).bind(&path).bind(data.len() as i32).execute(&mut *tx).await?;
    sqlx::query("UPDATE uploads SET updated_at=now() WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if let Some(previous) = previous.filter(|previous| previous != &path) {
        if let Err(error) = app.storage.remove_file(previous).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(error=?error,"failed to remove replaced upload chunk");
            }
        }
    }
    Ok(Json(json!({"position":position,"received":true})))
}

async fn remove_chunk_files(app: &App, paths: Vec<String>) {
    for path in paths {
        if let Err(error) = app.storage.remove_file(path).await
            && error.kind() != ErrorKind::NotFound
        {
            tracing::warn!(error=?error,"failed to remove upload chunk");
        }
    }
}

async fn complete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let class: Option<Uuid> =
        sqlx::query_scalar("SELECT discussion_class_id FROM uploads WHERE id=$1 AND owner_id=$2")
            .bind(id)
            .bind(user.id)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(forbidden)?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT * FROM uploads WHERE id=$1 AND owner_id=$2 FOR UPDATE")
        .bind(id)
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(forbidden())?;
    if row.get::<String, _>("state") == "completed" {
        let asset = row.get::<Option<Uuid>, _>("asset_id").ok_or_else(missing)?;
        let value:Value=sqlx::query_scalar("SELECT (to_jsonb(a)-'path'-'preview_path')||jsonb_build_object('url','/api/v1/assets/'||a.id::text) FROM assets a WHERE id=$1 AND recycle_at IS NULL").bind(asset).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
        return Ok(Json(value));
    }
    let name: String = row.get("name");
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        &name,
        row.get::<i64, _>("size") as u64,
        class,
        maximum,
    )?;
    let parts = sqlx::query(
        "SELECT path,size,position FROM upload_chunks WHERE upload_id=$1 ORDER BY position",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    if parts.len() != row.get::<i32, _>("chunks") as usize {
        return Err(bad("仍有分片尚未上传"));
    }
    let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mime = media_type(&name).ok_or(bad("文件格式无效"))?;
    let asset = id;
    let work = workspace(id);
    app.storage.create_dir(&work).await?;
    let path = format!("{work}/assembled.{extension}");
    // A retry may find an assembly left by an interrupted request.
    match app.storage.remove_file(&path).await {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let mut file = app.storage.create_new(&path).await?;
    let mut total = 0;
    let mut damaged = Vec::new();
    for (position, part) in parts.iter().enumerate() {
        if part.get::<i32, _>("position") != position as i32 {
            drop(file);
            let _ = app.storage.remove_file(&path).await;
            return Err(bad("分片不完整"));
        }
        let copied = match app.storage.open(part.get::<String, _>("path")).await {
            Ok(mut input) => tokio::io::copy(&mut input, &mut file).await?,
            Err(error) if error.kind() == ErrorKind::NotFound => 0,
            Err(error) => return Err(error.into()),
        };
        if copied != part.get::<i32, _>("size") as u64 {
            damaged.push(position as i32);
        }
        total += copied;
    }
    if !damaged.is_empty() {
        drop(file);
        let _ = app.storage.remove_file(&path).await;
        let paths = sqlx::query_scalar(
            "DELETE FROM upload_chunks WHERE upload_id=$1 AND position=ANY($2) RETURNING path",
        )
        .bind(id)
        .bind(&damaged)
        .fetch_all(&mut *tx)
        .await?;
        sqlx::query("UPDATE uploads SET updated_at=now() WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        remove_chunk_files(&app, paths).await;
        return Err(crate::domain::Error(
            axum::http::StatusCode::CONFLICT,
            "部分分片需要重新上传，请重新选择同一文件继续上传。".into(),
        ));
    }
    file.flush().await?;
    drop(file);
    if total != row.get::<i64, _>("size") as u64 {
        let _ = app.storage.remove_file(&path).await;
        return Err(bad("合并文件大小不匹配"));
    }
    let metadata = if matches!(extension.as_str(), "docx" | "pptx" | "xlsx") {
        let full_path = app.storage.local_path(&path)?;
        let document_extension = extension.clone();
        match tokio::task::spawn_blocking(move || -> Result<Value> {
            let invalid_content = |error: anyhow::Error| {
                crate::domain::Error(
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    error.to_string(),
                )
            };
            crate::assets::validate_document(std::fs::File::open(&full_path)?, &document_extension)
                .map_err(invalid_content)?;
            crate::assets::office_metadata(std::fs::File::open(&full_path)?, &document_extension)
                .map_err(invalid_content)
        })
        .await
        .map_err(anyhow::Error::from)?
        {
            Ok(metadata) => metadata,
            Err(error) => {
                let _ = app.storage.remove_file(&path).await;
                return Err(error);
            }
        }
    } else {
        json!({})
    };
    let destination = row
        .get::<Option<String>, _>("destination")
        .unwrap_or_else(|| format!("{asset}.{extension}"));
    let remote = app.storage.provider_using(&destination, &mut *tx).await?;
    if remote.is_none() {
        app.storage
            .write(format!("{work}/local-destination"), destination.as_bytes())
            .await?;
    }
    app.storage
        .publish_resolved(&path, &destination, mime, remote)
        .await?;
    let state = if matches!(
        extension.as_str(),
        "docx" | "pptx" | "xlsx" | "mp4" | "webm" | "mov"
    ) {
        "processing"
    } else {
        "ready"
    };
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)").bind(asset).bind(user.id).bind(&name).bind(destination).bind(mime).bind(total as i64).bind(state).bind(&metadata).execute(&mut *tx).await?;
    if state == "processing" {
        sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,$2,$3,$4)")
            .bind(Uuid::new_v4())
            .bind(if mime.starts_with("video/") {
                "probe"
            } else {
                "document"
            })
            .bind(json!({"asset_id":asset}))
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    let part_paths = parts
        .iter()
        .map(|part| part.get::<String, _>("path"))
        .collect::<Vec<_>>();
    sqlx::query("UPDATE uploads SET state='completed',asset_id=$2,updated_at=now() WHERE id=$1")
        .bind(id)
        .bind(asset)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM upload_chunks WHERE upload_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    remove_chunk_files(&app, part_paths).await;
    remove_workspace(&app, id).await;
    Ok(Json(
        json!({"id":asset,"name":name,"url":format!("/api/v1/assets/{asset}"),"state":state,"media_type":mime,"size":total,"metadata":metadata}),
    ))
}

pub async fn cleanup_expired(app: &App) -> anyhow::Result<()> {
    let hours = crate::runtime_settings::load(app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?
        .number("UPLOAD_SESSION_RETENTION_HOURS");
    let mut tx = app.db.begin().await?;
    let expired = sqlx::query("SELECT id,name,destination,state FROM uploads WHERE updated_at<now()-($1::text||' hours')::interval ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED")
        .bind(hours).fetch_all(&mut *tx).await?;
    let ids: Vec<Uuid> = expired.iter().map(|row| row.get("id")).collect();
    let paths: Vec<String> =
        sqlx::query_scalar("DELETE FROM upload_chunks WHERE upload_id=ANY($1) RETURNING path")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await?;
    for row in expired {
        // A previous completion may have published the object before its
        // database transaction failed. Remove it when the session expires.
        if row.get::<String, _>("state") == "uploading" {
            let destination = row.get::<Option<String>, _>("destination").or_else(|| {
                let name: String = row.get("name");
                media_type(&name)?;
                let id: Uuid = row.get("id");
                let extension = name.rsplit('.').next()?.to_ascii_lowercase();
                Some(format!("{id}.{extension}"))
            });
            if let Some(path) = destination {
                sqlx::query(
                    "INSERT INTO storage_deletions(path) VALUES($1) ON CONFLICT DO NOTHING",
                )
                .bind(path)
                .execute(&mut *tx)
                .await?;
            }
        }
    }
    sqlx::query("DELETE FROM uploads WHERE id=ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for path in paths {
        if let Err(error) = app.storage.remove_file(path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(error=?error,"failed to remove expired upload chunk");
            }
        }
    }
    Ok(())
}
