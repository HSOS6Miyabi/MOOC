use crate::App;
use std::sync::Arc;

pub async fn run(app:Arc<App>)->anyhow::Result<()> {
    tracing::info!("worker started");
    loop {
        sqlx::query("UPDATE jobs SET status='queued',locked_at=NULL,available_at=now(),updated_at=now() WHERE status='running' AND locked_at<now()-interval '10 minutes'").execute(&app.db).await?;
        tokio::select! { _=tokio::signal::ctrl_c()=>return Ok(()), _=tokio::time::sleep(std::time::Duration::from_secs(10))=>{} }
    }
}
