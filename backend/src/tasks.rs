use crate::{
    App, auth,
    domain::{Result, bad, forbidden},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
};
use futures_util::{Stream, stream};
use serde_json::{Value, json};
use sqlx::Row;
use std::{convert::Infallible, sync::Arc, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/jobs/{id}", get(status))
        .route("/jobs/{id}/events", get(events))
        .route("/jobs/{id}/cancel", post(cancel))
        .route("/jobs/{id}/retry", post(retry))
        .route("/media/encoders", get(encoders))
        .route("/assets/{id}/encode", post(encode))
}
async fn owner(app: &App, user: &auth::User, id: Uuid, _control: bool) -> Result<()> {
    let row = sqlx::query("SELECT owner_id,class_id,kind FROM jobs WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or(crate::domain::missing())?;
    if ["quality", "similarity"].contains(&row.get::<String, _>("kind").as_str())
        || row.get::<String, _>("kind") == "judge"
    {
        return auth::class_access(
            app,
            user,
            row.get::<Option<Uuid>, _>("class_id").ok_or(forbidden())?,
            true,
        )
        .await;
    }
    if row.get::<Option<Uuid>, _>("owner_id") == Some(user.id) || user.platform_role == "admin" {
        return Ok(());
    }
    if let Some(class) = row.get::<Option<Uuid>, _>("class_id") {
        return auth::class_access(app, user, class, true).await;
    }
    Err(forbidden())
}
async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, false).await?;
    let result:Value=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'kind',kind,'status',status,'progress',progress,'result',result,'error',error,'tries',tries,'updated_at',updated_at) FROM jobs WHERE id=$1").bind(id).fetch_one(&app.db).await?;
    Ok(Json(result))
}
async fn events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, false).await?;
    Ok(job_events(app, id))
}
pub fn job_events(
    app: Arc<App>,
    id: Uuid,
) -> Sse<impl Stream<Item = std::result::Result<Event, Infallible>>> {
    let stream = stream::unfold((app, id, false), |(app, id, finished)| async move {
        if finished {
            return None;
        }
        let value:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'kind',kind,'status',status,'progress',progress,'result',result,'error',error,'tries',tries,'updated_at',updated_at) FROM jobs WHERE id=$1").bind(id).fetch_optional(&app.db).await.ok().flatten();
        let Some(value) = value else {
            return Some((
                Ok(Event::default().event("error").data("{\"error\":\"任务状态不可用\"}")),
                (app, id, true),
            ));
        };
        let finished = matches!(
            value["status"].as_str(),
            Some("completed") | Some("failed") | Some("cancelled")
        );
        let event = Event::default().event("job").data(value.to_string());
        if !finished {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Some((Ok(event), (app, id, finished)))
    });
    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(10))
            .text("keep-alive"),
    )
}
async fn cancel(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, true).await?;
    sqlx::query("UPDATE jobs SET status='cancelled',updated_at=now() WHERE id=$1 AND status IN ('queued','running')").bind(id).execute(&app.db).await?;
    Ok(Json(json!({"ok":true})))
}
async fn retry(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    owner(&app, &user, id, true).await?;
    let updated=sqlx::query("UPDATE jobs SET status='queued',tries=0,error=NULL,progress=0,available_at=now(),lease_id=NULL,locked_at=NULL,heartbeat_at=NULL,updated_at=now() WHERE id=$1 AND status IN ('failed','cancelled')").bind(id).execute(&app.db).await?;
    if updated.rows_affected() == 0 {
        return Err(bad("只有失败或已取消的任务可以重试"));
    }
    Ok(Json(json!({"ok":true})))
}
async fn encoders(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    auth::current(&app, &headers).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'capabilities',capabilities) FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds'").fetch_all(&app.db).await?;
    Ok(Json(
        json!({"workers":rows,"browser":{"encoder":"libvpx-vp9","crf":24,"cpu_used":2,"multithread":true}}),
    ))
}
async fn encode(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(options): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row =
        sqlx::query("SELECT owner_id,media_type,name FROM assets WHERE id=$1 AND state='ready'")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or(bad("源文件尚未就绪"))?;
    if row.get::<Uuid, _>("owner_id") != user.id && user.platform_role != "admin" {
        return Err(forbidden());
    }
    if !row.get::<String, _>("media_type").starts_with("video/") {
        return Err(bad("只能对视频文件编码"));
    }
    let encoder = options["encoder"].as_str().unwrap_or("libvpx-vp9");
    if encoder == "libvpx-vp9" {
        let crf = options["crf"].as_i64().unwrap_or(24);
        let effort = options["cpu_used"].as_i64().unwrap_or(2);
        if !(0..=63).contains(&crf) || !(0..=5).contains(&effort) {
            return Err(bad("VP9 编码参数无效"));
        }
    } else if encoder == "libx264" {
        let crf = options["crf"].as_i64().unwrap_or(23);
        let preset = options["preset"].as_str().unwrap_or("medium");
        if !(0..=51).contains(&crf) || !crate::media::valid_x264_preset(preset) {
            return Err(bad("H.264 编码参数无效"));
        }
        let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? 'libx264')").fetch_one(&app.db).await?;
        if !available {
            return Err(bad("目前没有可用的 H.264 CPU 编码服务"));
        }
    } else if ["h264_nvenc", "hevc_nvenc"].contains(&encoder) {
        let cq = options["cq"].as_i64().unwrap_or(20);
        let preset = options["preset"].as_str().unwrap_or("p6");
        if !(0..=51).contains(&cq) || !["p1", "p2", "p3", "p4", "p5", "p6", "p7"].contains(&preset)
        {
            return Err(bad("NVENC 编码参数无效"));
        }
        let available:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM worker_capabilities WHERE updated_at>now()-interval '60 seconds' AND capabilities->'encoders' ? $1)").bind(encoder).fetch_one(&app.db).await?;
        if !available {
            return Err(bad("目前没有可用的 GPU 编码服务"));
        }
    } else {
        return Err(bad("不支持该编码器"));
    }
    if let Some(seconds) = options["sample_seconds"].as_i64() {
        if !(1..=60).contains(&seconds) {
            return Err(bad("试编码时长应在 1 至 60 秒之间"));
        }
    }
    let asset = Uuid::new_v4();
    let job = Uuid::new_v4();
    let webm = encoder == "libvpx-vp9";
    let mime = if webm { "video/webm" } else { "video/mp4" };
    let path = format!("{}.{}", asset, if webm { "webm" } else { "mp4" });
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES($1,$2,$3,$4,$5,'processing',$6)")
 .bind(asset).bind(user.id).bind(row.get::<String,_>("name")).bind(path).bind(mime).bind(json!({"source_asset_id":id,"encoding":options})).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id) VALUES($1,'video',$2,$3)")
        .bind(job)
        .bind(json!({"source_asset_id":id,"asset_id":asset,"options":options}))
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"job_id":job,"asset_id":asset})))
}
