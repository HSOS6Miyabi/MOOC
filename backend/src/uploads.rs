use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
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
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;
const CHUNK: i64 = 8 * 1024 * 1024;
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
    if !["teacher", "admin"].contains(&user.platform_role.as_str()) {
        return Err(forbidden());
    }
    let name = crate::domain::required(&body, "name")?;
    if name.len() > 255 || media_type(name).is_none() {
        return Err(bad("文件名或格式无效"));
    }
    let size = body["size"].as_i64().ok_or(bad("文件大小无效"))?;
    if !(1..=8 * 1024 * 1024 * 1024).contains(&size) {
        return Err(bad("文件不能超过 8 GiB"));
    }
    let chunks = (size + CHUNK - 1) / CHUNK;
    let id = Uuid::new_v4();
    let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let destination = app.storage.allocate(&format!("{id}.{extension}")).await?;
    let destination = destination.starts_with("s3/").then_some(destination);
    sqlx::query(
        "INSERT INTO uploads(id,owner_id,name,size,chunk_size,chunks,destination) VALUES($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(id)
    .bind(user.id)
    .bind(name)
    .bind(size)
    .bind(CHUNK as i32)
    .bind(chunks as i32)
    .bind(destination)
    .execute(&app.db)
    .await?;
    Ok(Json(
        json!({"id":id,"chunk_size":CHUNK,"chunks":chunks,"received":[]}),
    ))
}
async fn owned(app: &App, user: Uuid, id: Uuid) -> Result<sqlx::postgres::PgRow> {
    sqlx::query("SELECT * FROM uploads WHERE id=$1 AND owner_id=$2")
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
    let received: Vec<i32> = if row.get::<String, _>("state") == "completed" {
        (0..row.get::<i32, _>("chunks")).collect()
    } else {
        sqlx::query_scalar(
            "SELECT position FROM upload_chunks WHERE upload_id=$1 ORDER BY position",
        )
        .bind(id)
        .fetch_all(&app.db)
        .await?
    };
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
    let user = auth::current(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let row =
        sqlx::query("SELECT size,chunks,state FROM uploads WHERE id=$1 AND owner_id=$2 FOR UPDATE")
            .bind(id)
            .bind(user.id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(forbidden())?;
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
    let path = format!("upload-{id}-{}-{}.part", position, Uuid::new_v4());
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
async fn complete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT * FROM uploads WHERE id=$1 AND owner_id=$2 FOR UPDATE")
        .bind(id)
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(forbidden())?;
    if let Some(asset) = row.get::<Option<Uuid>, _>("asset_id") {
        let value:Value=sqlx::query_scalar("SELECT (to_jsonb(a)-'path'-'preview_path')||jsonb_build_object('url','/api/v1/assets/'||a.id::text) FROM assets a WHERE id=$1").bind(asset).fetch_one(&mut *tx).await?;
        return Ok(Json(value));
    }
    let parts = sqlx::query(
        "SELECT path,size,position FROM upload_chunks WHERE upload_id=$1 ORDER BY position",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    if parts.len() != row.get::<i32, _>("chunks") as usize {
        return Err(bad("仍有分片尚未上传"));
    }
    let name: String = row.get("name");
    let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let mime = media_type(&name).ok_or(bad("文件格式无效"))?;
    let asset = Uuid::new_v4();
    let path = format!("{asset}.{extension}");
    let mut file = app.storage.create_new(&path).await?;
    let mut total = 0;
    for (position, part) in parts.iter().enumerate() {
        if part.get::<i32, _>("position") != position as i32 {
            drop(file);
            let _ = app.storage.remove_file(&path).await;
            return Err(bad("分片不完整"));
        }
        let mut input = app.storage.open(part.get::<String, _>("path")).await?;
        let copied = tokio::io::copy(&mut input, &mut file).await?;
        if copied != part.get::<i32, _>("size") as u64 {
            drop(file);
            let _ = app.storage.remove_file(&path).await;
            return Err(bad("分片长度不匹配"));
        }
        total += copied;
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
        match tokio::task::spawn_blocking(move || {
            crate::assets::validate_document(
                std::fs::File::open(&full_path)?,
                &document_extension,
            )?;
            crate::assets::office_metadata(std::fs::File::open(&full_path)?, &document_extension)
        })
        .await
        .map_err(anyhow::Error::from)?
        {
            Ok(metadata) => metadata,
            Err(error) => {
                let _ = app.storage.remove_file(&path).await;
                return Err(bad(&error.to_string()));
            }
        }
    } else {
        json!({})
    };
    let destination = row
        .get::<Option<String>, _>("destination")
        .unwrap_or_else(|| path.clone());
    let remote = app.storage.provider_using(&destination, &mut *tx).await?;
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
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)").bind(asset).bind(user.id).bind(name).bind(destination).bind(mime).bind(total as i64).bind(state).bind(&metadata).execute(&mut *tx).await?;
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
    for path in part_paths {
        if let Err(error) = app.storage.remove_file(path).await {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(error=?error,"failed to remove completed upload chunk");
            }
        }
    }
    Ok(Json(
        json!({"id":asset,"url":format!("/api/v1/assets/{asset}"),"state":state,"media_type":mime,"size":total,"metadata":metadata}),
    ))
}

pub async fn cleanup_expired(app: &App) -> anyhow::Result<()> {
    let hours = crate::runtime_settings::load(app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?
        .number("UPLOAD_SESSION_RETENTION_HOURS");
    let mut tx = app.db.begin().await?;
    let expired = sqlx::query("SELECT id,destination,state FROM uploads WHERE updated_at<now()-($1::text||' hours')::interval ORDER BY updated_at LIMIT 100 FOR UPDATE SKIP LOCKED")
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
            if let Some(path) = row.get::<Option<String>, _>("destination") {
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
