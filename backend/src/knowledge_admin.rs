use crate::{
    App,
    domain::{Result, bad},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{io::Read, sync::Arc};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/knowledge", get(list))
        .route("/admin/knowledge/reindex", post(reindex))
        .route("/admin/knowledge/dify", get(dify_list))
        .route("/admin/knowledge/dify/{id}", get(dify_documents))
}

const SOURCES: &str = r#"
WITH refs AS (
    SELECT i.asset_id AS id,i.title FROM items i JOIN collections c ON c.id=i.collection_id WHERE NOT i.deleted AND NOT c.deleted AND i.asset_id IS NOT NULL
    UNION ALL
    SELECT i.subtitle_asset_id,i.title FROM items i JOIN collections c ON c.id=i.collection_id WHERE NOT i.deleted AND NOT c.deleted AND i.subtitle_asset_id IS NOT NULL
), source_refs AS (
    SELECT id,count(*) AS ref_count,string_agg(DISTINCT title,' / ') AS titles FROM refs GROUP BY id
), sources AS (
    SELECT a.id,a.name,a.media_type,a.state,a.created_at,refs.ref_count,refs.titles,
        CASE WHEN a.media_type='text/vtt' THEN 'subtitle'
             WHEN a.media_type IN ('application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') THEN 'office' ELSE 'unsupported' END AS index_kind,
        CASE WHEN a.media_type='text/vtt' THEN st.asset_id IS NOT NULL
             ELSE COALESCE(a.metadata->>'text','')<>'' END AS has_index,
        a.metadata ? 'text' AS extracted,j.id AS job_id,j.status AS job_status,j.error,j.tries,j.updated_at AS indexed_at
    FROM assets a JOIN source_refs refs ON refs.id=a.id
    LEFT JOIN asset_subtitle_text st ON st.asset_id=a.id
    LEFT JOIN LATERAL (SELECT id,status,error,tries,updated_at FROM jobs WHERE kind='knowledge_index' AND payload->>'asset_id'=a.id::text ORDER BY (status IN ('queued','running')) DESC,updated_at DESC,id DESC LIMIT 1) j ON true
    WHERE a.recycle_at IS NULL
), indexed AS MATERIALIZED (
    SELECT *,CASE WHEN index_kind='unsupported' THEN 'unsupported'
        WHEN state<>'ready' THEN 'source_unavailable'
        WHEN job_status IN ('queued','running','failed','cancelled') THEN job_status
        WHEN has_index THEN 'ready'
        WHEN extracted AND index_kind='office' THEN 'empty'
        ELSE 'missing' END AS index_status FROM sources
)
"#;

#[derive(Deserialize)]
struct Filters {
    search: Option<String>,
    status: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

fn page(value: Option<i64>) -> Result<i64> {
    let value = value.unwrap_or(1);
    if !(1..=100000).contains(&value) {
        return Err(bad("页码无效"));
    }
    Ok(value)
}

fn page_size(value: Option<i64>, max: i64) -> Result<i64> {
    let value = value.unwrap_or(50);
    if !(1..=max).contains(&value) {
        return Err(bad("每页条数无效"));
    }
    Ok(value)
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<Filters>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let search = query.search.unwrap_or_default();
    let status = query.status.unwrap_or_default();
    let page = page(query.page)?;
    let size = page_size(query.page_size, 100)?;
    if search.chars().count() > 200
        || ![
            "",
            "ready",
            "missing",
            "empty",
            "queued",
            "running",
            "failed",
            "cancelled",
            "source_unavailable",
            "unsupported",
        ]
        .contains(&status.as_str())
    {
        return Err(bad("索引查询条件无效"));
    }
    let result: Value = sqlx::query_scalar(&format!(
        "{SOURCES}, filtered AS (
            SELECT * FROM indexed WHERE ($1='' OR index_status=$1)
              AND strpos(lower(concat_ws(' ',id::text,name,titles,media_type)),lower($2))>0
        )
        SELECT jsonb_build_object(
            'total',(SELECT count(*) FROM filtered),
            'items',COALESCE((
                SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC,p.id DESC)
                FROM (SELECT * FROM filtered ORDER BY created_at DESC,id DESC LIMIT $4 OFFSET $3) p
            ),'[]'::jsonb),
            'summary',COALESCE((
                SELECT jsonb_object_agg(index_status,n)
                FROM (SELECT index_status,count(*) n FROM indexed GROUP BY index_status) s
            ),'{{}}'::jsonb)
        )"
    ))
    .bind(status)
    .bind(search)
    .bind((page - 1) * size)
    .bind(size)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
struct Reindex {
    asset_ids: Vec<Uuid>,
}

async fn reindex(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Reindex>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    if body.asset_ids.is_empty() || body.asset_ids.len() > 100 {
        return Err(bad("请选择 1 至 100 个文件"));
    }
    let mut ids = body.asset_ids;
    ids.sort_unstable();
    ids.dedup();
    let mut tx = app.db.begin().await?;
    let valid: Vec<Uuid> = sqlx::query_scalar("SELECT a.id FROM assets a WHERE a.id=ANY($1) AND a.recycle_at IS NULL AND a.state='ready' AND (a.media_type='text/vtt' OR a.media_type IN ('application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) AND EXISTS(SELECT 1 FROM items i JOIN collections c ON c.id=i.collection_id WHERE NOT i.deleted AND NOT c.deleted AND (i.asset_id=a.id OR i.subtitle_asset_id=a.id)) ORDER BY a.id FOR SHARE")
        .bind(&ids).fetch_all(&mut *tx).await?;
    if valid.len() != ids.len() {
        return Err(bad("存在不可重建索引的文件"));
    }
    let job_ids: Vec<Uuid> = ids.iter().map(|_| Uuid::new_v4()).collect();
    let queued: Vec<Uuid> = sqlx::query_scalar("INSERT INTO jobs(id,kind,payload,owner_id) SELECT job_id,'knowledge_index',jsonb_build_object('asset_id',asset_id),$3 FROM unnest($1::uuid[],$2::uuid[]) AS requested(asset_id,job_id) ORDER BY asset_id ON CONFLICT DO NOTHING RETURNING id")
        .bind(&ids).bind(&job_ids).bind(user.id).fetch_all(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,'management_knowledge_reindex',$3)")
        .bind(Uuid::new_v4()).bind(user.id).bind(json!({"jobs":queued})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"job_ids":queued,"queued":queued.len()})))
}

fn office_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => Some("docx"),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => Some("pptx"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => Some("xlsx"),
        _ => None,
    }
}

pub async fn execute(app: &App, job: Uuid, lease: Uuid, payload: &Value) -> anyhow::Result<Value> {
    let id = crate::domain::id(payload, "asset_id").map_err(|_| anyhow::anyhow!("文件编号无效"))?;
    let (path, media_type): (String, String) = sqlx::query_as(
        "SELECT path,media_type FROM assets WHERE id=$1 AND state='ready' AND recycle_at IS NULL",
    )
    .bind(id)
    .fetch_one(&app.db)
    .await?;
    let local = app
        .storage
        .materialize(&path)
        .await
        .map_err(|_| anyhow::anyhow!("无法读取原始文件"))?;
    let subtitle = media_type == "text/vtt";
    let (metadata, caption) =
        tokio::task::spawn_blocking(move || -> anyhow::Result<(Value, Option<String>)> {
            let file = std::fs::File::open(local.path())
                .map_err(|_| anyhow::anyhow!("无法读取原始文件"))?;
            if subtitle {
                let mut bytes = Vec::new();
                file.take(5 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
                anyhow::ensure!(bytes.len() <= 5 * 1024 * 1024, "字幕超过大小限制");
                crate::assets::validate_webvtt(&bytes)
                    .map_err(|_| anyhow::anyhow!("字幕格式无效"))?;
                Ok((json!({}), Some(String::from_utf8(bytes)?)))
            } else {
                let ext = office_extension(&media_type)
                    .ok_or_else(|| anyhow::anyhow!("不支持此文件类型"))?;
                crate::assets::validate_document(file, ext)
                    .map_err(|_| anyhow::anyhow!("Office 文档验证失败"))?;
                let file = std::fs::File::open(local.path())?;
                let metadata = crate::assets::office_metadata(file, ext)
                    .map_err(|_| anyhow::anyhow!("Office 文本提取失败"))?;
                Ok((metadata, None))
            }
        })
        .await??;
    let mut tx = app.db.begin().await?;
    crate::worker::require_lease(&mut tx, job, lease).await?;
    let changed=sqlx::query("UPDATE assets SET metadata=metadata||$3 WHERE id=$1 AND path=$2 AND state='ready' AND recycle_at IS NULL")
        .bind(id).bind(path).bind(metadata).execute(&mut *tx).await?;
    anyhow::ensure!(
        changed.rows_affected() == 1,
        "原始文件已变更，请重新提交索引任务"
    );
    if let Some(content) = caption {
        sqlx::query("INSERT INTO asset_subtitle_text(asset_id,content) VALUES($1,$2) ON CONFLICT(asset_id) DO UPDATE SET content=excluded.content")
            .bind(id).bind(content).execute(&mut *tx).await?;
    }
    let result = json!({"asset_id":id,"indexed":true});
    crate::worker::complete_job(&mut tx, job, lease, &result).await?;
    tx.commit().await?;
    Ok(result)
}

async fn dify_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<Filters>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let search = query.search.unwrap_or_default();
    let page = page(query.page)?;
    let size = page_size(query.page_size, 100)?;
    if search.chars().count() > 200 {
        return Err(bad("搜索词过长"));
    }
    let from = "FROM class_dify_settings d JOIN classes c ON c.id=d.class_id WHERE c.deleted_at IS NULL AND strpos(lower(concat_ws(' ',c.name,d.dataset_id::text)),lower($1))>0";
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) {from}"))
        .bind(&search)
        .fetch_one(&app.db)
        .await?;
    let items:Vec<Value>=sqlx::query_scalar(&format!("SELECT jsonb_build_object('class_id',c.id,'class_name',c.name,'enabled',d.enabled,'mode',d.mode,'dataset_id',d.dataset_id,'key_configured',d.api_key<>'') {from} ORDER BY c.name,c.id LIMIT $3 OFFSET $2"))
        .bind(search).bind((page-1)*size).bind(size).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":items,"total":total})))
}

async fn dify_documents(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<Filters>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    crate::dify::admin_documents(&app, id, page(query.page)?, page_size(query.page_size, 50)?)
        .await
        .map(Json)
}
