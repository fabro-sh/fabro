use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Context as _;
use chrono::{DateTime, Utc};
use fabro_config::Storage;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqly::migrate::Migration;
use tokio::fs;
#[cfg(unix)]
use tokio::task::spawn_blocking;
use tracing::info;

mod lock;
mod schema;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
mod text;

pub use lock::{LockScope, lock_scope};
pub use text::{NulCharacter, reject_nul};

/// Statements that take at least this long log a warning on the
/// `sqlx::query` target, with their SQL and never their bound values. sqlx
/// does this by default with this threshold; sqly only when asked.
const SLOW_STATEMENT_THRESHOLD: Duration = Duration::from_secs(1);

pub type DbPool = sqlx::SqlitePool;

// The schema of each table, as the sqlx migrations that the baseline in
// `migrations/` replaced created it. Fixtures in other crates install these
// to get one production table without a filesystem path into this crate.

/// The blob-table migration (`blobs`).
pub const BLOBS_MIGRATION_SQL: &str = include_str!("../sqlx-migrations/2026081301_blobs.sql");

/// The run summary migration (`runs`).
pub const RUNS_MIGRATION_SQL: &str = include_str!("../sqlx-migrations/2026071104_runs.sql");

/// The migration that drops the legacy run event log and narrows the `runs`
/// row to its final shape, exposed so fixtures that install
/// [`RUNS_MIGRATION_SQL`] can apply it next and get the production schema.
pub const DROP_RUN_EVENTS_MIGRATION_SQL: &str =
    include_str!("../sqlx-migrations/2026091803_drop_run_events.sql");

/// The Ask Fabro session record migration (`run_session_records`).
pub const RUN_SESSION_RECORDS_MIGRATION_SQL: &str =
    include_str!("../sqlx-migrations/2026091101_run_session_records.sql");

/// The Ask Fabro session events migration (`run_session_events`).
pub const RUN_SESSION_EVENTS_MIGRATION_SQL: &str =
    include_str!("../sqlx-migrations/2026091802_run_session_events.sql");

/// The Petri run record migration (`petri_runs`, `petri_records`).
pub const PETRI_RECORDS_MIGRATION_SQL: &str =
    include_str!("../sqlx-migrations/2026091701_petri_records.sql");

/// The Petri projection migration (`platform_records`, `petri_projection`,
/// `petri_stream`).
pub const PETRI_PROJECTION_MIGRATION_SQL: &str =
    include_str!("../sqlx-migrations/2026091801_petri_projection.sql");

/// Fabro's SQLite database, open through both sqlx, which the stores still
/// query, and sqly, which runs the schema migrations and takes over the
/// stores as they are ported. Both pools open the same file.
#[derive(Clone)]
pub struct Database {
    pool: DbPool,
    sqly: sqly::Database,
}

impl Database {
    /// Opens the database of the Fabro storage root `storage` and brings its
    /// schema up to date. The server, the CLI and every worker open the
    /// database through here, so they all reach the same one.
    pub async fn open(storage: &Storage) -> anyhow::Result<Self> {
        let database = Self::connect(storage.sqlite_path()).await?;
        database.migrate().await?;
        Ok(database)
    }

    pub async fn connect(path: impl AsRef<Path>) -> anyhow::Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).await.with_context(|| {
                format!("creating SQLite database directory {}", parent.display())
            })?;
        }

        prepare_private_database_file(path).await?;

        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(Duration::from_secs(5));

        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .with_context(|| format!("opening SQLite database {}", path.display()))?;
        // Boxed: sqly's connect future holds the options of both its drivers,
        // which would otherwise grow every future that opens the database.
        let sqly = Box::pin(
            sqly::Database::builder()
                .log_slow_statements(SLOW_STATEMENT_THRESHOLD)
                .connect(
                    sqly::SqliteOptions::new(path)
                        .wal(true)
                        .synchronous(sqly::SqliteSynchronous::Normal),
                ),
        )
        .await
        .with_context(|| format!("opening SQLite database {} with sqly", path.display()))?;

        Ok(Self { pool, sqly })
    }

    /// Brings the schema up to date. A database the sqlx migrations built is
    /// first stamped with the baseline that replaced them.
    pub async fn migrate(&self) -> anyhow::Result<()> {
        // Boxed: migrating nests sqly's futures deep enough that callers
        // laying it out inline overflow rustc's query depth limit.
        Box::pin(self.migrate_to(&schema::migrations())).await
    }

    async fn migrate_to(&self, migrations: &[Migration]) -> anyhow::Result<()> {
        let path = self.pool.connect_options().get_filename().to_path_buf();
        schema::stamp_sqlx_database(&self.sqly, migrations)
            .await
            .with_context(|| format!("upgrading SQLite database {}", path.display()))?;
        let applied = schema::applied_versions(&self.sqly).await?;
        self.snapshot_before_new_migrations(&applied, migrations)
            .await
            .context("snapshotting SQLite database before migrations")?;
        schema::migrate(&self.sqly, migrations).await
    }

    /// Copy the database aside before applying migrations it has not seen.
    ///
    /// A binary downgrade after new migrations have been applied fails the
    /// migrator's startup validation (`migration N is newer than target M`),
    /// so the snapshot written to
    /// [`pre_migration_snapshot_path`] is the operator's rollback artifact:
    /// stop the server, replace the database file with the snapshot (and
    /// delete any `-wal`/`-shm` siblings), and the previous binary boots
    /// again. Writes made after the upgrade are lost on rollback, as with any
    /// point-in-time restore.
    ///
    /// The snapshot is only taken when the database has applied migrations
    /// before (a fresh database has nothing worth preserving) and at least
    /// one bundled migration is pending, so the file always holds the state
    /// from immediately before the most recent schema change. Failing to
    /// write the snapshot fails the migration: no rollback artifact, no
    /// schema change.
    async fn snapshot_before_new_migrations(
        &self,
        applied: &[i64],
        migrations: &[Migration],
    ) -> anyhow::Result<()> {
        let has_pending = migrations
            .iter()
            .any(|migration| !applied.contains(&migration.version()));
        if applied.is_empty() || !has_pending {
            return Ok(());
        }

        let connect_options = self.pool.connect_options();
        let database_path = connect_options.get_filename();
        let snapshot_path = pre_migration_snapshot_path(database_path);

        // The snapshot is staged and then renamed into place, so a failure
        // mid-copy never leaves a partial file at the snapshot path.
        let staging_path = append_to_path(&snapshot_path, ".tmp");
        write_snapshot_to_staging(&self.pool, &staging_path)
            .await
            .context("staging the pre-migration snapshot")?;
        remove_file_if_exists(&snapshot_path)
            .await
            .with_context(|| {
                format!(
                    "removing stale pre-migration snapshot {}",
                    snapshot_path.display()
                )
            })?;
        fs::rename(&staging_path, &snapshot_path)
            .await
            .with_context(|| {
                format!(
                    "publishing pre-migration snapshot {}",
                    snapshot_path.display()
                )
            })?;
        #[cfg(unix)]
        {
            let published_path = snapshot_path.clone();
            spawn_blocking(move || sync_parent_directory(&published_path))
                .await
                .context("joining the snapshot directory sync task")?
                .with_context(|| {
                    format!(
                        "syncing the directory of pre-migration snapshot {}",
                        snapshot_path.display()
                    )
                })?;
        }

        info!(
            database = %database_path.display(),
            snapshot = %snapshot_path.display(),
            "Snapshotted SQLite database before applying new migrations"
        );
        Ok(())
    }

    pub async fn health_check(&self) -> anyhow::Result<()> {
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .context("checking SQLite database health")?;
        Ok(())
    }

    pub fn pool(&self) -> &DbPool {
        &self.pool
    }

    pub fn clone_pool(&self) -> DbPool {
        self.pool.clone()
    }

    /// The same database through sqly.
    pub fn sqly(&self) -> &sqly::Database {
        &self.sqly
    }
}

/// Parse an RFC 3339 timestamp column value into UTC.
pub fn parse_rfc3339(value: &str) -> Result<DateTime<Utc>, chrono::ParseError> {
    DateTime::parse_from_rfc3339(value).map(|timestamp| timestamp.with_timezone(&Utc))
}

/// Result of a one-time import of a legacy file or directory into SQLite.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReport {
    pub source_path:   PathBuf,
    pub backup_path:   PathBuf,
    pub imported_rows: usize,
    pub skipped_rows:  usize,
    pub names:         Vec<String>,
}

/// Backup destination for a legacy file or directory after a one-time import
/// into SQLite. `default_name` is used when `source_path` has no file name.
pub fn legacy_backup_path(
    source_path: &Path,
    default_name: &str,
    imported_at: DateTime<Utc>,
) -> PathBuf {
    let timestamp = imported_at.format("%Y%m%dT%H%M%S%fZ");
    let mut file_name = source_path
        .file_name()
        .map_or_else(|| OsString::from(default_name), OsString::from);
    file_name.push(format!(".imported-{timestamp}.bak"));
    source_path.with_file_name(file_name)
}

/// Rollback artifact written by [`Database::migrate`] before applying new
/// migrations: the database path with `.pre-migration.bak` appended.
pub fn pre_migration_snapshot_path(database_path: &Path) -> PathBuf {
    append_to_path(database_path, ".pre-migration.bak")
}

/// Returns `path` with `suffix` appended to its final component, preserving
/// any extension (`fabro.sqlite3` + `-wal` → `fabro.sqlite3-wal`).
pub fn append_to_path(path: &Path, suffix: &str) -> PathBuf {
    let mut path = path.as_os_str().to_os_string();
    path.push(suffix);
    PathBuf::from(path)
}

/// Error writing a consistent single-file SQLite snapshot to a staging path.
#[derive(Debug, thiserror::Error)]
pub enum SnapshotStagingError {
    #[error("removing stale snapshot staging file {path}")]
    RemoveStale {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("creating private snapshot staging area for {path}")]
    CreatePrivateStagingArea {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("snapshot staging path is not valid UTF-8 at {path}")]
    NonUtf8Path { path: PathBuf },
    #[error("writing SQLite snapshot {path}")]
    Write {
        path:   PathBuf,
        #[source]
        source: sqlx::Error,
    },
    #[error("setting private permissions on snapshot staging file {path}")]
    SetPermissions {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("flushing snapshot staging file {path} to disk")]
    Sync {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("publishing private snapshot staging file {path}")]
    Publish {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },
}

/// Writes a consistent single-file copy of the live pool to `staging_path`.
///
/// `VACUUM INTO` produces a snapshot that needs no `-wal`/`-shm` siblings to
/// restore. The copy is first written inside a private same-directory staging
/// area, then restricted to owner-only permissions and flushed before it is
/// exposed at `staging_path`. The caller publishes the staging file into its
/// final path and owns the durability of that rename.
pub async fn write_snapshot_to_staging(
    pool: &DbPool,
    staging_path: &Path,
) -> Result<(), SnapshotStagingError> {
    write_snapshot_to_staging_inner(pool, staging_path, |_| {}).await
}

async fn write_snapshot_to_staging_inner<F>(
    pool: &DbPool,
    staging_path: &Path,
    after_write: F,
) -> Result<(), SnapshotStagingError>
where
    F: FnOnce(&Path),
{
    remove_file_if_exists(staging_path)
        .await
        .map_err(|source| SnapshotStagingError::RemoveStale {
            path: staging_path.to_path_buf(),
            source,
        })?;

    let staging_parent = nonempty_parent(staging_path);
    // SQLite's VACUUM INTO creates its destination with umask-derived
    // permissions. Keep that file behind an owner-only directory until its
    // own mode is restricted, so a traversable database directory never
    // exposes a partially written snapshot.
    let private_staging_area = create_private_staging_area(staging_parent).map_err(|source| {
        SnapshotStagingError::CreatePrivateStagingArea {
            path: staging_path.to_path_buf(),
            source,
        }
    })?;
    let private_staging_path = private_staging_area.path().join("snapshot.sqlite3");
    let staging_target =
        private_staging_path
            .to_str()
            .ok_or_else(|| SnapshotStagingError::NonUtf8Path {
                path: staging_path.to_path_buf(),
            })?;
    sqlx::query("VACUUM INTO ?")
        .bind(staging_target)
        .execute(pool)
        .await
        .map_err(|source| SnapshotStagingError::Write {
            path: staging_path.to_path_buf(),
            source,
        })?;
    after_write(&private_staging_path);
    set_private_permissions(&private_staging_path)
        .await
        .map_err(|source| SnapshotStagingError::SetPermissions {
            path: staging_path.to_path_buf(),
            source,
        })?;
    // The staging file must be durable before the caller renames it into a
    // path that later recovery logic treats as a complete snapshot.
    let sync_result = match fs::File::open(&private_staging_path).await {
        Ok(file) => file.sync_all().await,
        Err(source) => Err(source),
    };
    sync_result.map_err(|source| SnapshotStagingError::Sync {
        path: staging_path.to_path_buf(),
        source,
    })?;
    fs::rename(&private_staging_path, staging_path)
        .await
        .map_err(|source| SnapshotStagingError::Publish {
            path: staging_path.to_path_buf(),
            source,
        })?;
    Ok(())
}

fn create_private_staging_area(parent: &Path) -> std::io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".fabro-snapshot-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;

        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(parent)
}

fn nonempty_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

/// Flushes the directory entry metadata for `path`'s parent so a rename into
/// that directory survives power loss. No-op off Unix, where a directory
/// cannot be opened for syncing.
#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "directory fds have no async open; callers run this on a blocking thread"
)]
pub fn sync_parent_directory(path: &Path) -> std::io::Result<()> {
    std::fs::File::open(nonempty_parent(path))?.sync_all()
}

/// Flushes the directory entry metadata for `path`'s parent so a rename into
/// that directory survives power loss. No-op off Unix, where a directory
/// cannot be opened for syncing.
#[cfg(not(unix))]
pub fn sync_parent_directory(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

/// Removes `path`, treating an already-missing file as success.
async fn remove_file_if_exists(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

/// Restricts `path` to owner-only access (0o600). No-op off Unix.
#[cfg(unix)]
async fn set_private_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).await
}

/// Restricts `path` to owner-only access (0o600). No-op off Unix.
#[cfg(not(unix))]
async fn set_private_permissions(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "SQLite file permissions must be established synchronously before opening the pool"
)]
async fn prepare_private_database_file(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};

    let path = path.to_path_buf();
    spawn_blocking(move || {
        std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(&path)
            .with_context(|| format!("creating private SQLite database {}", path.display()))?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("setting private SQLite permissions on {}", path.display()))
    })
    .await
    .context("joining SQLite permission setup task")?
}

#[cfg(not(unix))]
async fn prepare_private_database_file(path: &Path) -> anyhow::Result<()> {
    fs::OpenOptions::new()
        .create(true)
        .write(true)
        .open(path)
        .await
        .with_context(|| format!("creating SQLite database {}", path.display()))?;
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;

    // Simulates a binary upgrade: a migration after the baseline is exactly
    // what a newer binary brings to a database an older one migrated.
    #[tokio::test]
    async fn migrate_snapshots_database_before_applying_new_migrations() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db_path = dir.path().join("fabro.sqlite3");
        let snapshot_path = pre_migration_snapshot_path(&db_path);
        let mut migrations = schema::migrations();

        let database = Database::connect(&db_path).await?;
        database.migrate_to(&migrations).await?;
        sqlx::query(
            "INSERT INTO variables (name, value, created_at, updated_at) \
             VALUES ('SNAPSHOT_MARKER', 'kept', '2026-07-22T00:00:00Z', '2026-07-22T00:00:00Z')",
        )
        .execute(database.pool())
        .await?;
        migrations.push(Migration::new(
            2_099_010_101,
            "add a table",
            "CREATE TABLE added_later (id BIGINT PRIMARY KEY)",
        ));

        database.migrate_to(&migrations).await?;

        assert!(
            snapshot_path.exists(),
            "pending migration must snapshot first"
        );
        let mode = std::fs::metadata(&snapshot_path)?.permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "snapshot must be private");
        let snapshot = connect_read_only(&snapshot_path).await?;
        assert!(
            !table_exists(&snapshot, "added_later").await?,
            "snapshot must hold the pre-migration schema"
        );
        let marker: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM variables WHERE name = 'SNAPSHOT_MARKER'")
                .fetch_one(&snapshot)
                .await?;
        assert_eq!(marker, 1, "snapshot must preserve row data");
        snapshot.close().await;
        assert!(
            table_exists(database.pool(), "added_later").await?,
            "migration must still apply"
        );

        // With nothing pending, migrate must not rewrite the snapshot: it
        // still holds the state from before the most recent schema change.
        database.migrate_to(&migrations).await?;
        let snapshot = connect_read_only(&snapshot_path).await?;
        assert!(
            !table_exists(&snapshot, "added_later").await?,
            "no-pending migrate must leave the snapshot untouched"
        );
        snapshot.close().await;
        Ok(())
    }

    async fn connect_read_only(path: &Path) -> anyhow::Result<DbPool> {
        Ok(SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(path).read_only(true))
            .await?)
    }

    async fn table_exists(pool: &DbPool, table: &str) -> anyhow::Result<bool> {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(table)
        .fetch_one(pool)
        .await?;
        Ok(count == 1)
    }

    #[tokio::test]
    async fn snapshot_stays_hidden_until_it_has_private_permissions() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let database_directory = root.path().join("traversable-db");
        fs::create_dir(&database_directory).await?;
        fs::set_permissions(&database_directory, std::fs::Permissions::from_mode(0o755)).await?;

        let database = Database::connect(database_directory.join("fabro.sqlite3")).await?;
        sqlx::query("CREATE TABLE snapshot_secret (value TEXT NOT NULL)")
            .execute(database.pool())
            .await?;
        sqlx::query("INSERT INTO snapshot_secret (value) VALUES ('kept')")
            .execute(database.pool())
            .await?;

        let staging_path = database_directory.join("snapshot.tmp");
        let observed_private_stage = AtomicBool::new(false);
        write_snapshot_to_staging_inner(database.pool(), &staging_path, |private_path| {
            assert!(
                !staging_path.exists(),
                "the traversable parent must not expose the snapshot before chmod"
            );
            let private_directory = private_path
                .parent()
                .expect("private staging file should have a parent");
            let mode = std::fs::metadata(private_directory)
                .expect("private staging directory should exist")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700, "temporary staging directory must be private");
            observed_private_stage.store(true, Ordering::Relaxed);
        })
        .await?;
        assert!(observed_private_stage.load(Ordering::Relaxed));

        let mode = fs::metadata(&staging_path).await?.permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "published staging file must be private");
        let snapshot = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&staging_path)
                    .read_only(true),
            )
            .await?;
        let value: String = sqlx::query_scalar("SELECT value FROM snapshot_secret")
            .fetch_one(&snapshot)
            .await?;
        assert_eq!(value, "kept");
        snapshot.close().await;
        Ok(())
    }
}
