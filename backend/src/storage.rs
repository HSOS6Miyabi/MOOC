use crate::s3::Provider;
use std::{
    io::{self, ErrorKind},
    path::{Component, Path, PathBuf},
};
use tokio::{
    fs::{self, File, OpenOptions},
    io::AsyncWriteExt,
};
use uuid::Uuid;

/// Files are addressed by relative storage keys. External media tools receive
/// validated local paths from the same interface.
#[derive(Clone, Debug)]
pub struct FileStorage {
    root: PathBuf,
    db: Option<sqlx::PgPool>,
}

impl FileStorage {
    pub async fn new(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root).await?;
        Ok(Self {
            root: fs::canonicalize(root).await?,
            db: None,
        })
    }

    pub fn with_db(mut self, db: sqlx::PgPool) -> Self {
        self.db = Some(db);
        self
    }

    pub async fn default_provider(&self) -> io::Result<Option<Provider>> {
        let Some(db) = &self.db else {
            return Ok(None);
        };
        sqlx::query_as("SELECT p.* FROM storage_default d JOIN storage_providers p ON p.id=d.provider_id WHERE d.singleton")
            .fetch_optional(db).await.map_err(io::Error::other)
    }

    pub async fn allocate(&self, key: &str) -> io::Result<String> {
        self.local_path(key)?;
        Ok(match self.default_provider().await? {
            Some(provider) => format!("s3/{}/{key}", provider.id),
            None => key.to_owned(),
        })
    }

    pub fn related_path(&self, source: &str, key: &str) -> io::Result<String> {
        self.local_path(key)?;
        Ok(match source.strip_prefix("s3/") {
            Some(value) => {
                let (provider, _) = value
                    .split_once('/')
                    .ok_or_else(|| io::Error::other("invalid S3 path"))?;
                let provider: Uuid = provider.parse().map_err(io::Error::other)?;
                format!("s3/{provider}/{key}")
            }
            None => key.to_owned(),
        })
    }

    pub async fn provider(&self, path: &str) -> io::Result<Option<(Provider, String)>> {
        if !path.starts_with("s3/") {
            return Ok(None);
        }
        let db = self
            .db
            .as_ref()
            .ok_or_else(|| io::Error::other("storage configuration unavailable"))?;
        self.provider_using(path, db).await
    }

    pub async fn provider_using<'e, E>(
        &self,
        path: &str,
        executor: E,
    ) -> io::Result<Option<(Provider, String)>>
    where
        E: sqlx::Executor<'e, Database = sqlx::Postgres>,
    {
        let Some(value) = path.strip_prefix("s3/") else {
            return Ok(None);
        };
        let (id, key) = value
            .split_once('/')
            .ok_or_else(|| io::Error::other("invalid S3 path"))?;
        let id: Uuid = id.parse().map_err(io::Error::other)?;
        let provider: Provider = sqlx::query_as("SELECT * FROM storage_providers WHERE id=$1")
            .bind(id)
            .fetch_optional(executor)
            .await
            .map_err(io::Error::other)?
            .ok_or_else(|| io::Error::other("storage provider not found"))?;
        provider.object_url(key)?;
        Ok(Some((provider, key.to_owned())))
    }

    pub async fn write_typed(&self, path: &str, data: &[u8], mime: &str) -> io::Result<()> {
        let remote = self.provider(path).await?;
        self.write_typed_resolved(path, data, mime, remote).await
    }

    pub async fn write_typed_resolved(
        &self,
        path: &str,
        data: &[u8],
        mime: &str,
        remote: Option<(Provider, String)>,
    ) -> io::Result<()> {
        if let Some((provider, key)) = remote {
            provider
                .put(&key, axum::body::Bytes::copy_from_slice(data), mime)
                .await
        } else {
            fs::write(self.local_path(path)?, data).await
        }
    }

    /// Publish a completed local staging file, retaining its assigned provider.
    pub async fn publish_resolved(
        &self,
        staging: &str,
        destination: &str,
        mime: &str,
        remote: Option<(Provider, String)>,
    ) -> io::Result<()> {
        let local = self.local_path(staging)?;
        if let Some((provider, key)) = remote {
            provider.put_file(&key, &local, mime).await?;
            if let Err(error) = fs::remove_file(local).await {
                tracing::warn!(error=?error, "failed to remove published staging file");
            }
        } else if staging != destination {
            fs::rename(local, self.local_path(destination)?).await?;
        }
        Ok(())
    }

    /// External media tools need a seekable path; remote objects are copied into
    /// a private per-operation temporary directory and removed on drop.
    pub async fn materialize(&self, path: &str) -> io::Result<LocalFile> {
        let Some((provider, key)) = self.provider(path).await? else {
            return Ok(LocalFile {
                path: self.local_path(path)?,
                temporary: None,
            });
        };
        self.materialize_remote(&provider, &key).await
    }

    pub async fn materialize_remote(
        &self,
        provider: &Provider,
        key: &str,
    ) -> io::Result<LocalFile> {
        self.materialize_remote_checked(provider, key, None).await
    }

    pub async fn materialize_remote_exact(
        &self,
        provider: &Provider,
        key: &str,
        size: u64,
    ) -> io::Result<LocalFile> {
        self.materialize_remote_checked(provider, key, Some(size))
            .await
    }

    async fn materialize_remote_checked(
        &self,
        provider: &Provider,
        key: &str,
        expected: Option<u64>,
    ) -> io::Result<LocalFile> {
        let name = key
            .rsplit('/')
            .next()
            .ok_or_else(|| io::Error::other("invalid object name"))?;
        let dir = self.root.join(format!("object-work-{}", Uuid::new_v4()));
        fs::create_dir(&dir).await?;
        let local = LocalFile {
            path: dir.join(name),
            temporary: Some(dir),
        };
        let mut file = File::create(&local.path).await?;
        let mut response = provider.get(key, None).await?;
        if let (Some(expected), Some(actual)) = (expected, response.content_length()) {
            if actual != expected {
                return Err(io::Error::new(
                    ErrorKind::InvalidData,
                    "S3 object size changed",
                ));
            }
        }
        let mut received = 0_u64;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| io::Error::other(e.without_url()))?
        {
            received = received
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| io::Error::new(ErrorKind::InvalidData, "S3 object size overflow"))?;
            if expected.is_some_and(|size| received > size) {
                return Err(io::Error::new(
                    ErrorKind::InvalidData,
                    "S3 object size changed",
                ));
            }
            file.write_all(&chunk).await?;
        }
        if expected.is_some_and(|size| received != size) {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "S3 object size changed",
            ));
        }
        file.flush().await?;
        drop(file);
        Ok(local)
    }

    pub fn local_path(&self, key: impl AsRef<Path>) -> io::Result<PathBuf> {
        let key = key.as_ref();
        if key.to_str().is_some_and(|value| value.starts_with("s3/"))
            || key.as_os_str().is_empty()
            || !key
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "invalid relative storage key",
            ));
        }
        Ok(self.root.join(key))
    }

    pub async fn write(&self, key: impl AsRef<Path>, data: impl AsRef<[u8]>) -> io::Result<()> {
        fs::write(self.local_path(key)?, data).await
    }

    pub async fn open(&self, key: impl AsRef<Path>) -> io::Result<File> {
        File::open(self.local_path(key)?).await
    }

    pub async fn create_new(&self, key: impl AsRef<Path>) -> io::Result<File> {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(self.local_path(key)?)
            .await
    }

    pub async fn read_to_string(&self, key: impl AsRef<Path>) -> io::Result<String> {
        let key = key
            .as_ref()
            .to_str()
            .ok_or_else(|| io::Error::other("invalid storage key"))?;
        let file = self.materialize(key).await?;
        fs::read_to_string(file.path()).await
    }

    pub async fn metadata(&self, key: impl AsRef<Path>) -> io::Result<std::fs::Metadata> {
        fs::metadata(self.local_path(key)?).await
    }

    pub async fn remove_file(&self, key: impl AsRef<Path>) -> io::Result<()> {
        let key = key
            .as_ref()
            .to_str()
            .ok_or_else(|| io::Error::other("invalid storage key"))?;
        let remote = self.provider(key).await?;
        self.remove_resolved(key, remote).await
    }

    pub async fn remove_resolved(
        &self,
        path: &str,
        remote: Option<(Provider, String)>,
    ) -> io::Result<()> {
        if let Some((provider, key)) = remote {
            provider.delete(&key).await
        } else {
            fs::remove_file(self.local_path(path)?).await
        }
    }

    pub async fn create_dir(&self, key: impl AsRef<Path>) -> io::Result<PathBuf> {
        let path = self.local_path(key)?;
        fs::create_dir_all(&path).await?;
        Ok(path)
    }
}

// Bound buffered request bodies before Axum extracts their contents.
// Multipart uploads and smaller resumable parts use independent capacity.
static MULTIPART_BODY_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
static CHUNK_BODY_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(12);

fn upload_body_slots(
    method: &axum::http::Method,
    path: &str,
) -> Option<&'static tokio::sync::Semaphore> {
    if method == axum::http::Method::POST && path == "/assets" {
        return Some(&MULTIPART_BODY_SLOTS);
    }
    if method == axum::http::Method::PUT {
        let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
        if matches!(
            parts.as_slice(),
            ["uploads", _, "chunks", _] | ["storage", "uploads", _, "parts", _]
        ) {
            return Some(&CHUNK_BODY_SLOTS);
        }
    }
    None
}

pub(crate) async fn upload_body_slot(
    method: &axum::http::Method,
    path: &str,
) -> crate::domain::Result<Option<tokio::sync::SemaphorePermit<'static>>> {
    let Some(slots) = upload_body_slots(method, path) else {
        return Ok(None);
    };
    slots.acquire().await.map(Some).map_err(|_| {
        crate::domain::Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "上传服务暂不可用".into(),
        )
    })
}

// Limit upload operations that can hold database connections across storage I/O.
static UPLOAD_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(12);

pub(crate) async fn upload_slot() -> crate::domain::Result<tokio::sync::SemaphorePermit<'static>> {
    UPLOAD_SLOTS.acquire().await.map_err(|_| {
        crate::domain::Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "上传服务暂不可用".into(),
        )
    })
}

// Reserve deletion before publishing an object. The publication transaction
// locks the queue entry and removes it only when the database reference commits.
pub(crate) async fn reserve_pending_write(
    app: &crate::App,
    path: &str,
) -> crate::domain::Result<()> {
    sqlx::query(
        "INSERT INTO storage_deletions(path,created_at) VALUES($1,now()+interval '15 minutes')",
    )
    .bind(path)
    .execute(&app.db)
    .await?;
    Ok(())
}

pub(crate) async fn lock_pending_write(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    path: &str,
) -> crate::domain::Result<()> {
    sqlx::query_scalar::<_, String>("SELECT path FROM storage_deletions WHERE path=$1 FOR UPDATE")
        .bind(path)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| crate::domain::bad("文件上传已过期，请重试"))?;
    Ok(())
}

pub(crate) async fn finish_pending_write(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    path: &str,
) -> crate::domain::Result<()> {
    sqlx::query("DELETE FROM storage_deletions WHERE path=$1")
        .bind(path)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub struct LocalFile {
    path: PathBuf,
    temporary: Option<PathBuf>,
}
impl LocalFile {
    pub fn path(&self) -> &Path {
        &self.path
    }
}
impl Drop for LocalFile {
    fn drop(&mut self) {
        if let Some(dir) = &self.temporary {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn buffered_upload_capacity_is_bounded_and_independent() {
        use axum::http::Method;

        let mut multipart = Vec::new();
        for _ in 0..4 {
            multipart.push(upload_body_slot(&Method::POST, "/assets").await.unwrap());
        }
        assert!(MULTIPART_BODY_SLOTS.try_acquire().is_err());
        let mut chunks = Vec::new();
        for _ in 0..12 {
            chunks.push(
                upload_body_slot(&Method::PUT, "/storage/uploads/example/parts/0")
                    .await
                    .unwrap(),
            );
        }
        assert!(CHUNK_BODY_SLOTS.try_acquire().is_err());
        assert!(
            upload_body_slot(&Method::POST, "/uploads/example/complete")
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            upload_body_slot(&Method::GET, "/assets/example")
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            upload_body_slot(&Method::POST, "/storage/uploads/example/parts/0")
                .await
                .unwrap()
                .is_none()
        );

        let queued = upload_body_slot(&Method::PUT, "/uploads/example/chunks/0");
        tokio::pin!(queued);
        assert!(futures_util::poll!(&mut queued).is_pending());
        chunks.pop();
        assert!(queued.await.unwrap().is_some());
        assert!(MULTIPART_BODY_SLOTS.try_acquire().is_err());
        multipart.pop();
        assert!(
            upload_body_slot(&Method::POST, "/assets")
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn upload_slots_release_capacity() {
        let mut permits = Vec::new();
        for _ in 0..12 {
            permits.push(upload_slot().await.unwrap());
        }
        assert!(UPLOAD_SLOTS.try_acquire().is_err());
        permits.pop();
        assert!(upload_slot().await.is_ok());
    }

    #[tokio::test]
    async fn remote_materialization_checks_actual_stream_length() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("smartcourse-storage-{}", Uuid::new_v4()));
        let storage = FileStorage::new(root.clone()).await?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let endpoint = format!("http://{}", listener.local_addr()?);
        let server = tokio::spawn(async move {
            for body in [
                b"3\r\nabc\r\n0\r\n\r\n".as_slice(),
                b"2\r\nab\r\n0\r\n\r\n".as_slice(),
                b"4\r\nabcd\r\n0\r\n\r\n".as_slice(),
            ] {
                let (mut socket, _) = listener.accept().await?;
                let mut request = [0; 8192];
                let _ = socket.read(&mut request).await?;
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                    .await?;
                socket.write_all(body).await?;
            }
            Ok::<(), io::Error>(())
        });
        let provider = Provider {
            id: Uuid::new_v4(),
            name: "test".into(),
            endpoint,
            bucket: "bucket".into(),
            region: "us-east-1".into(),
            key_prefix: String::new(),
            path_style: true,
            access_key: "test".into(),
            secret_key: "test".into(),
            session_token: String::new(),
            direct_upload: false,
            direct_download: false,
            student_direct_download: false,
        };
        let file = storage
            .materialize_remote_exact(&provider, "file.txt", 3)
            .await?;
        assert_eq!(fs::read(file.path()).await?, b"abc");
        drop(file);
        for _ in 0..2 {
            let error = storage
                .materialize_remote_exact(&provider, "file.txt", 3)
                .await
                .err()
                .expect("invalid size must fail");
            assert_eq!(error.kind(), ErrorKind::InvalidData);
        }
        server.await.map_err(io::Error::other)??;
        assert!(fs::read_dir(&root).await?.next_entry().await?.is_none());
        fs::remove_dir_all(root).await?;
        Ok(())
    }

    #[tokio::test]
    async fn local_storage_supports_streaming_nested_previews_and_safe_keys() -> io::Result<()> {
        let root =
            std::env::temp_dir().join(format!("smartcourse-storage-{}", uuid::Uuid::new_v4()));
        let storage = FileStorage::new(root.clone()).await?;
        for key in ["", ".", "..", "../outside", "preview/../../outside"] {
            assert_eq!(
                storage.local_path(key).unwrap_err().kind(),
                ErrorKind::InvalidInput
            );
        }
        assert_eq!(
            storage.local_path(&root).unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        storage.write("caption.vtt", b"WEBVTT").await?;
        assert_eq!(storage.read_to_string("caption.vtt").await?, "WEBVTT");
        storage.create_dir("document").await?;
        let mut preview = storage.create_new("document/preview.pdf").await?;
        preview.write_all(b"preview").await?;
        preview.flush().await?;
        drop(preview);
        assert_eq!(
            storage
                .create_new("document/preview.pdf")
                .await
                .unwrap_err()
                .kind(),
            ErrorKind::AlreadyExists
        );
        assert_eq!(storage.metadata("document/preview.pdf").await?.len(), 7);
        let mut file = storage.open("document/preview.pdf").await?;
        let mut data = Vec::new();
        file.read_to_end(&mut data).await?;
        drop(file);
        assert_eq!(data, b"preview");
        storage.remove_file("document/preview.pdf").await?;
        assert_eq!(
            storage
                .open("document/preview.pdf")
                .await
                .unwrap_err()
                .kind(),
            ErrorKind::NotFound
        );
        fs::remove_dir_all(root).await?;
        Ok(())
    }
}
