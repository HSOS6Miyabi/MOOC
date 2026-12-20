use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
    s3::Provider,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/storage", get(list).post(create))
        .route("/admin/storage/default", post(set_default))
        .route("/admin/storage/{id}", patch(update))
        .route("/admin/storage/{id}/test", post(test))
}

async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

fn public(p: &Provider) -> Value {
    json!({"id":p.id,"name":p.name,"endpoint":p.endpoint,"bucket":p.bucket,
        "region":p.region,"key_prefix":p.key_prefix,"path_style":p.path_style,
        "credentials_configured":!p.access_key.is_empty()&&!p.secret_key.is_empty(),
        "session_token_configured":!p.session_token.is_empty(),
        "direct_upload":p.direct_upload,"direct_download":p.direct_download,
        "student_direct_download":p.student_direct_download})
}

async fn get_provider(app: &App, id: Uuid) -> Result<Provider> {
    sqlx::query_as("SELECT * FROM storage_providers WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let providers: Vec<Provider> =
        sqlx::query_as("SELECT * FROM storage_providers ORDER BY created_at,id")
            .fetch_all(&app.db)
            .await?;
    let default: Option<Uuid> =
        sqlx::query_scalar("SELECT provider_id FROM storage_default WHERE singleton")
            .fetch_one(&app.db)
            .await?;
    // Today's history point and the dashboard counters share one MVCC snapshot.
    // Evaluating storage_usage_current twice repeats the full asset aggregation.
    type UsageRow = (Value, bool, String, i64, i64, i64, i64);
    let rows: Vec<UsageRow> = sqlx::query_as(
        "SELECT to_jsonb(h),h.day=(now() AT TIME ZONE 'UTC')::date,
                h.provider_key,h.asset_count,h.logical_bytes,h.stored_bytes,h.recycled_bytes
         FROM (SELECT * FROM storage_usage_history
                WHERE day>=((now() AT TIME ZONE 'UTC')::date-89) AND day<(now() AT TIME ZONE 'UTC')::date
               UNION ALL SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current) h
         ORDER BY day,provider_key",
    )
    .fetch_all(&app.db)
    .await?;
    let mut history = Vec::with_capacity(rows.len());
    let mut usage = std::collections::HashMap::new();
    for (point, today, key, count, logical, stored, recycled) in rows {
        history.push(point);
        if today {
            usage.insert(key, (count, logical, stored, recycled));
        }
    }
    let local = usage.get("local").copied().unwrap_or_default();
    let providers: Vec<Value> = providers
        .iter()
        .map(|p| {
            let mut value = public(p);
            let (count, logical, stored, recycled) =
                usage.get(&p.id.to_string()).copied().unwrap_or_default();
            value["asset_count"] = json!(count);
            value["logical_bytes"] = json!(logical);
            value["stored_bytes"] = json!(stored);
            value["recycled_bytes"] = json!(recycled);
            value
        })
        .collect();
    Ok(Json(
        json!({"default_provider_id":default,"local_asset_count":local.0,"local_logical_bytes":local.1,"local_stored_bytes":local.2,"local_recycled_bytes":local.3,"providers":providers,"history":history}),
    ))
}

fn str_value(body: &Value, key: &str, max: usize, required: bool) -> Result<String> {
    let value = match body.get(key) {
        None | Some(Value::Null) => "",
        Some(value) => value
            .as_str()
            .ok_or_else(|| bad(&format!("存储配置字段 {key} 无效")))?,
    };
    if value.len() > max
        || (required && value.trim().is_empty())
        || value.chars().any(char::is_control)
    {
        return Err(bad(&format!("存储配置字段 {key} 无效")));
    }
    Ok(value.to_owned())
}

fn bool_value(body: &Value, key: &str, default: bool) -> Result<bool> {
    match body.get(key) {
        Some(v) => v.as_bool().ok_or_else(|| bad("存储选项格式无效")),
        None => Ok(default),
    }
}

async fn audit(
    connection: &mut sqlx::PgConnection,
    user: Uuid,
    action: &str,
    details: Value,
) -> Result<()> {
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(user)
        .bind(action)
        .bind(details)
        .execute(connection)
        .await?;
    Ok(())
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let p = Provider {
        id: Uuid::new_v4(),
        name: str_value(&body, "name", 400, true)?.trim().to_owned(),
        endpoint: str_value(&body, "endpoint", 2048, true)?
            .trim_end_matches('/')
            .to_owned(),
        bucket: str_value(&body, "bucket", 255, true)?,
        region: str_value(&body, "region", 100, true)?,
        key_prefix: str_value(&body, "key_prefix", 500, false)?
            .trim_matches('/')
            .to_owned(),
        path_style: bool_value(&body, "path_style", true)?,
        access_key: str_value(&body, "access_key", 4096, true)?,
        secret_key: str_value(&body, "secret_key", 4096, true)?,
        session_token: str_value(&body, "session_token", 16000, false)?,
        direct_upload: bool_value(&body, "direct_upload", true)?,
        direct_download: bool_value(&body, "direct_download", true)?,
        student_direct_download: bool_value(&body, "student_direct_download", false)?,
    };
    p.validate().map_err(|e| bad(&e.to_string()))?;
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO storage_providers(id,name,endpoint,bucket,region,key_prefix,path_style,access_key,secret_key,session_token,direct_upload,direct_download,student_direct_download) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)")
        .bind(p.id).bind(&p.name).bind(&p.endpoint).bind(&p.bucket).bind(&p.region)
        .bind(&p.key_prefix).bind(p.path_style).bind(&p.access_key).bind(&p.secret_key)
        .bind(&p.session_token).bind(p.direct_upload).bind(p.direct_download).bind(p.student_direct_download)
        .execute(&mut *tx).await?;
    audit(
        &mut tx,
        user.id,
        "storage_provider_created",
        json!({"provider_id":p.id,"before":null,"after":public(&p)}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(public(&p)))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    if !body.is_object() {
        return Err(bad("存储配置格式无效"));
    }
    let original = get_provider(&app, id).await?;
    let mut p = original.clone();
    let before = public(&original);
    for key in ["endpoint", "bucket", "region", "key_prefix", "path_style"] {
        if body.get(key).is_some() {
            return Err(bad("存储位置不可修改，请添加新的存储提供商"));
        }
    }
    if body.get("name").is_some() {
        p.name = str_value(&body, "name", 400, true)?.trim().to_owned();
    }
    let mut credential_change = false;
    for key in ["access_key", "secret_key", "session_token"] {
        if body.get(key).is_some() {
            let value = str_value(
                &body,
                key,
                if key == "session_token" { 16000 } else { 4096 },
                false,
            )?;
            if !value.is_empty() {
                match key {
                    "access_key" => p.access_key = value,
                    "secret_key" => p.secret_key = value,
                    _ => p.session_token = value,
                }
                credential_change = true;
            }
        }
    }
    if bool_value(&body, "clear_session_token", false)? {
        p.session_token.clear();
        credential_change = true;
    }
    p.direct_upload = bool_value(&body, "direct_upload", p.direct_upload)?;
    p.direct_download = bool_value(&body, "direct_download", p.direct_download)?;
    p.student_direct_download =
        bool_value(&body, "student_direct_download", p.student_direct_download)?;
    p.validate().map_err(|e| bad(&e.to_string()))?;
    if credential_change {
        check(&p).await?;
    }
    let mut tx = app.db.begin().await?;
    let current: Provider =
        sqlx::query_as("SELECT * FROM storage_providers WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(missing)?;
    if current != original {
        return Err(crate::domain::Error(
            StatusCode::CONFLICT,
            "存储配置已变更，请刷新后重试".into(),
        ));
    }
    sqlx::query("UPDATE storage_providers SET name=$2,access_key=$3,secret_key=$4,session_token=$5,direct_upload=$6,direct_download=$7,student_direct_download=$8 WHERE id=$1")
        .bind(id).bind(&p.name).bind(&p.access_key).bind(&p.secret_key).bind(&p.session_token)
        .bind(p.direct_upload).bind(p.direct_download).bind(p.student_direct_download).execute(&mut *tx).await?;
    audit(
        &mut tx,
        user.id,
        "storage_provider_updated",
        json!({"provider_id":id,"credentials_changed":credential_change,"before":before,"after":public(&p)}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(public(&p)))
}

async fn check(p: &Provider) -> Result<()> {
    check_operations(p).await.map_err(|error| {
        crate::domain::Error(StatusCode::BAD_GATEWAY, format!("S3 连接测试失败：{error}"))
    })
}

async fn check_operations(p: &Provider) -> std::io::Result<()> {
    let key = format!("system-check-{}", Uuid::new_v4());
    let bytes = axum::body::Bytes::from_static(b"smartcourse-storage-check");
    p.put(&key, bytes.clone(), "text/plain").await?;
    let result: std::io::Result<()> = async {
        let (size, _, _) = p.head(&key).await?;
        let actual = p
            .get(&key, None)
            .await?
            .bytes()
            .await
            .map_err(|e| std::io::Error::other(e.without_url()))?;
        if size != bytes.len() as u64 || actual != bytes {
            return Err(std::io::Error::other("S3 read/write verification failed"));
        }
        let range = p
            .get(&key, Some("bytes=0-3"))
            .await?
            .bytes()
            .await
            .map_err(|e| std::io::Error::other(e.without_url()))?;
        if range.as_ref() != b"smar" {
            return Err(std::io::Error::other("S3 range verification failed"));
        }
        Ok(())
    }
    .await;
    let deleted = p.delete(&key).await;
    result?;
    deleted?;

    let key = format!("system-multipart-check-{}", Uuid::new_v4());
    let upload = p.initiate(&key, "text/plain").await?;
    let result: std::io::Result<()> = async {
        let part = p.upload_part(&key, &upload, 1, bytes.clone()).await?;
        let (mut parts, _, _) = p.list_parts(&key, &upload).await?;
        crate::s3::verify_parts(&mut parts, bytes.len() as u64)?;
        if parts[0].etag != part.etag {
            return Err(std::io::Error::other("S3 multipart ETag mismatch"));
        }
        p.complete(&key, &upload, &parts).await?;
        let actual = p
            .get(&key, None)
            .await?
            .bytes()
            .await
            .map_err(|e| std::io::Error::other(e.without_url()))?;
        if actual != bytes {
            return Err(std::io::Error::other("S3 multipart verification failed"));
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = p.abort(&key, &upload).await;
    }
    let deleted = p.delete(&key).await;
    result?;
    deleted?;
    Ok(())
}

async fn test(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let p = get_provider(&app, id).await?;
    let start = std::time::Instant::now();
    check(&p).await?;
    // Keep the small CORS test object briefly so the browser can verify its own access.
    let key = format!("browser-check-{}", Uuid::new_v4());
    let path = format!("s3/{id}/{key}");
    sqlx::query(
        "INSERT INTO storage_deletions(path,created_at) VALUES($1,now()+interval '5 minutes')",
    )
    .bind(path)
    .execute(&app.db)
    .await?;
    p.put(
        &key,
        axum::body::Bytes::from_static(b"smartcourse-browser-check"),
        "text/plain",
    )
    .await?;
    let (_, url, region) = p.head(&key).await?;
    let read_url = p.presign(
        &reqwest::Method::GET,
        url.clone(),
        &region,
        &[("response-cache-control", "no-store")],
        120,
        None,
    );
    let write_url = p.presign(
        &reqwest::Method::PUT,
        url,
        &region,
        &[],
        120,
        Some(b"smartcourse-browser-check".len() as u64),
    );
    Ok(Json(
        json!({"ok":true,"elapsed_ms":start.elapsed().as_millis(),"browser_url":read_url.as_str(),"browser_upload_url":write_url.as_str()}),
    ))
}

async fn set_default(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = admin(&app, &headers).await?;
    let id = match body.get("provider_id") {
        Some(Value::Null) => None,
        Some(v) => Some(
            v.as_str()
                .and_then(|s| s.parse::<Uuid>().ok())
                .ok_or_else(|| bad("存储提供商编号无效"))?,
        ),
        None => return Err(bad("请选择存储提供商")),
    };
    let verified = if let Some(id) = id {
        let provider = get_provider(&app, id).await?;
        check(&provider).await?;
        Some(provider)
    } else {
        None
    };
    let mut tx = app.db.begin().await?;
    if let Some(verified) = verified {
        let current: Provider =
            sqlx::query_as("SELECT * FROM storage_providers WHERE id=$1 FOR SHARE")
                .bind(verified.id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(missing)?;
        if current != verified {
            return Err(crate::domain::Error(
                StatusCode::CONFLICT,
                "存储配置已变更，请刷新后重试".into(),
            ));
        }
    }
    sqlx::query("UPDATE storage_default SET provider_id=$1 WHERE singleton")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        user.id,
        "storage_default_updated",
        json!({"provider_id":id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"default_provider_id":id})))
}
