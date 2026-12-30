use std::sync::Arc;

use fabro_db::test_support::TestDatabase;
use tokio::runtime::Builder;

use crate::{BlobStore, Database, RunSummaryStore};

/// Builds a run database over its own migrated in-memory SQLite database,
/// so tests never observe rows written by other tests in the same process.
#[must_use]
pub fn test_database() -> Database {
    let db = in_memory_database();
    Database::new(
        Arc::new(BlobStore::new(db.clone())),
        Arc::new(RunSummaryStore::new(db)),
    )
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
