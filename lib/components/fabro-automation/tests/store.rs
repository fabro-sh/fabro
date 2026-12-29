#![expect(
    clippy::unwrap_used,
    reason = "automation-store integration tests use panic-on-failure fixture setup"
)]

use std::path::Path;

use fabro_automation::{
    ApiTrigger, AutomationDraft, AutomationGitWorkflowSource, AutomationId, AutomationReplace,
    AutomationRevision, AutomationStore, AutomationStoreError, AutomationTrigger,
    AutomationTriggerId, ScheduleTrigger,
};
use fabro_db::test_support::TestDatabase;
use fabro_types::{GitRunTarget, RunTarget};
use sqly::{Database, Sql};
use tokio::fs;

/// A fresh database with a `default` environment, and a directory for legacy
/// files.
async fn test_database() -> (tempfile::TempDir, TestDatabase) {
    let database = TestDatabase::new().await;
    insert_environment(&database, "default", "docker").await;
    (tempfile::tempdir().unwrap(), database)
}

fn target() -> RunTarget {
    RunTarget::Git(GitRunTarget {
        repo:   "fabro-sh/fabro".to_string(),
        branch: "main".to_string(),
        tag:    None,
        sha:    None,
    })
}

fn schedule(id: &str, expression: &str, enabled: bool) -> AutomationTrigger {
    AutomationTrigger::Schedule(ScheduleTrigger {
        id: AutomationTriggerId::new(id).unwrap(),
        enabled,
        expression: expression.to_string(),
    })
}

fn workflow_source(
    branch: &str,
    tag: Option<&str>,
    sha: Option<&str>,
) -> AutomationGitWorkflowSource {
    AutomationGitWorkflowSource {
        repo:   "fabro-sh/workflows".to_string(),
        branch: branch.to_string(),
        tag:    tag.map(str::to_string),
        sha:    sha.map(str::to_string),
    }
}

fn draft(id: &str, api_enabled: bool) -> AutomationDraft {
    AutomationDraft {
        id:              AutomationId::new(id).unwrap(),
        name:            "Nightly".to_string(),
        description:     Some("Runs every night".to_string()),
        environment_id:  Some("default".to_string()),
        target:          target(),
        workflow:        "release".to_string(),
        workflow_source: None,
        triggers:        vec![
            schedule("z-last", "0 2 * * *", false),
            AutomationTrigger::Api(ApiTrigger {
                id:      AutomationTriggerId::new("custom-api-id").unwrap(),
                enabled: api_enabled,
            }),
            schedule("a-first", "0 1 * * *", true),
        ],
    }
}

fn replacement(name: &str, expression: &str) -> AutomationReplace {
    AutomationReplace {
        name:            name.to_string(),
        description:     None,
        environment_id:  Some("default".to_string()),
        target:          target(),
        workflow:        "release".to_string(),
        workflow_source: None,
        triggers:        vec![
            schedule("nightly", expression, true),
            AutomationTrigger::Api(ApiTrigger {
                id:      AutomationTriggerId::new("api").unwrap(),
                enabled: true,
            }),
        ],
    }
}

fn trigger_ids(automation: &fabro_automation::Automation) -> Vec<&str> {
    automation
        .triggers
        .iter()
        .map(|trigger| trigger.id().as_str())
        .collect()
}

#[tokio::test]
async fn crud_normalizes_api_and_schedule_order() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());

    let created = store.create(draft("nightly", true)).await.unwrap();
    assert_eq!(created.environment_id.as_deref(), Some("default"));
    assert_eq!(trigger_ids(&created), vec!["manual", "a-first", "z-last"]);
    assert!(created.enabled_api_trigger().is_some());

    let fetched = store.get(&created.id).await.unwrap().unwrap();
    assert_eq!(fetched, created);
    assert_eq!(store.list().await.unwrap(), vec![created.clone()]);

    let replaced = store
        .replace(
            &created.id,
            &created.revision,
            replacement("Updated", "30 4 * * *"),
        )
        .await
        .unwrap();
    assert_ne!(replaced.revision, created.revision);
    assert_eq!(replaced.name, "Updated");

    store
        .delete(&replaced.id, &replaced.revision)
        .await
        .unwrap();
    assert!(store.get(&replaced.id).await.unwrap().is_none());
}

#[tokio::test]
async fn create_requires_an_environment_and_environment_changes_revision() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let mut missing = draft("missing", true);
    missing.environment_id = None;

    let error = store.create(missing).await.unwrap_err();
    assert!(matches!(error, AutomationStoreError::Validation { .. }));

    let created = store.create(draft("nightly", true)).await.unwrap();
    insert_environment(&database, "daytona-smoke", "daytona").await;
    let mut update = replacement("Nightly", "0 1 * * *");
    update.environment_id = Some("daytona-smoke".to_string());
    let replaced = store
        .replace(&created.id, &created.revision, update)
        .await
        .unwrap();

    assert_eq!(replaced.environment_id.as_deref(), Some("daytona-smoke"));
    assert_ne!(replaced.revision, created.revision);

    store
        .set_last_error(&replaced.id, Some("environment unavailable"))
        .await
        .unwrap();
    let failed = store.get(&replaced.id).await.unwrap().unwrap();
    assert_eq!(
        failed.last_error.as_deref(),
        Some("environment unavailable")
    );
    assert_eq!(failed.revision, replaced.revision);

    store.set_last_error(&replaced.id, None).await.unwrap();
    assert_eq!(
        store.get(&replaced.id).await.unwrap().unwrap().last_error,
        None,
    );
}

#[tokio::test]
async fn legacy_environment_backfill_prefers_default_then_a_single_compatible_environment() {
    let (_dir, database) = test_database().await;
    insert_incomplete_automation(&database, "with-default").await;
    insert_environment(&database, "daytona-smoke", "daytona").await;

    let report = fabro_automation::backfill_environment_selectors(&database)
        .await
        .unwrap();
    let store = AutomationStore::new((*database).clone());
    let migrated = store
        .get(&AutomationId::new("with-default").unwrap())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.updated_rows, 1);
    assert_eq!(report.environment_id.as_deref(), Some("default"));
    assert_eq!(migrated.environment_id.as_deref(), Some("default"));
    assert_ne!(migrated.revision.as_str(), &"a".repeat(64));

    database
        .query("DELETE FROM automations WHERE id = 'with-default'")
        .execute()
        .await
        .unwrap();
    database
        .query("DELETE FROM environments WHERE id = 'default'")
        .execute()
        .await
        .unwrap();
    insert_incomplete_automation(&database, "single").await;
    let report = fabro_automation::backfill_environment_selectors(&database)
        .await
        .unwrap();
    let migrated = store
        .get(&AutomationId::new("single").unwrap())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.environment_id.as_deref(), Some("daytona-smoke"));
    assert_eq!(migrated.environment_id.as_deref(), Some("daytona-smoke"));
}

#[tokio::test]
async fn legacy_environment_backfill_skips_stored_nul_and_updates_other_rows() {
    // Only SQLite can contain text with a NUL from an older release.
    let database = TestDatabase::sqlite().await;
    insert_environment(&database, "default", "docker").await;
    insert_incomplete_automation(&database, "legacy").await;
    insert_incomplete_automation(&database, "valid").await;
    database
        .query("UPDATE automations SET description = $1 WHERE id = 'legacy'")
        .bind("old\0description")
        .execute()
        .await
        .unwrap();

    let store = AutomationStore::new((*database).clone());
    let legacy = AutomationId::new("legacy").unwrap();
    let original = store.get(&legacy).await.unwrap().unwrap();
    let report = fabro_automation::backfill_environment_selectors(&database)
        .await
        .unwrap();

    assert_eq!(report.updated_rows, 1);
    assert_eq!(store.get(&legacy).await.unwrap().unwrap(), original);
    let valid = store
        .get(&AutomationId::new("valid").unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(valid.environment_id.as_deref(), Some("default"));
}

#[tokio::test]
async fn legacy_environment_backfill_leaves_ambiguous_or_empty_catalogs_incomplete() {
    let (_dir, database) = test_database().await;
    database
        .query("DELETE FROM environments WHERE id = 'default'")
        .execute()
        .await
        .unwrap();
    insert_incomplete_automation(&database, "empty").await;

    let empty = fabro_automation::backfill_environment_selectors(&database)
        .await
        .unwrap();
    assert_eq!(empty.updated_rows, 0);
    assert_eq!(empty.environment_id, None);

    insert_environment(&database, "docker-one", "docker").await;
    insert_environment(&database, "daytona-two", "daytona").await;
    insert_incomplete_automation(&database, "ambiguous").await;
    let ambiguous = fabro_automation::backfill_environment_selectors(&database)
        .await
        .unwrap();
    let store = AutomationStore::new((*database).clone());

    assert_eq!(ambiguous.updated_rows, 0);
    assert_eq!(ambiguous.environment_id, None);
    assert_eq!(
        store
            .get(&AutomationId::new("ambiguous").unwrap())
            .await
            .unwrap()
            .unwrap()
            .environment_id,
        None,
    );
}

async fn insert_incomplete_automation(db: &Database, id: &str) {
    db.query(
        r"
        INSERT INTO automations (
            id, revision, name, api_enabled, target_repository, target_branch,
            target_tag, target_sha, target_workflow, environment_id
        ) VALUES ($1, $2, 'Legacy', $3, 'fabro-sh/fabro', 'main', NULL, NULL, 'release', NULL)
        ",
    )
    .bind(id)
    .bind("a".repeat(64))
    .bind(true)
    .execute()
    .await
    .unwrap();
}

async fn insert_environment(db: &Database, id: &str, provider: &str) {
    db.query(
        r"
        INSERT INTO environments (
            id, revision, provider, network_mode,
            lifecycle_preserve, lifecycle_stop_on_terminal
        ) VALUES ($1, $2, $3, 'allow_all', $4, $5)
        ",
    )
    .bind(id)
    .bind("b".repeat(64))
    .bind(provider)
    .bind(false)
    .bind(true)
    .execute()
    .await
    .unwrap();
}

#[tokio::test]
async fn crud_round_trips_workflow_source_selectors_and_clears_to_omission() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());

    for (index, source) in [
        workflow_source("main", None, None),
        workflow_source("main", Some("release/v1"), None),
        workflow_source(
            "context-only",
            Some("release/v1"),
            Some("ABCDEF0123456789ABCDEF0123456789ABCDEF01"),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let id = format!("source-{index}");
        let mut value = draft(&id, true);
        value.workflow_source = Some(source);
        let created = store.create(value).await.unwrap();
        assert_eq!(
            created
                .workflow_source
                .as_ref()
                .and_then(|source| source.sha.as_deref()),
            (index == 2).then_some("abcdef0123456789abcdef0123456789abcdef01")
        );
        assert_eq!(store.get(&created.id).await.unwrap(), Some(created.clone()));

        let mut cleared = replacement("Cleared", "30 4 * * *");
        cleared.workflow_source = None;
        let replaced = store
            .replace(&created.id, &created.revision, cleared)
            .await
            .unwrap();
        assert_eq!(replaced.workflow_source, None);
        let columns = database
            .query(
                "SELECT workflow_source_repository, workflow_source_branch, workflow_source_tag, \
                 workflow_source_sha \
                 FROM automations WHERE id = $1",
            )
            .bind(created.id.as_str())
            .fetch_one()
            .await
            .unwrap();
        assert_eq!(
            columns
                .try_get::<Option<String>>("workflow_source_repository")
                .unwrap(),
            None
        );
        assert_eq!(
            columns
                .try_get::<Option<String>>("workflow_source_branch")
                .unwrap(),
            None
        );
        assert_eq!(
            columns
                .try_get::<Option<String>>("workflow_source_tag")
                .unwrap(),
            None
        );
        assert_eq!(
            columns
                .try_get::<Option<String>>("workflow_source_sha")
                .unwrap(),
            None
        );
    }

    assert_eq!(store.list().await.unwrap().len(), 3);
}

#[tokio::test]
async fn corrupt_workflow_source_rows_are_rejected_as_stored_shape_errors() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let partial = store.create(draft("partial", true)).await.unwrap();
    let orphan = store.create(draft("orphan", true)).await.unwrap();

    database
        .query(Sql::dialects(
            "DROP TRIGGER automation_workflow_source_all_or_none_update",
            "ALTER TABLE automations DROP CONSTRAINT automation_workflow_source_all_or_none",
        ))
        .execute()
        .await
        .unwrap();
    database
        .query(
            "UPDATE automations SET workflow_source_repository = 'fabro-sh/workflows' WHERE id = $1",
        )
        .bind(partial.id.as_str())
        .execute()
        .await
        .unwrap();
    database
        .query("UPDATE automations SET workflow_source_tag = 'v1' WHERE id = $1")
        .bind(orphan.id.as_str())
        .execute()
        .await
        .unwrap();

    assert!(matches!(
        store.get(&partial.id).await.unwrap_err(),
        AutomationStoreError::StoredWorkflowSourceShape { .. }
    ));
    assert!(matches!(
        store.get(&orphan.id).await.unwrap_err(),
        AutomationStoreError::StoredWorkflowSourceShape { .. }
    ));
}

#[tokio::test]
async fn duplicate_create_keeps_pooled_connection_alive() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    store.create(draft("nightly", true)).await.unwrap();
    // The in-memory SQLite fixture has one connection, and a TEMP table lives
    // only as long as that connection.
    if !database.is_postgres() {
        database
            .query("CREATE TEMP TABLE connection_marker (id INTEGER)")
            .execute()
            .await
            .unwrap();
    }
    let before = postgres_backend_pids(&database).await;

    let err = store.create(draft("nightly", true)).await.unwrap_err();
    assert!(matches!(err, AutomationStoreError::AlreadyExists { .. }));

    let message = "a duplicate create must return its connection to the pool instead of closing it";
    assert_eq!(postgres_backend_pids(&database).await, before, "{message}");
    if !database.is_postgres() {
        let marked = database
            .query("SELECT 1 AS found FROM sqlite_temp_master WHERE name = 'connection_marker'")
            .fetch_optional()
            .await
            .unwrap()
            .is_some();
        assert!(marked, "{message}");
    }
}

/// The backend PIDs of all five connections of the default pool, held at
/// once, so a closed connection shows up as a new PID; empty on SQLite.
async fn postgres_backend_pids(database: &TestDatabase) -> Vec<i32> {
    if !database.is_postgres() {
        return Vec::new();
    }
    let mut transactions = Vec::new();
    let mut pids = Vec::new();
    for _ in 0..5 {
        let mut transaction = database.begin_write().await.unwrap();
        pids.push(
            transaction
                .query("SELECT pg_backend_pid() AS pid")
                .fetch_one()
                .await
                .unwrap()
                .try_get::<i32>("pid")
                .unwrap(),
        );
        transactions.push(transaction);
    }
    for transaction in transactions {
        transaction.rollback().await.unwrap();
    }
    pids.sort_unstable();
    pids
}

#[tokio::test]
async fn disabled_api_trigger_normalizes_to_absent() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());

    let created = store.create(draft("nightly", false)).await.unwrap();

    assert!(created.enabled_api_trigger().is_none());
    assert_eq!(trigger_ids(&created), vec!["a-first", "z-last"]);
    assert_eq!(store.get(&created.id).await.unwrap().unwrap(), created);
}

#[tokio::test]
async fn equivalent_trigger_orders_have_the_same_revision() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let first = store.create(draft("first", true)).await.unwrap();
    let mut reordered = draft("second", true);
    reordered.triggers.reverse();

    let second = store.create(reordered).await.unwrap();

    assert_eq!(first.revision, second.revision);
}

#[tokio::test]
async fn create_conflict_and_conditional_delete_errors_are_typed() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let created = store.create(draft("nightly", true)).await.unwrap();

    let duplicate = store.create(draft("nightly", true)).await.unwrap_err();
    assert!(matches!(
        duplicate,
        AutomationStoreError::AlreadyExists { .. }
    ));

    let mut revision_source = draft("revision-source", true);
    revision_source.name = "Different revision".to_string();
    let stale_revision = store.create(revision_source).await.unwrap().revision;
    let stale = store
        .delete(&created.id, &stale_revision)
        .await
        .unwrap_err();
    assert!(matches!(stale, AutomationStoreError::StaleRevision { .. }));

    let missing = AutomationId::new("missing").unwrap();
    let not_found = store.delete(&missing, &stale_revision).await.unwrap_err();
    assert!(matches!(not_found, AutomationStoreError::NotFound { .. }));
}

#[tokio::test]
async fn independent_pools_observe_writes_and_revision_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fabro.sqlite3");
    let first_database = fabro_db::Database::connect(&path).await.unwrap();
    first_database.migrate().await.unwrap();
    insert_environment(first_database.sqly(), "default", "docker").await;
    let second_database = fabro_db::Database::connect(&path).await.unwrap();
    second_database.migrate().await.unwrap();
    let first = AutomationStore::new(first_database.sqly().clone());
    let second = AutomationStore::new(second_database.sqly().clone());

    let created = first.create(draft("nightly", true)).await.unwrap();
    assert_eq!(second.get(&created.id).await.unwrap().unwrap(), created);

    let replaced = second
        .replace(
            &created.id,
            &created.revision,
            replacement("Winner", "0 5 * * *"),
        )
        .await
        .unwrap();
    let err = first
        .replace(
            &created.id,
            &created.revision,
            replacement("Loser", "0 6 * * *"),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AutomationStoreError::StaleRevision {
        actual,
        ..
    } if actual == replaced.revision));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_replaces_of_one_revision_let_exactly_one_win() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    for round in 0..10 {
        let id = format!("race-{round}");
        let created = store.create(draft(&id, true)).await.unwrap();
        let writers = (0..8)
            .map(|writer| {
                let store = store.clone();
                let created = created.clone();
                tokio::spawn(async move {
                    store
                        .replace(
                            &created.id,
                            &created.revision,
                            replacement(&format!("Writer {writer}"), &format!("{writer} 4 * * *")),
                        )
                        .await
                })
            })
            .collect::<Vec<_>>();
        let mut winners = Vec::new();
        for writer in writers {
            match writer.await.unwrap() {
                Ok(automation) => winners.push(automation),
                Err(AutomationStoreError::StaleRevision { .. }) => {}
                Err(err) => panic!("a losing replace should be stale, got {err:?}"),
            }
        }

        assert_eq!(winners.len(), 1, "round {round}");
        assert_eq!(
            store.get(&created.id).await.unwrap(),
            Some(winners.remove(0))
        );
    }
}

#[tokio::test]
async fn nul_characters_are_rejected_before_writing() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let mut nul_name = draft("nul", true);
    nul_name.name = "Night\0ly".to_string();
    let err = store.create(nul_name).await.unwrap_err();
    assert_eq!(err.to_string(), "name contains a NUL character");

    let created = store.create(draft("nul", true)).await.unwrap();
    let mut nul_description = replacement("Nightly", "0 4 * * *");
    nul_description.description = Some("a\0b".to_string());
    let err = store
        .replace(&created.id, &created.revision, nul_description)
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "description contains a NUL character");

    let err = store
        .set_last_error(&created.id, Some("failed\0"))
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "last_error contains a NUL character");
    assert_eq!(store.list().await.unwrap(), vec![created]);
}

#[tokio::test]
async fn legacy_import_skips_automations_with_nul_characters_and_imports_the_rest() {
    let (dir, database) = test_database().await;
    let source_dir = dir.path().join("automations");
    fs::create_dir_all(&source_dir).await.unwrap();
    write_legacy_automation(&source_dir, "clean", "Clean").await;
    write_legacy_automation(&source_dir, "nul", "Nul\\u0000").await;

    let report = fabro_automation::import_legacy_directory_once(&database, &source_dir)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.names, vec!["clean"]);
    assert_eq!(report.skipped_rows, 1);
    assert!(report.backup_path.join("nul.toml").exists());
    let ids = AutomationStore::new((*database).clone())
        .list()
        .await
        .unwrap()
        .into_iter()
        .map(|automation| automation.id.to_string())
        .collect::<Vec<_>>();
    assert_eq!(ids, vec!["clean"]);
}

#[tokio::test]
async fn failed_schedule_insert_rolls_back_parent_replace() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let created = store.create(draft("nightly", true)).await.unwrap();
    database
        .query(Sql::dialects(
            r"
            CREATE TRIGGER reject_blocked_schedule
            BEFORE INSERT ON automation_triggers
            WHEN NEW.id = 'blocked'
            BEGIN
                SELECT RAISE(ABORT, 'blocked schedule');
            END
            ",
            "ALTER TABLE automation_triggers
             ADD CONSTRAINT reject_blocked_schedule CHECK (id <> 'blocked')",
        ))
        .execute()
        .await
        .unwrap();
    let replacement = AutomationReplace {
        name:            "Should roll back".to_string(),
        description:     None,
        environment_id:  Some("default".to_string()),
        target:          target(),
        workflow:        "release".to_string(),
        workflow_source: None,
        triggers:        vec![schedule("blocked", "0 7 * * *", true)],
    };

    let err = store
        .replace(&created.id, &created.revision, replacement)
        .await
        .unwrap_err();

    assert!(matches!(err, AutomationStoreError::Db { .. }));
    assert_eq!(store.get(&created.id).await.unwrap().unwrap(), created);
}

#[tokio::test]
async fn invalid_stored_schedule_is_rejected_on_read() {
    let (_dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    let created = store.create(draft("nightly", true)).await.unwrap();
    database
        .query("UPDATE automation_triggers SET expression = 'not cron' WHERE automation_id = $1")
        .bind(created.id.as_str())
        .execute()
        .await
        .unwrap();

    let err = store.get(&created.id).await.unwrap_err();

    assert!(matches!(err, AutomationStoreError::StoredValidation { .. }));
}

#[tokio::test]
async fn legacy_import_is_transactional_and_sql_wins() {
    let (dir, database) = test_database().await;
    let store = AutomationStore::new((*database).clone());
    store.create(draft("existing", true)).await.unwrap();
    let source_dir = dir.path().join("automations");
    fs::create_dir_all(&source_dir).await.unwrap();
    write_legacy_automation(&source_dir, "existing", "Legacy existing").await;
    let imported_bytes = write_legacy_automation(&source_dir, "imported", "Imported").await;
    let expected_revision = AutomationRevision::from_bytes(&imported_bytes);
    fs::write(source_dir.join("notes.txt"), "ignored")
        .await
        .unwrap();

    let report = fabro_automation::import_legacy_directory_once(&database, &source_dir)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.imported_rows, 1);
    assert_eq!(report.skipped_rows, 1);
    assert_eq!(report.names, vec!["imported"]);
    assert!(!source_dir.exists());
    assert!(report.backup_path.exists());
    assert_eq!(
        store
            .get(&AutomationId::new("existing").unwrap())
            .await
            .unwrap()
            .unwrap()
            .name,
        "Nightly"
    );
    let imported = store
        .get(&AutomationId::new("imported").unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(imported.name, "Imported");
    assert_eq!(imported.revision, expected_revision);
    assert_eq!(imported.workflow, "release");
    assert_eq!(imported.workflow_source, None);
    assert!(matches!(
        imported.target,
        RunTarget::Git(GitRunTarget {
            branch,
            tag: None,
            sha: None,
            ..
        }) if branch == "main"
    ));

    fs::create_dir_all(&source_dir).await.unwrap();
    write_legacy_automation(&source_dir, "existing", "Legacy existing").await;
    write_legacy_automation(&source_dir, "imported", "Imported again").await;
    let retry = fabro_automation::import_legacy_directory_once(&database, &source_dir)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(retry.imported_rows, 0);
    assert_eq!(retry.skipped_rows, 2);
    assert!(retry.backup_path.exists());
    assert_eq!(
        store
            .get(&AutomationId::new("imported").unwrap())
            .await
            .unwrap()
            .unwrap()
            .name,
        "Imported"
    );
    assert!(
        fabro_automation::import_legacy_directory_once(&database, &source_dir)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn invalid_legacy_file_leaves_directory_and_database_unchanged() {
    let (dir, database) = test_database().await;
    let source_dir = dir.path().join("automations");
    fs::create_dir_all(&source_dir).await.unwrap();
    write_legacy_automation(&source_dir, "valid", "Valid").await;
    fs::write(source_dir.join("broken.toml"), "not valid toml =")
        .await
        .unwrap();

    let err = fabro_automation::import_legacy_directory_once(&database, &source_dir)
        .await
        .unwrap_err();

    assert!(matches!(err, AutomationStoreError::Parse { .. }));
    assert!(source_dir.exists());
    assert!(
        AutomationStore::new((*database).clone())
            .list()
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn unsupported_legacy_target_leaves_directory_and_database_unchanged() {
    let (dir, database) = test_database().await;
    let source_dir = dir.path().join("automations");
    fs::create_dir_all(&source_dir).await.unwrap();
    let bytes = legacy_automation_bytes("Unsupported", "refs/pull/123/head");
    fs::write(source_dir.join("unsupported.toml"), bytes)
        .await
        .unwrap();

    let err = fabro_automation::import_legacy_directory_once(&database, &source_dir)
        .await
        .unwrap_err();

    assert!(matches!(err, AutomationStoreError::LegacyTarget { .. }));
    assert!(err.to_string().contains("edit target.ref"));
    assert!(source_dir.exists());
    assert!(
        AutomationStore::new((*database).clone())
            .list()
            .await
            .unwrap()
            .is_empty()
    );
}

async fn write_legacy_automation(dir: &Path, id: &str, name: &str) -> Vec<u8> {
    let bytes = legacy_automation_bytes(name, "main");
    fs::write(dir.join(format!("{id}.toml")), &bytes)
        .await
        .unwrap();
    bytes
}

fn legacy_automation_bytes(name: &str, ref_selector: &str) -> Vec<u8> {
    format!(
        r#"name = "{name}"

[target]
repository = "fabro-sh/fabro"
ref = "{ref_selector}"
workflow = "release"

[[triggers]]
id = "manual"
type = "api"
enabled = true

[[triggers]]
id = "nightly"
type = "schedule"
enabled = true
expression = "0 3 * * *"
"#
    )
    .into_bytes()
}
