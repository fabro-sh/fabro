//! Petri's run store over Fabro's database, SQLite or PostgreSQL: the Petri
//! store crate's `RunStore` and `RunLogs`, implemented on the database
//! Fabro's other stores share.
//!
//! # Tables
//!
//! - `petri_runs` is a run's existence and its writer lease: one row per run
//!   key, with the owner holding the lease and when it took it. This is the
//!   lease row the integration plan describes as "a row in `runs`". Petri opens
//!   runs by keys of its own, with no Fabro run row behind them, and `runs` has
//!   columns only a Fabro run can fill, so the lease lives in a table of its
//!   own. The create handler inserts the Fabro `runs` row separately.
//! - `petri_records` holds every record of every log, keyed by `(run_id, log,
//!   seq)`: `recorded_at` lifted out for indexing, and the record itself as
//!   JSON, stored and read back unchanged.
//! - `blobs` is Fabro's content-addressed blob table, shared with
//!   [`BlobStore`]. Petri's digest is the same SHA-256 hex.
//!
//! # The log column
//!
//! `log` is the `LogId` rendered with its `Display`: `coordinator`,
//! `resources`, or `execution <n>` for execution `n`. [`log_id_text`] and
//! [`parse_log_id`] are the two directions, and a test pins the strings.
//!
//! # The lease
//!
//! `Create` inserts the run row and takes the lease in one statement, and
//! refuses an existing key with `Exists`. `Write` takes the lease of an
//! existing key when nobody holds it or when the same owner holds it (a retry
//! after a lost reply gets the same lease), and refuses a live different
//! owner with `Leased`. `Read` takes no lease and never blocks a writer. A
//! same-owner reopen in this process shares the live handle, so the lease
//! lasts while any handle of the owner does.
//!
//! The lease ends when the last handle drops, by an operator's
//! [`SqlRunStore::release_lease`], or when the server observes the
//! worker's exit and calls the same method. Never by timeout. Dropping a
//! handle spawns the release on the current Tokio runtime, because sqly has
//! no synchronous path; the store awaits every spawned release before its
//! next `open`, so a drop followed by an open observes the release. With no
//! runtime at drop, the row stays leased until an operator releases it, and
//! the drop says so in the log.
//!
//! Every append checks, inside its own transaction, that the handle's owner
//! still holds the lease, and fails with `StaleOwner` otherwise. It holds the
//! run's `petri_runs` row locked until it commits, so on PostgreSQL too the
//! lease cannot move, and the run cannot be deleted, between the check and
//! the commit. A blob is not a run's own row, so storing one checks the lease
//! first and takes no lock.
//!
//! # Appends
//!
//! One write transaction per batch, one at a time per run. A record at a seq
//! below the log's head must equal the stored record as a JSON value, and is
//! then accepted without a second insert (a lost-reply retry is safe). A
//! different record at a taken seq, or a seq past the head, is `Conflict`,
//! and the batch stores nothing. A committed transaction is durable past a
//! process crash: Fabro runs SQLite in WAL mode with `synchronous = NORMAL`.
//!
//! # Lock order
//!
//! A view pass and a deletion take `LockScope::Run` first, then any row. The
//! store takes only the `petri_runs` row, so an append never waits for a view
//! pass to commit.

use std::collections::HashMap;
use std::error::Error;
use std::sync::{Arc, Mutex, Weak};
use std::time::{SystemTime, UNIX_EPOCH};
use std::{fmt, mem, ptr};

use fabro_db::reject_nul;
use fabro_store::BlobStore;
use fabro_types::BlobHash;
use fabro_util::sync;
use petri_store::{
    Access, Digest, ExecutionId, LogId, OwnerId, Record, RunKey, RunLogs, RunStore, StoreError,
};
use serde_json::Value;
use sqly::{Database, Lock, Row, Transaction};
use tokio::runtime::Handle;
use tokio::task::JoinHandle;
use tracing::{debug, warn};

const EXECUTION_LOG_PREFIX: &str = "execution ";

/// The `log` column value of a log id: its `Display`.
pub fn log_id_text(log: &LogId) -> String {
    log.to_string()
}

/// The log id a `log` column value names, or `None` when the text is not
/// one [`log_id_text`] produces.
pub fn parse_log_id(text: &str) -> Option<LogId> {
    match text {
        "coordinator" => Some(LogId::Coordinator),
        "resources" => Some(LogId::Resources),
        other => other
            .strip_prefix(EXECUTION_LOG_PREFIX)?
            .parse::<u64>()
            .ok()
            .map(|id| LogId::Execution(ExecutionId::new(id))),
    }
}

/// Petri's run store over Fabro's database.
pub struct SqlRunStore {
    shared: Arc<Shared>,
}

impl fmt::Debug for SqlRunStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SqlRunStore").finish_non_exhaustive()
    }
}

/// What the store and every handle it opens share.
struct Shared {
    db:       Database,
    blobs:    BlobStore,
    /// The writer handle alive in this process per run, so a same-owner
    /// reopen shares it and the lease lasts while any handle does.
    live:     Mutex<HashMap<RunKey, Weak<SqlRunLogs>>>,
    /// The releases dropped handles spawned, awaited before the next open.
    releases: Mutex<Vec<JoinHandle<()>>>,
}

impl SqlRunStore {
    /// A store over a migrated database.
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self {
            shared: Arc::new(Shared {
                blobs: BlobStore::new(db.clone()),
                db,
                live: Mutex::default(),
                releases: Mutex::default(),
            }),
        }
    }

    /// End the writer lease of `key` from outside, as an operator does, or
    /// as the server does when it observes the worker that held it exit.
    /// The holder's handles turn stale, and the next `Write` open takes the
    /// run. `NotFound` when the store does not hold the key.
    pub async fn release_lease(&self, key: &RunKey) -> Result<(), StoreError> {
        self.shared.drain_releases().await;
        let result = self
            .shared
            .db
            .query("UPDATE petri_runs SET owner_id = NULL, acquired_at_ms = NULL WHERE run_id = $1")
            .bind(key.as_str())
            .execute()
            .await
            .map_err(|cause| Shared::backend(key, "release the run's lease", cause))?;
        if result.rows_affected() == 0 {
            return Err(Shared::not_found(key));
        }
        sync::lock(&self.shared.live).remove(key);
        debug!(run_id = %key, "Petri run lease released from outside");
        Ok(())
    }

    /// The owner holding the writer lease of `key`, if any. `NotFound` when
    /// the store does not hold the key.
    pub async fn owner(&self, key: &RunKey) -> Result<Option<OwnerId>, StoreError> {
        self.shared.drain_releases().await;
        let holder = self
            .shared
            .read_owner(key)
            .await
            .map_err(|cause| Shared::backend(key, "read the run's lease", cause))?;
        match holder {
            None => Err(Shared::not_found(key)),
            Some(holder) => Ok(holder.map(OwnerId::new)),
        }
    }

    /// The writer handle for `owner`, once the lease is taken: the live one
    /// when this owner already holds a handle here, else a new one.
    fn writer(&self, key: &RunKey, owner: OwnerId) -> Arc<dyn RunLogs> {
        let mut live = sync::lock(&self.shared.live);
        if let Some(handle) = live.get(key).and_then(Weak::upgrade)
            && handle.owner.as_ref() == Some(&owner)
        {
            return handle;
        }
        let handle = Arc::new(SqlRunLogs {
            shared: self.shared.clone(),
            key:    key.clone(),
            owner:  Some(owner),
        });
        live.insert(key.clone(), Arc::downgrade(&handle));
        handle
    }
}

impl Shared {
    fn locator(key: &RunKey) -> String {
        format!("Fabro database, run `{key}`")
    }

    fn backend(
        key: &RunKey,
        action: &'static str,
        cause: impl Into<Box<dyn Error + Send + Sync>>,
    ) -> StoreError {
        StoreError::backend(Self::locator(key), action, cause)
    }

    fn not_found(key: &RunKey) -> StoreError {
        StoreError::NotFound {
            key:     key.clone(),
            locator: Self::locator(key),
        }
    }

    /// Await every release a dropped handle spawned, so what follows sees
    /// the lease as the drops left it.
    async fn drain_releases(&self) {
        let pending = mem::take(&mut *sync::lock(&self.releases));
        for release in pending {
            // A release task never panics: it reports its own failure.
            let _ = release.await;
        }
    }

    /// Who holds the lease of `key`: `None` when the store does not hold the
    /// run.
    async fn read_owner(&self, key: &RunKey) -> sqly::Result<Option<Option<String>>> {
        self.db
            .query(SELECT_OWNER)
            .bind(key.as_str())
            .fetch_optional()
            .await?
            .map(|row| row.try_get("owner_id"))
            .transpose()
    }

    /// Take the lease of an existing run for `owner`, or share it when the
    /// same owner holds it.
    async fn take_lease(&self, key: &RunKey, owner: &OwnerId) -> Result<(), StoreError> {
        let action = "take the run's lease";
        let mut tx = self.begin(key, action).await?;
        let taken = Self::take_lease_in(&mut tx, key, owner).await;
        Self::end(tx, key, action, taken).await
    }

    async fn take_lease_in(
        tx: &mut Transaction,
        key: &RunKey,
        owner: &OwnerId,
    ) -> Result<(), StoreError> {
        let backend = |cause| Self::backend(key, "take the run's lease", cause);
        match lock_owner(tx, key).await.map_err(backend)? {
            None => return Err(Self::not_found(key)),
            Some(Some(holder)) if holder != owner.as_str() => {
                return Err(StoreError::Leased {
                    locator: Self::locator(key),
                    owner:   OwnerId::new(holder),
                });
            }
            Some(Some(_)) => {
                debug!(run_id = %key, owner = %owner, "Petri run lease shared with its holder");
            }
            Some(None) => {
                tx.query(
                    "UPDATE petri_runs SET owner_id = $1, acquired_at_ms = $2 WHERE run_id = $3",
                )
                .bind(owner.as_str())
                .bind(now_ms())
                .bind(key.as_str())
                .execute()
                .await
                .map_err(backend)?;
                debug!(run_id = %key, owner = %owner, "Petri run lease taken");
            }
        }
        Ok(())
    }

    async fn begin(&self, key: &RunKey, action: &'static str) -> Result<Transaction, StoreError> {
        self.db
            .begin_write()
            .await
            .map_err(|cause| Self::backend(key, action, cause))
    }

    /// Commit `tx` when its work succeeded, and roll it back when it was
    /// refused: dropping a transaction would close its connection.
    async fn end(
        tx: Transaction,
        key: &RunKey,
        action: &'static str,
        work: Result<(), StoreError>,
    ) -> Result<(), StoreError> {
        match work {
            Ok(()) => tx
                .commit()
                .await
                .map_err(|cause| Self::backend(key, action, cause)),
            Err(refused) => {
                if let Err(error) = tx.rollback().await {
                    debug!(run_id = %key, error = %error, "Petri run store rollback failed");
                }
                Err(refused)
            }
        }
    }

    /// End the lease of `key` when `owner` still holds it: what a dropped
    /// handle does. A lease that already moved is left alone.
    async fn release_owner(&self, key: &RunKey, owner: &OwnerId) {
        let released = self
            .db
            .query(
                "UPDATE petri_runs SET owner_id = NULL, acquired_at_ms = NULL WHERE run_id = $1 \
                 AND owner_id = $2",
            )
            .bind(key.as_str())
            .bind(owner.as_str())
            .execute()
            .await;
        match released {
            Ok(result) if result.rows_affected() == 1 => {
                debug!(run_id = %key, owner = %owner, "Petri run lease released at drop");
            }
            Ok(_) => {
                debug!(run_id = %key, owner = %owner, "Petri run lease had already moved at drop");
            }
            Err(error) => {
                warn!(
                    run_id = %key,
                    owner = %owner,
                    error = %error,
                    "Petri run lease not released at drop; release it from outside"
                );
            }
        }
    }
}

const SELECT_OWNER: &str = "SELECT owner_id FROM petri_runs WHERE run_id = $1";

/// Lock the run's `petri_runs` row until `tx` ends and read who holds its
/// lease: `None` when the store does not hold the run. The read follows the
/// lock, so it sees what the transaction the lock waited for committed.
async fn lock_owner(tx: &mut Transaction, key: &RunKey) -> sqly::Result<Option<Option<String>>> {
    if !tx
        .lock(Lock::row("petri_runs").key("run_id", key.as_str()))
        .await?
    {
        return Ok(None);
    }
    tx.query(SELECT_OWNER)
        .bind(key.as_str())
        .fetch_one()
        .await?
        .try_get("owner_id")
        .map(Some)
}

#[async_trait::async_trait]
impl RunStore for SqlRunStore {
    async fn open(&self, key: &RunKey, access: Access) -> Result<Arc<dyn RunLogs>, StoreError> {
        let shared = &self.shared;
        reject_nul("run_id", key.as_str())
            .and_then(|()| match access.owner() {
                Some(owner) => reject_nul("owner_id", owner.as_str()),
                None => Ok(()),
            })
            .map_err(|cause| Shared::backend(key, "open the run", cause))?;
        shared.drain_releases().await;
        match access {
            Access::Create { owner } => {
                let now = now_ms();
                let result = shared
                    .db
                    .query(
                        "INSERT INTO petri_runs (run_id, created_at_ms, owner_id, acquired_at_ms) \
                         VALUES ($1, $2, $3, $4) ON CONFLICT(run_id) DO NOTHING",
                    )
                    .bind(key.as_str())
                    .bind(now)
                    .bind(owner.as_str())
                    .bind(now)
                    .execute()
                    .await
                    .map_err(|cause| Shared::backend(key, "create the run", cause))?;
                if result.rows_affected() == 0 {
                    return Err(StoreError::Exists {
                        key:     key.clone(),
                        locator: Shared::locator(key),
                    });
                }
                debug!(run_id = %key, owner = %owner, "Petri run created");
                Ok(self.writer(key, owner))
            }
            Access::Write { owner } => {
                shared.take_lease(key, &owner).await?;
                Ok(self.writer(key, owner))
            }
            Access::Read => {
                let holder = shared
                    .read_owner(key)
                    .await
                    .map_err(|cause| Shared::backend(key, "open the run", cause))?;
                if holder.is_none() {
                    return Err(Shared::not_found(key));
                }
                Ok(Arc::new(SqlRunLogs {
                    shared: shared.clone(),
                    key:    key.clone(),
                    owner:  None,
                }))
            }
        }
    }
}

/// One run in the database, opened. A writer handle carries the owner it
/// was opened with; a reader handle refuses every mutation.
struct SqlRunLogs {
    shared: Arc<Shared>,
    key:    RunKey,
    owner:  Option<OwnerId>,
}

impl SqlRunLogs {
    fn owner(&self) -> Result<&OwnerId, StoreError> {
        self.owner.as_ref().ok_or(StoreError::ReadOnly)
    }

    fn backend(
        &self,
        action: &'static str,
        cause: impl Into<Box<dyn Error + Send + Sync>>,
    ) -> StoreError {
        Shared::backend(&self.key, action, cause)
    }

    /// A row's `record_json` back into the record it was.
    fn record_of(&self, row: &Row) -> Result<Record, StoreError> {
        let json: String = row
            .try_get("record_json")
            .map_err(|cause| self.backend("read a stored record", cause))?;
        let value: Value = serde_json::from_str(&json)
            .map_err(|cause| self.backend("decode a stored record", cause))?;
        Record::from_value(value).map_err(|cause| self.backend("decode a stored record", cause))
    }

    /// A seq as the database stores it.
    fn column(&self, value: u64) -> Result<i64, StoreError> {
        i64::try_from(value).map_err(|cause| self.backend("encode a record", cause))
    }

    /// The append itself, in the transaction [`RunLogs::append`] ends.
    async fn append_in(
        &self,
        tx: &mut Transaction,
        owner: &OwnerId,
        log: &LogId,
        records: &[Record],
    ) -> Result<(), StoreError> {
        let holder = lock_owner(tx, &self.key)
            .await
            .map_err(|cause| self.backend("check the run's lease", cause))?;
        if holder.flatten().as_deref() != Some(owner.as_str()) {
            return Err(StoreError::StaleOwner);
        }
        let log_text = log_id_text(log);
        let head: i64 = tx
            .query(
                "SELECT COALESCE(MAX(seq) + 1, 0) AS head FROM petri_records WHERE run_id = $1 AND \
                 log = $2",
            )
            .bind(self.key.as_str())
            .bind(&log_text)
            .fetch_one()
            .await
            .and_then(|row| row.try_get("head"))
            .map_err(|cause| self.backend("read the log's head", cause))?;
        let mut next =
            u64::try_from(head).map_err(|cause| self.backend("read the log's head", cause))?;
        for record in records {
            let conflict = || StoreError::Conflict {
                log: *log,
                seq: record.seq,
            };
            if record.seq < next {
                let stored = tx
                    .query(
                        "SELECT record_json FROM petri_records WHERE run_id = $1 AND log = $2 AND \
                         seq = $3",
                    )
                    .bind(self.key.as_str())
                    .bind(&log_text)
                    .bind(self.column(record.seq)?)
                    .fetch_optional()
                    .await
                    .map_err(|cause| self.backend("read a stored record", cause))?;
                let same = match stored {
                    Some(row) => self.record_of(&row)? == *record,
                    None => false,
                };
                if same {
                    continue;
                }
                return Err(conflict());
            }
            if record.seq != next {
                return Err(conflict());
            }
            let json = serde_json::to_string(&record.record)
                .map_err(|cause| self.backend("encode a record", cause))?;
            tx.query(
                "INSERT INTO petri_records (run_id, log, seq, recorded_at, record_json) VALUES \
                 ($1, $2, $3, $4, $5)",
            )
            .bind(self.key.as_str())
            .bind(&log_text)
            .bind(self.column(record.seq)?)
            .bind(self.column(record.recorded_at)?)
            .bind(json)
            .execute()
            .await
            .map_err(|cause| self.backend("append a record", cause))?;
            next += 1;
        }
        Ok(())
    }
}

impl Drop for SqlRunLogs {
    fn drop(&mut self) {
        let Some(owner) = self.owner.clone() else {
            return;
        };
        {
            let mut live = sync::lock(&self.shared.live);
            let this: *const Self = self;
            if live
                .get(&self.key)
                .is_some_and(|weak| ptr::eq(weak.as_ptr(), this))
            {
                live.remove(&self.key);
            }
        }
        match Handle::try_current() {
            Ok(runtime) => {
                let shared = self.shared.clone();
                let key = self.key.clone();
                let release = runtime.spawn(async move {
                    shared.release_owner(&key, &owner).await;
                });
                sync::lock(&self.shared.releases).push(release);
            }
            Err(_) => {
                warn!(
                    run_id = %self.key,
                    owner = %owner,
                    "Petri run lease not released at drop: no async runtime; release it from outside"
                );
            }
        }
    }
}

#[async_trait::async_trait]
impl RunLogs for SqlRunLogs {
    fn locator(&self) -> String {
        Shared::locator(&self.key)
    }

    async fn append(&self, log: &LogId, records: &[Record]) -> Result<(), StoreError> {
        let owner = self.owner()?;
        let mut tx = self.shared.begin(&self.key, "begin an append").await?;
        let appended = self.append_in(&mut tx, owner, log, records).await;
        Shared::end(tx, &self.key, "commit an append", appended).await
    }

    async fn read(&self, log: &LogId) -> Result<Vec<Record>, StoreError> {
        self.read_from(log, 0).await
    }

    async fn read_from(&self, log: &LogId, seq: u64) -> Result<Vec<Record>, StoreError> {
        let rows = self
            .shared
            .db
            .query(
                "SELECT record_json FROM petri_records WHERE run_id = $1 AND log = $2 AND seq >= \
                 $3 ORDER BY seq",
            )
            .bind(self.key.as_str())
            .bind(log_id_text(log))
            .bind(i64::try_from(seq).unwrap_or(i64::MAX))
            .fetch_all()
            .await
            .map_err(|cause| self.backend("read a log", cause))?;
        rows.iter().map(|row| self.record_of(row)).collect()
    }

    async fn put_blob(&self, bytes: &[u8]) -> Result<Digest, StoreError> {
        let owner = self.owner()?;
        let holder = self
            .shared
            .read_owner(&self.key)
            .await
            .map_err(|cause| self.backend("check the run's lease", cause))?;
        if holder.flatten().as_deref() != Some(owner.as_str()) {
            return Err(StoreError::StaleOwner);
        }
        self.shared
            .blobs
            .write(bytes)
            .await
            .map_err(|cause| self.backend("store a blob", cause))?;
        Ok(Digest::of(bytes))
    }

    async fn get_blob(&self, digest: Digest) -> Result<Option<Vec<u8>>, StoreError> {
        let hash: BlobHash = digest
            .to_hex()
            .parse()
            .map_err(|cause| self.backend("read a blob", cause))?;
        let bytes = self
            .shared
            .blobs
            .read(&hash)
            .await
            .map_err(|cause| self.backend("read a blob", cause))?;
        Ok(bytes.map(|bytes| bytes.to_vec()))
    }
}

/// Milliseconds since the Unix epoch, as the database stores them.
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_ids_round_trip_through_their_text() {
        let logs = [
            (LogId::Coordinator, "coordinator"),
            (LogId::Resources, "resources"),
            (LogId::Execution(ExecutionId::new(0)), "execution 0"),
            (LogId::Execution(ExecutionId::new(42)), "execution 42"),
        ];
        for (log, text) in logs {
            assert_eq!(log_id_text(&log), text);
            assert_eq!(parse_log_id(text), Some(log));
        }
        assert_eq!(parse_log_id("execution"), None);
        assert_eq!(parse_log_id("execution x"), None);
        assert_eq!(parse_log_id("engine 1"), None);
    }
}
