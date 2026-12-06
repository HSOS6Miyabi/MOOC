use crate::App;
use sha2::{Digest, Sha256};
use sqlx::Row;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

pub async fn snapshot(app: &App) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO storage_usage_history SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current
         ON CONFLICT(day,provider_key) DO UPDATE SET asset_count=EXCLUDED.asset_count,logical_bytes=EXCLUDED.logical_bytes,
         stored_bytes=EXCLUDED.stored_bytes,recycled_bytes=EXCLUDED.recycled_bytes",
    )
    .execute(&app.db)
    .await?;
    Ok(())
}

async fn fingerprint(app: &App, path: &str, size: i64) -> anyhow::Result<Vec<u8>> {
    let mut hash = Sha256::new();
    let mut bytes = 0_u64;
    if let Some((provider, key)) = app.storage.provider(path).await? {
        let mut response = provider.get(&key, None).await?;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| error.without_url())?
        {
            bytes += chunk.len() as u64;
            hash.update(&chunk);
        }
    } else {
        let mut file = app.storage.open(path).await?;
        let mut buffer = vec![0_u8; 1024 * 1024];
        loop {
            let count = file.read(&mut buffer).await?;
            if count == 0 {
                break;
            }
            bytes += count as u64;
            hash.update(&buffer[..count]);
        }
    }
    anyhow::ensure!(bytes == size as u64, "storage object size changed");
    Ok(hash.finalize().to_vec())
}

pub async fn deduplicate(app: &App) -> anyhow::Result<()> {
    // Hash only ready assets with another potential match in the same
    // ownership and storage scope. File contents are read in bounded chunks.
    let candidates = sqlx::query(
        "SELECT a.id,a.path,a.size FROM assets a LEFT JOIN asset_dedup_checks d ON d.asset_id=a.id
         WHERE a.state='ready' AND a.size>0 AND
         (d.asset_id IS NULL OR d.path<>a.path OR d.size<>a.size OR (d.digest IS NULL AND d.checked_at<now()-interval '1 hour'))
         AND EXISTS(SELECT 1 FROM assets b WHERE b.owner_id=a.owner_id AND b.media_type=a.media_type
             AND b.size=a.size AND b.state='ready' AND b.path<>a.path
             AND storage_provider_key(b.path)=storage_provider_key(a.path))
         ORDER BY a.created_at,a.id LIMIT 8",
    )
    .fetch_all(&app.db)
    .await?;
    for row in candidates {
        let id: Uuid = row.get("id");
        let path: String = row.get("path");
        let size: i64 = row.get("size");
        let digest = match fingerprint(app, &path, size).await {
            Ok(digest) => Some(digest),
            Err(error) => {
                tracing::warn!(%id,error=?error,"storage fingerprint deferred");
                None
            }
        };
        sqlx::query(
            "INSERT INTO asset_dedup_checks(asset_id,path,size,digest)
             SELECT id,path,size,$4 FROM assets WHERE id=$1 AND path=$2 AND size=$3 AND state='ready'
             ON CONFLICT(asset_id) DO UPDATE SET path=EXCLUDED.path,size=EXCLUDED.size,digest=EXCLUDED.digest,checked_at=now()",
        )
        .bind(id)
        .bind(path)
        .bind(size)
        .bind(digest)
        .execute(&app.db)
        .await?;
    }

    let mut tx = app.db.begin().await?;
    // Serialize path changes with asset writes and other deduplication workers.
    sqlx::query("LOCK TABLE assets IN SHARE ROW EXCLUSIVE MODE NOWAIT")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "WITH verified AS (
            SELECT a.id,a.path,a.owner_id,a.media_type,a.size,a.created_at,d.digest,
                storage_provider_key(a.path) AS provider_key
            FROM assets a JOIN asset_dedup_checks d ON d.asset_id=a.id AND d.path=a.path AND d.size=a.size
            WHERE a.state='ready' AND d.digest IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM storage_deletions s WHERE s.path=a.path)
              AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.status IN ('queued','running')
                    AND (j.payload->>'asset_id'=a.id::text OR j.payload->>'source_asset_id'=a.id::text))
        ), ranked AS (
            SELECT id,path,first_value(path) OVER (
                PARTITION BY owner_id,provider_key,media_type,size,digest ORDER BY created_at,id
            ) AS canonical FROM verified
        ), selected AS (
            SELECT id,path,canonical FROM ranked WHERE path<>canonical ORDER BY id LIMIT 100
        ), changed AS (
            UPDATE assets a SET path=s.canonical FROM selected s WHERE a.id=s.id RETURNING a.id,s.path,s.canonical
        ), hashes AS (
            UPDATE asset_dedup_checks d SET path=c.canonical FROM changed c WHERE d.asset_id=c.id RETURNING d.asset_id
        )
        INSERT INTO storage_deletions(path,created_at)
            SELECT DISTINCT path,now()+interval '1 day' FROM changed
            ON CONFLICT(path) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
