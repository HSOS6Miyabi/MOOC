use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
    s3::{self, PART_SIZE, Provider},
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde_json::{Value, json};
use sqlx::{Acquire, Row, postgres::PgRow};
use std::{io::ErrorKind, sync::Arc};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/storage/uploads", post(start))
        .route("/storage/uploads/{id}", get(status).delete(cancel))
        .route(
            "/storage/uploads/{id}/parts/{position}",
            post(part_url)
                .put(proxy_part)
                .layer(DefaultBodyLimit::max(PART_SIZE as usize)),
        )
        .route("/storage/uploads/{id}/complete", post(complete))
}

fn extension(name: &str) -> String {
    name.rsplit('.').next().unwrap_or("").to_ascii_lowercase()
}
fn image(ext: &str) -> bool {
    ext == "avif"
}
fn mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "vtt" => "text/vtt",
        "txt" | "java" => "text/plain",
        "zip" => "application/zip",
        _ => return None,
    })
}
fn document(ext: &str) -> bool {
    matches!(ext, "docx" | "pptx" | "xlsx")
}

async fn start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let name = crate::domain::required(&body, "name")?;
    let ext = extension(&name);
    let media = mime(&ext).ok_or_else(|| bad("暂不支持此文件格式"))?;
    if name.len() > 255 || name.contains('\0') {
        return Err(bad("文件名无效"));
    }
    let class = crate::security::AttachmentScope::from_body(&body)?.discussion_class_id;
    let size = body["size"].as_u64().ok_or_else(|| bad("文件大小无效"))?;
    if size == 0 {
        return Err(bad("文件不能为空"));
    }
    let maximum = if image(&ext) {
        20 * 1024 * 1024
    } else if ext == "vtt" {
        5 * 1024 * 1024
    } else {
        8 * 1024 * 1024 * 1024u64
    };
    if size > maximum {
        return Err(bad("文件大小超出允许范围"));
    }
    let policy = crate::security::load(&app).await?;
    let limit = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    crate::security::check_scoped_upload(&policy, &user.platform_role, name, size, class, limit)?;
    let Some(provider) = app.storage.default_provider().await? else {
        return Ok(Json(json!({"mode":"proxy"})));
    };
    if !provider.direct_upload {
        return Ok(Json(json!({"mode":"proxy"})));
    }
    let lossless = body["lossless"].as_bool().unwrap_or(false);
    let id = Uuid::new_v4();
    let key = format!("{id}.{ext}");
    let path = format!("s3/{}/{key}", provider.id);
    let upload = provider.initiate(&key, media).await?;
    let result=sqlx::query("INSERT INTO storage_uploads(id,owner_id,storage_path,multipart_id,name,size,lossless,discussion_class_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(user.id).bind(&path).bind(&upload).bind(name).bind(size as i64).bind(lossless).bind(class)
        .execute(&app.db).await;
    if let Err(error) = result {
        let _ = provider.abort(&key, &upload).await;
        return Err(error.into());
    }
    Ok(Json(
        json!({"mode":"s3","id":id,"size":size,"chunk_size":PART_SIZE,"chunks":size.div_ceil(PART_SIZE),"received":[]}),
    ))
}

async fn locked(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: Uuid,
    id: Uuid,
) -> Result<PgRow> {
    sqlx::query("SELECT * FROM storage_uploads WHERE id=$1 AND owner_id=$2 FOR UPDATE")
        .bind(id)
        .bind(owner)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(forbidden)
}
async fn locate(
    app: &App,
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    row: &PgRow,
) -> Result<(Provider, String, String)> {
    let path: String = row.get("storage_path");
    let (provider, key) = app
        .storage
        .provider_using(&path, &mut **tx)
        .await?
        .ok_or_else(|| bad("存储位置无效"))?;
    Ok((provider, key, row.get("multipart_id")))
}

fn upload_error(error: std::io::Error) -> crate::domain::Error {
    match error.kind() {
        ErrorKind::NotFound => missing(),
        ErrorKind::InvalidData => bad("S3 对象大小不匹配"),
        _ => error.into(),
    }
}

fn invalid_content(error: anyhow::Error) -> crate::domain::Error {
    crate::domain::Error(StatusCode::UNPROCESSABLE_ENTITY, error.to_string())
}

fn expected(row: &PgRow, position: u32) -> Result<u64> {
    let size = row.get::<i64, _>("size") as u64;
    if row.get::<bool, _>("completed") || u64::from(position) >= size.div_ceil(PART_SIZE) {
        return Err(bad("上传会话或分片编号无效"));
    }
    Ok((size - u64::from(position) * PART_SIZE).min(PART_SIZE))
}

async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let row = locked(&mut tx, user.id, id).await?;
    let size = row.get::<i64, _>("size") as u64;
    let chunks = size.div_ceil(PART_SIZE);
    let completed = row.get::<bool, _>("completed");
    if completed {
        let asset = row.get::<Option<Uuid>, _>("asset_id").ok_or_else(missing)?;
        let available: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND recycle_at IS NULL)",
        )
        .bind(asset)
        .fetch_one(&mut *tx)
        .await?;
        if !available {
            return Err(missing());
        }
    }
    let received: Vec<u64> = if completed {
        (0..chunks).collect()
    } else {
        let (provider, key, upload) = locate(&app, &mut tx, &row).await?;
        match provider.list_parts(&key, &upload).await {
            Ok((parts, _, _)) => parts
                .into_iter()
                .filter_map(|p| {
                    let pos = p.part_number.checked_sub(1)? as u64;
                    if pos < chunks && p.size == (size - pos * PART_SIZE).min(PART_SIZE) {
                        Some(pos)
                    } else {
                        None
                    }
                })
                .collect(),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let (actual, _, _) = provider.head(&key).await.map_err(upload_error)?;
                if actual != size {
                    return Err(bad("S3 对象大小不匹配"));
                }
                (0..chunks).collect()
            }
            Err(error) => return Err(error.into()),
        }
    };
    sqlx::query("UPDATE storage_uploads SET updated_at=now() WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"mode":"s3","id":id,"size":size,"chunk_size":PART_SIZE,"chunks":chunks,
        "state":if completed {"completed"} else {"uploading"},"asset_id":row.get::<Option<Uuid>,_>("asset_id"),
        "received":received}),
    ))
}

async fn part_url(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, position)): Path<(Uuid, u32)>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let class: Option<Uuid> = sqlx::query_scalar(
        "SELECT discussion_class_id FROM storage_uploads WHERE id=$1 AND owner_id=$2",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(forbidden)?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut tx = app.db.begin().await?;
    let row = locked(&mut tx, user.id, id).await?;
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        row.get::<String, _>("name").as_str(),
        row.get::<i64, _>("size") as u64,
        class,
        maximum,
    )?;
    let size = expected(&row, position)?;
    let (provider, key, upload) = locate(&app, &mut tx, &row).await?;
    let (url, region) = provider
        .multipart_endpoint(&key, &upload)
        .await
        .map_err(upload_error)?;
    let number = (position + 1).to_string();
    let signed = provider.presign(
        &reqwest::Method::PUT,
        url,
        &region,
        &[("uploadId", &upload), ("partNumber", &number)],
        900,
        Some(size),
    );
    sqlx::query("UPDATE storage_uploads SET updated_at=now() WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"url":signed.as_str(),"expires_in":900})))
}

async fn proxy_part(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, position)): Path<(Uuid, u32)>,
    data: Bytes,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let class: Option<Uuid> = sqlx::query_scalar(
        "SELECT discussion_class_id FROM storage_uploads WHERE id=$1 AND owner_id=$2",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(forbidden)?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut tx = app.db.begin().await?;
    let row = locked(&mut tx, user.id, id).await?;
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        row.get::<String, _>("name").as_str(),
        row.get::<i64, _>("size") as u64,
        class,
        maximum,
    )?;
    if data.len() as u64 != expected(&row, position)? {
        return Err(bad("分片大小不正确"));
    }
    let (provider, key, upload) = locate(&app, &mut tx, &row).await?;
    provider
        .upload_part(&key, &upload, position + 1, data)
        .await
        .map_err(upload_error)?;
    sqlx::query("UPDATE storage_uploads SET updated_at=now() WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"received":true})))
}

async fn existing_asset(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, id: Uuid) -> Result<Value> {
    let asset:Value=sqlx::query_scalar("SELECT (to_jsonb(a)-'path'-'preview_path')||jsonb_build_object('url','/api/v1/assets/'||a.id::text) FROM assets a WHERE id=$1 AND recycle_at IS NULL")
        .bind(id).fetch_optional(&mut **tx).await?.ok_or_else(missing)?;
    Ok(asset)
}

async fn complete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let runtime = crate::runtime_settings::load(&app).await?;
    let image_limit = runtime.number("IMAGE_CONCURRENCY") as usize;
    let class: Option<Uuid> = sqlx::query_scalar(
        "SELECT discussion_class_id FROM storage_uploads WHERE id=$1 AND owner_id=$2",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(forbidden)?;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut tx = app.db.begin().await?;
    let row = locked(&mut tx, user.id, id).await?;
    if row.get::<bool, _>("completed") {
        let asset = row.get::<Option<Uuid>, _>("asset_id").ok_or_else(missing)?;
        return Ok(Json(existing_asset(&mut tx, asset).await?));
    }
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        row.get::<String, _>("name").as_str(),
        row.get::<i64, _>("size") as u64,
        class,
        maximum,
    )?;
    let (provider, key, upload) = locate(&app, &mut tx, &row).await?;
    let size = row.get::<i64, _>("size") as u64;
    match provider.list_parts(&key, &upload).await {
        Ok((mut parts, _, _)) => {
            s3::verify_parts(&mut parts, size).map_err(|e| bad(&e.to_string()))?;
            provider.complete(&key, &upload, &parts).await?;
        }
        // The S3 completion can succeed before the database transaction commits.
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let (actual, _, _) = provider.head(&key).await.map_err(upload_error)?;
    if actual != size {
        return Err(bad("S3 对象大小不匹配"));
    }
    let name: String = row.get("name");
    let ext = extension(&name);
    let source: String = row.get("storage_path");
    let destination = source;
    let media = mime(&ext).ok_or_else(|| bad("文件格式无效"))?;
    let stored_size = size;
    let mut subtitle_text = None;
    let metadata = if image(&ext) {
        let input = app
            .storage
            .materialize_remote_exact(&provider, &key, size)
            .await
            .map_err(upload_error)?;
        let bytes = tokio::fs::read(input.path()).await?;
        let permit = crate::assets::image_permit(image_limit).await;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            crate::assets::validate_avif(&bytes)
        })
        .await
        .map_err(anyhow::Error::from)?
        .map_err(invalid_content)?
    } else if document(&ext) {
        let input = app
            .storage
            .materialize_remote_exact(&provider, &key, size)
            .await
            .map_err(upload_error)?;
        let ext = ext.clone();
        tokio::task::spawn_blocking(move || {
            crate::assets::validate_document(std::fs::File::open(input.path())?, &ext)?;
            crate::assets::office_metadata(std::fs::File::open(input.path())?, &ext)
        })
        .await
        .map_err(anyhow::Error::from)?
        .map_err(invalid_content)?
    } else if ext == "vtt" {
        let input = app
            .storage
            .materialize_remote_exact(&provider, &key, size)
            .await
            .map_err(upload_error)?;
        let bytes = tokio::fs::read(input.path()).await?;
        crate::assets::validate_webvtt(&bytes).map_err(invalid_content)?;
        subtitle_text = Some(String::from_utf8(bytes).map_err(|_| bad("字幕编码无效"))?);
        json!({})
    } else {
        json!({})
    };
    let state = if document(&ext) || media.starts_with("video/") {
        "processing"
    } else {
        "ready"
    };
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(user.id).bind(&name).bind(&destination).bind(media).bind(stored_size as i64)
        .bind(state).bind(&metadata).execute(&mut *tx).await?;
    if let Some(text) = subtitle_text {
        sqlx::query("INSERT INTO asset_subtitle_text(asset_id,content) VALUES($1,$2)")
            .bind(id)
            .bind(text)
            .execute(&mut *tx)
            .await?;
    }
    if state == "processing" {
        sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,$2,$3,$4)")
            .bind(Uuid::new_v4())
            .bind(if document(&ext) { "document" } else { "probe" })
            .bind(json!({"asset_id":id}))
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "UPDATE storage_uploads SET completed=true,asset_id=$2,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id":id,"url":format!("/api/v1/assets/{id}"),"name":name,"media_type":media,
        "size":stored_size,"state":state,"metadata":metadata}),
    ))
}

async fn remove_session(
    app: &App,
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    row: &PgRow,
) -> Result<()> {
    let id: Uuid = row.get("id");
    if !row.get::<bool, _>("completed") {
        let (provider, key, upload) = locate(app, tx, row).await?;
        provider.abort(&key, &upload).await?;
        let source: String = row.get("storage_path");
        sqlx::query("INSERT INTO storage_deletions(path) VALUES($1) ON CONFLICT DO NOTHING")
            .bind(&source)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query("DELETE FROM storage_uploads WHERE id=$1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn cancel(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let _upload_slot = crate::storage::upload_slot().await?;
    let user = auth::current(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let row = locked(&mut tx, user.id, id).await?;
    if row.get::<bool, _>("completed") {
        return Err(bad("上传已经完成"));
    }
    remove_session(&app, &mut tx, &row).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn cleanup_expired(app: &App) -> Result<()> {
    let hours = crate::runtime_settings::load(app)
        .await?
        .number("UPLOAD_SESSION_RETENTION_HOURS");
    let ids:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM storage_uploads WHERE updated_at<now()-($1::text||' hours')::interval AND (cleanup_retry_at IS NULL OR cleanup_retry_at<=now()) ORDER BY COALESCE(cleanup_retry_at,updated_at),id LIMIT 50")
        .bind(hours).fetch_all(&app.db).await?;
    let mut first_error = None;
    for id in ids {
        let mut tx = app.db.begin().await?;
        let row=sqlx::query("SELECT * FROM storage_uploads WHERE id=$1 AND updated_at<now()-($2::text||' hours')::interval AND (cleanup_retry_at IS NULL OR cleanup_retry_at<=now()) FOR UPDATE SKIP LOCKED")
            .bind(id).bind(hours).fetch_optional(&mut *tx).await?;
        if let Some(row) = row {
            let mut removal = tx.begin().await?;
            match remove_session(app, &mut removal, &row).await {
                Ok(()) => removal.commit().await?,
                Err(error) => {
                    removal.rollback().await?;
                    sqlx::query("UPDATE storage_uploads SET cleanup_retry_at=clock_timestamp()+interval '5 minutes' WHERE id=$1")
                        .bind(id).execute(&mut *tx).await?;
                    tracing::warn!(session=%id,error=?error,"S3 upload cleanup deferred");
                    first_error.get_or_insert(error);
                }
            }
            tx.commit().await?;
        }
    }
    first_error.map_or(Ok(()), Err)
}

pub async fn cleanup_deletions(app: &App) -> Result<()> {
    let paths: Vec<String> = sqlx::query_scalar(
        "SELECT path FROM storage_deletions WHERE created_at<=now() ORDER BY created_at LIMIT 100",
    )
    .fetch_all(&app.db)
    .await?;
    let mut first_error = None;
    for path in paths {
        let mut tx = app.db.begin().await?;
        if sqlx::query_scalar::<_, String>(
            "SELECT path FROM storage_deletions WHERE path=$1 AND created_at<=now() FOR UPDATE SKIP LOCKED",
        )
        .bind(&path)
        .fetch_optional(&mut *tx)
        .await?
        .is_none()
        {
            continue;
        }
        let referenced: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE path=$1 OR preview_path=$1)",
        )
        .bind(&path)
        .fetch_one(&mut *tx)
        .await?;
        if referenced {
            sqlx::query("DELETE FROM storage_deletions WHERE path=$1")
                .bind(&path)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            continue;
        }
        let remote = app.storage.provider_using(&path, &mut *tx).await;
        let result = match remote {
            Ok(remote) => app.storage.remove_resolved(&path, remote).await,
            Err(error) => Err(error),
        };
        match result {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(error=?error,"storage object deletion deferred");
                first_error.get_or_insert_with(|| error.into());
                sqlx::query("UPDATE storage_deletions SET created_at=now()+interval '1 minute' WHERE path=$1")
                    .bind(&path).execute(&mut *tx).await?;
                tx.commit().await?;
                continue;
            }
        }
        sqlx::query("DELETE FROM storage_deletions WHERE path=$1")
            .bind(&path)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    first_error.map_or(Ok(()), Err)
}
