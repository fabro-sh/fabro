use bytes::Bytes;
use fabro_types::BlobHash;
use sqly::Database;

use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blob(pub Bytes);

impl AsRef<[u8]> for Blob {
    fn as_ref(&self) -> &[u8] {
        self.0.as_ref()
    }
}

impl From<Bytes> for Blob {
    fn from(value: Bytes) -> Self {
        Self(value)
    }
}

/// The content-addressed `blobs` table: every blob once, under its
/// SHA-256.
pub struct BlobStore {
    db: Database,
}

impl std::fmt::Debug for BlobStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BlobStore").finish_non_exhaustive()
    }
}

impl BlobStore {
    /// A blob store over a migrated database.
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    pub async fn write(&self, bytes: &[u8]) -> Result<BlobHash> {
        let blob_hash = BlobHash::new(bytes);
        let result = self
            .db
            .query("INSERT INTO blobs (hash, data) VALUES ($1, $2) ON CONFLICT(hash) DO NOTHING")
            .bind(blob_hash.to_string())
            .bind(bytes)
            .execute()
            .await?;

        if result.rows_affected() == 1 {
            return Ok(blob_hash);
        }

        let stored: Vec<u8> = self
            .db
            .query("SELECT data FROM blobs WHERE hash = $1")
            .bind(blob_hash.to_string())
            .fetch_one()
            .await?
            .try_get("data")?;
        if stored == bytes {
            Ok(blob_hash)
        } else {
            Err(Error::BlobHashConflict { blob_hash })
        }
    }

    pub async fn read(&self, blob_hash: &BlobHash) -> Result<Option<Bytes>> {
        let row = self
            .db
            .query("SELECT data FROM blobs WHERE hash = $1")
            .bind(blob_hash.to_string())
            .fetch_optional()
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let stored: Vec<u8> = row.try_get("data")?;
        if BlobHash::new(&stored) != *blob_hash {
            return Err(Error::BlobIntegrity {
                blob_hash: *blob_hash,
            });
        }
        Ok(Some(Bytes::from(stored)))
    }

    pub async fn exists(&self, blob_hash: &BlobHash) -> Result<bool> {
        let row = self
            .db
            .query("SELECT hash FROM blobs WHERE hash = $1")
            .bind(blob_hash.to_string())
            .fetch_optional()
            .await?;
        Ok(row.is_some())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use bytes::Bytes;
    use fabro_db::test_support::TestDatabase;
    use fabro_types::BlobHash;

    use super::BlobStore;
    use crate::Error;

    type TestResult<T> = std::result::Result<T, Box<dyn std::error::Error>>;

    async fn store() -> (TestDatabase, BlobStore) {
        let db = TestDatabase::new().await;
        let store = BlobStore::new((*db).clone());
        (db, store)
    }

    async fn insert(db: &TestDatabase, blob_hash: BlobHash, data: &[u8]) -> TestResult<()> {
        db.query("INSERT INTO blobs (hash, data) VALUES ($1, $2)")
            .bind(blob_hash.to_string())
            .bind(data)
            .execute()
            .await?;
        Ok(())
    }

    #[tokio::test]
    async fn writes_reads_and_checks_existence() -> TestResult<()> {
        let (db, store) = store().await;
        let store = Arc::new(store);

        let binary = [0_u8, 0xff, 0x80, b'a'];
        let (first_write, concurrent_write) =
            tokio::join!(store.write(&binary), store.write(&binary));
        let binary_hash = first_write?;
        assert_eq!(concurrent_write?, binary_hash);
        let empty_hash = store.write(b"").await?;

        assert_eq!(store.write(&binary).await?, binary_hash);
        assert_eq!(
            store.read(&binary_hash).await?,
            Some(Bytes::copy_from_slice(&binary))
        );
        assert_eq!(store.read(&empty_hash).await?, Some(Bytes::new()));
        assert!(store.exists(&binary_hash).await?);
        let missing_hash = BlobHash::new(b"missing");
        assert_eq!(store.read(&missing_hash).await?, None);
        assert!(!store.exists(&missing_hash).await?);

        let row_count: i64 = db
            .query("SELECT COUNT(*) AS blobs FROM blobs")
            .fetch_one()
            .await?
            .try_get("blobs")?;
        assert_eq!(row_count, 2);
        Ok(())
    }

    #[tokio::test]
    async fn write_rejects_conflicting_stored_bytes() -> TestResult<()> {
        let (db, store) = store().await;
        let expected = b"expected";
        let blob_hash = BlobHash::new(expected);
        insert(&db, blob_hash, b"different").await?;

        let error = store
            .write(expected)
            .await
            .expect_err("conflicting bytes should fail");
        assert!(
            matches!(error, Error::BlobHashConflict { blob_hash: value } if value == blob_hash)
        );
        Ok(())
    }

    #[tokio::test]
    async fn read_rejects_bytes_that_do_not_match_hash() -> TestResult<()> {
        let (db, store) = store().await;
        let blob_hash = BlobHash::new(b"expected");
        insert(&db, blob_hash, b"different").await?;

        let error = store
            .read(&blob_hash)
            .await
            .expect_err("mismatched stored bytes should fail");
        assert!(matches!(error, Error::BlobIntegrity { blob_hash: value } if value == blob_hash));
        Ok(())
    }
}
