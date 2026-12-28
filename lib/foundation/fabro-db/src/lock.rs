/// What concurrent writers serialize on when they read before they write,
/// such as a writer that assigns the next sequence number of a run's log.
#[derive(Clone, Copy, Debug)]
pub enum LockScope<'a> {
    /// Every writer of one run, by run ID.
    Run(&'a str),
    /// Every writer of one Ask Fabro session, by session ID.
    Session(&'a str),
}

/// Waits until no other transaction holds `scope`, then holds it until `tx`
/// ends. Take it before the transaction's first read of the scope's rows.
pub async fn lock_scope(tx: &mut sqly::Transaction, scope: LockScope<'_>) -> sqly::Result<()> {
    let key = match scope {
        LockScope::Run(run_id) => format!("fabro:run:{run_id}"),
        LockScope::Session(session_id) => format!("fabro:session:{session_id}"),
    };
    tx.lock_name(&key).await
}
