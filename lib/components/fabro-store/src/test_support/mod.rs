use std::sync::Arc;

use fabro_db::test_support::TestDatabase;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tokio::runtime::Builder;

use crate::{BlobStore, Database, RunSummaryStore};

/// Returns an isolated SQLite blob authority backed by its own in-memory
/// database.
///
/// Every call creates a fresh blob table, so tests never observe rows written
/// by other tests in the same process. Reopen-style tests that model one
/// process-wide blob authority across several store handles should call this
/// once and share the result through [`test_database_with_blobs`].
#[must_use]
pub fn test_blob_store() -> Arc<BlobStore> {
    Arc::new(BlobStore::new(lazy_in_memory_pool(&[
        fabro_db::BLOBS_MIGRATION_SQL,
    ])))
}

/// Returns an isolated run-summary store backed by its own migrated
/// in-memory SQLite database.
#[must_use]
pub fn test_run_summary_store() -> Arc<RunSummaryStore> {
    Arc::new(RunSummaryStore::new(in_memory_database()))
}

/// Opens and migrates an in-memory SQLite database from a synchronous
/// fixture builder.
#[expect(
    clippy::disallowed_methods,
    reason = "sync fixture builders run inside async tests; a short-lived OS thread avoids nested Tokio runtimes"
)]
fn in_memory_database() -> sqly::Database {
    std::thread::spawn(|| {
        Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("the fixture runtime builds")
            .block_on(async { (*TestDatabase::sqlite().await).clone() })
    })
    .join()
    .expect("the in-memory database opens")
}

/// An isolated in-memory SQLite pool with `migrations` installed on first
/// use, for stores whose schema is not part of the run-history fixtures.
#[must_use]
pub fn in_memory_pool_with(migrations: &'static [&'static str]) -> sqlx::SqlitePool {
    lazy_in_memory_pool(migrations)
}

/// Builds a single-connection in-memory SQLite pool that installs
/// `migrations` on first use.
///
/// The pool connects lazily so synchronous fixture builders can remain
/// synchronous.
fn lazy_in_memory_pool(migrations: &'static [&'static str]) -> sqlx::SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(":memory:")
        .foreign_keys(true);
    SqlitePoolOptions::new()
        .max_connections(1)
        // A single in-memory test connection never needs reaping. Disabling
        // both timers also keeps this lazy fixture constructible from sync
        // tests, where SQLx has no Tokio runtime for maintenance tasks.
        .max_lifetime(None)
        .idle_timeout(None)
        .after_connect(move |connection, _metadata| {
            Box::pin(async move {
                for migration in migrations {
                    sqlx::raw_sql(*migration).execute(&mut *connection).await?;
                }
                Ok(())
            })
        })
        .connect_lazy_with(options)
}

/// Builds a run database with its own isolated blob and run summary
/// stores.
#[must_use]
pub fn test_database() -> Database {
    Database::new(test_blob_store(), test_run_summary_store())
}

/// Builds a run database sharing an explicit blob store.
///
/// Use this for reopen-style tests where two store handles must observe the
/// same blob table, mirroring the one blob authority a production process
/// shares across every run handle.
#[must_use]
pub fn test_database_with_blobs(blobs: Arc<BlobStore>) -> Database {
    Database::new(blobs, test_run_summary_store())
}

/// Builds a run database with explicit shared stores.
#[must_use]
pub fn test_database_with_stores(
    blobs: Arc<BlobStore>,
    run_summaries: Arc<RunSummaryStore>,
) -> Database {
    Database::new(blobs, run_summaries)
}
