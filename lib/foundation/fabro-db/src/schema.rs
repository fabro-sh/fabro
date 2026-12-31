//! Fabro's schema migrations, run through sqly on SQLite and PostgreSQL.
//!
//! The schema starts from one baseline, written once per database, that
//! replaces the 21 SQLite-only sqlx migrations Fabro ran before. A SQLite
//! database those migrations built is stamped with the baseline rather than
//! migrated: [`stamp_sqlx_database`] checks that sqlx recorded all 21, then
//! records the baseline in sqly's ledger. sqlx's `_sqlx_migrations` table
//! stays, so an older binary still boots on the database, until a later
//! migration drops it.

use anyhow::{Context as _, bail};
use sqly::Sql;
use sqly::migrate::{LegacyLedger, Migration, Migrator};

/// The ledger namespace of Fabro's migrations in `_sqly_migrations`.
const NAMESPACE: &str = "fabro";

/// The baseline's version: that of the last sqlx migration it replaces.
#[expect(
    clippy::unreadable_literal,
    reason = "migration versions read as dates"
)]
const BASELINE_VERSION: i64 = 2026091803;

/// The 21 sqlx migrations the baseline replaces, for the versions and
/// checksums [`stamp_sqlx_database`] expects to find in `_sqlx_migrations`.
#[expect(
    clippy::unreadable_literal,
    reason = "migration versions read as dates"
)]
const SQLX_MIGRATIONS: &[(i64, &str)] = include!("sqlx_checksums.in");

/// The oldest published Fabro release that applies all of
/// [`SQLX_MIGRATIONS`], and the last one that runs them, for the
/// error that sends an older database through one of them first.
/// v0.369.0-nightly.0 was tagged but never published.
const FIRST_COMPLETE_SQLX_RELEASE: &str = "v0.370.0-nightly.0";
const LAST_SQLX_RELEASE: &str = "v0.447.0-nightly.0";

/// The legacy ledger [`stamp_sqlx_database`] writes for sqly to adopt. sqly
/// cannot read `_sqlx_migrations` itself: sqlx stores a binary checksum and
/// `installed_on`, and sqly expects text `checksum` and `applied_at`.
const BRIDGE_TABLE: &str = "_fabro_sqlx_baseline";

/// Every migration, oldest first.
pub(crate) fn migrations() -> Vec<Migration> {
    vec![Migration::new(
        BASELINE_VERSION,
        "baseline",
        Sql::dialects(
            include_str!("../migrations/2026091803_baseline.sqlite.sql"),
            include_str!("../migrations/2026091803_baseline.postgres.sql"),
        ),
    )]
}

/// Applies the pending `migrations`, the first of which is the baseline.
pub(crate) async fn migrate(db: &sqly::Database, migrations: &[Migration]) -> anyhow::Result<()> {
    Migrator::try_new(NAMESPACE, migrations)?
        .run(db)
        .await
        .context("running schema migrations")
}

/// The versions Fabro's migrations have recorded as applied, oldest first.
pub(crate) async fn applied_versions(db: &sqly::Database) -> anyhow::Result<Vec<i64>> {
    if !table_exists(db, "_sqly_migrations").await? {
        return Ok(Vec::new());
    }
    Ok(db
        .query("SELECT version FROM _sqly_migrations WHERE namespace = $1 ORDER BY version")
        .bind(NAMESPACE)
        .try_map(|row| row.try_get::<i64>("version"))
        .fetch_all()
        .await?)
}

/// Records the baseline as applied on a database the sqlx migrations built,
/// leaving its schema untouched. Does nothing on a database without sqlx's
/// ledger, or one already in sqly's.
///
/// The database must hold all 21 sqlx migrations, each successful and with
/// the checksum of the SQL Fabro shipped. One that stopped short was last run
/// by a release older than
/// [`FIRST_COMPLETE_SQLX_RELEASE`]; the error names a release that finishes
/// its migrations.
pub(crate) async fn stamp_sqlx_database(
    db: &sqly::Database,
    migrations: &[Migration],
) -> anyhow::Result<()> {
    if !table_exists(db, "_sqlx_migrations").await? || !applied_versions(db).await?.is_empty() {
        return Ok(());
    }

    let recorded = db
        .query("SELECT version, success, hex(checksum) AS checksum FROM _sqlx_migrations ORDER BY version")
        .try_map(|row| {
            Ok((
                row.try_get::<i64>("version")?,
                row.try_get::<bool>("success")?,
                row.try_get::<String>("checksum")?,
            ))
        })
        .fetch_all()
        .await
        .context("reading the sqlx migration ledger")?;
    let expected = SQLX_MIGRATIONS
        .iter()
        .map(|&(version, _)| version)
        .collect::<Vec<_>>();
    let unknown = recorded
        .iter()
        .map(|(version, ..)| *version)
        .filter(|version| !expected.contains(version))
        .collect::<Vec<_>>();
    if !unknown.is_empty() {
        bail!(
            "the database records sqlx migrations this release does not know ({unknown:?}), \
             so a different Fabro build migrated it"
        );
    }
    if let Some((failed, ..)) = recorded.iter().find(|(_, success, _)| !*success) {
        bail!(
            "sqlx migration {failed} failed partway under an earlier Fabro release. Repair the \
             database as that release's error describes, start a Fabro release from \
             {FIRST_COMPLETE_SQLX_RELEASE} through {LAST_SQLX_RELEASE} on it once to finish its \
             migrations, then start this release again"
        );
    }
    let applied = recorded
        .iter()
        .map(|(version, ..)| *version)
        .collect::<Vec<_>>();
    if applied != expected {
        bail!(
            "the database was last migrated by a Fabro release older than \
             {FIRST_COMPLETE_SQLX_RELEASE} ({applied} of {total} schema migrations applied). \
             Start a Fabro release from {FIRST_COMPLETE_SQLX_RELEASE} through \
             {LAST_SQLX_RELEASE} on it once to finish them, then start this release again",
            applied = applied.len(),
            total = expected.len(),
        );
    }
    // sqlx refused to run when an applied migration's SQL had changed, and
    // the schema such a migration built need not be the baseline's.
    let modified = recorded
        .iter()
        .zip(SQLX_MIGRATIONS)
        .filter(|((_, _, checksum), (_, expected))| checksum != expected)
        .map(|((version, ..), _)| *version)
        .collect::<Vec<_>>();
    if !modified.is_empty() {
        bail!(
            "the database applied sqlx migrations {modified:?} from SQL that no Fabro release \
             shipped, so a modified Fabro build migrated it"
        );
    }

    let baseline = migrations
        .first()
        .filter(|migration| migration.version() == BASELINE_VERSION)
        .context("the first migration must be the baseline")?;
    let mut tx = db.begin_write().await?;
    tx.query(
        "CREATE TABLE IF NOT EXISTS _fabro_sqlx_baseline (
            version BIGINT PRIMARY KEY NOT NULL,
            description TEXT NOT NULL,
            checksum TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )",
    )
    .execute()
    .await?;
    // Processes starting at once can each get here before any of them has
    // adopted the baseline, and adoption requires every copy of the row to
    // match the first one adopted. So applied_at is taken from the database,
    // the time sqlx finished its last migration, not from the clock.
    tx.query(
        "INSERT INTO _fabro_sqlx_baseline (version, description, checksum, applied_at)
         SELECT $1, $2, $3, CAST(installed_on AS TEXT) FROM _sqlx_migrations WHERE version = $1
         ON CONFLICT (version) DO NOTHING",
    )
    .bind(baseline.version())
    .bind(baseline.description())
    .bind(baseline.checksum())
    .execute()
    .await?;
    tx.commit().await?;

    Migrator::try_new(NAMESPACE, std::slice::from_ref(baseline))?
        .adopt_legacy(LegacyLedger::try_new(BRIDGE_TABLE)?)
        .run(db)
        .await
        .context("recording the baseline in the sqly migration ledger")?;
    db.query("DROP TABLE IF EXISTS _fabro_sqlx_baseline")
        .execute()
        .await?;
    Ok(())
}

async fn table_exists(db: &sqly::Database, table: &str) -> sqly::Result<bool> {
    db.query(Sql::dialects(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = $1) AS present",
        "SELECT to_regclass($1) IS NOT NULL AS present",
    ))
    .bind(table)
    .try_map(|row| row.try_get::<bool>("present"))
    .fetch_one()
    .await
}
