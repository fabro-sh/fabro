//! Fresh, migrated databases for tests, on SQLite or PostgreSQL.
//!
//! [`TestDatabase::new`] opens an in-memory SQLite database, or, when
//! `FABRO_TEST_DATABASE_URL` names a PostgreSQL server, a database of its own
//! on that server, so one suite runs on either. The URL names a database to
//! connect to for creating and dropping test databases, usually `postgres`,
//! and may carry the query options sqly accepts:
//! `postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable`.

use std::ops::Deref;
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use fabro_static::EnvVars;
use tempfile::TempDir;
use tokio::runtime::Builder;

use crate::{Database, schema};

/// A migrated database that exists until the fixture drops. Dereferences to
/// the [`sqly::Database`].
pub struct TestDatabase {
    db:          sqly::Database,
    postgres:    Option<PostgresDatabase>,
    /// Holds the SQLite file of [`TestDatabase::concurrent`].
    _sqlite_dir: Option<TempDir>,
}

/// A PostgreSQL database the fixture created, and the statement that drops
/// it through the server URL.
struct PostgresDatabase {
    server_url: String,
    drop_sql:   &'static str,
}

impl TestDatabase {
    /// On PostgreSQL when `FABRO_TEST_DATABASE_URL` is set, else on SQLite.
    pub async fn new() -> Self {
        match postgres_server_url() {
            Some(server_url) => Self::create_postgres(server_url).await,
            None => Self::sqlite().await,
        }
    }

    /// For tests whose writers race: on PostgreSQL when
    /// `FABRO_TEST_DATABASE_URL` is set, else on a SQLite file opened as the
    /// server opens it. The in-memory database of [`TestDatabase::new`] has
    /// one connection, so writers there take turns in the pool and never meet
    /// in SQLite.
    pub async fn concurrent() -> Self {
        if let Some(postgres) = Self::postgres().await {
            return postgres;
        }
        let dir = tempfile::tempdir().expect("a temporary directory is created");
        let database = Database::connect(dir.path().join("fabro.sqlite3"))
            .await
            .expect("a SQLite database file opens");
        database
            .migrate()
            .await
            .expect("the test database migrates");
        Self {
            db:          database.sqly().clone(),
            postgres:    None,
            _sqlite_dir: Some(dir),
        }
    }

    /// On an in-memory SQLite database, whatever the environment says.
    pub async fn sqlite() -> Self {
        let db = sqly::Database::connect(sqly::SqliteOptions::in_memory())
            .await
            .expect("an in-memory SQLite database opens");
        migrate(&db).await;
        Self {
            db,
            postgres: None,
            _sqlite_dir: None,
        }
    }

    /// On a new PostgreSQL database, or `None` when
    /// `FABRO_TEST_DATABASE_URL` is unset.
    pub async fn postgres() -> Option<Self> {
        Some(Self::create_postgres(postgres_server_url()?).await)
    }

    pub fn is_postgres(&self) -> bool {
        self.postgres.is_some()
    }

    async fn create_postgres(server_url: String) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "fabro_test_{}_{}_{}",
            process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("the clock is after 1970")
                .as_micros(),
        );
        // sqly takes only static SQL, and a database name cannot be bound.
        // Leaking two short statements per fixture is fine in a test.
        let create_sql = leak(format!("CREATE DATABASE {name}"));
        let drop_sql = leak(format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)"));

        let server = sqly::Database::connect(server_url.as_str())
            .await
            .expect("FABRO_TEST_DATABASE_URL names a reachable PostgreSQL server");
        server
            .query(create_sql)
            .execute()
            .await
            .expect("the test database is created");
        server.close().await;

        let db = sqly::Database::connect(with_database(&server_url, &name))
            .await
            .expect("the test database opens");
        let fixture = Self {
            db,
            postgres: Some(PostgresDatabase {
                server_url,
                drop_sql,
            }),
            _sqlite_dir: None,
        };
        migrate(&fixture.db).await;
        fixture
    }
}

impl Deref for TestDatabase {
    type Target = sqly::Database;

    fn deref(&self) -> &sqly::Database {
        &self.db
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let Some(PostgresDatabase {
            server_url,
            drop_sql,
        }) = self.postgres.take()
        else {
            return;
        };
        // Drop runs inside the test's runtime, which cannot block on its own
        // futures, so the drop gets a thread and a runtime of its own. The
        // database stays behind if the server is gone by now.
        #[expect(
            clippy::disallowed_methods,
            reason = "test fixture cleanup must finish before the test process exits"
        )]
        let cleanup = std::thread::spawn(move || {
            let runtime = Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("the cleanup runtime builds");
            runtime.block_on(async move {
                if let Ok(server) = sqly::Database::connect(server_url.as_str()).await {
                    let _ = server.query(drop_sql).execute().await;
                    server.close().await;
                }
            });
        });
        let _ = cleanup.join();
    }
}

async fn migrate(db: &sqly::Database) {
    schema::migrate(db, &schema::migrations())
        .await
        .expect("the test database migrates");
}

#[expect(
    clippy::disallowed_methods,
    reason = "test fixtures read their database selection from the process environment"
)]
fn postgres_server_url() -> Option<String> {
    let url = std::env::var(EnvVars::FABRO_TEST_DATABASE_URL)
        .ok()
        .filter(|url| !url.is_empty());
    assert!(
        url.is_some() || std::env::var_os(EnvVars::FABRO_REQUIRE_TEST_DATABASE).is_none(),
        "{} is set, but {} names no PostgreSQL server",
        EnvVars::FABRO_REQUIRE_TEST_DATABASE,
        EnvVars::FABRO_TEST_DATABASE_URL,
    );
    url
}

/// `server_url` with its database replaced by `database`, keeping any query.
fn with_database(server_url: &str, database: &str) -> String {
    let (base, query) = server_url
        .split_once('?')
        .map_or((server_url, None), |(base, query)| (base, Some(query)));
    let authority_start = base.find("://").map_or(0, |index| index + 3);
    let base = base[authority_start..]
        .find('/')
        .map_or(base, |slash| &base[..authority_start + slash]);
    match query {
        Some(query) => format!("{base}/{database}?{query}"),
        None => format!("{base}/{database}"),
    }
}

fn leak(sql: String) -> &'static str {
    Box::leak(sql.into_boxed_str())
}

#[tokio::test]
async fn postgres_startup_reopens_the_selected_database_without_local_files() -> anyhow::Result<()>
{
    let Some(server) = postgres_server_url() else {
        return Ok(());
    };
    let fixture = TestDatabase::create_postgres(server.clone()).await;
    let name: String = fixture
        .query("SELECT current_database() AS name")
        .fetch_one()
        .await?
        .try_get("name")?;
    let url = with_database(&server, &name);
    let root = tempfile::tempdir()?;
    let storage = fabro_config::Storage::new(root.path());
    let database = Database::open_with_url(&storage, Some(&url)).await?;
    database.health_check().await?;
    database
        .sqly()
        .query("INSERT INTO blobs (hash, data) VALUES ($1, $2)")
        .bind("b".repeat(64))
        .bind(vec![0_u8, 255])
        .execute()
        .await?;
    database.sqly().close().await;
    let data: Vec<u8> = fixture
        .query("SELECT data FROM blobs")
        .fetch_one()
        .await?
        .try_get("data")?;
    assert_eq!(data, [0, 255]);
    assert!(!storage.sqlite_path().exists());
    Ok(())
}
