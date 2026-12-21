use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use sqlx::Row;
use std::{io::Cursor, sync::Arc};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use uuid::Uuid;

static IMAGE_LIMIT: crate::runtime_settings::ActiveLimit =
    crate::runtime_settings::ActiveLimit::new();

pub async fn image_permit(limit: usize) -> crate::runtime_settings::ActivePermit {
    IMAGE_LIMIT.acquire(limit).await
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/assets",
            post(upload).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/assets/recycle", get(recycle_bin))
        .route("/assets/{id}", get(download))
        .route("/assets/{id}/preview", get(preview))
        .route("/assets/{id}/metadata", get(metadata))
        .route(
            "/assets/{id}/metadata/events",
            get(crate::asset_compat_events::metadata_events),
        )
        .route("/assets/{id}/restore", post(restore))
        .route("/assets/{id}/original", post(link_original))
}

async fn upload(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(scope): Query<crate::security::AttachmentScope>,
    mut multipart: Multipart,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let class = scope.discussion_class_id;
    let maximum = crate::security::scoped_upload_limit(&app, &user, &policy, class).await?;
    let mut file = None;
    let mut filename = String::new();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|_| bad("上传格式无效"))?
    {
        if field.name() == Some("lossless") {
            continue;
        }
        if field.name() != Some("file") {
            continue;
        }
        if file.is_some() {
            return Err(bad("每次只上传一个文件"));
        }
        filename = field.file_name().unwrap_or("upload").to_string();
        if filename.len() > 255 {
            return Err(bad("文件名过长"));
        }
        crate::security::check_scoped_upload(
            &policy,
            &user.platform_role,
            &filename,
            1,
            class,
            maximum,
        )?;
        let mut bytes = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(|_| bad("读取上传文件失败"))? {
            if chunk.is_empty() {
                continue;
            }
            crate::security::check_scoped_upload(
                &policy,
                &user.platform_role,
                &filename,
                (bytes.len() + chunk.len()) as u64,
                class,
                maximum,
            )?;
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err(bad("文件不能为空"));
        }
        file = Some(bytes);
    }
    let bytes = file.ok_or(bad("请选择文件"))?;
    let extension = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    crate::security::check_scoped_upload(
        &policy,
        &user.platform_role,
        &filename,
        bytes.len() as u64,
        class,
        maximum,
    )?;
    let image = extension == "avif";
    let (data, extension, media_type, meta) = if image {
        let runtime = crate::runtime_settings::load(&app).await?;
        let permit = image_permit(runtime.number("IMAGE_CONCURRENCY") as usize).await;
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let metadata = validate_avif(&bytes)?;
            Ok::<_, anyhow::Error>((bytes, metadata))
        })
        .await
        .map_err(anyhow::Error::from)?
        .map_err(|e| bad(&e.to_string()))?;
        (
            result.0,
            "avif".to_string(),
            "image/avif".to_string(),
            result.1,
        )
    } else {
        let media_type = match extension.as_str() {
            "pdf" => "application/pdf",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "mov" => "video/quicktime",
            "vtt" => "text/vtt",
            "java" | "txt" => "text/plain",
            "zip" => "application/zip",
            _ => return Err(bad("暂不支持此文件格式")),
        };
        if extension == "vtt" {
            validate_webvtt(&bytes).map_err(|error| bad(&error.to_string()))?;
        }
        if matches!(extension.as_str(), "docx" | "pptx" | "xlsx") {
            let document_extension = extension.clone();
            let (data, meta) = tokio::task::spawn_blocking(move || {
                validate_document(Cursor::new(&bytes), &document_extension)?;
                let meta = office_metadata(Cursor::new(&bytes), &document_extension)?;
                Ok::<_, anyhow::Error>((bytes, meta))
            })
            .await
            .map_err(anyhow::Error::from)?
            .map_err(|error| bad(&error.to_string()))?;
            (data, extension, media_type.into(), meta)
        } else {
            (bytes, extension, media_type.into(), json!({}))
        }
    };
    let id = Uuid::new_v4();
    let relative = app.storage.allocate(&format!("{id}.{extension}")).await?;
    let _upload_slot = crate::storage::upload_slot().await?;
    let current = auth::current(&app, &headers).await?;
    if current.id != user.id || auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(forbidden());
    }
    let policy = crate::security::load(&app).await?;
    let maximum = crate::security::scoped_upload_limit(&app, &current, &policy, class).await?;
    crate::security::check_scoped_upload(
        &policy,
        &current.platform_role,
        &filename,
        data.len() as u64,
        class,
        maximum,
    )?;
    crate::storage::reserve_pending_write(&app, &relative).await?;
    let state = if matches!(
        extension.as_str(),
        "docx" | "pptx" | "xlsx" | "mp4" | "webm" | "mov"
    ) {
        "processing"
    } else {
        "ready"
    };
    let mut tx = app.db.begin().await?;
    crate::storage::lock_pending_write(&mut tx, &relative).await?;
    let remote = app.storage.provider_using(&relative, &mut *tx).await?;
    app.storage
        .write_typed_resolved(&relative, &data, &media_type, remote)
        .await?;
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
 .bind(id).bind(user.id).bind(&filename).bind(&relative).bind(&media_type).bind(data.len() as i64).bind(state).bind(&meta).execute(&mut *tx).await?;
    if media_type == "text/vtt" {
        let text = std::str::from_utf8(&data).map_err(|_| bad("字幕编码无效"))?;
        sqlx::query("INSERT INTO asset_subtitle_text(asset_id,content) VALUES($1,$2)")
            .bind(id)
            .bind(text)
            .execute(&mut *tx)
            .await?;
    }
    if state == "processing" {
        sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,$2,$3,$4)")
            .bind(Uuid::new_v4())
            .bind(if media_type.starts_with("video/") {
                "probe"
            } else {
                "document"
            })
            .bind(json!({"asset_id":id}))
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    crate::storage::finish_pending_write(&mut tx, &relative).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id":id,"name":filename,"url":format!("/api/v1/assets/{id}"),"media_type":media_type,"size":data.len(),"state":state,"metadata":meta}),
    ))
}

async fn recycle_bin(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<crate::domain::DirectoryQuery>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    if !["teacher", "admin"].contains(&user.platform_role.as_str()) {
        return Err(forbidden());
    }
    let (limit, offset) = crate::domain::directory_page(query.page_size, query.offset)?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'name',name,'media_type',media_type,'size',size,'state',state,'recycle_at',recycle_at,'purge_after',purge_after) FROM assets WHERE recycle_at IS NOT NULL AND (owner_id=$1 OR $2) ORDER BY recycle_at DESC,id DESC LIMIT $3 OFFSET $4")
        .bind(user.id)
        .bind(user.platform_role=="admin")
        .bind(limit)
        .bind(offset)
        .fetch_all(&app.db)
        .await?;
    Ok(Json(crate::domain::directory_result(rows, limit, offset)))
}

async fn restore(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let restored: bool = sqlx::query_scalar("SELECT restore_asset_tree($1,$2,$3)")
        .bind(id)
        .bind(user.id)
        .bind(user.platform_role == "admin")
        .fetch_one(&app.db)
        .await?;
    if !restored {
        return Err(crate::domain::missing());
    }
    Ok(Json(json!({"ok":true})))
}

async fn link_original(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let source = crate::domain::id(&body, "source_asset_id")?;
    if source == id {
        return Err(bad("原视频与优化视频不能是同一文件"));
    }
    let allowed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets target JOIN assets source ON source.id=$2 WHERE target.id=$1 AND target.owner_id=$3 AND source.owner_id=$3 AND target.media_type LIKE 'video/%' AND source.media_type LIKE 'video/%' AND target.recycle_at IS NULL AND source.recycle_at IS NULL)")
        .bind(id)
        .bind(source)
        .bind(user.id)
        .fetch_one(&app.db)
        .await?;
    if !allowed {
        return Err(forbidden());
    }
    sqlx::query("UPDATE assets SET metadata=metadata||jsonb_build_object('original_asset_id',$2::text) WHERE id=$1")
        .bind(id)
        .bind(source)
        .execute(&app.db)
        .await?;
    Ok(Json(json!({"ok":true,"original_asset_id":source})))
}

struct TemporaryAvif(std::path::PathBuf);

impl Drop for TemporaryAvif {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn avif_tool(
    executable: &str,
    environment: &str,
    args: &[&str],
    path: &std::path::Path,
    output: bool,
) -> anyhow::Result<Vec<u8>> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    let mut command =
        Command::new(std::env::var_os(environment).unwrap_or_else(|| executable.into()));
    command.args(args).arg(path);
    if !output {
        command.args(["-map", "0:v:0", "-frames:v", "1", "-f", "null", "-"]);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(if output {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if child.try_wait()?.is_some() {
            let result = child.wait_with_output()?;
            anyhow::ensure!(result.status.success(), "AVIF 图片解码失败");
            return Ok(result.stdout);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("AVIF 图片验证超时");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub fn validate_avif(bytes: &[u8]) -> anyhow::Result<Value> {
    use std::io::Write;
    anyhow::ensure!(bytes.len() <= 20 * 1024 * 1024, "图片不能超过 20 MiB");
    anyhow::ensure!(
        bytes.len() >= 16 && &bytes[4..8] == b"ftyp",
        "图片必须是 AVIF"
    );
    let box_size = u32::from_be_bytes(bytes[0..4].try_into()?) as usize;
    anyhow::ensure!(
        box_size >= 16 && box_size <= bytes.len() && box_size % 4 == 0,
        "AVIF 文件头无效"
    );
    let brands = std::iter::once(&bytes[8..12]).chain(bytes[16..box_size].chunks_exact(4));
    let brands: Vec<_> = brands.collect();
    anyhow::ensure!(
        brands.iter().any(|brand| *brand == b"avif")
            && !brands.iter().any(|brand| *brand == b"avis"),
        "仅接受静态 AVIF 图片"
    );
    let temp =
        TemporaryAvif(std::env::temp_dir().join(format!("smartcourse-{}.avif", Uuid::new_v4())));
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp.0)?;
        file.write_all(bytes)?;
    }
    let probe = avif_tool(
        "ffprobe",
        "FFPROBE_PATH",
        &[
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,width,height",
            "-of",
            "json",
            "-i",
        ],
        &temp.0,
        true,
    )?;
    let probe: Value = serde_json::from_slice(&probe)?;
    let stream = &probe["streams"][0];
    let width = stream["width"].as_u64().unwrap_or(0);
    let height = stream["height"].as_u64().unwrap_or(0);
    anyhow::ensure!(
        stream["codec_name"] == "av1"
            && width > 0
            && height > 0
            && width <= 16_383
            && height <= 16_383
            && width * height <= 32_000_000,
        "AVIF 图片尺寸或像素数量超出限制"
    );
    avif_tool(
        "ffmpeg",
        "FFMPEG_PATH",
        &["-nostdin", "-v", "error", "-xerror", "-threads", "1", "-i"],
        &temp.0,
        false,
    )?;
    Ok(json!({"width":width,"height":height}))
}

#[cfg(test)]
pub fn avif_fixture() -> Vec<u8> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    STANDARD.decode("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAASQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAACAAAAAgAAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAQwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAUW1kYXQSAAoKGGI///aICGg0IDI5EEBqkAAeQAAAz8oooskzmJkADZDM9appy2/haALn/xeieKAIotaEvF9q39Z0KRAto3cpaWG1mZM1").unwrap()
}

pub fn validate_document<R: std::io::Read + std::io::Seek>(
    reader: R,
    extension: &str,
) -> anyhow::Result<()> {
    let expected = match extension {
        "docx" => "word/document.xml",
        "pptx" => "ppt/presentation.xml",
        "xlsx" => "xl/workbook.xml",
        _ => return Ok(()),
    };
    let mut archive = zip::ZipArchive::new(reader)
        .map_err(|_| anyhow::anyhow!("文件不是有效的 Office Open XML 文档"))?;
    anyhow::ensure!(archive.len() <= 10000, "文档内文件数量超出限制");
    let mut size = 0_u64;
    for index in 0..archive.len() {
        let file = archive.by_index(index)?;
        size = size
            .checked_add(file.size())
            .ok_or_else(|| anyhow::anyhow!("文档展开大小超出限制"))?;
        anyhow::ensure!(size <= 1024 * 1024 * 1024, "文档展开大小不能超过 1 GiB");
    }
    anyhow::ensure!(
        archive.by_name("[Content_Types].xml").is_ok() && archive.by_name(expected).is_ok(),
        "文档内容与所选文件格式不匹配"
    );
    Ok(())
}

pub(crate) async fn subtitle_search_text(
    app: &App,
    id: Option<Uuid>,
    path: Option<String>,
    cached: Option<String>,
    deferred: bool,
) -> Result<String> {
    if let Some(text) = cached {
        return Ok(text);
    }
    let (Some(id), Some(path)) = (id, path) else {
        return Ok(String::new());
    };
    // Large subtitles are read individually rather than materializing a page of
    // maximum-sized captions in memory.
    if deferred {
        let text: Option<String> = sqlx::query_scalar(
            "SELECT st.content FROM asset_subtitle_text st JOIN assets a ON a.id=st.asset_id WHERE a.id=$1 AND a.path=$2 AND a.media_type='text/vtt' AND a.state='ready'",
        )
        .bind(id)
        .bind(&path)
        .fetch_optional(&app.db)
        .await?;
        if let Some(text) = text {
            return Ok(text);
        }
    }
    let Ok(text) = app.storage.read_to_string(&path).await else {
        return Ok(String::new());
    };
    if validate_webvtt(text.as_bytes()).is_err() {
        return Ok(String::new());
    }
    // Keep the asset eligible until the cache write completes, including when
    // another request is deleting or moving the asset concurrently.
    let eligible: bool = sqlx::query_scalar(
        "WITH eligible AS MATERIALIZED (SELECT id FROM assets WHERE id=$1 AND path=$3 AND media_type='text/vtt' AND state='ready' FOR SHARE), inserted AS (INSERT INTO asset_subtitle_text(asset_id,content) SELECT id,$2 FROM eligible WHERE true ON CONFLICT(asset_id) DO NOTHING) SELECT EXISTS(SELECT 1 FROM eligible)",
    )
    .bind(id)
    .bind(&text)
    .bind(path)
    .fetch_one(&app.db)
    .await?;
    Ok(if eligible { text } else { String::new() })
}

pub fn validate_webvtt(bytes: &[u8]) -> anyhow::Result<()> {
    anyhow::ensure!(bytes.len() <= 5 * 1024 * 1024, "字幕文件不能超过 5 MiB");
    let text = std::str::from_utf8(bytes)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let first = text.lines().next().unwrap_or("").trim_end_matches('\r');
    anyhow::ensure!(
        first == "WEBVTT" || first.starts_with("WEBVTT "),
        "字幕文件必须是有效的 WebVTT"
    );
    anyhow::ensure!(!text.contains('\0'), "字幕文件包含无效字符");
    Ok(())
}

fn xml_text(value: quick_xml::events::BytesText<'_>) -> anyhow::Result<String> {
    Ok(value.decode()?.into_owned())
}

fn xml_reference(value: quick_xml::events::BytesRef<'_>) -> anyhow::Result<String> {
    if let Some(character) = value.resolve_char_ref()? {
        return Ok(character.to_string());
    }
    let name = value.decode()?;
    Ok(match name.as_ref() {
        "amp" => "&".to_string(),
        "lt" => "<".to_string(),
        "gt" => ">".to_string(),
        "quot" => "\"".to_string(),
        "apos" => "'".to_string(),
        _ => String::new(),
    })
}

fn xlsx_cell_position(reference: &str) -> Option<(usize, usize)> {
    let mut column = 0usize;
    let mut split = 0usize;
    for (index, byte) in reference.bytes().enumerate() {
        if !byte.is_ascii_alphabetic() {
            split = index;
            break;
        }
        column = column
            .checked_mul(26)?
            .checked_add((byte.to_ascii_uppercase() - b'A' + 1) as usize)?;
    }
    if split == 0 || column == 0 {
        return None;
    }
    let row = reference[split..].parse::<usize>().ok()?;
    if row == 0 {
        return None;
    }
    Some((row - 1, column - 1))
}

fn xlsx_shared_strings<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> anyhow::Result<Vec<String>> {
    let Ok(mut file) = archive.by_name("xl/sharedStrings.xml") else {
        return Ok(Vec::new());
    };
    if file.size() > 8 * 1024 * 1024 {
        return Ok(Vec::new());
    }
    let mut xml = String::new();
    std::io::Read::read_to_string(&mut file, &mut xml)?;
    drop(file);
    let mut reader = quick_xml::Reader::from_str(&xml);
    reader.config_mut().trim_text(false);
    let mut strings = Vec::new();
    let mut current = String::new();
    let mut in_item = false;
    let mut in_text = false;
    loop {
        match reader.read_event()? {
            quick_xml::events::Event::Start(event) => {
                let qname = event.name();
                let tag = qname.as_ref();
                if tag == b"si" || tag.ends_with(b":si") {
                    in_item = true;
                    current.clear();
                } else if in_item && (tag == b"t" || tag.ends_with(b":t")) {
                    in_text = true;
                }
            }
            quick_xml::events::Event::Text(value) if in_item && in_text => {
                current.push_str(&xml_text(value)?);
            }
            quick_xml::events::Event::GeneralRef(value) if in_item && in_text => {
                current.push_str(&xml_reference(value)?);
            }
            quick_xml::events::Event::End(event) => {
                let qname = event.name();
                let tag = qname.as_ref();
                if tag == b"t" || tag.ends_with(b":t") {
                    in_text = false;
                } else if tag == b"si" || tag.ends_with(b":si") {
                    strings.push(current.clone());
                    current.clear();
                    in_item = false;
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    Ok(strings)
}

fn xlsx_sheet_manifest<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> anyhow::Result<Vec<(String, String)>> {
    let mut workbook = String::new();
    {
        let mut file = archive.by_name("xl/workbook.xml")?;
        anyhow::ensure!(file.size() <= 8 * 1024 * 1024, "XLSX 工作簿元数据过大");
        std::io::Read::read_to_string(&mut file, &mut workbook)?;
    }
    let mut sheets = Vec::<(String, String)>::new();
    let mut reader = quick_xml::Reader::from_str(&workbook);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event()? {
            quick_xml::events::Event::Start(event) | quick_xml::events::Event::Empty(event) => {
                let qname = event.name();
                let tag = qname.as_ref();
                if tag == b"sheet" || tag.ends_with(b":sheet") {
                    let mut name = None;
                    let mut relation = None;
                    for attribute in event.attributes().flatten() {
                        let key = attribute.key.as_ref();
                        let raw = std::str::from_utf8(attribute.value.as_ref())?;
                        let value = quick_xml::escape::unescape(raw)?.into_owned();
                        if key == b"name" {
                            name = Some(value);
                        } else if key == b"r:id" || key.ends_with(b":id") {
                            relation = Some(value);
                        }
                    }
                    if let (Some(name), Some(relation)) = (name, relation) {
                        sheets.push((name, relation));
                    }
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }

    let mut relationships = std::collections::HashMap::<String, String>::new();
    if let Ok(mut file) = archive.by_name("xl/_rels/workbook.xml.rels") {
        anyhow::ensure!(file.size() <= 8 * 1024 * 1024, "XLSX 关系元数据过大");
        let mut xml = String::new();
        std::io::Read::read_to_string(&mut file, &mut xml)?;
        drop(file);
        let mut reader = quick_xml::Reader::from_str(&xml);
        reader.config_mut().trim_text(true);
        loop {
            match reader.read_event()? {
                quick_xml::events::Event::Start(event) | quick_xml::events::Event::Empty(event) => {
                    let qname = event.name();
                    let tag = qname.as_ref();
                    if tag == b"Relationship" || tag.ends_with(b":Relationship") {
                        let mut id = None;
                        let mut target = None;
                        for attribute in event.attributes().flatten() {
                            let key = attribute.key.as_ref();
                            let raw = std::str::from_utf8(attribute.value.as_ref())?;
                            let value = quick_xml::escape::unescape(raw)?.into_owned();
                            if key == b"Id" {
                                id = Some(value);
                            } else if key == b"Target" {
                                target = Some(value);
                            }
                        }
                        if let (Some(id), Some(target)) = (id, target) {
                            relationships.insert(id, target);
                        }
                    }
                }
                quick_xml::events::Event::Eof => break,
                _ => {}
            }
        }
    }

    Ok(sheets
        .into_iter()
        .filter_map(|(name, relation)| {
            let target = relationships.get(&relation)?;
            if target.contains("..") || target.contains('\\') {
                return None;
            }
            let path = if target.starts_with('/') {
                target.trim_start_matches('/').to_string()
            } else {
                format!("xl/{}", target.trim_start_matches("./"))
            };
            if !path.starts_with("xl/worksheets/") {
                return None;
            }
            Some((name, path))
        })
        .collect())
}

const XLSX_PREVIEW_MAX_SHEETS: usize = 32;
const XLSX_PREVIEW_MAX_ROWS: usize = 50;
const XLSX_PREVIEW_MAX_COLUMNS: usize = 20;
const XLSX_PREVIEW_MAX_CELL_CHARS: usize = 200;
const XLSX_PREVIEW_MAX_TOTAL_CHARS: usize = 1_000_000;

fn xlsx_sheet_preview<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
    path: &str,
    shared: &[String],
) -> anyhow::Result<Vec<Vec<String>>> {
    let mut file = archive.by_name(path)?;
    if file.size() > 16 * 1024 * 1024 {
        return Ok(Vec::new());
    }
    let mut xml = String::new();
    std::io::Read::read_to_string(&mut file, &mut xml)?;
    drop(file);

    let mut rows = vec![Vec::<String>::new(); XLSX_PREVIEW_MAX_ROWS];
    let mut reader = quick_xml::Reader::from_str(&xml);
    reader.config_mut().trim_text(false);
    let mut position: Option<(usize, usize)> = None;
    let mut cell_type = String::new();
    let mut raw_value = String::new();
    let mut inline_value = String::new();
    let mut in_value = false;
    let mut in_inline_text = false;

    loop {
        match reader.read_event()? {
            quick_xml::events::Event::Start(event) => {
                let qname = event.name();
                let tag = qname.as_ref();
                if tag == b"c" || tag.ends_with(b":c") {
                    position = None;
                    cell_type.clear();
                    raw_value.clear();
                    inline_value.clear();
                    for attribute in event.attributes().flatten() {
                        let key = attribute.key.as_ref();
                        let raw = std::str::from_utf8(attribute.value.as_ref())?;
                        let value = quick_xml::escape::unescape(raw)?.into_owned();
                        if key == b"r" {
                            position = xlsx_cell_position(&value);
                        } else if key == b"t" {
                            cell_type = value;
                        }
                    }
                } else if position.is_some() && (tag == b"v" || tag.ends_with(b":v")) {
                    in_value = true;
                } else if position.is_some() && (tag == b"t" || tag.ends_with(b":t")) {
                    in_inline_text = true;
                }
            }
            quick_xml::events::Event::Text(value) if in_value => {
                raw_value.push_str(&xml_text(value)?);
            }
            quick_xml::events::Event::GeneralRef(value) if in_value => {
                raw_value.push_str(&xml_reference(value)?);
            }
            quick_xml::events::Event::Text(value) if in_inline_text => {
                inline_value.push_str(&xml_text(value)?);
            }
            quick_xml::events::Event::GeneralRef(value) if in_inline_text => {
                inline_value.push_str(&xml_reference(value)?);
            }
            quick_xml::events::Event::End(event) => {
                let qname = event.name();
                let tag = qname.as_ref();
                if tag == b"v" || tag.ends_with(b":v") {
                    in_value = false;
                } else if tag == b"t" || tag.ends_with(b":t") {
                    in_inline_text = false;
                } else if tag == b"c" || tag.ends_with(b":c") {
                    if let Some((row, column)) = position.filter(|(row, column)| {
                        *row < XLSX_PREVIEW_MAX_ROWS && *column < XLSX_PREVIEW_MAX_COLUMNS
                    }) {
                        let value = match cell_type.as_str() {
                            "s" => raw_value
                                .parse::<usize>()
                                .ok()
                                .and_then(|index| shared.get(index))
                                .cloned()
                                .unwrap_or_default(),
                            "b" => {
                                if raw_value.trim() == "1" {
                                    "TRUE".to_string()
                                } else {
                                    "FALSE".to_string()
                                }
                            }
                            "inlineStr" => inline_value.clone(),
                            _ => {
                                if !inline_value.is_empty() {
                                    inline_value.clone()
                                } else {
                                    raw_value.clone()
                                }
                            }
                        };
                        if rows[row].len() <= column {
                            rows[row].resize(column + 1, String::new());
                        }
                        rows[row][column] =
                            value.chars().take(XLSX_PREVIEW_MAX_CELL_CHARS).collect();
                    }
                    position = None;
                }
            }
            quick_xml::events::Event::Eof => break,
            _ => {}
        }
    }
    while rows
        .last()
        .is_some_and(|row| row.iter().all(String::is_empty))
    {
        rows.pop();
    }
    Ok(rows)
}

fn xlsx_metadata<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> anyhow::Result<Value> {
    let shared = xlsx_shared_strings(archive)?;
    let manifest = xlsx_sheet_manifest(archive)?;
    let mut worksheets = Vec::new();
    let mut previews = Vec::new();
    let mut searchable = String::new();
    let mut preview_chars = 0usize;
    for (name, path) in manifest.into_iter().take(XLSX_PREVIEW_MAX_SHEETS) {
        let rows = xlsx_sheet_preview(archive, &path, &shared)?;
        let sheet_chars = rows
            .iter()
            .flatten()
            .map(|cell| cell.chars().count())
            .sum::<usize>();
        if preview_chars.saturating_add(sheet_chars) > XLSX_PREVIEW_MAX_TOTAL_CHARS {
            break;
        }
        preview_chars += sheet_chars;
        for row in &rows {
            for cell in row {
                if !cell.trim().is_empty() {
                    if !searchable.is_empty() {
                        searchable.push(' ');
                    }
                    searchable.push_str(cell.trim());
                    if searchable.len() > 80_000 {
                        break;
                    }
                }
            }
            if searchable.len() > 80_000 {
                break;
            }
        }
        worksheets.push(name.clone());
        previews.push(json!({"name":name,"rows":rows}));
    }
    Ok(json!({
        "text": searchable.chars().take(40_000).collect::<String>(),
        "worksheets": worksheets,
        "worksheet_previews": previews
    }))
}

pub fn office_metadata<R: std::io::Read + std::io::Seek>(
    reader: R,
    extension: &str,
) -> anyhow::Result<Value> {
    if !matches!(extension, "docx" | "pptx" | "xlsx") {
        return Ok(json!({}));
    }
    let mut archive = zip::ZipArchive::new(reader)?;
    if extension == "xlsx" {
        return xlsx_metadata(&mut archive);
    }
    let names = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index(index)
                .ok()
                .map(|file| file.name().to_string())
        })
        .collect::<Vec<_>>();
    let mut text = String::new();
    for name in names {
        let textual = match extension {
            "docx" => name == "word/document.xml",
            "pptx" => name.starts_with("ppt/slides/slide") && name.ends_with(".xml"),
            _ => false,
        };
        if !textual {
            continue;
        }
        let mut xml = String::new();
        {
            let mut file = archive.by_name(&name)?;
            if file.size() > 8 * 1024 * 1024 {
                continue;
            }
            std::io::Read::read_to_string(&mut file, &mut xml)?;
        }
        let mut reader = quick_xml::Reader::from_str(&xml);
        reader.config_mut().trim_text(true);
        let mut in_text = false;
        loop {
            match reader.read_event()? {
                quick_xml::events::Event::Start(event) => {
                    let qname = event.name();
                    let tag = qname.as_ref();
                    in_text = tag == b"w:t" || tag == b"a:t";
                }
                quick_xml::events::Event::Text(value) if in_text => {
                    let decoded = xml_text(value)?;
                    if !decoded.trim().is_empty() {
                        if !text.is_empty() {
                            text.push(' ');
                        }
                        text.push_str(decoded.trim());
                    }
                    if text.len() > 80_000 {
                        break;
                    }
                }
                quick_xml::events::Event::GeneralRef(value) if in_text => {
                    text.push_str(&xml_reference(value)?);
                }
                quick_xml::events::Event::End(event) => {
                    let qname = event.name();
                    let tag = qname.as_ref();
                    if tag == b"w:t" || tag == b"a:t" {
                        in_text = false;
                    }
                }
                quick_xml::events::Event::Eof => break,
                _ => {}
            }
        }
    }
    Ok(json!({
        "text": text.chars().take(40_000).collect::<String>(),
        "worksheets": Vec::<String>::new(),
        "worksheet_previews": Vec::<Value>::new()
    }))
}

async fn linked_access(
    app: &App,
    user: &auth::User,
    asset: Uuid,
    require_download: bool,
) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        r#"WITH referenced_items AS (
            SELECT id FROM items WHERE asset_id=$1 AND NOT deleted
            UNION
            SELECT id FROM items WHERE subtitle_asset_id=$1 AND NOT deleted
            UNION
            SELECT item_id FROM item_images WHERE asset_id=$1
            UNION SELECT item_id FROM item_block_assets WHERE asset_id=$1
        )
        SELECT EXISTS(
            SELECT 1
            FROM referenced_items r
            JOIN items i ON i.id=r.id
            JOIN collections c ON c.id=i.collection_id
            WHERE NOT i.deleted
              AND (
                (c.exclusive_class_id IS NULL AND (c.owner_id=$2
                OR EXISTS(
                    SELECT 1 FROM collaborators x
                    WHERE x.collection_id=c.id AND x.user_id=$2
                )))
                OR (c.exclusive_class_id IS NOT NULL
                    AND c.purged_at IS NULL
                    AND EXISTS(SELECT 1 FROM classes cl WHERE cl.id=c.exclusive_class_id AND cl.deleted_at IS NULL)
                    AND authorization_legacy_manager($2,c.exclusive_class_id))
                OR (
                    NOT c.deleted
                    AND c.published
                    AND EXISTS(
                        SELECT 1
                        FROM class_collections cc
                        JOIN classes cl ON cl.id=cc.class_id AND cl.deleted_at IS NULL
                        WHERE cc.collection_id=c.id
                          AND (EXISTS(SELECT 1 FROM members m WHERE m.class_id=cc.class_id
                                AND m.user_id=$2 AND m.status='active')
                            OR ($4 AND authorization_class($2,'class.content.read',cc.class_id)))
                          AND feature_enabled('content',cc.class_id)
                          AND (cc.open_at IS NULL OR cc.open_at<=now())
                          AND (NOT $3 OR cc.allow_download)
                    )
                )
              )
        )
        OR EXISTS(
            SELECT 1
            FROM (
                SELECT item_id FROM item_revision_images WHERE asset_id=$1
                UNION SELECT item_id FROM item_revision_block_assets WHERE asset_id=$1
                UNION
                SELECT item_id FROM item_revisions WHERE asset_id=$1
                UNION
                SELECT item_id FROM item_revisions WHERE snapshot->>'asset_id'=$1::text
                UNION
                SELECT item_id FROM item_revisions WHERE snapshot->>'subtitle_asset_id'=$1::text
            ) r
            JOIN items i ON i.id=r.item_id
            JOIN collections c ON c.id=i.collection_id
            WHERE i.purged_at IS NULL AND c.purged_at IS NULL
              AND (
                (c.exclusive_class_id IS NULL AND (c.owner_id=$2
                OR EXISTS(
                    SELECT 1 FROM collaborators x
                    WHERE x.collection_id=c.id AND x.user_id=$2
                )))
                OR (c.exclusive_class_id IS NOT NULL
                    AND c.purged_at IS NULL
                    AND EXISTS(SELECT 1 FROM classes cl WHERE cl.id=c.exclusive_class_id AND cl.deleted_at IS NULL)
                    AND authorization_legacy_manager($2,c.exclusive_class_id))
              )
        )
        OR EXISTS(
            SELECT 1
            FROM comment_images x
            JOIN comments c ON c.id=x.comment_id
            JOIN classes cl ON cl.id=c.class_id AND cl.deleted_at IS NULL
            WHERE x.asset_id=$1
              AND NOT c.deleted
              AND feature_enabled('discussion',c.class_id)
              AND (EXISTS(SELECT 1 FROM members m WHERE m.class_id=c.class_id
                    AND m.user_id=$2 AND m.status='active')
                OR ($4 AND authorization_class($2,'class.discussion.read',c.class_id)))
              AND (
                c.target_kind='class'
                OR EXISTS(
                    SELECT 1
                    FROM items i
                    JOIN collections k ON k.id=i.collection_id
                    JOIN class_collections cc ON cc.collection_id=k.id
                    WHERE i.id=c.item_id
                      AND cc.class_id=c.class_id
                      AND feature_enabled('content',cc.class_id)
                      AND NOT i.deleted
                      AND NOT k.deleted
                      AND k.published
                      AND (cc.open_at IS NULL OR cc.open_at<=now())
                )
              )
        )
        OR EXISTS(
            SELECT 1
            FROM assessments e
            JOIN classes cl ON cl.id=e.class_id AND cl.deleted_at IS NULL
            WHERE e.questions @> jsonb_build_array(jsonb_build_object(
                'attachments',jsonb_build_array(jsonb_build_object('id',$1::text))))
              AND feature_enabled('assessments',e.class_id)
              AND (EXISTS(SELECT 1 FROM members m WHERE m.class_id=e.class_id
                    AND m.user_id=$2 AND m.status='active' AND m.role='teacher')
                OR ($4 AND authorization_class($2,'class.assessment.read',e.class_id)))
        )
        OR EXISTS(
            SELECT 1
            FROM question_bank b
            JOIN classes cl ON cl.id=b.class_id AND cl.deleted_at IS NULL
            WHERE b.spec @> jsonb_build_object(
                'attachments',jsonb_build_array(jsonb_build_object('id',$1::text)))
              AND feature_enabled('assessments',b.class_id)
              AND (EXISTS(SELECT 1 FROM members m WHERE m.class_id=b.class_id
                    AND m.user_id=$2 AND m.status='active' AND m.role='teacher')
                OR ($4 AND authorization_class($2,'class.question.read',b.class_id)))
        )"#,
    )
    .bind(asset)
    .bind(user.id)
    .bind(require_download)
    .bind(crate::rbac::browser())
    .fetch_one(&app.db)
    .await?)
}

pub async fn access(app: &App, user: &auth::User, asset: Uuid) -> Result<()> {
    access_with_download(app, user, asset, false).await
}

async fn access_with_download(
    app: &App,
    user: &auth::User,
    asset: Uuid,
    require_download: bool,
) -> Result<()> {
    if auth::restricted_exam(app, user.id).await?.is_some() {
        return Err(forbidden());
    }
    let row = sqlx::query("SELECT owner_id,metadata,recycle_at FROM assets WHERE id=$1")
        .bind(asset)
        .fetch_optional(&app.db)
        .await?
        .ok_or(crate::domain::missing())?;
    if row.get::<Uuid, _>("owner_id") == user.id || user.platform_role == "admin" {
        return Ok(());
    }
    if row
        .get::<Option<chrono::DateTime<chrono::Utc>>, _>("recycle_at")
        .is_some()
    {
        return Err(forbidden());
    }
    if linked_access(app, user, asset, require_download).await? {
        return Ok(());
    }
    let metadata: Value = row.get("metadata");
    if metadata["compatibility"].as_bool() == Some(true) {
        if let Some(source) = metadata["source_asset_id"]
            .as_str()
            .and_then(|value| value.parse::<Uuid>().ok())
        {
            let source_owner: Option<Uuid> = sqlx::query_scalar(
                "SELECT owner_id FROM assets WHERE id=$1 AND recycle_at IS NULL",
            )
            .bind(source)
            .fetch_optional(&app.db)
            .await?;
            if source_owner.is_some()
                && (source_owner == Some(user.id)
                    || linked_access(app, user, source, require_download).await?)
            {
                return Ok(());
            }
        }
    }
    Err(forbidden())
}

pub async fn cleanup_retention(app: &App) -> anyhow::Result<()> {
    let mut tx = app.db.begin().await?;
    // Serialize policy reads and expiry with administrator setting changes.
    sqlx::query("LOCK TABLE system_settings IN EXCLUSIVE MODE NOWAIT")
        .execute(&mut *tx)
        .await?;
    sqlx::query("LOCK TABLE course_template_assets IN EXCLUSIVE MODE NOWAIT")
        .execute(&mut *tx)
        .await?;
    let runtime = crate::runtime_settings::load_on(&mut *tx)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    sqlx::query("SELECT maintain_class_retention($1)")
        .bind(runtime.number("ASSET_RECYCLE_DAYS"))
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT maintain_asset_retention($1,$2)")
        .bind(runtime.number("ORPHAN_ASSET_GRACE_HOURS"))
        .bind(runtime.number("ASSET_RECYCLE_DAYS"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

async fn metadata(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    access(&app, &user, id).await?;
    let row:Option<Value>=sqlx::query_scalar("SELECT (to_jsonb(a)-'path'-'preview_path')||jsonb_build_object('preview_ready',preview_path IS NOT NULL OR media_type='application/pdf') FROM assets a WHERE id=$1").bind(id).fetch_optional(&app.db).await?;
    Ok(Json(row.ok_or(crate::domain::missing())?))
}

#[derive(serde::Deserialize)]
struct DownloadOptions {
    proxy: Option<u8>,
}

async fn download(
    State(app): State<Arc<App>>,
    method: Method,
    mut headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(options): Query<DownloadOptions>,
) -> Result<Response> {
    if options.proxy == Some(1) {
        headers.insert("x-smartcourse-proxy", "1".parse().unwrap());
    }
    serve(app, headers, id, false, method == Method::HEAD).await
}
async fn preview(
    State(app): State<Arc<App>>,
    method: Method,
    mut headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(options): Query<DownloadOptions>,
) -> Result<Response> {
    if options.proxy == Some(1) {
        headers.insert("x-smartcourse-proxy", "1".parse().unwrap());
    }
    serve(app, headers, id, true, method == Method::HEAD).await
}
async fn serve(
    app: Arc<App>,
    headers: HeaderMap,
    id: Uuid,
    preview: bool,
    head_only: bool,
) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    let media_type: String =
        sqlx::query_scalar("SELECT media_type FROM assets WHERE id=$1 AND recycle_at IS NULL")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or(crate::domain::missing())?;
    let inline_media = media_type.starts_with("video/")
        || media_type.starts_with("audio/")
        || media_type.starts_with("image/")
        || media_type == "text/vtt";
    access_with_download(&app, &user, id, !preview && !inline_media).await?;
    // Users may hold a teacher platform role and a student membership in another class.
    let student = user.platform_role == "student"
        || sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM members WHERE user_id=$1 AND role='student' AND status='active')",
        )
        .bind(user.id)
        .fetch_one(&app.db)
        .await?;
    file_response(app, headers, id, preview, Some(user.id), student, head_only).await
}

pub async fn authorized_response(
    app: Arc<App>,
    headers: HeaderMap,
    id: Uuid,
    preview: bool,
) -> Result<Response> {
    let mut response = file_response(app, headers, id, preview, None, false, false).await?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    Ok(response)
}

fn unsatisfied_range(size: u64) -> Response {
    (
        StatusCode::RANGE_NOT_SATISFIABLE,
        [(header::CONTENT_RANGE, format!("bytes */{size}"))],
        Json(json!({"error": "Range 超出范围"})),
    )
        .into_response()
}

async fn file_response(
    app: Arc<App>,
    headers: HeaderMap,
    id: Uuid,
    preview: bool,
    guard_user: Option<Uuid>,
    student: bool,
    head_only: bool,
) -> Result<Response> {
    let row = sqlx::query(
        "SELECT path,preview_path,media_type,size FROM assets WHERE id=$1 AND recycle_at IS NULL",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?
    .ok_or(crate::domain::missing())?;
    let (path, mime): (String, String) = if preview {
        if let Some(path) = row.get::<Option<String>, _>("preview_path") {
            (path, "application/pdf".into())
        } else if row.get::<String, _>("media_type") == "application/pdf" {
            (row.get("path"), "application/pdf".into())
        } else {
            return Err(bad("文档预览尚未就绪"));
        }
    } else {
        (row.get("path"), row.get("media_type"))
    };
    let remote = app.storage.provider(&path).await?;
    let size = if let Some((provider, key)) = &remote {
        let (size, url, region) = provider.head(key).await?;
        if !head_only
            && guard_user.is_some()
            && provider.direct_download
            && (!student || provider.student_direct_download)
            && headers.get("x-smartcourse-proxy").is_none()
            && headers.get("sec-fetch-mode").and_then(|v| v.to_str().ok()) != Some("no-cors")
        {
            let signed = provider.presign(
                &reqwest::Method::GET,
                url,
                &region,
                &[
                    ("response-content-type", &mime),
                    ("response-content-disposition", "inline"),
                    ("response-cache-control", "private, no-store"),
                ],
                if student { 120 } else { 3600 },
                None,
            );
            return Response::builder()
                .status(StatusCode::TEMPORARY_REDIRECT)
                .header(header::LOCATION, signed.as_str())
                .header(header::CACHE_CONTROL, "private, no-store")
                .header("referrer-policy", "no-referrer")
                .body(Body::empty())
                .map_err(|_| bad("文件响应创建失败"));
        }
        size
    } else {
        app.storage.metadata(&path).await?.len()
    };
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let (start, end, partial) = if let Some(range) = range {
        let Some(value) = range.strip_prefix("bytes=") else {
            return Err(bad("Range 格式无效"));
        };
        let Some((a, b)) = value.split_once('-') else {
            return Err(bad("Range 格式无效"));
        };
        if value.contains(',') || size == 0 {
            return Ok(unsatisfied_range(size));
        }
        let pair = if a.is_empty() {
            let suffix = b.parse::<u64>().map_err(|_| bad("Range 格式无效"))?;
            if suffix == 0 {
                return Ok(unsatisfied_range(size));
            }
            (size.saturating_sub(suffix), size - 1)
        } else {
            let start = a.parse::<u64>().map_err(|_| bad("Range 格式无效"))?;
            let end = if b.is_empty() {
                size - 1
            } else {
                b.parse::<u64>()
                    .map_err(|_| bad("Range 格式无效"))?
                    .min(size - 1)
            };
            (start, end)
        };
        if pair.0 >= size || pair.1 < pair.0 {
            return Ok(unsatisfied_range(size));
        }
        (pair.0, pair.1, true)
    } else {
        (0, size.saturating_sub(1), false)
    };
    let length = if size == 0 { 0 } else { end - start + 1 };
    let mut response = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, length)
        .header(header::ACCEPT_RANGES, "bytes")
        .header("x-content-type-options", "nosniff")
        .header(header::CONTENT_DISPOSITION, "inline");
    if partial {
        response = response.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    if head_only {
        return response
            .body(Body::empty())
            .map_err(|_| bad("文件响应创建失败"));
    }
    let reader: std::pin::Pin<
        Box<dyn futures_util::Stream<Item = std::io::Result<axum::body::Bytes>> + Send>,
    > = if let Some((provider, key)) = remote {
        let range = partial.then(|| format!("bytes={start}-{end}"));
        let response = provider.get(&key, range.as_deref()).await?;
        Box::pin(futures_util::stream::try_unfold(
            response,
            |mut response| async move {
                let next = response
                    .chunk()
                    .await
                    .map_err(|e| std::io::Error::other(e.without_url()))?;
                Ok(next.map(|bytes| (bytes, response)))
            },
        ))
    } else {
        let mut file = app.storage.open(&path).await?;
        file.seek(std::io::SeekFrom::Start(start)).await?;
        Box::pin(tokio_util::io::ReaderStream::new(file.take(length)))
    };
    let stream = futures_util::stream::try_unfold(
        (reader, std::time::Instant::now(), app, guard_user),
        |(mut reader, mut checked, app, guard_user)| async move {
            if let Some(user) = guard_user {
                if checked.elapsed().as_secs() >= 1 {
                    if auth::restricted_exam(&app, user)
                        .await
                        .map_err(|_| std::io::Error::other("access check failed"))?
                        .is_some()
                    {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::PermissionDenied,
                            "exam access restriction",
                        ));
                    }
                    checked = std::time::Instant::now();
                }
            }
            Ok(reader
                .try_next()
                .await?
                .map(|bytes| (bytes, (reader, checked, app, guard_user))))
        },
    );
    response
        .body(Body::from_stream(stream))
        .map_err(|_| bad("文件响应创建失败"))
}
#[cfg(test)]
mod image_tests {
    use super::{avif_fixture, validate_avif, xml_reference};

    #[test]
    fn validates_static_avif_and_rejects_invalid_content() {
        let bytes = avif_fixture();
        let metadata = validate_avif(&bytes).unwrap();
        assert_eq!(metadata["width"], 512);
        assert_eq!(metadata["height"], 512);
        assert!(validate_avif(b"not an AVIF file").is_err());
        assert!(validate_avif(&bytes[..32]).is_err());
    }

    #[test]
    fn resolves_xml_character_references_used_by_xlsx() {
        let reference = quick_xml::events::BytesRef::new("#20013");
        assert_eq!(xml_reference(reference).unwrap(), "中");
        let ampersand = quick_xml::events::BytesRef::new("amp");
        assert_eq!(xml_reference(ampersand).unwrap(), "&");
    }
}
