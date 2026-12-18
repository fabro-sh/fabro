use std::path::{Path, PathBuf};

use fabro_db::test_support::TestDatabase;
use fabro_variable::{Error, VariableStore, import_legacy_json_once};
use tokio::fs;
use tokio::task::JoinSet;

/// A store on the database `TestDatabase::new` picks, SQLite or PostgreSQL,
/// and a directory for legacy files to import.
struct TestStore {
    dir:   tempfile::TempDir,
    db:    TestDatabase,
    store: VariableStore,
}

async fn test_store() -> anyhow::Result<TestStore> {
    let dir = tempfile::tempdir()?;
    let db = TestDatabase::new().await;
    let store = VariableStore::new((*db).clone());
    Ok(TestStore { dir, db, store })
}

#[tokio::test]
async fn new_store_lists_empty_database() -> anyhow::Result<()> {
    let test = test_store().await?;

    assert!(test.store.list().await?.is_empty());

    Ok(())
}

#[tokio::test]
async fn set_get_list_and_reopen_variables() -> anyhow::Result<()> {
    let test = test_store().await?;

    let first = test
        .store
        .set("ZETA", "last", Some("Last variable"))
        .await?;
    let second = test.store.set("ALPHA", "", None).await?;

    assert_eq!(first.name, "ZETA");
    assert_eq!(first.value, "last");
    assert_eq!(first.description.as_deref(), Some("Last variable"));
    assert_eq!(second.value, "");
    assert_eq!(test.store.get("ZETA").await?.unwrap().value, "last");
    assert_eq!(
        test.store
            .list()
            .await?
            .into_iter()
            .map(|variable| variable.name)
            .collect::<Vec<_>>(),
        vec!["ALPHA", "ZETA"]
    );

    let reopened = VariableStore::new((*test.db).clone());
    assert_eq!(reopened.get("ALPHA").await?.unwrap().value, "");
    assert_eq!(
        reopened.get("ZETA").await?.unwrap().description.as_deref(),
        Some("Last variable")
    );

    Ok(())
}

#[tokio::test]
async fn upsert_preserves_description_when_omitted_and_updates_when_present() -> anyhow::Result<()>
{
    let test = test_store().await?;

    let created = test
        .store
        .set("DEPLOY_ENV", "staging", Some("Deployment target"))
        .await?;
    let preserved = test.store.set("DEPLOY_ENV", "production", None).await?;
    let updated = test
        .store
        .set("DEPLOY_ENV", "preview", Some("Preview target"))
        .await?;

    assert_eq!(preserved.created_at, created.created_at);
    assert_eq!(preserved.description.as_deref(), Some("Deployment target"));
    assert_eq!(updated.description.as_deref(), Some("Preview target"));
    assert!(updated.updated_at >= preserved.updated_at);

    Ok(())
}

// Writers that omit the description must never restore one they read before
// a concurrent writer replaced it. SQLite fixtures have one connection, so
// the writers only interleave on PostgreSQL.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn omitted_description_survives_a_concurrent_description_change() -> anyhow::Result<()> {
    let test = test_store().await?;

    for round in 0..20 {
        test.store.set("RACE", "value", Some("old")).await?;
        let new_description = format!("new {round}");
        let mut writers = JoinSet::new();
        for writer in 0..8 {
            let store = test.store.clone();
            let description = (writer == 4).then(|| new_description.clone());
            writers.spawn(async move {
                store
                    .set("RACE", "value", description.as_deref())
                    .await
                    .map(|_| ())
            });
        }
        while let Some(result) = writers.join_next().await {
            result??;
        }

        let stored = test.store.get("RACE").await?.unwrap();
        assert_eq!(stored.description, Some(new_description), "round {round}");
    }

    Ok(())
}

#[tokio::test]
async fn update_existing_preserves_description_and_reports_missing() -> anyhow::Result<()> {
    let test = test_store().await?;

    let created = test
        .store
        .set("DEPLOY_ENV", "staging", Some("Deployment target"))
        .await?;
    let updated = test
        .store
        .update_existing("DEPLOY_ENV", "production", None)
        .await?;

    assert_eq!(updated.created_at, created.created_at);
    assert_eq!(updated.value, "production");
    assert_eq!(updated.description.as_deref(), Some("Deployment target"));
    assert!(matches!(
        test.store.update_existing("MISSING", "value", None).await,
        Err(Error::NotFound(name)) if name == "MISSING"
    ));

    Ok(())
}

#[tokio::test]
async fn remove_deletes_variable_and_reports_missing() -> anyhow::Result<()> {
    let test = test_store().await?;
    test.store.set("DEPLOY_ENV", "staging", None).await?;

    test.store.remove("DEPLOY_ENV").await?;

    assert!(test.store.get("DEPLOY_ENV").await?.is_none());
    assert!(matches!(
        test.store.remove("DEPLOY_ENV").await,
        Err(Error::NotFound(name)) if name == "DEPLOY_ENV"
    ));

    Ok(())
}

#[tokio::test]
async fn env_style_names_are_required() -> anyhow::Result<()> {
    let test = test_store().await?;

    for invalid in ["", "1BAD", "bad-name", "BAD.NAME"] {
        assert!(matches!(
            test.store.set(invalid, "value", None).await,
            Err(Error::InvalidName(name)) if name == invalid
        ));
    }

    test.store.set("_OK", "value", None).await?;
    test.store.set("OK_123", "value", None).await?;

    Ok(())
}

// PostgreSQL rejects NUL in text and SQLite stores it, so the store refuses
// it on both before writing.
#[tokio::test]
async fn nul_characters_are_rejected_before_writing() -> anyhow::Result<()> {
    let test = test_store().await?;
    test.store
        .set("KEPT", "before", Some("Kept description"))
        .await?;

    for (result, field) in [
        (test.store.set("NEW", "a\0b", None).await, "value"),
        (
            test.store.set("NEW", "value", Some("\0")).await,
            "description",
        ),
        (
            test.store.update_existing("KEPT", "after\0", None).await,
            "value",
        ),
        (
            test.store
                .update_existing("KEPT", "after", Some("x\0"))
                .await,
            "description",
        ),
    ] {
        let error = result.expect_err("a NUL character must be rejected");
        assert!(
            matches!(&error, Error::Nul(nul) if nul.field == field),
            "expected a NUL error on {field}, got {error:?}"
        );
    }

    assert!(test.store.get("NEW").await?.is_none());
    let kept = test.store.get("KEPT").await?.unwrap();
    assert_eq!(kept.value, "before");
    assert_eq!(kept.description.as_deref(), Some("Kept description"));

    Ok(())
}

#[tokio::test]
async fn import_skips_entries_with_nul_characters_and_imports_the_rest() -> anyhow::Result<()> {
    let test = test_store().await?;
    test.store.set("EXISTING", "kept", None).await?;
    let source = test.dir.path().join("variables.json");
    let source_contents = r#"{
  "ALPHA": {
    "value": "fine",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "BETA": {
    "value": "bad\u0000value",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "EXISTING": {
    "value": "stale",
    "description": "stale\u0000description",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "GAMMA": {
    "value": "also fine",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  }
}"#;
    fs::write(&source, source_contents).await?;

    let report = import_legacy_json_once(&test.db, &source)
        .await?
        .expect("existing legacy file should report import");

    assert_eq!(report.imported_rows, 2);
    assert_eq!(report.skipped_rows, 2);
    assert_eq!(report.variable_names, vec!["ALPHA", "GAMMA"]);
    assert!(test.store.get("BETA").await?.is_none());
    assert_eq!(test.store.get("EXISTING").await?.unwrap().value, "kept");
    assert!(!source.exists());
    assert_eq!(
        fs::read_to_string(&report.backup_path).await?,
        source_contents
    );

    Ok(())
}

#[tokio::test]
async fn value_map_snapshots_values_only() -> anyhow::Result<()> {
    let test = test_store().await?;
    test.store
        .set("DEPLOY_ENV", "staging", Some("Deployment target"))
        .await?;

    let values = test.store.value_map().await?;

    assert_eq!(
        values.get("DEPLOY_ENV").map(String::as_str),
        Some("staging")
    );

    Ok(())
}

#[tokio::test]
async fn import_missing_legacy_file_is_noop() -> anyhow::Result<()> {
    let test = test_store().await?;
    let source = test.dir.path().join("variables.json");

    let report = import_legacy_json_once(&test.db, &source).await?;

    assert!(report.is_none());
    assert!(test.store.list().await?.is_empty());

    Ok(())
}

#[tokio::test]
async fn import_valid_legacy_json_imports_rows_and_renames_source() -> anyhow::Result<()> {
    let test = test_store().await?;
    let source = test.dir.path().join("variables.json");
    let source_contents = r#"{
  "ALPHA": {
    "value": "first",
    "description": "Alpha variable",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "EMPTY": {
    "value": "",
    "created_at": "2026-06-30T10:02:00Z",
    "updated_at": "2026-06-30T10:03:00Z"
  }
}"#;
    fs::write(&source, source_contents).await?;

    let report = import_legacy_json_once(&test.db, &source)
        .await?
        .expect("existing legacy file should report import");

    assert_eq!(report.imported_rows, 2);
    assert_eq!(report.skipped_rows, 0);
    assert_eq!(report.variable_names, vec!["ALPHA", "EMPTY"]);
    assert_eq!(test.store.get("ALPHA").await?.unwrap().value, "first");
    assert_eq!(
        test.store
            .get("ALPHA")
            .await?
            .unwrap()
            .description
            .as_deref(),
        Some("Alpha variable")
    );
    assert_eq!(test.store.get("EMPTY").await?.unwrap().value, "");
    assert!(!source.exists());
    assert_eq!(
        fs::read_to_string(&report.backup_path).await?,
        source_contents
    );
    assert_eq!(legacy_backups(test.dir.path()).await?, vec![
        report.backup_path
    ]);

    Ok(())
}

#[tokio::test]
async fn import_empty_legacy_json_still_renames_source() -> anyhow::Result<()> {
    let test = test_store().await?;
    let source = test.dir.path().join("variables.json");
    fs::write(&source, "{}").await?;

    let report = import_legacy_json_once(&test.db, &source)
        .await?
        .expect("existing empty legacy file should report import");

    assert_eq!(report.imported_rows, 0);
    assert_eq!(report.skipped_rows, 0);
    assert!(report.variable_names.is_empty());
    assert!(!source.exists());
    assert_eq!(fs::read_to_string(&report.backup_path).await?, "{}");

    Ok(())
}

#[tokio::test]
async fn import_second_run_is_noop_after_source_was_renamed() -> anyhow::Result<()> {
    let test = test_store().await?;
    let source = test.dir.path().join("variables.json");
    fs::write(
        &source,
        r#"{
  "ALPHA": {
    "value": "first",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  }
}"#,
    )
    .await?;

    let first = import_legacy_json_once(&test.db, &source).await?;
    let second = import_legacy_json_once(&test.db, &source).await?;

    assert!(first.is_some());
    assert!(second.is_none());
    assert_eq!(test.store.list().await?.len(), 1);
    assert!(!source.exists());
    assert_eq!(legacy_backups(test.dir.path()).await?.len(), 1);

    Ok(())
}

#[tokio::test]
async fn import_preserves_existing_values_and_imports_new_names() -> anyhow::Result<()> {
    let test = test_store().await?;
    test.store.set("CURRENT", "database wins", None).await?;
    let source = test.dir.path().join("variables.json");
    fs::write(
        &source,
        r#"{
  "CURRENT": {
    "value": "file loses",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "LEGACY": {
    "value": "file imports",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  }
}"#,
    )
    .await?;

    let report = import_legacy_json_once(&test.db, &source)
        .await?
        .expect("existing legacy file should report import");

    assert_eq!(report.imported_rows, 1);
    assert_eq!(report.skipped_rows, 1);
    assert_eq!(report.variable_names, vec!["LEGACY"]);
    assert_eq!(
        test.store.get("CURRENT").await?.unwrap().value,
        "database wins"
    );
    assert_eq!(
        test.store.get("LEGACY").await?.unwrap().value,
        "file imports"
    );
    assert!(!source.exists());
    assert_eq!(
        fs::read_to_string(&report.backup_path).await?,
        r#"{
  "CURRENT": {
    "value": "file loses",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  },
  "LEGACY": {
    "value": "file imports",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  }
}"#
    );

    Ok(())
}

#[tokio::test]
async fn import_invalid_json_or_name_fails_when_database_is_empty() -> anyhow::Result<()> {
    let invalid_json = test_store().await?;
    let invalid_json_source = invalid_json.dir.path().join("variables.json");
    fs::write(&invalid_json_source, "not json").await?;

    let error = import_legacy_json_once(&invalid_json.db, &invalid_json_source)
        .await
        .expect_err("invalid JSON should fail import");
    assert!(
        error
            .to_string()
            .contains(&invalid_json_source.display().to_string())
    );
    assert!(invalid_json_source.exists());
    assert!(legacy_backups(invalid_json.dir.path()).await?.is_empty());

    let invalid_name = test_store().await?;
    let invalid_name_source = invalid_name.dir.path().join("variables.json");
    fs::write(
        &invalid_name_source,
        r#"{
  "BAD-NAME": {
    "value": "secret-ish value must not be in errors",
    "created_at": "2026-06-30T10:00:00Z",
    "updated_at": "2026-06-30T10:01:00Z"
  }
}"#,
    )
    .await?;

    let error = import_legacy_json_once(&invalid_name.db, &invalid_name_source)
        .await
        .expect_err("invalid name should fail import");
    let message = error.to_string();
    assert!(message.contains(&invalid_name_source.display().to_string()));
    assert!(message.contains("BAD-NAME"));
    assert!(!message.contains("secret-ish value"));
    assert!(invalid_name_source.exists());
    assert!(legacy_backups(invalid_name.dir.path()).await?.is_empty());

    Ok(())
}

async fn legacy_backups(dir: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let mut entries = fs::read_dir(dir).await?;
    let mut backups = Vec::new();
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if file_name.starts_with("variables.json.imported-")
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("bak"))
        {
            backups.push(path);
        }
    }
    backups.sort();
    Ok(backups)
}
