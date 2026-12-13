//! Sync storage in a local folder, for folders that another tool keeps in
//! step between machines (Dropbox, Syncthing, iCloud Drive, a network share).
//!
//! The files are the same encrypted files the WebDAV and S3 stores hold. The
//! ETag is the SHA-256 of a file's contents, so a write conditioned on an ETag
//! fails with `SYNC_STALE` when the file changed since it was read, the same
//! contract as `If-Match` on a server.
//!
//! Files are rewritten in place and flushed to disk. Writing a temporary file
//! and renaming it over the target would be atomic, but sync tools that ignore
//! temporary files (Synology Drive skips names starting with `.` or ending in
//! `.tmp`) then miss the change entirely. A file caught half-written fails
//! decryption and is retried on the next sync; it never reads as valid data.
//!
//! Unlike a server, a folder cannot stop two machines from writing at the same
//! moment: a sync tool then keeps one version and a conflicted copy. Each
//! device still sees a consistent file and merges from it on its next sync.

use super::provider::{ObjectStore, RemoteFile, MAX_WIRE};
use sha2::{Digest, Sha256};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

/// The folder is missing, not a folder, or cannot be read or written.
pub const FOLDER_ERROR: &str = "SYNC_FOLDER";

/// Serialises this process's check-then-replace writes.
static WRITE_LOCK: Mutex<()> = Mutex::const_new(());

pub struct Folder {
    directory: PathBuf,
}

fn etag(body: &[u8]) -> String {
    let hash: String = Sha256::digest(body)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("\"{hash}\"")
}

impl Folder {
    pub fn new(path: &str) -> Result<Self, String> {
        let directory = PathBuf::from(path.trim());
        if !directory.is_absolute() || !directory.is_dir() {
            return Err(FOLDER_ERROR.into());
        }
        Ok(Self { directory })
    }

    /// Only plain file names the sync code uses, never a path.
    fn file(&self, name: &str) -> Result<PathBuf, String> {
        let plain = !name.is_empty()
            && name != "."
            && name != ".."
            && !name.contains(['/', '\\'])
            && Path::new(name).components().count() == 1;
        if !plain {
            return Err("SYNC_INVALID_DATA".into());
        }
        Ok(self.directory.join(name))
    }

    async fn current(&self, path: &Path) -> Result<Option<Vec<u8>>, String> {
        match tokio::fs::read(path).await {
            Ok(body) if body.len() > MAX_WIRE => Err("SYNC_TOO_LARGE".into()),
            Ok(body) => Ok(Some(body)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(_) => Err(FOLDER_ERROR.into()),
        }
    }
}

async fn write_in_place(path: &Path, body: &[u8]) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)
        .await?;
    file.write_all(body).await?;
    file.sync_all().await
}

#[async_trait::async_trait]
impl ObjectStore for Folder {
    async fn read(&self, name: &str) -> Result<Option<RemoteFile>, String> {
        let Some(body) = self.current(&self.file(name)?).await? else {
            return Ok(None);
        };
        let etag = etag(&body);
        Ok(Some(RemoteFile {
            body: String::from_utf8(body).map_err(|_| "SYNC_INVALID_DATA")?,
            etag,
        }))
    }

    async fn write(&self, name: &str, body: String, expected: Option<&str>) -> Result<(), String> {
        if body.len() > MAX_WIRE {
            return Err("SYNC_TOO_LARGE".into());
        }
        let path = self.file(name)?;
        let _guard = WRITE_LOCK.lock().await;
        let current = self.current(&path).await?;
        let unchanged = match (expected, &current) {
            (Some(expected), Some(body)) => etag(body) == expected,
            (None, None) => true,
            _ => false,
        };
        if !unchanged {
            return Err("SYNC_STALE".into());
        }
        if write_in_place(&path, body.as_bytes()).await.is_err() {
            return Err(FOLDER_ERROR.into());
        }
        Ok(())
    }

    async fn delete(&self, name: &str) -> Result<(), String> {
        let path = self.file(name)?;
        let _guard = WRITE_LOCK.lock().await;
        match tokio::fs::remove_file(&path).await {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(_) => Err(FOLDER_ERROR.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> (tempfile::TempDir, Folder) {
        let dir = tempfile::tempdir().unwrap();
        let folder = Folder::new(dir.path().to_str().unwrap()).unwrap();
        (dir, folder)
    }

    #[test]
    fn needs_an_existing_absolute_folder() {
        assert_eq!(Folder::new("relative/dir").err().unwrap(), FOLDER_ERROR);
        assert_eq!(
            Folder::new("/definitely/not/here/r-shell").err().unwrap(),
            FOLDER_ERROR
        );
        let (dir, _) = folder();
        let file = dir.path().join("file");
        std::fs::write(&file, "x").unwrap();
        assert!(Folder::new(file.to_str().unwrap()).is_err());
    }

    #[tokio::test]
    async fn probe_accepts_conditional_writes() {
        let (dir, folder) = folder();
        folder.probe().await.unwrap();
        // The probe is gone, and nothing else was left behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn writes_are_conditional_on_what_was_read() {
        let (_dir, folder) = folder();
        assert!(folder.read("state").await.unwrap().is_none());
        folder.write("state", "one".into(), None).await.unwrap();
        assert_eq!(
            folder.write("state", "again".into(), None).await,
            Err("SYNC_STALE".into())
        );
        let first = folder.read("state").await.unwrap().unwrap();
        folder
            .write("state", "two".into(), Some(&first.etag))
            .await
            .unwrap();
        // Another device changed it since `first` was read.
        assert_eq!(
            folder
                .write("state", "three".into(), Some(&first.etag))
                .await,
            Err("SYNC_STALE".into())
        );
        assert_eq!(folder.read("state").await.unwrap().unwrap().body, "two");
        folder.delete("state").await.unwrap();
        folder.delete("state").await.unwrap();
        assert!(folder.read("state").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn rewrites_the_file_itself() {
        // Sync tools that ignore temporary files must see the change as a
        // write to the sync file, not a rename onto it.
        let (dir, folder) = folder();
        folder.write("state", "one".into(), None).await.unwrap();
        let path = dir.path().join("state");
        #[cfg(unix)]
        let inode = {
            use std::os::unix::fs::MetadataExt;
            std::fs::metadata(&path).unwrap().ino()
        };
        let first = folder.read("state").await.unwrap().unwrap();
        folder
            .write("state", "two".into(), Some(&first.etag))
            .await
            .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(std::fs::metadata(&path).unwrap().ino(), inode);
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two");
    }

    #[tokio::test]
    async fn names_cannot_leave_the_folder() {
        let (_dir, folder) = folder();
        for name in ["../escape", "a/b", "..", "", "/etc/passwd"] {
            assert!(folder.read(name).await.is_err(), "{name}");
            assert!(
                folder.write(name, "x".into(), None).await.is_err(),
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn two_devices_sync_managed_keys_through_a_folder() {
        let (_dir, folder) = folder();
        super::super::s3_integration::exercise_managed_keys(&folder).await;
    }

    #[tokio::test]
    async fn the_newest_edit_wins_a_conflict_when_asked_to() {
        let (_dir, folder) = folder();
        super::super::s3_integration::exercise_newest_wins(&folder).await;
    }

    #[tokio::test]
    async fn a_new_passphrase_reencrypts_the_shared_file() {
        let (_dir, folder) = folder();
        super::super::s3_integration::exercise_change_passphrase(&folder).await;
    }
}
