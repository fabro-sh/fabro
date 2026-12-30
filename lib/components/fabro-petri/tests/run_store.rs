//! The run store against Petri's store contract, on SQLite or PostgreSQL:
//! the conformance suite, the operator release, lease exclusivity, racing
//! writers, a deletion under a writer, a crash between appends, and blob
//! interoperation with Fabro's own blob store.

use std::mem;
use std::path::Path;
use std::sync::Arc;

use fabro_db::Database;
use fabro_db::test_support::TestDatabase;
use fabro_petri::SqlRunStore;
use fabro_petri::projector::Projector;
use fabro_store::BlobStore;
use fabro_types::{BlobHash, RunId};
use petri_store::{Access, Digest, LogId, OwnerId, RunKey, RunLogs, RunStore, StoreError};
use petri_testkit::run_store::{self, conformance, stale_owner_conformance};
use tokio::runtime::Handle;
use tokio::sync::oneshot;
use tokio::task::{self, JoinSet};

/// A store over `db`. Each store keeps its own handles, so two stores over
/// one database stand for two processes.
fn store_over(db: &TestDatabase) -> SqlRunStore {
    SqlRunStore::new((**db).clone())
}

async fn create(store: &SqlRunStore, key: &RunKey, owner: &str) -> Arc<dyn RunLogs> {
    store
        .open(key, Access::Create {
            owner: OwnerId::new(owner),
        })
        .await
        .expect("the run is created")
}

async fn write(
    store: &SqlRunStore,
    key: &RunKey,
    owner: &str,
) -> Result<Arc<dyn RunLogs>, StoreError> {
    store
        .open(key, Access::Write {
            owner: OwnerId::new(owner),
        })
        .await
}

/// A migrated database file, as the server opens it.
async fn migrated(path: &Path) -> Database {
    let database = Database::connect(path).await.expect("the database opens");
    database.migrate().await.expect("the migrations run");
    database
}

#[tokio::test]
async fn the_store_passes_the_conformance_suite() {
    // Every case of the suite opens a run key of its own.
    let db = TestDatabase::new().await;
    conformance(|| Arc::new(store_over(&db))).await;
}

/// The operator release ends the lease from outside: the old owner's handle
/// turns stale and the next writer takes the run. The release is async, so
/// the suite's synchronous closure blocks on it in place.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_operator_release_makes_the_old_owner_stale() {
    let db = TestDatabase::new().await;
    let store = store_over(&db);
    let release = |key: &RunKey| {
        task::block_in_place(|| Handle::current().block_on(store.release_lease(key)))
            .expect("the lease releases");
    };
    stale_owner_conformance(&store, release).await;
}

/// Two owners never hold one run's lease at the same time, in either order,
/// and the store reports who holds it.
#[tokio::test]
async fn two_owners_cannot_both_hold_the_lease() {
    let db = TestDatabase::new().await;
    let store = store_over(&db);
    let key = RunKey::new("exclusive");
    let first = OwnerId::new("first");
    let second = OwnerId::new("second");

    let held = store
        .open(&key, Access::Create {
            owner: first.clone(),
        })
        .await
        .expect("the first owner creates");
    assert_eq!(store.owner(&key).await.expect("reads"), Some(first.clone()));
    let refused = store
        .open(&key, Access::Write {
            owner: second.clone(),
        })
        .await
        .err()
        .expect("the second owner is refused while the first is live");
    assert!(
        matches!(&refused, StoreError::Leased { owner, .. } if *owner == first),
        "{refused}"
    );
    assert!(
        refused.to_string().contains("`exclusive`"),
        "the message names the run: {refused}"
    );

    drop(held);
    let taken = store
        .open(&key, Access::Write {
            owner: second.clone(),
        })
        .await
        .expect("the second owner takes the run once the first handle drops");
    assert_eq!(store.owner(&key).await.expect("reads"), Some(second));
    let refused = store
        .open(&key, Access::Write { owner: first })
        .await
        .err()
        .expect("the first owner is refused in turn");
    assert!(matches!(refused, StoreError::Leased { .. }), "{refused}");
    drop(taken);
    assert_eq!(store.owner(&key).await.expect("reads"), None);
}

/// A worker that crashes between two appends leaves a readable prefix and a
/// lease that only an operator ends: a second process opens the database, reads
/// the first batch back intact, is refused the lease until it releases it,
/// and then continues the log past the prefix.
async fn crash_between_appends(worker: SqlRunStore, server: SqlRunStore) {
    let key = RunKey::new("crashed");
    let log = LogId::Execution(petri_store::ExecutionId::new(0));
    let prefix = [
        run_store::record(0, "execution.started"),
        run_store::record(1, "step.started"),
    ];

    let handle = worker
        .open(&key, Access::Create {
            owner: OwnerId::new("worker"),
        })
        .await
        .expect("the worker creates");
    handle
        .append(&log, &prefix)
        .await
        .expect("the first batch is durable");
    // The crash: the handle never drops, so nothing releases the lease.
    mem::forget(handle);

    let reader = server
        .open(&key, Access::Read)
        .await
        .expect("a reader never blocks on the lease");
    assert_eq!(reader.read(&log).await.expect("reads"), prefix);
    let refused = server
        .open(&key, Access::Write {
            owner: OwnerId::new("resumer"),
        })
        .await
        .err()
        .expect("the crashed worker's lease does not time out");
    assert!(
        matches!(&refused, StoreError::Leased { owner, .. } if owner.as_str() == "worker"),
        "{refused}"
    );

    server
        .release_lease(&key)
        .await
        .expect("the server releases the lease it observed the worker lose");
    let resumed = server
        .open(&key, Access::Write {
            owner: OwnerId::new("resumer"),
        })
        .await
        .expect("the resumer takes the run");
    assert_eq!(resumed.read(&log).await.expect("reads"), prefix);
    let error = resumed
        .append(&log, &[run_store::record(0, "different")])
        .await
        .expect_err("the prefix cannot be rewritten");
    assert!(
        matches!(error, StoreError::Conflict { seq: 0, .. }),
        "{error}"
    );
    resumed
        .append(&log, &[run_store::record(2, "step.finished")])
        .await
        .expect("the log continues past the prefix");
    assert_eq!(resumed.read(&log).await.expect("reads").len(), 3);
}

#[tokio::test]
async fn a_crash_between_appends_leaves_a_readable_prefix() {
    let db = TestDatabase::new().await;
    crash_between_appends(store_over(&db), store_over(&db)).await;
}

/// The same crash with each process on its own pool over one SQLite file.
#[tokio::test]
async fn a_crash_between_appends_leaves_a_readable_prefix_in_a_sqlite_file() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let path = dir.path().join("fabro.sqlite3");
    let worker = SqlRunStore::new(migrated(&path).await.sqly().clone());
    let server = SqlRunStore::new(migrated(&path).await.sqly().clone());
    crash_between_appends(worker, server).await;
}

/// Many owners ask for one free lease at once: one takes it and every other
/// is refused by name.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_owner_wins_a_contested_lease() {
    let db = TestDatabase::concurrent().await;
    for round in 0..10 {
        let key = RunKey::new(format!("contested-{round}"));
        let store = store_over(&db);
        create(&store, &key, "creator").await;
        assert_eq!(store.owner(&key).await.expect("reads"), None);

        let mut contenders = JoinSet::new();
        for index in 0..4 {
            let store = store_over(&db);
            let key = key.clone();
            contenders.spawn(async move { write(&store, &key, &format!("owner-{index}")).await });
        }
        let mut taken = Vec::new();
        while let Some(opened) = contenders.join_next().await {
            match opened.expect("the contender joins") {
                Ok(handle) => taken.push(handle),
                Err(StoreError::Leased { .. }) => {}
                Err(error) => panic!("a contender failed: {error}"),
            }
        }
        assert_eq!(taken.len(), 1, "round {round}");
    }
}

/// An append retried while the first attempt is still running: both succeed
/// and the log holds one copy. Two different records racing for one seq
/// leave one of them, and the other is a conflict.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn racing_appends_store_each_seq_once() {
    let db = TestDatabase::concurrent().await;
    let store = store_over(&db);
    let key = RunKey::new("racing");
    let log = LogId::Coordinator;
    let first = create(&store, &key, "worker").await;
    let second = write(&store_over(&db), &key, "worker")
        .await
        .expect("the same owner shares the lease");

    for seq in 0..20 {
        let same = [run_store::record(seq, "same")];
        let (one, two) = tokio::join!(first.append(&log, &same), second.append(&log, &same));
        one.expect("the first attempt is stored");
        two.expect("the retry is accepted");
    }
    for seq in 20..40 {
        let left = [run_store::record(seq, "left")];
        let right = [run_store::record(seq, "right")];
        let (one, two) = tokio::join!(first.append(&log, &left), second.append(&log, &right));
        let refused = match (one, two) {
            (Ok(()), Err(refused)) | (Err(refused), Ok(())) => refused,
            other => panic!("one of two different records is stored: {other:?}"),
        };
        assert!(
            matches!(refused, StoreError::Conflict { seq: at, .. } if at == seq),
            "{refused}"
        );
    }
    let seqs: Vec<u64> = first
        .read(&log)
        .await
        .expect("reads")
        .iter()
        .map(|record| record.seq)
        .collect();
    assert_eq!(seqs, (0..40).collect::<Vec<_>>());
}

/// A run deleted under a writer that is still appending: the writer turns
/// stale and none of its records outlives the run.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_deletion_leaves_none_of_a_racing_writers_records() {
    let db = TestDatabase::concurrent().await;
    for round in 0..10 {
        let run_id = RunId::new();
        let key = RunKey::new(run_id.to_string());
        let writer = create(&store_over(&db), &key, "worker").await;
        let (started, wait) = oneshot::channel();
        let appends = tokio::spawn(async move {
            let mut started = Some(started);
            for seq in 0.. {
                let batch = [run_store::record(seq, "step")];
                if let Err(error) = writer.append(&LogId::Coordinator, &batch).await {
                    return error;
                }
                if let Some(started) = started.take() {
                    let _ = started.send(());
                }
            }
            unreachable!("the deletion stops the writer")
        });
        wait.await.expect("the writer appends");

        Projector::new((*db).clone())
            .delete_run(run_id)
            .await
            .expect("the run is deleted");

        let stopped = appends.await.expect("the writer joins");
        assert!(matches!(stopped, StoreError::StaleOwner), "{stopped}");
        let left: i64 = db
            .query("SELECT COUNT(*) AS records FROM petri_records WHERE run_id = $1")
            .bind(key.as_str())
            .fetch_one()
            .await
            .and_then(|row| row.try_get("records"))
            .expect("the records count");
        assert_eq!(left, 0, "round {round}");
    }
}

/// A command's output may hold a NUL. PostgreSQL refuses one in text, so it
/// is stored escaped, while an owner id that holds one is refused on both
/// databases.
#[tokio::test]
async fn a_nul_in_a_record_round_trips_and_in_an_owner_is_refused() {
    let db = TestDatabase::new().await;
    let store = store_over(&db);
    let key = RunKey::new("nul");
    let logs = create(&store, &key, "worker").await;
    let records = [run_store::record(0, "before\0after")];
    logs.append(&LogId::Coordinator, &records)
        .await
        .expect("the record is stored");
    assert_eq!(
        logs.read(&LogId::Coordinator).await.expect("reads"),
        records
    );

    let refused = write(&store, &key, "wor\0ker")
        .await
        .err()
        .expect("the owner is refused");
    assert!(
        refused
            .to_string()
            .contains("owner_id contains a NUL character"),
        "{refused}"
    );
}

/// Petri's blobs and Fabro's blob store are one table: a blob either side
/// writes, the other reads by the same SHA-256 hex.
#[tokio::test]
async fn blobs_interoperate_with_the_blob_store() {
    let db = TestDatabase::new().await;
    let store = store_over(&db);
    let blobs = BlobStore::new((*db).clone());
    let logs = store
        .open(&RunKey::new("blobs"), Access::Create {
            owner: OwnerId::new("owner"),
        })
        .await
        .expect("creates");

    let graph = br#"{"nodes":[],"edges":[]}"#;
    let digest = logs.put_blob(graph).await.expect("stores");
    assert_eq!(digest.to_hex(), BlobHash::new(graph).to_string());
    let hash: BlobHash = digest.to_hex().parse().expect("the digest is a blob hash");
    assert_eq!(
        blobs.read(&hash).await.expect("reads").as_deref(),
        Some(graph.as_slice())
    );

    let output = b"large step output";
    let hash = blobs.write(output).await.expect("stores");
    let digest: Digest = hash.to_string().parse().expect("the blob hash is a digest");
    assert_eq!(
        logs.get_blob(digest).await.expect("reads"),
        Some(output.to_vec())
    );
    assert_eq!(
        logs.get_blob(Digest::of(b"missing")).await.expect("reads"),
        None
    );
}
