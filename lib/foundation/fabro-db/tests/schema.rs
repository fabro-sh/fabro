//! The schema's rules, run on the database `TestDatabase::new` picks: SQLite,
//! or PostgreSQL when `FABRO_TEST_DATABASE_URL` is set. The same rows must be
//! accepted and rejected on both.

use std::collections::BTreeMap;
use std::time::Duration;

use fabro_db::LockScope;
use fabro_db::test_support::TestDatabase;
use sqly::Encode;
use tokio::task::JoinSet;
use tokio::time;

type Outcome = sqly::Result<sqly::ExecuteResult>;

#[tokio::test]
async fn blobs_keep_binary_data_under_canonical_hashes() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    let binary_hash = "0".repeat(64);
    let binary_data = vec![0, 0xff, 0x80, b'a'];
    insert_blob(&db, Some(binary_hash.as_str()), Some(&binary_data)).await?;
    let stored: Vec<u8> = db
        .query("SELECT data FROM blobs WHERE hash = $1")
        .bind(binary_hash.as_str())
        .try_map(|row| row.try_get("data"))
        .fetch_one()
        .await?;
    assert_eq!(stored, binary_data);

    let empty_hash = "1".repeat(64);
    insert_blob(&db, Some(empty_hash.as_str()), Some(&[])).await?;
    let stored: Vec<u8> = db
        .query("SELECT data FROM blobs WHERE hash = $1")
        .bind(empty_hash.as_str())
        .try_map(|row| row.try_get("data"))
        .fetch_one()
        .await?;
    assert!(stored.is_empty());

    for invalid_hash in [
        "a".repeat(63),
        "a".repeat(65),
        "A".repeat(64),
        "g".repeat(64),
    ] {
        assert!(
            insert_blob(&db, Some(invalid_hash.as_str()), Some(&[]))
                .await
                .is_err(),
            "invalid blob hash should be rejected: {invalid_hash:?}"
        );
    }
    assert!(insert_blob(&db, None, Some(&[])).await.is_err());
    assert!(
        insert_blob(&db, Some("2".repeat(64).as_str()), None)
            .await
            .is_err()
    );
    assert!(
        insert_blob(&db, Some(binary_hash.as_str()), Some(&[1]))
            .await
            .is_err(),
        "a hash is stored once"
    );
    Ok(())
}

async fn insert_blob(db: &TestDatabase, hash: Option<&str>, data: Option<&[u8]>) -> Outcome {
    db.query("INSERT INTO blobs (hash, data) VALUES ($1, $2)")
        .bind(hash)
        .bind(data)
        .execute()
        .await
}

#[tokio::test]
async fn mcp_servers_take_one_valid_transport_shape() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    let stdio = McpServer {
        id:             "stdio",
        transport_type: "stdio",
        protocol:       None,
        command_json:   Some(r#"["server", "--flag"]"#),
        url:            None,
        port:           None,
        env_json:       Some("{}"),
        headers_json:   None,
    };
    let http = McpServer {
        id:             "http",
        transport_type: "http",
        protocol:       Some("streamable_http"),
        command_json:   None,
        url:            Some("https://example.com/mcp"),
        port:           None,
        env_json:       None,
        headers_json:   Some("{}"),
    };
    let sandbox = McpServer {
        id:             "sandbox",
        transport_type: "sandbox",
        protocol:       Some("sse"),
        command_json:   Some(r#"["server"]"#),
        url:            None,
        port:           Some(3000),
        env_json:       Some("{}"),
        headers_json:   None,
    };
    for server in [&stdio, &http, &sandbox] {
        server.insert(&db).await?;
    }

    for (case, server) in [
        ("an id with an underscore", McpServer {
            id: "bad-id_",
            ..stdio
        }),
        ("an empty command", McpServer {
            id: "empty-command",
            command_json: Some("[]"),
            ..stdio
        }),
        ("a command that is an object", McpServer {
            id: "object-command",
            command_json: Some(r#"{"0": "server"}"#),
            ..stdio
        }),
        ("a command naming a number", McpServer {
            id: "number-command",
            command_json: Some("[1]"),
            ..stdio
        }),
        ("a blank program", McpServer {
            id: "blank-command",
            command_json: Some(r#"["  "]"#),
            ..stdio
        }),
        ("a command that is not JSON", McpServer {
            id: "broken-command",
            command_json: Some(r#"["server""#),
            ..stdio
        }),
        ("an env that is an array", McpServer {
            id: "array-env",
            env_json: Some("[]"),
            ..stdio
        }),
        ("HTTP with an env", McpServer {
            id: "http-with-env",
            env_json: Some("{}"),
            ..http
        }),
        ("a sandbox port out of range", McpServer {
            id: "sandbox-port",
            port: Some(65_536),
            ..sandbox
        }),
    ] {
        assert!(server.insert(&db).await.is_err(), "{case} must be rejected");
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct McpServer<'a> {
    id:             &'a str,
    transport_type: &'a str,
    protocol:       Option<&'a str>,
    command_json:   Option<&'a str>,
    url:            Option<&'a str>,
    port:           Option<i64>,
    env_json:       Option<&'a str>,
    headers_json:   Option<&'a str>,
}

impl McpServer<'_> {
    async fn insert(&self, db: &TestDatabase) -> Outcome {
        db.query(
            "INSERT INTO mcp_servers (
                id, revision, display_name, transport_type, protocol, command_json, url, port,
                env_json, headers_json, startup_timeout_secs, tool_timeout_secs
            ) VALUES ($1, $2, 'MCP Server', $3, $4, $5, $6, $7, $8, $9, 10, 60)",
        )
        .bind(self.id)
        .bind("a".repeat(64))
        .bind(self.transport_type)
        .bind(self.protocol)
        .bind(self.command_json)
        .bind(self.url)
        .bind(self.port)
        .bind(self.env_json)
        .bind(self.headers_json)
        .execute()
        .await
    }
}

#[tokio::test]
async fn automations_enforce_their_aggregate() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    insert_automation(&db, "valid", true).await?;
    insert_trigger(&db, "valid", "nightly").await?;

    assert!(insert_automation(&db, "Bad", true).await.is_err());
    // SQLite stores the flag as an integer and checks it is 0 or 1;
    // PostgreSQL stores a BOOLEAN and refuses an integer outright.
    assert!(insert_automation(&db, "bad-bool", 2_i64).await.is_err());
    assert!(insert_trigger(&db, "valid", "Bad!").await.is_err());
    assert!(
        insert_trigger(&db, "missing", "nightly").await.is_err(),
        "a trigger must belong to an automation"
    );

    for (repository, branch, tag, sha) in [
        (Some("fabro-sh/workflows"), None, None, None),
        (None, Some("main"), None, None),
        (None, None, Some("v1"), None),
        (
            None,
            None,
            None,
            Some("0123456789abcdef0123456789abcdef01234567"),
        ),
        (
            Some("fabro-sh/workflows"),
            Some("main"),
            None,
            Some("short"),
        ),
    ] {
        assert!(
            set_workflow_source(&db, "valid", repository, branch, tag, sha)
                .await
                .is_err(),
            "invalid workflow source must be rejected: {repository:?} {branch:?} {tag:?} {sha:?}"
        );
    }
    set_workflow_source(
        &db,
        "valid",
        Some("fabro-sh/workflows"),
        Some("main"),
        Some("v1"),
        Some("0123456789abcdef0123456789abcdef01234567"),
    )
    .await?;
    set_workflow_source(&db, "valid", None, None, None, None).await?;
    assert!(
        db.query(
            "INSERT INTO automations (
                id, revision, name, api_enabled, target_repository, target_branch,
                target_workflow, workflow_source_repository
            ) VALUES ('half-source', $1, 'Automation', $2, 'fabro-sh/fabro', 'main', 'release',
                'fabro-sh/workflows')",
        )
        .bind("a".repeat(64))
        .bind(true)
        .execute()
        .await
        .is_err(),
        "an inserted workflow source needs its branch too"
    );

    insert_environment(&db, "automation-env", "docker", "allow_all").await?;
    db.query("UPDATE automations SET environment_id = 'automation-env' WHERE id = 'valid'")
        .execute()
        .await?;
    assert!(
        db.query("DELETE FROM environments WHERE id = 'automation-env'")
            .execute()
            .await
            .is_err(),
        "an environment an automation uses must not be deleted"
    );

    db.query("DELETE FROM automations WHERE id = 'valid'")
        .execute()
        .await?;
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) AS count FROM automation_triggers WHERE automation_id = 'valid'"
        )
        .await?,
        0,
        "deleting an automation deletes its triggers"
    );
    Ok(())
}

async fn insert_automation(db: &TestDatabase, id: &str, api_enabled: impl Encode) -> Outcome {
    db.query(
        "INSERT INTO automations (
            id, revision, name, api_enabled, target_repository, target_branch, target_tag,
            target_sha, target_workflow
        ) VALUES ($1, $2, 'Automation', $3, 'fabro-sh/fabro', 'main', NULL, NULL, 'release')",
    )
    .bind(id)
    .bind("a".repeat(64))
    .bind(api_enabled)
    .execute()
    .await
}

async fn insert_trigger(db: &TestDatabase, automation_id: &str, id: &str) -> Outcome {
    db.query(
        "INSERT INTO automation_triggers (automation_id, id, enabled, expression) \
         VALUES ($1, $2, $3, '0 3 * * *')",
    )
    .bind(automation_id)
    .bind(id)
    .bind(true)
    .execute()
    .await
}

async fn set_workflow_source(
    db: &TestDatabase,
    id: &str,
    repository: Option<&str>,
    branch: Option<&str>,
    tag: Option<&str>,
    sha: Option<&str>,
) -> Outcome {
    db.query(
        "UPDATE automations SET workflow_source_repository = $2, workflow_source_branch = $3, \
         workflow_source_tag = $4, workflow_source_sha = $5 WHERE id = $1",
    )
    .bind(id)
    .bind(repository)
    .bind(branch)
    .bind(tag)
    .bind(sha)
    .execute()
    .await
}

#[tokio::test]
async fn runs_reject_invalid_rows_and_keep_json_text_as_written() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    insert_run(&db, "run-1", "submitted", 0, r#"{"id":"run"}"#).await?;
    // JSON columns are text: a NUL escape, which PostgreSQL's JSONB would
    // refuse, and key order both survive the round trip.
    let summary = r#"{"z":"\u0000","a":1}"#;
    insert_run(&db, "run-2", "succeeded", 3, summary).await?;
    let stored: String = db
        .query("SELECT summary_json FROM runs WHERE id = 'run-2'")
        .try_map(|row| row.try_get("summary_json"))
        .fetch_one()
        .await?;
    assert_eq!(stored, summary);

    for (status, diff_additions, summary_json) in [
        ("unknown", 0, r#"{"id":"run-3"}"#),
        ("submitted", -1, r#"{"id":"run-4"}"#),
        ("submitted", 0, "not-json"),
    ] {
        assert!(
            insert_run(&db, "run-bad", status, diff_additions, summary_json)
                .await
                .is_err(),
            "run row must be rejected: {status} {diff_additions} {summary_json}"
        );
    }
    Ok(())
}

async fn insert_run(
    db: &TestDatabase,
    id: &str,
    status: &str,
    diff_additions: i64,
    summary_json: &str,
) -> Outcome {
    db.query(
        "INSERT INTO runs (
            id, created_at_ms, last_event_at_ms, status, title, diff_additions, summary_json
        ) VALUES ($1, 0, 0, $2, 'title', $3, $4)",
    )
    .bind(id)
    .bind(status)
    .bind(diff_additions)
    .bind(summary_json)
    .execute()
    .await
}

#[tokio::test]
async fn auth_sessions_hold_one_live_refresh_token_and_cascade() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    let session = "11111111-1111-4111-8111-111111111111";
    insert_auth_session(&db, session, "https://github.com", "12345").await?;
    insert_refresh_token(&db, &[1; 32], session, 1_000, None).await?;
    assert!(
        insert_refresh_token(&db, &[2; 32], session, 1_000, None)
            .await
            .is_err(),
        "a session must not hold two live refresh tokens"
    );
    insert_refresh_token(&db, &[2; 32], session, 1_000, Some(1_500)).await?;
    assert!(
        insert_refresh_token(
            &db,
            &[3; 32],
            "22222222-2222-4222-8222-222222222222",
            1_000,
            None
        )
        .await
        .is_err(),
        "a refresh token must reference an existing session"
    );

    for (id, issuer, subject) in [
        ("too-short", "https://github.com", "12345"),
        ("33333333-3333-4333-8333-333333333333", "", "12345"),
        (
            "44444444-4444-4444-8444-444444444444",
            "https://github.com",
            "",
        ),
    ] {
        assert!(
            insert_auth_session(&db, id, issuer, subject).await.is_err(),
            "auth session row must be rejected: {id} {issuer:?} {subject:?}"
        );
    }
    // Used tokens, so the one-live-token index cannot be what rejects them.
    for (hash, expires_at_ms) in [(vec![9; 31], 1_000), (vec![9; 32], 0)] {
        assert!(
            insert_refresh_token(&db, &hash, session, expires_at_ms, Some(1_500))
                .await
                .is_err(),
            "refresh token must be rejected: len={} expires_at_ms={expires_at_ms}",
            hash.len()
        );
    }

    db.query("DELETE FROM auth_sessions WHERE id = $1")
        .bind(session)
        .execute()
        .await?;
    assert_eq!(
        count(&db, "SELECT COUNT(*) AS count FROM refresh_tokens").await?,
        0,
        "deleting a session deletes its tokens"
    );
    Ok(())
}

async fn insert_auth_session(db: &TestDatabase, id: &str, issuer: &str, subject: &str) -> Outcome {
    db.query(
        "INSERT INTO auth_sessions (
            id, identity_issuer, identity_subject, login, name, email,
            created_at_ms, last_used_at_ms
        ) VALUES ($1, $2, $3, 'octocat', 'The Octocat', 'octocat@example.com', 0, 0)",
    )
    .bind(id)
    .bind(issuer)
    .bind(subject)
    .execute()
    .await
}

async fn insert_refresh_token(
    db: &TestDatabase,
    token_hash: &[u8],
    session_id: &str,
    expires_at_ms: i64,
    used_at_ms: Option<i64>,
) -> Outcome {
    db.query(
        "INSERT INTO refresh_tokens (token_hash, session_id, issued_at_ms, expires_at_ms, used_at_ms)
         VALUES ($1, $2, 0, $3, $4)",
    )
    .bind(token_hash)
    .bind(session_id)
    .bind(expires_at_ms)
    .bind(used_at_ms)
    .execute()
    .await
}

#[tokio::test]
async fn authorization_codes_need_a_hash_and_an_identity() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    insert_authorization_code(&db, &[1; 32], "https://github.com", "12345").await?;
    for (hash, issuer, subject) in [
        (vec![2; 31], "https://github.com", "12345"),
        (vec![2; 33], "https://github.com", "12345"),
        (vec![2; 32], "", "12345"),
        (vec![2; 32], "https://github.com", ""),
    ] {
        assert!(
            insert_authorization_code(&db, &hash, issuer, subject)
                .await
                .is_err(),
            "authorization code must be rejected: len={} {issuer:?} {subject:?}",
            hash.len()
        );
    }
    Ok(())
}

async fn insert_authorization_code(
    db: &TestDatabase,
    code_hash: &[u8],
    issuer: &str,
    subject: &str,
) -> Outcome {
    db.query(
        "INSERT INTO oauth_authorization_codes (
            code_hash, identity_issuer, identity_subject, login, name, email,
            code_challenge, redirect_uri, expires_at_ms
        ) VALUES ($1, $2, $3, 'octocat', 'The Octocat', 'octocat@example.com',
                  'challenge', 'http://127.0.0.1/callback', 1000)",
    )
    .bind(code_hash)
    .bind(issuer)
    .bind(subject)
    .execute()
    .await
}

#[tokio::test]
async fn environments_reject_invalid_rows() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    insert_environment(&db, "valid", "docker", "allow_all").await?;
    // Any well-formed sandbox-driver kind name is a valid provider: plugins
    // are configured by kind, not enumerated in the schema.
    insert_environment(&db, "plugin", "e2b-cloud", "allow_all").await?;

    for (id, provider, network_mode) in [
        ("Bad", "docker", "allow_all"),
        ("local", "docker", "allow_all"),
        ("bad-provider", "Bogus Provider", "allow_all"),
        ("leading-hyphen", "-e2b", "allow_all"),
        ("trailing-hyphen", "e2b-", "allow_all"),
        ("bad-network", "docker", "bogus"),
    ] {
        assert!(
            insert_environment(&db, id, provider, network_mode)
                .await
                .is_err(),
            "environment must be rejected: {id} {provider:?} {network_mode}"
        );
    }
    Ok(())
}

async fn insert_environment(
    db: &TestDatabase,
    id: &str,
    provider: &str,
    network_mode: &str,
) -> Outcome {
    db.query(
        "INSERT INTO environments (
            id, revision, provider, network_mode, lifecycle_preserve, lifecycle_stop_on_terminal
        ) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind("a".repeat(64))
    .bind(provider)
    .bind(network_mode)
    .bind(false)
    .bind(true)
    .execute()
    .await
}

#[tokio::test]
async fn variables_take_env_style_names() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    insert_variable(&db, "OK_123").await?;
    for name in ["1BAD", "BAD-NAME", "BAD NAME", ""] {
        assert!(
            insert_variable(&db, name).await.is_err(),
            "variable name must be rejected: {name:?}"
        );
    }
    Ok(())
}

async fn insert_variable(db: &TestDatabase, name: &str) -> Outcome {
    db.query(
        "INSERT INTO variables (name, value, created_at, updated_at) \
         VALUES ($1, '', '2026-06-30T00:00:00Z', '2026-06-30T00:00:00Z')",
    )
    .bind(name)
    .execute()
    .await
}

#[tokio::test]
async fn secrets_take_env_style_names_or_absolute_file_paths() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    for (name, kind) in [
        ("GITHUB_TOKEN", "token"),
        ("_oauth_2", "oauth"),
        ("GITHUB_APP_PRIVATE_KEY", "file"),
        ("/home/user/.config/key.pem", "file"),
    ] {
        insert_secret(&db, name, kind).await?;
    }
    for (name, kind) in [
        ("1TOKEN", "token"),
        ("BAD-TOKEN", "oauth"),
        ("relative/key.pem", "file"),
        ("/home/user/", "file"),
        ("/home/user/key.pem", "token"),
        ("ANY_NAME", "file"),
        ("TOKEN", "password"),
    ] {
        assert!(
            insert_secret(&db, name, kind).await.is_err(),
            "secret must be rejected: {name:?} as {kind}"
        );
    }
    Ok(())
}

async fn insert_secret(db: &TestDatabase, name: &str, kind: &str) -> Outcome {
    db.query(
        "INSERT INTO secrets (name, secret_type, value, created_at, updated_at) \
         VALUES ($1, $2, 'value', '2026-06-30T00:00:00Z', '2026-06-30T00:00:00Z')",
    )
    .bind(name)
    .bind(kind)
    .execute()
    .await
}

/// Text sorts by byte on both databases, as SQLite's BINARY collation does,
/// whatever locale the PostgreSQL database was created with.
#[tokio::test]
async fn text_sorts_by_byte() -> anyhow::Result<()> {
    let db = TestDatabase::new().await;

    for name in ["b", "a_b", "B", "ab", "_a", "A"] {
        insert_variable(&db, name).await?;
    }
    let names = db
        .query("SELECT name FROM variables ORDER BY name")
        .try_map(|row| row.try_get::<String>("name"))
        .fetch_all()
        .await?;
    assert_eq!(names, ["A", "B", "_a", "a_b", "ab", "b"]);
    Ok(())
}

/// Writers that read the next sequence number before inserting it collide
/// on PostgreSQL unless they take the scope's lock first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lock_scope_serializes_writers_that_read_before_writing() -> anyhow::Result<()> {
    const WRITERS: i64 = 4;
    const APPENDS: i64 = 25;
    let db = TestDatabase::new().await;
    db.query(
        "CREATE TABLE sequence_probe (
            run_id TEXT NOT NULL,
            seq BIGINT NOT NULL,
            PRIMARY KEY (run_id, seq)
        )",
    )
    .execute()
    .await?;

    let mut writers = JoinSet::new();
    for _ in 0..WRITERS {
        let db = (*db).clone();
        writers.spawn(async move {
            for _ in 0..APPENDS {
                let mut tx = db.begin_write().await?;
                fabro_db::lock_scope(&mut tx, LockScope::Run("run-1")).await?;
                let head: i64 = tx
                    .query(
                        "SELECT COALESCE(MAX(seq), 0) AS head FROM sequence_probe \
                         WHERE run_id = 'run-1'",
                    )
                    .try_map(|row| row.try_get("head"))
                    .fetch_one()
                    .await?;
                tx.query("INSERT INTO sequence_probe (run_id, seq) VALUES ('run-1', $1)")
                    .bind(head + 1)
                    .execute()
                    .await?;
                tx.commit().await?;
            }
            Ok::<_, sqly::Error>(())
        });
    }
    while let Some(writer) = writers.join_next().await {
        writer??;
    }

    assert_eq!(
        count(&db, "SELECT COUNT(*) AS count FROM sequence_probe").await?,
        WRITERS * APPENDS
    );
    Ok(())
}

/// On PostgreSQL a scope holds back only writers of the same scope. (SQLite
/// has one writer at a time anyway.)
#[tokio::test]
async fn lock_scope_holds_back_only_the_same_scope() -> anyhow::Result<()> {
    let Some(db) = TestDatabase::postgres().await else {
        return Ok(());
    };
    let wait = Duration::from_millis(300);

    let mut holder = db.begin_write().await?;
    fabro_db::lock_scope(&mut holder, LockScope::Run("a")).await?;

    for scope in [LockScope::Run("b"), LockScope::Session("a")] {
        let mut other = db.begin_write().await?;
        time::timeout(wait, fabro_db::lock_scope(&mut other, scope))
            .await
            .map_err(|_| anyhow::anyhow!("{scope:?} must not wait for run a"))??;
        other.rollback().await?;
    }

    let contender = {
        let db = (*db).clone();
        tokio::spawn(async move {
            let mut tx = db.begin_write().await?;
            fabro_db::lock_scope(&mut tx, LockScope::Run("a")).await?;
            tx.rollback().await
        })
    };
    time::sleep(wait).await;
    assert!(!contender.is_finished(), "run a's second writer must wait");
    holder.commit().await?;
    time::timeout(wait, contender).await???;
    Ok(())
}

async fn count(db: &TestDatabase, sql: &'static str) -> sqly::Result<i64> {
    db.query(sql)
        .try_map(|row| row.try_get("count"))
        .fetch_one()
        .await
}

/// The PostgreSQL baseline declares what the SQLite one does: the same
/// tables, the same columns in the same order with matching types,
/// nullability and defaults, the same keys and indexes. The tests above
/// check that both enforce the same rules.
#[tokio::test]
async fn the_postgres_baseline_matches_the_sqlite_baseline() -> anyhow::Result<()> {
    let Some(postgres) = TestDatabase::postgres().await else {
        return Ok(());
    };
    let sqlite = TestDatabase::sqlite().await;

    let tables = sqlite_tables(&sqlite).await?;
    assert_eq!(postgres_tables(&postgres).await?, tables);
    assert_eq!(tables.len(), 18);
    for table in &tables {
        assert_eq!(
            postgres_columns(&postgres, table).await?,
            sqlite_columns(&sqlite, table).await?,
            "columns of {table}"
        );
        assert_eq!(
            postgres_primary_key(&postgres, table).await?,
            sqlite_primary_key(&sqlite, table).await?,
            "primary key of {table}"
        );
        assert_eq!(
            postgres_indexes(&postgres, table).await?,
            sqlite_indexes(&sqlite, table).await?,
            "indexes of {table}"
        );
        assert_eq!(
            postgres_foreign_keys(&postgres, table).await?,
            sqlite_foreign_keys(&sqlite, table).await?,
            "foreign keys of {table}"
        );
    }
    Ok(())
}

/// The SQLite columns stored as PostgreSQL BOOLEAN rather than BIGINT.
const FLAG_COLUMNS: [&str; 4] = [
    "api_enabled",
    "enabled",
    "lifecycle_preserve",
    "lifecycle_stop_on_terminal",
];

#[derive(Debug, PartialEq)]
struct Column {
    name:     String,
    /// The PostgreSQL type, or the one a SQLite type translates to.
    kind:     String,
    not_null: bool,
    default:  Option<String>,
}

#[derive(Debug, PartialEq)]
struct Index {
    unique:    bool,
    columns:   Vec<String>,
    predicate: Option<String>,
}

#[derive(Debug, PartialEq)]
struct ForeignKey {
    column:     String,
    references: String,
    on_delete:  String,
}

async fn sqlite_tables(db: &TestDatabase) -> sqly::Result<Vec<String>> {
    db.query(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' AND name <> '_sqly_migrations' ORDER BY name",
    )
    .try_map(|row| row.try_get("name"))
    .fetch_all()
    .await
}

async fn postgres_tables(db: &TestDatabase) -> sqly::Result<Vec<String>> {
    db.query(
        "SELECT tablename::text AS name FROM pg_tables \
         WHERE schemaname = 'public' AND tablename <> '_sqly_migrations' \
         ORDER BY tablename COLLATE \"C\"",
    )
    .try_map(|row| row.try_get("name"))
    .fetch_all()
    .await
}

async fn sqlite_columns(db: &TestDatabase, table: &str) -> sqly::Result<Vec<Column>> {
    db.query(
        "SELECT name, type, \"notnull\" AS not_null, dflt_value FROM pragma_table_info($1) \
         ORDER BY cid",
    )
    .bind(table)
    .try_map(|row| {
        let name: String = row.try_get("name")?;
        let kind = match row.try_get::<String>("type")?.as_str() {
            "INTEGER" if FLAG_COLUMNS.contains(&name.as_str()) => "boolean",
            "INTEGER" => "bigint",
            "TEXT" => "text",
            "BLOB" => "bytea",
            other => other,
        }
        .to_string();
        Ok(Column {
            name,
            kind,
            not_null: row.try_get::<i64>("not_null")? == 1,
            default: row.try_get("dflt_value")?,
        })
    })
    .fetch_all()
    .await
}

async fn postgres_columns(db: &TestDatabase, table: &str) -> sqly::Result<Vec<Column>> {
    db.query(
        "SELECT column_name::text AS name, data_type::text AS kind, \
                is_nullable::text = 'NO' AS not_null, column_default::text AS dflt_value, \
                collation_name::text AS collation \
         FROM information_schema.columns \
         WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
    )
    .bind(table)
    .try_map(|row| {
        let kind: String = row.try_get("kind")?;
        let collation: Option<String> = row.try_get("collation")?;
        // Text columns compare by byte, as SQLite's do.
        let kind = if kind == "text" && collation.as_deref() != Some("C") {
            format!("text collated {collation:?}")
        } else {
            kind
        };
        Ok(Column {
            name: row.try_get("name")?,
            kind,
            not_null: row.try_get("not_null")?,
            default: row
                .try_get::<Option<String>>("dflt_value")?
                .map(|default| default.trim_end_matches("::text").to_string()),
        })
    })
    .fetch_all()
    .await
}

async fn sqlite_primary_key(db: &TestDatabase, table: &str) -> sqly::Result<Vec<String>> {
    db.query("SELECT name FROM pragma_table_info($1) WHERE pk > 0 ORDER BY pk")
        .bind(table)
        .try_map(|row| row.try_get("name"))
        .fetch_all()
        .await
}

async fn postgres_primary_key(db: &TestDatabase, table: &str) -> sqly::Result<Vec<String>> {
    db.query(
        "SELECT a.attname::text AS name FROM pg_index i \
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) \
         WHERE i.indrelid = to_regclass($1) AND i.indisprimary \
         ORDER BY array_position(i.indkey::int2[], a.attnum)",
    )
    .bind(table)
    .try_map(|row| row.try_get("name"))
    .fetch_all()
    .await
}

async fn sqlite_indexes(db: &TestDatabase, table: &str) -> sqly::Result<BTreeMap<String, Index>> {
    let created = db
        .query(
            "SELECT l.name AS name, l.\"unique\" AS is_unique, m.sql AS sql \
             FROM pragma_index_list($1) AS l JOIN sqlite_master AS m ON m.name = l.name \
             WHERE l.origin = 'c'",
        )
        .bind(table)
        .try_map(|row| {
            Ok((
                row.try_get::<String>("name")?,
                row.try_get::<i64>("is_unique")? == 1,
                row.try_get::<String>("sql")?,
            ))
        })
        .fetch_all()
        .await?;
    let mut indexes = BTreeMap::new();
    for (name, unique, sql) in created {
        let columns = db
            .query(
                "SELECT name, \"desc\" AS descending FROM pragma_index_xinfo($1) \
                 WHERE key = 1 ORDER BY seqno",
            )
            .bind(name.as_str())
            .try_map(|row| {
                let column: String = row.try_get("name")?;
                Ok(if row.try_get::<i64>("descending")? == 1 {
                    format!("{column} DESC")
                } else {
                    column
                })
            })
            .fetch_all()
            .await?;
        let predicate = sql
            .split_once(" WHERE ")
            .map(|(_, predicate)| predicate.trim().to_string());
        indexes.insert(name, Index {
            unique,
            columns,
            predicate,
        });
    }
    Ok(indexes)
}

async fn postgres_indexes(
    db: &TestDatabase,
    table: &str,
) -> anyhow::Result<BTreeMap<String, Index>> {
    let definitions = db
        .query(
            "SELECT indexname::text AS name, indexdef AS definition FROM pg_indexes \
             WHERE schemaname = 'public' AND tablename = $1 AND indexname NOT LIKE '%_pkey'",
        )
        .bind(table)
        .try_map(|row| {
            Ok((
                row.try_get::<String>("name")?,
                row.try_get::<String>("definition")?,
            ))
        })
        .fetch_all()
        .await?;
    let mut indexes = BTreeMap::new();
    for (name, definition) in definitions {
        // CREATE [UNIQUE] INDEX name ON public.table USING btree (a, b DESC) [WHERE
        // (p)]
        let (_, columns) = definition
            .split_once("USING btree (")
            .ok_or_else(|| anyhow::anyhow!("unexpected index definition {definition}"))?;
        let (columns, predicate) = columns.split_once(") WHERE ").map_or(
            (columns.trim_end_matches(')'), None),
            |(columns, predicate)| (columns, Some(predicate)),
        );
        indexes.insert(name, Index {
            unique:    definition.starts_with("CREATE UNIQUE"),
            columns:   columns.split(", ").map(str::to_string).collect(),
            predicate: predicate.map(|predicate| {
                predicate
                    .trim_start_matches('(')
                    .trim_end_matches(')')
                    .to_string()
            }),
        });
    }
    Ok(indexes)
}

async fn sqlite_foreign_keys(db: &TestDatabase, table: &str) -> sqly::Result<Vec<ForeignKey>> {
    db.query(
        "SELECT \"from\" AS column_name, \"table\" || '(' || \"to\" || ')' AS refs, on_delete \
         FROM pragma_foreign_key_list($1) ORDER BY \"from\"",
    )
    .bind(table)
    .try_map(|row| {
        Ok(ForeignKey {
            column:     row.try_get("column_name")?,
            references: row.try_get("refs")?,
            on_delete:  row.try_get("on_delete")?,
        })
    })
    .fetch_all()
    .await
}

async fn postgres_foreign_keys(db: &TestDatabase, table: &str) -> sqly::Result<Vec<ForeignKey>> {
    db.query(
        "SELECT a.attname::text AS column_name, \
                c.confrelid::regclass::text || '(' || r.attname::text || ')' AS refs, \
                CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'r' THEN 'RESTRICT' \
                    WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' \
                    ELSE 'NO ACTION' END AS on_delete \
         FROM pg_constraint c \
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] \
         JOIN pg_attribute r ON r.attrelid = c.confrelid AND r.attnum = c.confkey[1] \
         WHERE c.contype = 'f' AND c.conrelid = to_regclass($1) \
         ORDER BY a.attname COLLATE \"C\"",
    )
    .bind(table)
    .try_map(|row| {
        Ok(ForeignKey {
            column:     row.try_get("column_name")?,
            references: row.try_get("refs")?,
            on_delete:  row.try_get("on_delete")?,
        })
    })
    .fetch_all()
    .await
}
