//! The SQLite file: opening it, building its schema from the baseline, and
//! stamping a database the 21 sqlx migrations built instead of migrating it.

use std::path::Path;

use fabro_config::Storage;
use sha2::{Digest as _, Sha384};

#[tokio::test]
async fn only_an_absent_url_selects_local_storage() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let storage = Storage::new(dir.path());
    for url in [
        "",
        "  ",
        "sqlite::memory:",
        "postgres://user:private-value@host/db?invalid=true",
    ] {
        let Err(error) = fabro_db::Database::open_with_url(&storage, Some(url)).await else {
            panic!("invalid database configuration must stop startup");
        };
        assert!(!format!("{error:?}").contains("private-value"));
        assert!(!storage.sqlite_path().exists());
    }
    let database = fabro_db::Database::open(&storage).await?;
    assert!(storage.sqlite_path().exists());
    assert!(table_exists(database.sqly(), "runs").await?);
    Ok(())
}

#[tokio::test]
async fn connect_creates_parent_directory_and_migrate_is_idempotent() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let db_path = dir.path().join("nested").join("fabro.sqlite3");

    let database = fabro_db::Database::connect(&db_path).await?;
    database.migrate().await?;
    database.migrate().await?;
    database.health_check().await?;

    assert!(db_path.exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;

        for path in [
            db_path.clone(),
            db_path.with_extension("sqlite3-wal"),
            db_path.with_extension("sqlite3-shm"),
        ] {
            assert_eq!(
                std::fs::metadata(&path)?.permissions().mode() & 0o777,
                0o600,
                "{} should be private",
                path.display()
            );
        }
    }
    assert_eq!(ledger(database.sqly()).await?, [(
        2_026_091_803,
        "baseline".to_string()
    )]);

    let foreign_keys: i64 = database
        .sqly()
        .query("PRAGMA foreign_keys")
        .fetch_one()
        .await?
        .try_get("foreign_keys")?;
    assert_eq!(foreign_keys, 1);

    Ok(())
}

/// The baseline is the schema, statement for statement, that the 21 sqlx
/// migrations it replaces leave behind, so a fresh database and an upgraded
/// one are the same.
#[tokio::test]
async fn the_baseline_builds_the_schema_the_sqlx_migrations_built() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let from_sqlx = sqlx_migrated_database(&dir.path().join("sqlx.sqlite3")).await?;
    let from_baseline = fabro_db::Database::connect(dir.path().join("baseline.sqlite3")).await?;
    from_baseline.migrate().await?;

    let sqlx_schema = schema(from_sqlx.sqly()).await?;
    let baseline_schema = schema(from_baseline.sqly()).await?;
    let count = |kind: &str| {
        baseline_schema
            .iter()
            .filter(|object| object.kind == kind)
            .count()
    };
    assert_eq!(
        (count("table"), count("index"), count("trigger")),
        (18, 13, 2)
    );
    assert_eq!(baseline_schema, sqlx_schema);
    Ok(())
}

#[tokio::test]
async fn migrate_stamps_a_database_the_sqlx_migrations_built() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let db_path = dir.path().join("fabro.sqlite3");
    let database = sqlx_migrated_database(&db_path).await?;
    let db = database.sqly();
    db.query(
        "INSERT INTO variables (name, value, created_at, updated_at) \
         VALUES ('KEPT', 'value', '2026-12-11T00:00:00Z', '2026-12-11T00:00:00Z')",
    )
    .execute()
    .await?;
    db.query(
        "UPDATE _sqlx_migrations SET installed_on = '2026-09-18 12:00:00' \
         WHERE version = 2026091803",
    )
    .execute()
    .await?;
    let before = schema(db).await?;
    let legacy = sqlx_ledger(db).await?;
    assert_eq!(legacy.len(), 21);

    database.migrate().await?;
    database.migrate().await?;

    assert_eq!(schema(db).await?, before);
    assert_eq!(ledger(db).await?, [(2_026_091_803, "baseline".to_string())]);
    let kept: i64 = db
        .query("SELECT COUNT(*) AS kept FROM variables WHERE name = 'KEPT'")
        .fetch_one()
        .await?
        .try_get("kept")?;
    assert_eq!(kept, 1);
    assert!(!table_exists(db, "_fabro_sqlx_baseline").await?);
    // Processes stamping at once must all write the same ledger row, so it
    // records when sqlx finished, not when this process got there.
    let applied_at: String = db
        .query("SELECT applied_at FROM _sqly_migrations WHERE namespace = 'fabro'")
        .fetch_one()
        .await?
        .try_get("applied_at")?;
    assert_eq!(applied_at, "2026-09-18 12:00:00");
    assert!(
        !fabro_db::pre_migration_snapshot_path(&db_path).exists(),
        "stamping changes no schema, so it takes no snapshot"
    );

    // sqlx's ledger stays whole, so the release before this one still boots.
    assert_eq!(sqlx_ledger(db).await?, legacy);
    Ok(())
}

#[tokio::test]
async fn migrate_refuses_a_sqlx_ledger_that_does_not_match_the_baseline() -> anyhow::Result<()> {
    let releases = "from v0.370.0-nightly.0 through v0.447.0-nightly.0";
    for (case, damage, expected) in [
        (
            "with an unknown migration",
            "UPDATE _sqlx_migrations SET version = 2099010101 WHERE version = 2026091803",
            vec!["does not know ([2099010101])"],
        ),
        (
            "missing the last migration",
            "DELETE FROM _sqlx_migrations WHERE version = 2026091803",
            vec!["(20 of 21 schema migrations applied)", releases],
        ),
        (
            "with a failed migration",
            "UPDATE _sqlx_migrations SET success = FALSE WHERE version = 2026082803",
            vec!["sqlx migration 2026082803 failed partway", releases],
        ),
        (
            "with a modified migration",
            "UPDATE _sqlx_migrations SET checksum = zeroblob(48) WHERE version = 2026082803",
            vec!["sqlx migrations [2026082803] from SQL that no Fabro release shipped"],
        ),
    ] {
        let dir = tempfile::tempdir()?;
        let database = sqlx_migrated_database(&dir.path().join("fabro.sqlite3")).await?;
        let db = database.sqly();
        db.query(damage).execute().await?;
        let before = schema(db).await?;

        let error = database
            .migrate()
            .await
            .expect_err("a database without the 21 shipped sqlx migrations must be refused");
        let rendered = format!("{error:#}");
        assert!(
            expected.iter().all(|part| rendered.contains(part)),
            "{case}: {rendered}"
        );
        assert_eq!(schema(db).await?, before, "{case}");
        assert!(!table_exists(db, "_sqly_migrations").await?, "{case}");
    }
    Ok(())
}

#[tokio::test]
async fn fresh_database_migrate_takes_no_snapshot() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let db_path = dir.path().join("fabro.sqlite3");

    let database = fabro_db::Database::connect(&db_path).await?;
    database.migrate().await?;

    assert!(
        !fabro_db::pre_migration_snapshot_path(&db_path).exists(),
        "a fresh database has no pre-migration state worth snapshotting"
    );
    Ok(())
}

/// A database as the last sqlx-based release left it.
async fn sqlx_migrated_database(path: &Path) -> anyhow::Result<fabro_db::Database> {
    // The scripts use temporary tables and one manages its own transaction,
    // so run every statement on the same connection, outside sqly's migrator.
    let db = sqly::Database::builder()
        .max_connections(1)
        .connect(
            sqly::SqliteOptions::new(path)
                .create_if_missing(true)
                .wal(true)
                .synchronous(sqly::SqliteSynchronous::Normal),
        )
        .await?;
    db.query(
        "CREATE TABLE _sqlx_migrations (
            version BIGINT PRIMARY KEY,
            description TEXT NOT NULL,
            installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            success BOOLEAN NOT NULL,
            checksum BLOB NOT NULL,
            execution_time BIGINT NOT NULL
        )",
    )
    .execute()
    .await?;

    macro_rules! scripts {
        ($($name:literal),+ $(,)?) => {
            [$(($name, include_str!(concat!("../sqlx-migrations/", $name, ".sql")))),+]
        };
    }
    for (name, sql) in scripts![
        "2026063001_variables",
        "2026063002_environments",
        "2026071101_secrets",
        "2026071102_mcp_servers",
        "2026071103_automations",
        "2026071104_runs",
        "2026072501_auth_sessions",
        "2026081301_blobs",
        "2026082201_oauth_authorization_codes",
        "2026082601_automation_run_targets",
        "2026082701_run_events",
        "2026082801_automation_environments",
        "2026082802_run_history_activation",
        "2026082803_automation_workflow_sources",
        "2026083101_run_event_session_owner",
        "2026090901_environment_provider_kinds",
        "2026091101_run_session_records",
        "2026091701_petri_records",
        "2026091801_petri_projection",
        "2026091802_run_session_events",
        "2026091803_drop_run_events",
    ] {
        // In these frozen files a semicolon at end of line ends a statement
        // except inside a trigger's BEGIN ... END block.
        let mut start = 0;
        let mut end = 0;
        let mut in_trigger = false;
        for line in sql.split_inclusive('\n') {
            end += line.len();
            match line.trim() {
                "BEGIN" => in_trigger = true,
                "END;" => in_trigger = false,
                _ => {}
            }
            if !in_trigger && line.trim_end().ends_with(';') {
                db.query(&sql[start..end]).execute().await?;
                start = end;
            }
        }
        assert!(sql[start..].trim().is_empty(), "unfinished SQL in {name}");

        let (version, description) = name.split_once('_').expect("version_description filename");
        db.query(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
             VALUES ($1, $2, TRUE, $3, 0)",
        )
        .bind(version.parse::<i64>()?)
        .bind(description.replace('_', " "))
        .bind(Sha384::digest(sql.as_bytes()).to_vec())
        .execute()
        .await?;
    }
    db.close().await;
    fabro_db::Database::connect(path).await
}

async fn sqlx_ledger(
    db: &sqly::Database,
) -> sqly::Result<Vec<(i64, String, String, bool, Vec<u8>, i64)>> {
    db.query(
        "SELECT version, description, CAST(installed_on AS TEXT) AS installed_on, success,
                checksum, execution_time FROM _sqlx_migrations ORDER BY version",
    )
    .try_map(|row| {
        Ok((
            row.try_get("version")?,
            row.try_get("description")?,
            row.try_get("installed_on")?,
            row.try_get("success")?,
            row.try_get("checksum")?,
            row.try_get("execution_time")?,
        ))
    })
    .fetch_all()
    .await
}

#[derive(Debug, PartialEq)]
struct SchemaObject {
    kind:  String,
    name:  String,
    table: String,
    sql:   Option<String>,
}

/// Every object in the database, with the statement SQLite keeps for it,
/// except the migration ledgers.
async fn schema(db: &sqly::Database) -> sqly::Result<Vec<SchemaObject>> {
    db.query(
        "SELECT type, name, tbl_name, sql FROM sqlite_master \
         WHERE name NOT LIKE 'sqlite_%' \
           AND tbl_name NOT IN ('_sqlx_migrations', '_sqly_migrations') \
         ORDER BY type, name",
    )
    .try_map(|row| {
        Ok(SchemaObject {
            kind:  row.try_get("type")?,
            name:  row.try_get("name")?,
            table: row.try_get("tbl_name")?,
            sql:   row.try_get("sql")?,
        })
    })
    .fetch_all()
    .await
}

async fn ledger(db: &sqly::Database) -> sqly::Result<Vec<(i64, String)>> {
    db.query(
        "SELECT version, description FROM _sqly_migrations \
         WHERE namespace = 'fabro' ORDER BY version",
    )
    .try_map(|row| Ok((row.try_get("version")?, row.try_get("description")?)))
    .fetch_all()
    .await
}

async fn table_exists(db: &sqly::Database, table: &str) -> sqly::Result<bool> {
    db.query(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = $1) AS present",
    )
    .bind(table)
    .fetch_one()
    .await?
    .try_get("present")
}
