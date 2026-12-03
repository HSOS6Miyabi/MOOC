use std::{
    io::{self, ErrorKind},
    path::{Component, Path, PathBuf},
};
use tokio::fs::{self, File, OpenOptions};

/// Files are addressed by relative storage keys. External media tools receive
/// validated local paths from the same interface.
#[derive(Clone, Debug)]
pub struct FileStorage {
    root: PathBuf,
}

impl FileStorage {
    pub async fn new(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&root).await?;
        Ok(Self {
            root: fs::canonicalize(root).await?,
        })
    }

    pub fn local_path(&self, key: impl AsRef<Path>) -> io::Result<PathBuf> {
        let key = key.as_ref();
        if key.as_os_str().is_empty()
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
        fs::read_to_string(self.local_path(key)?).await
    }

    pub async fn metadata(&self, key: impl AsRef<Path>) -> io::Result<std::fs::Metadata> {
        fs::metadata(self.local_path(key)?).await
    }

    pub async fn remove_file(&self, key: impl AsRef<Path>) -> io::Result<()> {
        fs::remove_file(self.local_path(key)?).await
    }

    pub async fn create_dir(&self, key: impl AsRef<Path>) -> io::Result<PathBuf> {
        let path = self.local_path(key)?;
        fs::create_dir_all(&path).await?;
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
