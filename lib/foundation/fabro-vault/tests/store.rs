#![expect(
    clippy::unwrap_used,
    reason = "secret-store integration tests use panic-on-failure fixture setup"
)]

use std::collections::{BTreeSet, HashMap};

use chrono::{TimeZone as _, Utc};
use fabro_db::test_support::TestDatabase;
use fabro_types::SecretType;
use fabro_vault::{
    SecretEntry, SecretStore, SecretStoreError, SecretStoreWrite, import_legacy_json_once,
};
use tokio::fs;
use tokio::task::JoinSet;

/// A database `TestDatabase::new` picks, SQLite or PostgreSQL, and a
/// directory for legacy files to import.
async fn test_database() -> (tempfile::TempDir, TestDatabase) {
    (tempfile::tempdir().unwrap(), TestDatabase::new().await)
}

fn secret_store(database: &TestDatabase) -> SecretStore {
    SecretStore::new((**database).clone())
}

fn oauth_credential(access_token: &str) -> String {
    serde_json::json!({
        "tokens": {
            "access_token": access_token,
            "refresh_token": "refresh",
            "expires_at": "2026-07-11T13:00:00Z"
        },
        "config": {
            "auth_url": "https://auth.example.com",
            "token_url": "https://auth.example.com/token",
            "client_id": "client",
            "scopes": ["openid"],
            "redirect_uri": null,
            "use_pkce": true
        }
    })
    .to_string()
}

#[tokio::test]
async fn crud_preserves_metadata_and_description() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);

    let created = store
        .set(
            "OPENAI_API_KEY",
            "first",
            SecretType::Token,
            Some("provider key"),
        )
        .await
        .unwrap();
    let updated = store
        .set("OPENAI_API_KEY", "second", SecretType::Token, None)
        .await
        .unwrap();

    assert_eq!(created.created_at, updated.created_at);
    assert_eq!(updated.description.as_deref(), Some("provider key"));
    let entry = store.get("OPENAI_API_KEY").await.unwrap().unwrap();
    assert_eq!(entry.value, "second");
    assert_eq!(entry.revision, 2);
    let listed = store.list().await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, updated.name);
    assert_eq!(listed[0].description, updated.description);

    store.remove("OPENAI_API_KEY").await.unwrap();
    assert!(store.get("OPENAI_API_KEY").await.unwrap().is_none());
}

#[tokio::test]
async fn independent_stores_observe_writes() {
    let (_dir, database) = test_database().await;
    let first = secret_store(&database);
    let second = secret_store(&database);

    first
        .set("ANTHROPIC_API_KEY", "key", SecretType::Token, None)
        .await
        .unwrap();

    assert_eq!(
        second
            .get("ANTHROPIC_API_KEY")
            .await
            .unwrap()
            .unwrap()
            .value,
        "key"
    );
}

#[tokio::test]
async fn replace_if_revision_rejects_stale_writer() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);
    store
        .set(
            "OPENAI_CODEX",
            &oauth_credential("initial"),
            SecretType::Oauth,
            None,
        )
        .await
        .unwrap();

    let updated = store
        .replace_if_revision(
            "OPENAI_CODEX",
            1,
            &oauth_credential("winner"),
            SecretType::Oauth,
        )
        .await
        .unwrap();
    assert_eq!(updated.revision, 2);

    let err = store
        .replace_if_revision(
            "OPENAI_CODEX",
            1,
            &oauth_credential("loser"),
            SecretType::Oauth,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, SecretStoreError::StaleRevision {
        expected: 1,
        actual: 2,
        ..
    }));
}

#[tokio::test]
async fn imports_legacy_json_once_without_overwriting_sql() {
    let (dir, database) = test_database().await;
    let store = secret_store(&database);
    store
        .set("EXISTING_KEY", "sql", SecretType::Token, None)
        .await
        .unwrap();
    let timestamp = Utc.with_ymd_and_hms(2026, 7, 11, 12, 0, 0).unwrap();
    let entries = HashMap::from([
        ("EXISTING_KEY".to_string(), SecretEntry {
            value:       "legacy".to_string(),
            secret_type: SecretType::Token,
            description: None,
            created_at:  timestamp,
            updated_at:  timestamp,
            revision:    1,
        }),
        ("NEW_KEY".to_string(), SecretEntry {
            value:       "new".to_string(),
            secret_type: SecretType::Token,
            description: Some("imported".to_string()),
            created_at:  timestamp,
            updated_at:  timestamp,
            revision:    1,
        }),
    ]);
    let source = dir.path().join("secrets.json");
    fs::write(&source, serde_json::to_vec(&entries).unwrap())
        .await
        .unwrap();

    let report = import_legacy_json_once(&database, &source)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.imported_rows, 1);
    assert_eq!(report.skipped_rows, 1);
    assert!(!source.exists());
    assert!(report.backup_path.exists());
    assert_eq!(
        store.get("EXISTING_KEY").await.unwrap().unwrap().value,
        "sql"
    );
    assert_eq!(store.get("NEW_KEY").await.unwrap().unwrap().value, "new");
    assert!(
        import_legacy_json_once(&database, &source)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn malformed_legacy_json_does_not_import_or_rename() {
    let (dir, database) = test_database().await;
    let source = dir.path().join("secrets.json");
    fs::write(&source, br#"{"VALID_KEY":{"value":"secret"}}"#)
        .await
        .unwrap();

    let err = import_legacy_json_once(&database, &source)
        .await
        .unwrap_err();

    assert!(matches!(err, SecretStoreError::LegacyParse { .. }));
    assert!(source.exists());
    assert!(secret_store(&database).list().await.unwrap().is_empty());
}

#[tokio::test]
async fn github_private_key_file_secret_satisfies_schema() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);

    store
        .set("GITHUB_APP_PRIVATE_KEY", "pem", SecretType::File, None)
        .await
        .unwrap();
    store
        .set("/run/secrets/key.pem", "pem", SecretType::File, None)
        .await
        .unwrap();
}

#[tokio::test]
async fn corrupted_stored_row_returns_typed_error() {
    let (_dir, database) = test_database().await;
    // Lift the schema's `revision > 0` check so the bad row can be stored.
    // SQLite fixtures have one connection, so the pragma covers the insert.
    let lift_check = if database.is_postgres() {
        "ALTER TABLE secrets DROP CONSTRAINT secrets_revision_check"
    } else {
        "PRAGMA ignore_check_constraints = ON"
    };
    database.query(lift_check).execute().await.unwrap();
    database
        .query(
            "INSERT INTO secrets (name, secret_type, value, revision, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $5)",
        )
        .bind("VALID_NAME")
        .bind("token")
        .bind("value")
        .bind(0_i64)
        .bind("2026-07-11T12:00:00Z")
        .execute()
        .await
        .unwrap();

    let err = secret_store(&database).get("VALID_NAME").await.unwrap_err();
    assert!(matches!(err, SecretStoreError::StoredRevision {
        revision: 0,
        ..
    }));
}

// Only one of several writers holding the same revision may replace a secret,
// as an OAuth refresh relies on. SQLite fixtures have one connection, so the
// writers only interleave on PostgreSQL.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replace_if_revision_admits_one_of_concurrent_writers() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);

    for round in 0..10 {
        store
            .set(
                "OPENAI_CODEX",
                &oauth_credential("initial"),
                SecretType::Oauth,
                None,
            )
            .await
            .unwrap();
        let revision = store.get("OPENAI_CODEX").await.unwrap().unwrap().revision;
        let mut writers = JoinSet::new();
        for writer in 0..8 {
            let store = store.clone();
            writers.spawn(async move {
                store
                    .replace_if_revision(
                        "OPENAI_CODEX",
                        revision,
                        &oauth_credential(&format!("writer {writer}")),
                        SecretType::Oauth,
                    )
                    .await
            });
        }
        let mut winners = 0;
        while let Some(result) = writers.join_next().await {
            match result.unwrap() {
                Ok(entry) => {
                    assert_eq!(entry.revision, revision + 1, "round {round}");
                    winners += 1;
                }
                Err(SecretStoreError::StaleRevision { actual, .. }) => {
                    assert_eq!(actual, revision + 1, "round {round}");
                }
                Err(err) => panic!("round {round}: {err:?}"),
            }
        }
        assert_eq!(winners, 1, "round {round}");
    }
}

// File secrets are text end to end, so a key file may hold any character a
// Rust string can but NUL. Each must come back unchanged from either
// database.
#[tokio::test]
async fn file_secret_values_round_trip_every_character_but_nul() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);
    let mut value = (1_u32..0x80).filter_map(char::from_u32).collect::<String>();
    value.push_str("\u{80}\u{a0}\u{feff}é漢字\u{fffd}\u{ffff}\u{1f511}\u{10ffff}\r\n");
    value.push_str(&"-----BEGIN PRIVATE KEY-----\n".repeat(4096));

    store
        .set("/run/secrets/key.pem", &value, SecretType::File, None)
        .await
        .unwrap();

    let stored = store.get("/run/secrets/key.pem").await.unwrap().unwrap();
    assert!(stored.value == value, "the stored value changed");
    let snapshot = store.snapshot().await.unwrap();
    assert!(
        snapshot.file_secrets() == vec![("/run/secrets/key.pem".to_string(), value)],
        "the snapshot's value changed"
    );
}

// PostgreSQL rejects NUL in text and SQLite stores it, so the store refuses
// it on both before writing, naming the field and never the value.
#[tokio::test]
async fn nul_characters_are_rejected_before_writing() {
    let (_dir, database) = test_database().await;
    let store = secret_store(&database);
    store
        .set("KEPT", "before", SecretType::Token, Some("kept"))
        .await
        .unwrap();
    let write = |value: &str, description: Option<&str>| SecretStoreWrite {
        name:        "NEW".to_string(),
        value:       value.to_string(),
        secret_type: SecretType::Token,
        description: description.map(str::to_string),
    };

    for (result, field) in [
        (
            store
                .set("NEW", "hunter2\0", SecretType::Token, None)
                .await
                .map(|_| ()),
            "value",
        ),
        (
            store
                .set("NEW", "value", SecretType::Token, Some("hunter2\0"))
                .await
                .map(|_| ()),
            "description",
        ),
        (
            store
                .set("/run/key.pem", "hunter2\0", SecretType::File, None)
                .await
                .map(|_| ()),
            "value",
        ),
        (
            store
                .apply(&["KEPT".to_string()], &[write("hunter2\0", None)])
                .await,
            "value",
        ),
        (
            store.apply(&[], &[write("value", Some("hunter2\0"))]).await,
            "description",
        ),
        (
            store
                .replace_if_revision("KEPT", 1, "hunter2\0", SecretType::Token)
                .await
                .map(|_| ()),
            "value",
        ),
    ] {
        let error = result.expect_err("a NUL character must be rejected");
        assert!(
            matches!(&error, SecretStoreError::Nul(nul) if nul.field == field),
            "expected a NUL error on {field}, got {error:?}"
        );
        assert_eq!(
            error.to_string(),
            format!("{field} contains a NUL character")
        );
        assert!(!format!("{error:?}").contains("hunter2"));
    }

    assert!(store.get("NEW").await.unwrap().is_none());
    assert!(store.get("/run/key.pem").await.unwrap().is_none());
    let kept = store.get("KEPT").await.unwrap().unwrap();
    assert_eq!(kept.value, "before");
    assert_eq!(kept.revision, 1);
    assert!(matches!(
        store.remove("KEPT\0").await,
        Err(SecretStoreError::NotFound(_))
    ));
    // No stored name holds NUL, so lookups by one find nothing on either
    // database instead of PostgreSQL refusing the bound name.
    assert!(store.get("KEPT\0").await.unwrap().is_none());
    store.apply(&["KEPT\0".to_string()], &[]).await.unwrap();
    assert_eq!(store.get("KEPT").await.unwrap().unwrap().value, "before");
}

#[tokio::test]
async fn import_skips_entries_with_nul_characters_and_imports_the_rest() {
    let (dir, database) = test_database().await;
    let source = dir.path().join("secrets.json");
    let source_contents = r#"{
  "ALPHA": {
    "value": "fine",
    "type": "token",
    "created_at": "2026-07-11T12:00:00Z",
    "updated_at": "2026-07-11T12:00:00Z"
  },
  "BETA": {
    "value": "bad\u0000value",
    "type": "token",
    "created_at": "2026-07-11T12:00:00Z",
    "updated_at": "2026-07-11T12:00:00Z"
  },
  "/run/key.pem": {
    "value": "pem",
    "type": "file",
    "description": "bad\u0000description",
    "created_at": "2026-07-11T12:00:00Z",
    "updated_at": "2026-07-11T12:00:00Z"
  }
}"#;
    fs::write(&source, source_contents).await.unwrap();

    let report = import_legacy_json_once(&database, &source)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.imported_rows, 1);
    assert_eq!(report.skipped_rows, 2);
    assert_eq!(report.names, vec!["ALPHA"]);
    let store = secret_store(&database);
    assert_eq!(store.get("ALPHA").await.unwrap().unwrap().value, "fine");
    assert!(store.get("BETA").await.unwrap().is_none());
    assert!(store.get("/run/key.pem").await.unwrap().is_none());
    assert_eq!(
        fs::read_to_string(&report.backup_path).await.unwrap(),
        source_contents
    );
}

// A write that fails inside its transaction must roll back and return the
// connection to the pool: sqly closes the connection of a transaction
// dropped unfinished. A trigger makes every write fail after it begins.
#[tokio::test]
async fn failed_writes_roll_back_and_keep_their_connection() {
    let (dir, database) = test_database().await;
    let store = secret_store(&database);
    store
        .set("KEPT", "before", SecretType::Token, None)
        .await
        .unwrap();
    let (create_trigger, drop_trigger): (&[&'static str], &'static str) = if database.is_postgres()
    {
        (
            &[
                "CREATE FUNCTION reject_secret() RETURNS trigger LANGUAGE plpgsql \
                     AS 'BEGIN RAISE EXCEPTION ''rejected''; END'",
                "CREATE TRIGGER reject_secret BEFORE INSERT ON secrets \
                     FOR EACH ROW EXECUTE FUNCTION reject_secret()",
            ],
            "DROP TRIGGER reject_secret ON secrets",
        )
    } else {
        (
            &[
                "CREATE TRIGGER reject_secret BEFORE INSERT ON secrets \
                 BEGIN SELECT RAISE(ABORT, 'rejected'); END",
                "CREATE TEMP TABLE connection_marker (id INTEGER)",
            ],
            "DROP TRIGGER reject_secret",
        )
    };
    for sql in create_trigger {
        database.query(*sql).execute().await.unwrap();
    }
    let pids_before = connection_ids(&database).await;

    let source = dir.path().join("secrets.json");
    fs::write(
        &source,
        r#"{"LEGACY":{"value":"v","type":"token","created_at":"2026-07-11T12:00:00Z","updated_at":"2026-07-11T12:00:00Z"}}"#,
    )
    .await
    .unwrap();
    let write = SecretStoreWrite {
        name:        "NEW".to_string(),
        value:       "new".to_string(),
        secret_type: SecretType::Token,
        description: None,
    };
    assert!(
        store
            .set("NEW", "new", SecretType::Token, None)
            .await
            .is_err()
    );
    assert!(store.apply(&["KEPT".to_string()], &[write]).await.is_err());
    assert!(import_legacy_json_once(&database, &source).await.is_err());

    assert_eq!(connection_ids(&database).await, pids_before);
    database.query(drop_trigger).execute().await.unwrap();
    let names = store
        .list()
        .await
        .unwrap()
        .into_iter()
        .map(|secret| secret.name)
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["KEPT"], "the failed writes must leave nothing");
    assert!(source.exists(), "a failed import must keep the legacy file");
}

/// Identifies the pooled connections, so a closed one shows up as a change:
/// on PostgreSQL the backend PIDs of the whole default pool of five, held at
/// once; on SQLite, whose fixture has one connection, whether the TEMP table
/// `connection_marker`, which dies with its connection, still exists.
async fn connection_ids(database: &TestDatabase) -> BTreeSet<i64> {
    if !database.is_postgres() {
        let markers: i64 = database
            .query(
                "SELECT COUNT(*) AS count FROM sqlite_temp_master \
                 WHERE name = 'connection_marker'",
            )
            .fetch_one()
            .await
            .unwrap()
            .try_get("count")
            .unwrap();
        return BTreeSet::from([markers]);
    }
    let mut ids = BTreeSet::new();
    let mut transactions = Vec::new();
    for _ in 0..5 {
        let mut transaction = database.begin_write().await.unwrap();
        let id: i64 = transaction
            .query("SELECT pg_backend_pid()::BIGINT AS pid")
            .fetch_one()
            .await
            .unwrap()
            .try_get("pid")
            .unwrap();
        ids.insert(id);
        transactions.push(transaction);
    }
    for transaction in transactions {
        transaction.rollback().await.unwrap();
    }
    ids
}

#[test]
fn debug_redacts_secret_value() {
    let timestamp = Utc.with_ymd_and_hms(2026, 7, 11, 12, 0, 0).unwrap();
    let entry = SecretEntry {
        value:       "do-not-print".to_string(),
        secret_type: SecretType::Token,
        description: None,
        created_at:  timestamp,
        updated_at:  timestamp,
        revision:    1,
    };

    let rendered = format!("{entry:?}");
    assert!(!rendered.contains("do-not-print"));
    assert!(rendered.contains("[REDACTED]"));
}
