use sqly::Sql;

/// What concurrent writers serialize on when they read before they write,
/// such as a writer that assigns the next sequence number of a run's log.
#[derive(Clone, Copy, Debug)]
pub enum LockScope<'a> {
    /// Every writer of one run, by run ID.
    Run(&'a str),
    /// Every writer of one Ask Fabro session, by session ID.
    Session(&'a str),
}

/// SQLite's write transaction already holds the database's one writer
/// reservation, so its side only has to accept the same binding. PostgreSQL
/// runs write transactions at READ COMMITTED, where two writers can read the
/// same `MAX(seq)` and both insert `MAX(seq) + 1`; the advisory lock makes
/// the second wait until the first commits or rolls back.
const LOCK_SCOPE: Sql = Sql::dialects(
    "SELECT $1 AS scope",
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
);

/// Waits until no other transaction holds `scope`, then holds it until `tx`
/// ends. Take it before the transaction's first read of the scope's rows.
///
/// Scopes hash to 64-bit keys, so two scopes can share a key; that only
/// serializes their writers.
pub async fn lock_scope(tx: &mut sqly::Transaction, scope: LockScope<'_>) -> sqly::Result<()> {
    let key = match scope {
        LockScope::Run(run_id) => format!("fabro:run:{run_id}"),
        LockScope::Session(session_id) => format!("fabro:session:{session_id}"),
    };
    tx.query(LOCK_SCOPE).bind(key).execute().await?;
    Ok(())
}
