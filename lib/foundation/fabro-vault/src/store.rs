use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::str::FromStr as _;

use chrono::{DateTime, Utc};
use fabro_db::{Database, ImportReport, NulCharacter};
use fabro_types::{OAuthCredential, SecretMetadata, SecretType};
use sqly::{Row, Transaction};
use tokio::fs;
use tracing::{info, warn};

use crate::{SecretEntry, Vault};

#[derive(Debug, thiserror::Error)]
pub enum SecretStoreError {
    #[error("invalid secret name: {0}")]
    InvalidName(String),

    #[error("secret not found: {0}")]
    NotFound(String),

    #[error("secret revision is stale for {name}: expected {expected}, actual {actual}")]
    StaleRevision {
        name:     String,
        expected: i64,
        actual:   i64,
    },

    #[error("secret {name} is not valid OAuth JSON")]
    InvalidOauth {
        name:   String,
        #[source]
        source: serde_json::Error,
    },

    #[error(transparent)]
    Nul(#[from] NulCharacter),

    #[error("database error")]
    Db(#[from] sqly::Error),

    #[error("stored secret {name} has invalid type {value:?}")]
    StoredType { name: String, value: String },

    #[error("stored secret has invalid name {name:?}")]
    StoredName { name: String },

    #[error("stored secret {name} has invalid revision {revision}")]
    StoredRevision { name: String, revision: i64 },

    #[error("stored secret {name} is not a valid OAuth credential")]
    StoredOauth {
        name:   String,
        #[source]
        source: serde_json::Error,
    },

    #[error("parsing secret timestamp for {name}.{column}")]
    Timestamp {
        name:   String,
        column: &'static str,
        #[source]
        source: chrono::ParseError,
    },

    #[error("reading legacy secrets file {path}")]
    LegacyRead {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("parsing legacy secrets file {path}")]
    LegacyParse {
        path:   PathBuf,
        #[source]
        source: serde_json::Error,
    },

    #[error("legacy secrets file {path} contains invalid secret {name}")]
    LegacyInvalid { path: PathBuf, name: String },

    #[error("renaming legacy secrets file {source_path} to backup {backup_path}")]
    LegacyBackup {
        source_path: PathBuf,
        backup_path: PathBuf,
        #[source]
        source:      std::io::Error,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub struct SecretStoreWrite {
    pub name:        String,
    pub value:       String,
    pub secret_type: SecretType,
    pub description: Option<String>,
}

impl std::fmt::Debug for SecretStoreWrite {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretStoreWrite")
            .field("name", &self.name)
            .field("value", &"[REDACTED]")
            .field("secret_type", &self.secret_type)
            .field("description", &self.description)
            .finish()
    }
}

#[derive(Clone)]
pub struct SecretStore {
    db: sqly::Database,
}

#[derive(Clone)]
pub struct SecretSnapshot(Vault);

impl SecretSnapshot {
    /// Converts the snapshot into a path-less in-memory [`Vault`]. Mutations to
    /// the returned vault are never persisted; callers that need durable writes
    /// must go through [`SecretStore`] (see `SqlVaultCredentialSource`'s
    /// before/after diffing for the OAuth refresh write-back).
    #[must_use]
    pub fn into_vault(self) -> Vault {
        self.0
    }
}

impl std::fmt::Debug for SecretSnapshot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl std::ops::Deref for SecretSnapshot {
    type Target = Vault;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::fmt::Debug for SecretStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretStore").finish_non_exhaustive()
    }
}

// Each sqly query or transaction is boxed: its future sits inline at about
// 3.5 KB, where sqlx boxed its own, and the server awaits the store from many
// futures that would otherwise each grow by that much.
impl SecretStore {
    #[must_use]
    pub fn new(db: sqly::Database) -> Self {
        Self { db }
    }

    /// Imports any legacy secrets JSON at `legacy_secrets_path` into
    /// `database`, which [`Database::open`] opened, and returns the store.
    pub async fn open(
        database: &Database,
        legacy_secrets_path: impl AsRef<Path>,
    ) -> anyhow::Result<Self> {
        import_legacy_json_once(database.sqly(), legacy_secrets_path).await?;
        Ok(Self::new(database.sqly().clone()))
    }

    /// Like [`SecretStore::open`], but returns a point-in-time snapshot of the
    /// store instead of the store itself.
    pub async fn open_snapshot(
        database: &Database,
        legacy_secrets_path: impl AsRef<Path>,
    ) -> anyhow::Result<SecretSnapshot> {
        let snapshot = Self::open(database, legacy_secrets_path)
            .await?
            .snapshot()
            .await?;
        Ok(snapshot)
    }

    pub async fn get(&self, name: &str) -> Result<Option<SecretEntry>, SecretStoreError> {
        if !may_be_stored(name) {
            return Ok(None);
        }
        let row = Box::pin(
            self.db
                .query(
                    "SELECT name, secret_type, value, description, revision, created_at, \
                     updated_at FROM secrets WHERE name = $1",
                )
                .bind(name)
                .fetch_optional(),
        )
        .await?;
        row.as_ref()
            .map(entry_from_row)
            .transpose()
            .map(|entry| entry.map(|(_, entry)| entry))
    }

    pub async fn list(&self) -> Result<Vec<SecretMetadata>, SecretStoreError> {
        let rows = Box::pin(
            self.db
                .query(
                    "SELECT name, secret_type, description, created_at, updated_at \
                     FROM secrets ORDER BY name",
                )
                .fetch_all(),
        )
        .await?;
        rows.iter().map(metadata_from_row).collect()
    }

    pub async fn set(
        &self,
        name: &str,
        value: &str,
        secret_type: SecretType,
        description: Option<&str>,
    ) -> Result<SecretMetadata, SecretStoreError> {
        validate_write(name, value, secret_type, description)?;
        let now = Utc::now().to_rfc3339();
        Box::pin(in_write_transaction(&self.db, async |transaction| {
            upsert_secret(transaction, name, value, secret_type, description, &now).await
        }))
        .await
    }

    pub async fn remove(&self, name: &str) -> Result<(), SecretStoreError> {
        if !may_be_stored(name) {
            return Err(SecretStoreError::NotFound(name.to_string()));
        }
        let result = Box::pin(
            self.db
                .query("DELETE FROM secrets WHERE name = $1")
                .bind(name)
                .execute(),
        )
        .await?;
        if result.rows_affected() == 0 {
            return Err(SecretStoreError::NotFound(name.to_string()));
        }
        Ok(())
    }

    pub async fn apply(
        &self,
        removals: &[String],
        writes: &[SecretStoreWrite],
    ) -> Result<(), SecretStoreError> {
        for write in writes {
            validate_write(
                &write.name,
                &write.value,
                write.secret_type,
                write.description.as_deref(),
            )?;
        }

        Box::pin(in_write_transaction(&self.db, async |transaction| {
            for name in removals.iter().filter(|name| may_be_stored(name)) {
                transaction
                    .query("DELETE FROM secrets WHERE name = $1")
                    .bind(name)
                    .execute()
                    .await?;
            }
            let now = Utc::now().to_rfc3339();
            for write in writes {
                upsert_secret(
                    transaction,
                    &write.name,
                    &write.value,
                    write.secret_type,
                    write.description.as_deref(),
                    &now,
                )
                .await?;
            }
            Ok(())
        }))
        .await
    }

    pub async fn replace_if_revision(
        &self,
        name: &str,
        expected_revision: i64,
        value: &str,
        secret_type: SecretType,
    ) -> Result<SecretEntry, SecretStoreError> {
        validate_write(name, value, secret_type, None)?;
        let now = Utc::now().to_rfc3339();
        let row = Box::pin(
            self.db
                .query(
                    r"
                UPDATE secrets SET
                    secret_type = $1,
                    value = $2,
                    revision = revision + 1,
                    updated_at = $3
                WHERE name = $4 AND revision = $5
                RETURNING name, secret_type, value, description, revision, created_at, updated_at
                ",
                )
                .bind(secret_type.as_str())
                .bind(value)
                .bind(now)
                .bind(name)
                .bind(expected_revision)
                .fetch_optional(),
        )
        .await?;

        if let Some(row) = row {
            return entry_from_row(&row).map(|(_, entry)| entry);
        }
        match self.get(name).await? {
            Some(entry) => Err(SecretStoreError::StaleRevision {
                name:     name.to_string(),
                expected: expected_revision,
                actual:   entry.revision,
            }),
            None => Err(SecretStoreError::NotFound(name.to_string())),
        }
    }

    pub async fn snapshot(&self) -> Result<SecretSnapshot, SecretStoreError> {
        let rows = Box::pin(
            self.db
                .query(
                    "SELECT name, secret_type, value, description, revision, created_at, \
                     updated_at FROM secrets",
                )
                .fetch_all(),
        )
        .await?;
        let entries = rows
            .iter()
            .map(entry_from_row)
            .collect::<Result<HashMap<_, _>, _>>()?;
        Ok(SecretSnapshot(Vault::from_entries(entries)))
    }
}

/// Runs `body` in a write transaction, committing when it succeeds and rolling
/// back when it fails: sqly closes the connection of a transaction dropped
/// unfinished instead of returning it to the pool.
async fn in_write_transaction<T>(
    db: &sqly::Database,
    body: impl AsyncFnOnce(&mut Transaction) -> Result<T, SecretStoreError>,
) -> Result<T, SecretStoreError> {
    let mut transaction = db.begin_write().await?;
    match body(&mut transaction).await {
        Ok(value) => {
            transaction.commit().await?;
            Ok(value)
        }
        Err(error) => {
            // The body's error is the one to report. A rollback that fails
            // too leaves sqly to close the connection.
            if let Err(rollback) = transaction.rollback().await {
                warn!(error = ?rollback, "Rolling back a failed secret write failed");
            }
            Err(error)
        }
    }
}

/// No stored name holds a NUL character, since writes validate names, and
/// PostgreSQL refuses one in a bound value. Lookups skip such a name and
/// answer as SQLite would.
fn may_be_stored(name: &str) -> bool {
    !name.contains('\0')
}

async fn upsert_secret(
    transaction: &mut Transaction,
    name: &str,
    value: &str,
    secret_type: SecretType,
    description: Option<&str>,
    now: &str,
) -> Result<SecretMetadata, SecretStoreError> {
    let row = transaction
        .query(
            r"
            INSERT INTO secrets (
                name, secret_type, value, description, revision, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, 1, $5, $5)
            ON CONFLICT(name) DO UPDATE SET
                secret_type = excluded.secret_type,
                value = excluded.value,
                description = COALESCE(excluded.description, secrets.description),
                revision = secrets.revision + 1,
                updated_at = excluded.updated_at
            RETURNING name, secret_type, description, created_at, updated_at
            ",
        )
        .bind(name)
        .bind(secret_type.as_str())
        .bind(value)
        .bind(description)
        .bind(now)
        .fetch_one()
        .await?;
    metadata_from_row(&row)
}

/// Removal deadline for this temporary legacy-import migration, per
/// docs/internal/migrations-strategy.md.
const IMPORT_REMOVAL_DEADLINE: &str = "2026-10-11";

pub async fn import_legacy_json_once(
    db: &sqly::Database,
    source_path: impl AsRef<Path>,
) -> Result<Option<ImportReport>, SecretStoreError> {
    let source_path = source_path.as_ref();
    let contents = match fs::read_to_string(source_path).await {
        Ok(contents) => contents,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(SecretStoreError::LegacyRead {
                path: source_path.to_path_buf(),
                source,
            });
        }
    };
    let entries: HashMap<String, SecretEntry> =
        serde_json::from_str(&contents).map_err(|source| SecretStoreError::LegacyParse {
            path: source_path.to_path_buf(),
            source,
        })?;
    let mut names = entries.keys().cloned().collect::<Vec<_>>();
    names.sort();
    for name in &names {
        let entry = &entries[name];
        if Vault::validate_name(name, entry.secret_type).is_err()
            || (entry.secret_type == SecretType::Oauth
                && validate_oauth_json(&entry.value).is_err())
        {
            return Err(SecretStoreError::LegacyInvalid {
                path: source_path.to_path_buf(),
                name: name.clone(),
            });
        }
    }

    let (imported_names, skipped_rows) = Box::pin(in_write_transaction(db, async |transaction| {
        let mut imported_names = Vec::new();
        let mut skipped_rows = 0usize;
        for name in &names {
            let entry = &entries[name];
            // The old file store accepted NUL, which the database refuses. The
            // renamed file keeps the value, so skip the entry rather than keep
            // the server from starting.
            if let Err(nul) = validate_text(&entry.value, entry.description.as_deref()) {
                warn!(
                    source_path = %source_path.display(),
                    secret = %name,
                    field = nul.field,
                    "Skipped legacy secret containing a NUL character"
                );
                skipped_rows += 1;
                continue;
            }
            let inserted = insert_legacy_entry(transaction, name, entry).await?;
            if inserted {
                imported_names.push(name.clone());
            } else {
                skipped_rows += 1;
            }
        }
        Ok((imported_names, skipped_rows))
    }))
    .await?;
    let backup_path = rename_imported_legacy_file(source_path).await?;
    let report = ImportReport {
        source_path: source_path.to_path_buf(),
        backup_path,
        imported_rows: imported_names.len(),
        skipped_rows,
        names: imported_names,
    };
    info!(
        source_path = %report.source_path.display(),
        backup_path = %report.backup_path.display(),
        imported_rows = report.imported_rows,
        skipped_rows = report.skipped_rows,
        secret_names = ?report.names,
        removal_deadline = IMPORT_REMOVAL_DEADLINE,
        "Imported legacy secrets JSON into the database"
    );
    Ok(Some(report))
}

async fn insert_legacy_entry(
    transaction: &mut Transaction,
    name: &str,
    entry: &SecretEntry,
) -> Result<bool, SecretStoreError> {
    let result = transaction
        .query(
            r"
            INSERT INTO secrets (
                name, secret_type, value, description, revision, created_at, updated_at
            ) VALUES ($1, $2, $3, $4, 1, $5, $6)
            ON CONFLICT(name) DO NOTHING
            ",
        )
        .bind(name)
        .bind(entry.secret_type.as_str())
        .bind(&entry.value)
        .bind(entry.description.as_deref())
        .bind(entry.created_at.to_rfc3339())
        .bind(entry.updated_at.to_rfc3339())
        .execute()
        .await?;
    Ok(result.rows_affected() == 1)
}

fn entry_from_row(row: &Row) -> Result<(String, SecretEntry), SecretStoreError> {
    let metadata = metadata_from_row(row)?;
    let name = metadata.name;
    let value = row.try_get::<String>("value")?;
    if metadata.secret_type == SecretType::Oauth {
        validate_oauth_json(&value).map_err(|source| SecretStoreError::StoredOauth {
            name: name.clone(),
            source,
        })?;
    }
    let revision = row.try_get::<i64>("revision")?;
    if revision <= 0 {
        return Err(SecretStoreError::StoredRevision { name, revision });
    }
    let entry = SecretEntry {
        value,
        secret_type: metadata.secret_type,
        description: metadata.description,
        created_at: metadata.created_at,
        updated_at: metadata.updated_at,
        revision,
    };
    Ok((name, entry))
}

fn metadata_from_row(row: &Row) -> Result<SecretMetadata, SecretStoreError> {
    let name = row.try_get::<String>("name")?;
    let type_value = row.try_get::<String>("secret_type")?;
    let secret_type =
        SecretType::from_str(&type_value).map_err(|_| SecretStoreError::StoredType {
            name:  name.clone(),
            value: type_value,
        })?;
    validate_stored_name(&name, secret_type)?;
    Ok(SecretMetadata {
        name: name.clone(),
        secret_type,
        description: row.try_get("description")?,
        created_at: parse_timestamp(&name, "created_at", &row.try_get::<String>("created_at")?)?,
        updated_at: parse_timestamp(&name, "updated_at", &row.try_get::<String>("updated_at")?)?,
    })
}

fn parse_timestamp(
    name: &str,
    column: &'static str,
    value: &str,
) -> Result<DateTime<Utc>, SecretStoreError> {
    fabro_db::parse_rfc3339(value).map_err(|source| SecretStoreError::Timestamp {
        name: name.to_string(),
        column,
        source,
    })
}

fn validate_oauth_json(value: &str) -> Result<(), serde_json::Error> {
    serde_json::from_str::<OAuthCredential>(value).map(|_| ())
}

fn validate_write(
    name: &str,
    value: &str,
    secret_type: SecretType,
    description: Option<&str>,
) -> Result<(), SecretStoreError> {
    Vault::validate_name(name, secret_type)
        .map_err(|_| SecretStoreError::InvalidName(name.to_string()))?;
    validate_text(value, description)?;
    if secret_type == SecretType::Oauth {
        validate_oauth_json(value).map_err(|source| SecretStoreError::InvalidOauth {
            name: name.to_string(),
            source,
        })?;
    }
    Ok(())
}

/// Every text value a write stores besides the name, which
/// [`Vault::validate_name`] already keeps free of NUL. The error names the
/// field, never the value.
fn validate_text(value: &str, description: Option<&str>) -> Result<(), NulCharacter> {
    fabro_db::reject_nul("value", value)?;
    if let Some(description) = description {
        fabro_db::reject_nul("description", description)?;
    }
    Ok(())
}

fn validate_stored_name(name: &str, secret_type: SecretType) -> Result<(), SecretStoreError> {
    Vault::validate_name(name, secret_type).map_err(|_| SecretStoreError::StoredName {
        name: name.to_string(),
    })
}

async fn rename_imported_legacy_file(source_path: &Path) -> Result<PathBuf, SecretStoreError> {
    let backup_path = fabro_db::legacy_backup_path(source_path, "secrets.json", Utc::now());
    fs::rename(source_path, &backup_path)
        .await
        .map_err(|source| SecretStoreError::LegacyBackup {
            source_path: source_path.to_path_buf(),
            backup_path: backup_path.clone(),
            source,
        })?;
    Ok(backup_path)
}
