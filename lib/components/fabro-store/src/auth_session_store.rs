//! Database-backed storage for CLI auth sessions and their refresh tokens.
//!
//! A session is a rotation chain. The chain owns the identity and profile;
//! each token in it owns only its own lifetime. Splitting them that way is
//! what makes every operation here an indexed query rather than a scan over
//! every token ever issued.

use chrono::{DateTime, Utc};
use fabro_types::IdpIdentity;
use sqly::{Database, Lock, Row, Transaction};
use uuid::Uuid;

use crate::{Error, Result, row};

const RECORD_NAME: &str = "auth session";

/// A CLI auth session: one rotation chain, owned by one identity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthSessionRecord {
    pub id:           Uuid,
    pub identity:     IdpIdentity,
    pub login:        String,
    pub name:         String,
    pub email:        String,
    pub avatar_url:   String,
    pub user_agent:   String,
    pub created_at:   DateTime<Utc>,
    pub last_used_at: DateTime<Utc>,
}

/// Token-specific facts needed to open a session with its first refresh
/// token. The store derives the owning session and unused state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InitialRefreshToken {
    pub token_hash: [u8; 32],
    pub issued_at:  DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
}

/// Complete refresh-token row.
struct RefreshTokenRecord {
    token_hash: [u8; 32],
    session_id: Uuid,
    issued_at:  DateTime<Utc>,
    expires_at: DateTime<Utc>,
    used_at:    Option<DateTime<Utc>>,
}

/// A session with a spendable token, as returned by the session listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveCliSession {
    pub session:    AuthSessionRecord,
    /// Expiry of the session's live token.
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RotateOutcome {
    /// The presented token was spent and its successor issued.
    Rotated(AuthSessionRecord),
    /// The presented token had already been rotated away, so its session was
    /// revoked in the same transaction.
    ReplayedAndRevoked(AuthSessionRecord),
    Expired,
    NotFound,
}

pub struct AuthSessionStore {
    db: Database,
}

impl std::fmt::Debug for AuthSessionStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthSessionStore").finish_non_exhaustive()
    }
}

const SELECT_SESSION_BY_TOKEN_SQL: &str = r"
SELECT s.id, s.identity_issuer, s.identity_subject, s.login, s.name, s.email,
       s.avatar_url, s.user_agent, s.created_at_ms, s.last_used_at_ms
FROM auth_sessions s
JOIN refresh_tokens t ON t.session_id = s.id
WHERE t.token_hash = $1
";

const SELECT_ACTIVE_SESSIONS_SQL: &str = r"
SELECT s.id, s.identity_issuer, s.identity_subject, s.login, s.name, s.email,
       s.avatar_url, s.user_agent, s.created_at_ms, s.last_used_at_ms,
       t.expires_at_ms
FROM auth_sessions s
JOIN refresh_tokens t ON t.session_id = s.id AND t.used_at_ms IS NULL
WHERE s.identity_issuer = $1 AND s.identity_subject = $2 AND t.expires_at_ms > $3
ORDER BY s.last_used_at_ms DESC
";

const SELECT_SESSION_BY_ID_SQL: &str = r"
SELECT s.id, s.identity_issuer, s.identity_subject, s.login, s.name, s.email,
       s.avatar_url, s.user_agent, s.created_at_ms, s.last_used_at_ms
FROM auth_sessions s
WHERE s.id = $1
";

impl AuthSessionStore {
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    /// Open a new session with its first refresh token.
    pub async fn create_session(
        &self,
        session: &AuthSessionRecord,
        token: &InitialRefreshToken,
    ) -> Result<()> {
        validate_text(session)?;
        let mut tx = self.db.begin_write().await?;
        tx.query(
            r"
INSERT INTO auth_sessions (
    id, identity_issuer, identity_subject, login, name, email, avatar_url,
    user_agent, created_at_ms, last_used_at_ms
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
",
        )
        .bind(session.id.to_string())
        .bind(session.identity.issuer())
        .bind(session.identity.subject())
        .bind(&session.login)
        .bind(&session.name)
        .bind(&session.email)
        .bind(&session.avatar_url)
        .bind(&session.user_agent)
        .bind(session.created_at.timestamp_millis())
        .bind(session.last_used_at.timestamp_millis())
        .execute()
        .await?;
        insert_token(&mut tx, &RefreshTokenRecord {
            token_hash: token.token_hash,
            session_id: session.id,
            issued_at:  token.issued_at,
            expires_at: token.expires_at,
            used_at:    None,
        })
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Look up the session a token belongs to, spent or not.
    pub async fn find_session_by_token_hash(
        &self,
        token_hash: &[u8; 32],
    ) -> Result<Option<AuthSessionRecord>> {
        self.db
            .query(SELECT_SESSION_BY_TOKEN_SQL)
            .bind(token_hash.as_slice())
            .fetch_optional()
            .await?
            .as_ref()
            .map(session_from_row)
            .transpose()
    }

    /// Sessions belonging to `identity` that still hold a spendable token.
    ///
    /// The partial unique index guarantees at most one live token per
    /// session, so this joins one row per session rather than grouping
    /// candidates.
    pub async fn active_cli_sessions(
        &self,
        identity: &IdpIdentity,
        now: DateTime<Utc>,
    ) -> Result<Vec<ActiveCliSession>> {
        self.db
            .query(SELECT_ACTIVE_SESSIONS_SQL)
            .bind(identity.issuer())
            .bind(identity.subject())
            .bind(now.timestamp_millis())
            .fetch_all()
            .await?
            .iter()
            .map(|row| {
                Ok(ActiveCliSession {
                    session:    session_from_row(row)?,
                    expires_at: row::timestamp_from_row(row, RECORD_NAME, "expires_at_ms")?,
                })
            })
            .collect()
    }

    /// Spend `presented_hash` and issue `new_token_hash` in its place.
    ///
    /// The transaction resolves `presented_hash` to its session with an
    /// unlocked read, then locks the owning `auth_sessions` row before writing
    /// to either table: SQLite's write transaction already holds the database's
    /// write lock, and PostgreSQL takes `FOR UPDATE` on the session row. Every
    /// concurrent rotation, replay revocation, and session deletion
    /// (`delete_session`, `delete_active_session_for_identity`) for the same
    /// session therefore acquires the session row before touching
    /// `refresh_tokens` directly or via `ON DELETE CASCADE`, instead of taking
    /// token and session rows in opposite orders.
    ///
    /// A concurrent caller presenting the same token waits on the session lock,
    /// then observes `used_at_ms` already set and revokes the session before
    /// returning [`RotateOutcome::ReplayedAndRevoked`], with no application
    /// mutex involved. A concurrent replay of an earlier spent token waits on
    /// the same session lock and still revokes the session.
    pub async fn rotate(
        &self,
        presented_hash: &[u8; 32],
        new_token_hash: &[u8; 32],
        new_expires_at: DateTime<Utc>,
        user_agent: &str,
        now: DateTime<Utc>,
    ) -> Result<RotateOutcome> {
        fabro_db::reject_nul("user_agent", user_agent)?;
        let now_ms = now.timestamp_millis();
        let mut tx = self.db.begin_write().await?;
        let Some(session_id_raw) = tx
            .query("SELECT session_id FROM refresh_tokens WHERE token_hash = $1")
            .bind(presented_hash.as_slice())
            .fetch_optional()
            .await?
            .map(|row| row.try_get::<String>("session_id"))
            .transpose()?
        else {
            tx.rollback().await?;
            return Ok(RotateOutcome::NotFound);
        };
        let session_lock = Lock::row("auth_sessions").key("id", session_id_raw.as_str());
        if !tx.lock(session_lock).await? {
            tx.rollback().await?;
            return Ok(RotateOutcome::NotFound);
        }

        let claimed = tx
            .query(
                r"
UPDATE refresh_tokens SET used_at_ms = $1
WHERE token_hash = $2 AND used_at_ms IS NULL AND expires_at_ms > $1
RETURNING session_id
",
            )
            .bind(now_ms)
            .bind(presented_hash.as_slice())
            .fetch_optional()
            .await?;

        let Some(claimed) = claimed else {
            // Cold path: the claim failed, so read once more to say why.
            let existing = tx
                .query("SELECT used_at_ms, expires_at_ms FROM refresh_tokens WHERE token_hash = $1")
                .bind(presented_hash.as_slice())
                .fetch_optional()
                .await?
                .map(|row| {
                    Ok::<_, Error>((
                        row.try_get::<Option<i64>>("used_at_ms")?,
                        row.try_get::<i64>("expires_at_ms")?,
                    ))
                })
                .transpose()?;
            // Expiry is checked before reuse so an expired token reports as
            // expired even if it had already been rotated away, matching the
            // ordering callers rely on: only a live replay revokes the chain.
            let outcome = match existing {
                None => RotateOutcome::NotFound,
                Some((used_at_ms, expires_at_ms)) => {
                    if expires_at_ms <= now_ms {
                        RotateOutcome::Expired
                    } else if used_at_ms.is_some() {
                        let session = tx
                            .query(SELECT_SESSION_BY_ID_SQL)
                            .bind(&session_id_raw)
                            .fetch_optional()
                            .await?
                            .as_ref()
                            .map(session_from_row)
                            .transpose()?;
                        if let Some(session) = session {
                            tx.query("DELETE FROM auth_sessions WHERE id = $1")
                                .bind(session.id.to_string())
                                .execute()
                                .await?;
                            RotateOutcome::ReplayedAndRevoked(session)
                        } else {
                            RotateOutcome::NotFound
                        }
                    } else {
                        // Unreachable: a live, unexpired token would have been
                        // claimed by the UPDATE above, in this transaction.
                        RotateOutcome::NotFound
                    }
                }
            };
            if matches!(outcome, RotateOutcome::ReplayedAndRevoked(_)) {
                tx.commit().await?;
            } else {
                tx.rollback().await?;
            }
            return Ok(outcome);
        };

        let session_id = parse_uuid(&claimed.try_get::<String>("session_id")?)?;
        insert_token(&mut tx, &RefreshTokenRecord {
            token_hash: *new_token_hash,
            session_id,
            issued_at: now,
            expires_at: new_expires_at,
            used_at: None,
        })
        .await?;
        tx.query("UPDATE auth_sessions SET last_used_at_ms = $1, user_agent = $2 WHERE id = $3")
            .bind(now_ms)
            .bind(user_agent)
            .bind(session_id.to_string())
            .execute()
            .await?;

        let row = tx
            .query(SELECT_SESSION_BY_ID_SQL)
            .bind(session_id.to_string())
            .fetch_one()
            .await?;
        let session = session_from_row(&row)?;
        tx.commit().await?;
        Ok(RotateOutcome::Rotated(session))
    }

    /// Revoke a session outright. Its tokens go with it via `ON DELETE
    /// CASCADE`.
    pub async fn delete_session(&self, session_id: Uuid) -> Result<()> {
        self.db
            .query("DELETE FROM auth_sessions WHERE id = $1")
            .bind(session_id.to_string())
            .execute()
            .await?;
        Ok(())
    }

    /// Revoke a session on behalf of its owner, but only while it is still
    /// usable. Returns the number of sessions deleted (0 or 1), so a caller
    /// can distinguish "revoked" from "no such live session".
    pub async fn delete_active_session_for_identity(
        &self,
        identity: &IdpIdentity,
        session_id: Uuid,
        now: DateTime<Utc>,
    ) -> Result<u64> {
        let deleted = self
            .db
            .query(
                r"
DELETE FROM auth_sessions
WHERE id = $1 AND identity_issuer = $2 AND identity_subject = $3
  AND EXISTS (
      SELECT 1 FROM refresh_tokens t
      WHERE t.session_id = auth_sessions.id
        AND t.used_at_ms IS NULL
        AND t.expires_at_ms > $4
  )
",
            )
            .bind(session_id.to_string())
            .bind(identity.issuer())
            .bind(identity.subject())
            .bind(now.timestamp_millis())
            .execute()
            .await?
            .rows_affected();
        Ok(deleted)
    }

    /// Drop expired tokens, then any session left without one. Returns the
    /// number of tokens removed.
    pub async fn gc_expired(&self, cutoff: DateTime<Utc>) -> Result<u64> {
        let mut tx = self.db.begin_write().await?;
        let tokens = tx
            .query("DELETE FROM refresh_tokens WHERE expires_at_ms <= $1")
            .bind(cutoff.timestamp_millis())
            .execute()
            .await?
            .rows_affected();
        tx.query(
            r"
DELETE FROM auth_sessions
WHERE NOT EXISTS (SELECT 1 FROM refresh_tokens t WHERE t.session_id = auth_sessions.id)
",
        )
        .execute()
        .await?;
        tx.commit().await?;
        Ok(tokens)
    }
}

async fn insert_token(tx: &mut Transaction, token: &RefreshTokenRecord) -> Result<()> {
    tx.query(
        r"
INSERT INTO refresh_tokens (token_hash, session_id, issued_at_ms, expires_at_ms, used_at_ms)
VALUES ($1, $2, $3, $4, $5)
",
    )
    .bind(token.token_hash.as_slice())
    .bind(token.session_id.to_string())
    .bind(token.issued_at.timestamp_millis())
    .bind(token.expires_at.timestamp_millis())
    .bind(token.used_at.map(|used_at| used_at.timestamp_millis()))
    .execute()
    .await?;
    Ok(())
}

/// Every text value [`AuthSessionStore::create_session`] stores besides the
/// id, which is a UUID.
fn validate_text(session: &AuthSessionRecord) -> Result<()> {
    for (field, value) in [
        ("identity_issuer", session.identity.issuer()),
        ("identity_subject", session.identity.subject()),
        ("login", session.login.as_str()),
        ("name", session.name.as_str()),
        ("email", session.email.as_str()),
        ("avatar_url", session.avatar_url.as_str()),
        ("user_agent", session.user_agent.as_str()),
    ] {
        fabro_db::reject_nul(field, value)?;
    }
    Ok(())
}

fn session_from_row(row: &Row) -> Result<AuthSessionRecord> {
    Ok(AuthSessionRecord {
        id:           parse_uuid(&row.try_get::<String>("id")?)?,
        identity:     row::identity_from_row(row, RECORD_NAME)?,
        login:        row.try_get("login")?,
        name:         row.try_get("name")?,
        email:        row.try_get("email")?,
        avatar_url:   row.try_get("avatar_url")?,
        user_agent:   row.try_get("user_agent")?,
        created_at:   row::timestamp_from_row(row, RECORD_NAME, "created_at_ms")?,
        last_used_at: row::timestamp_from_row(row, RECORD_NAME, "last_used_at_ms")?,
    })
}

fn parse_uuid(value: &str) -> Result<Uuid> {
    Uuid::parse_str(value)
        .map_err(|err| Error::Other(format!("stored auth session has an invalid id: {err}")))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::sync::Arc;

    use chrono::{Duration, Utc};
    use fabro_db::test_support::TestDatabase;
    use fabro_types::IdpIdentity;
    use sqly::Sql;
    use tokio::sync::Barrier;
    use tokio::task::JoinSet;
    use uuid::Uuid;

    use super::{AuthSessionRecord, AuthSessionStore, InitialRefreshToken, RotateOutcome};
    use crate::Error;

    async fn store() -> (TestDatabase, AuthSessionStore) {
        let db = TestDatabase::new().await;
        let store = AuthSessionStore::new((*db).clone());
        (db, store)
    }

    #[expect(
        dead_code,
        reason = "kept alive to retain the test database or directory"
    )]
    enum ConcurrentFixture {
        Postgres(TestDatabase),
        SqliteFile(tempfile::TempDir),
    }

    /// A store backed by a multi-connection pool on either database:
    /// PostgreSQL when `FABRO_TEST_DATABASE_URL` is set, otherwise a WAL
    /// SQLite file database (the in-memory SQLite fixture has one connection
    /// and would serialize writers in the pool rather than in SQLite).
    async fn concurrent_store() -> (ConcurrentFixture, AuthSessionStore) {
        if let Some(db) = TestDatabase::postgres().await {
            let store = AuthSessionStore::new((*db).clone());
            (ConcurrentFixture::Postgres(db), store)
        } else {
            let dir = tempfile::tempdir().unwrap();
            let database = fabro_db::Database::connect(dir.path().join("fabro.sqlite3"))
                .await
                .unwrap();
            database.migrate().await.unwrap();
            let store = AuthSessionStore::new(database.sqly().clone());
            (ConcurrentFixture::SqliteFile(dir), store)
        }
    }

    fn identity(subject: &str) -> IdpIdentity {
        IdpIdentity::new("https://github.com", subject).unwrap()
    }

    fn session(id: Uuid, subject: &str) -> AuthSessionRecord {
        let now = Utc::now();
        AuthSessionRecord {
            id,
            identity: identity(subject),
            login: "octocat".to_string(),
            name: "The Octocat".to_string(),
            email: "octocat@example.com".to_string(),
            avatar_url: "https://example.com/octocat.png".to_string(),
            user_agent: "fabro-cli/0.3".to_string(),
            created_at: now,
            last_used_at: now,
        }
    }

    /// Tokens are issued an hour back so that a fixture with a negative
    /// `expires_in` is still a coherent row: issued in the past, expired since.
    fn token(hash: [u8; 32], expires_in: Duration) -> InitialRefreshToken {
        let now = Utc::now();
        InitialRefreshToken {
            token_hash: hash,
            issued_at:  now - Duration::hours(1),
            expires_at: now + expires_in,
        }
    }

    async fn open_session(
        store: &AuthSessionStore,
        subject: &str,
        hash: [u8; 32],
        expires_in: Duration,
    ) -> Uuid {
        let id = Uuid::new_v4();
        store
            .create_session(&session(id, subject), &token(hash, expires_in))
            .await
            .unwrap();
        id
    }

    #[tokio::test]
    async fn create_session_round_trips_through_its_token() {
        let (_db, store) = store().await;
        let id = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;

        let found = store
            .find_session_by_token_hash(&[1_u8; 32])
            .await
            .unwrap()
            .expect("session should be found by its token");
        assert_eq!(found.id, id);
        assert_eq!(found.identity, identity("12345"));
        assert_eq!(found.login, "octocat");
        assert_eq!(found.avatar_url, "https://example.com/octocat.png");

        let token = store
            .db
            .query("SELECT session_id, used_at_ms FROM refresh_tokens WHERE token_hash = $1")
            .bind([1_u8; 32].as_slice())
            .fetch_one()
            .await
            .unwrap();
        assert_eq!(
            token.try_get::<String>("session_id").unwrap(),
            id.to_string()
        );
        assert_eq!(token.try_get::<Option<i64>>("used_at_ms").unwrap(), None);

        assert!(
            store
                .find_session_by_token_hash(&[9_u8; 32])
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn rotate_spends_the_presented_token_and_issues_its_successor() {
        let (_db, store) = store().await;
        let id = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        let now = Utc::now() + Duration::seconds(1);

        let outcome = store
            .rotate(
                &[1_u8; 32],
                &[2_u8; 32],
                now + Duration::days(30),
                "fabro-cli/0.4",
                now,
            )
            .await
            .unwrap();
        let RotateOutcome::Rotated(rotated) = outcome else {
            panic!("expected rotation, got {outcome:?}");
        };
        assert_eq!(rotated.id, id);
        // The rotation refreshes the session's user agent and last-used time,
        // while created_at stays the true start of the chain.
        assert_eq!(rotated.user_agent, "fabro-cli/0.4");
        assert_eq!(
            rotated.last_used_at.timestamp_millis(),
            now.timestamp_millis()
        );
        assert!(rotated.created_at < rotated.last_used_at);

        // Both tokens still resolve to the session; only the new one is live.
        assert!(
            store
                .find_session_by_token_hash(&[1_u8; 32])
                .await
                .unwrap()
                .is_some()
        );
        let active = store
            .active_cli_sessions(&identity("12345"), now)
            .await
            .unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].session.id, id);
    }

    #[tokio::test]
    async fn rotate_revokes_session_when_a_spent_token_is_replayed() {
        let (_db, store) = store().await;
        let id = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        let now = Utc::now();

        store
            .rotate(
                &[1_u8; 32],
                &[2_u8; 32],
                now + Duration::days(30),
                "ua",
                now,
            )
            .await
            .unwrap();
        let replay = store
            .rotate(
                &[1_u8; 32],
                &[3_u8; 32],
                now + Duration::days(30),
                "ua",
                now,
            )
            .await
            .unwrap();

        let RotateOutcome::ReplayedAndRevoked(session) = replay else {
            panic!("expected replay revocation, got {replay:?}");
        };
        assert_eq!(session.id, id);
        for hash in [[1_u8; 32], [2_u8; 32]] {
            assert!(
                store
                    .find_session_by_token_hash(&hash)
                    .await
                    .unwrap()
                    .is_none(),
                "replay revocation should delete every token in the session"
            );
        }
    }

    #[tokio::test]
    async fn rotate_returns_error_when_replay_revocation_fails() {
        use std::error::Error as _;

        let (_db, store) = store().await;
        open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        let now = Utc::now();

        store
            .rotate(
                &[1_u8; 32],
                &[2_u8; 32],
                now + Duration::days(30),
                "ua",
                now,
            )
            .await
            .unwrap();
        // PostgreSQL triggers call a function, which SQLite has no use for.
        for sql in [
            Sql::dialects(
                "SELECT 1",
                r"
CREATE FUNCTION reject_auth_session_delete() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
    RAISE EXCEPTION 'auth session delete rejected';
END
$body$
",
            ),
            Sql::dialects(
                r"
CREATE TRIGGER reject_auth_session_delete
BEFORE DELETE ON auth_sessions
BEGIN
    SELECT RAISE(ABORT, 'auth session delete rejected');
END
",
                r"
CREATE TRIGGER reject_auth_session_delete
BEFORE DELETE ON auth_sessions
FOR EACH ROW EXECUTE FUNCTION reject_auth_session_delete()
",
            ),
        ] {
            store.db.query(sql).fetch_all().await.unwrap();
        }

        let error = store
            .rotate(
                &[1_u8; 32],
                &[3_u8; 32],
                now + Duration::days(30),
                "ua",
                now,
            )
            .await
            .expect_err("failed replay revocation should return an error");
        assert!(matches!(error, Error::Db(_)));
        assert!(error.source().is_some());
        for hash in [[1_u8; 32], [2_u8; 32]] {
            assert!(
                store
                    .find_session_by_token_hash(&hash)
                    .await
                    .unwrap()
                    .is_some(),
                "failed replay revocation should leave the session intact"
            );
        }
    }

    #[tokio::test]
    async fn rotate_reports_expiry_before_reuse() {
        let (_db, store) = store().await;
        let now = Utc::now();
        open_session(&store, "12345", [1_u8; 32], Duration::seconds(30)).await;

        // An unknown token is simply absent.
        assert_eq!(
            store
                .rotate(
                    &[9_u8; 32],
                    &[8_u8; 32],
                    now + Duration::days(30),
                    "ua",
                    now
                )
                .await
                .unwrap(),
            RotateOutcome::NotFound
        );

        // Live but past its expiry.
        let later = now + Duration::seconds(60);
        assert_eq!(
            store
                .rotate(
                    &[1_u8; 32],
                    &[2_u8; 32],
                    later + Duration::days(30),
                    "ua",
                    later
                )
                .await
                .unwrap(),
            RotateOutcome::Expired
        );

        // Spend it while still valid, then let it expire: expiry wins over
        // reuse, so a stale retry does not read as a live replay.
        store
            .rotate(
                &[1_u8; 32],
                &[2_u8; 32],
                now + Duration::seconds(30),
                "ua",
                now,
            )
            .await
            .unwrap();
        assert_eq!(
            store
                .rotate(
                    &[1_u8; 32],
                    &[4_u8; 32],
                    later + Duration::days(30),
                    "ua",
                    later
                )
                .await
                .unwrap(),
            RotateOutcome::Expired
        );
    }

    #[tokio::test]
    async fn active_cli_sessions_lists_only_live_sessions_owned_by_the_identity() {
        let (_db, store) = store().await;
        let now = Utc::now();
        let live = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        let expired = open_session(&store, "12345", [2_u8; 32], Duration::seconds(-1)).await;
        let other = open_session(&store, "67890", [3_u8; 32], Duration::days(30)).await;

        let active = store
            .active_cli_sessions(&identity("12345"), now)
            .await
            .unwrap();
        let ids: Vec<Uuid> = active.iter().map(|entry| entry.session.id).collect();
        assert_eq!(ids, vec![live], "expired={expired}, other-identity={other}");
        assert!(active[0].expires_at > now);

        // Once the successor token expires in turn, the session drops off the
        // list: the spent predecessor does not keep it alive.
        store
            .rotate(
                &[1_u8; 32],
                &[4_u8; 32],
                now + Duration::seconds(30),
                "ua",
                now,
            )
            .await
            .unwrap();
        assert!(
            store
                .active_cli_sessions(&identity("12345"), now + Duration::seconds(60))
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn delete_session_removes_its_tokens() {
        let (_db, store) = store().await;
        let now = Utc::now();
        let id = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        store
            .rotate(
                &[1_u8; 32],
                &[2_u8; 32],
                now + Duration::days(30),
                "ua",
                now,
            )
            .await
            .unwrap();

        store.delete_session(id).await.unwrap();

        for hash in [[1_u8; 32], [2_u8; 32]] {
            assert!(
                store
                    .find_session_by_token_hash(&hash)
                    .await
                    .unwrap()
                    .is_none(),
                "cascade should remove every token in the chain"
            );
        }
    }

    #[tokio::test]
    async fn delete_active_session_for_identity_requires_a_live_owned_session() {
        let (_db, store) = store().await;
        let now = Utc::now();
        let owned = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        let expired = open_session(&store, "12345", [2_u8; 32], Duration::seconds(-1)).await;

        // Another identity cannot revoke it.
        assert_eq!(
            store
                .delete_active_session_for_identity(&identity("67890"), owned, now)
                .await
                .unwrap(),
            0
        );
        // Neither can the owner, once nothing in it is spendable.
        assert_eq!(
            store
                .delete_active_session_for_identity(&identity("12345"), expired, now)
                .await
                .unwrap(),
            0
        );
        // An unknown session is a no-op rather than an error.
        assert_eq!(
            store
                .delete_active_session_for_identity(&identity("12345"), Uuid::new_v4(), now)
                .await
                .unwrap(),
            0
        );

        assert_eq!(
            store
                .delete_active_session_for_identity(&identity("12345"), owned, now)
                .await
                .unwrap(),
            1
        );
        assert!(
            store
                .find_session_by_token_hash(&[1_u8; 32])
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            store
                .find_session_by_token_hash(&[2_u8; 32])
                .await
                .unwrap()
                .is_some(),
            "revoking one session must not touch another"
        );
    }

    #[tokio::test]
    async fn gc_expired_drops_expired_tokens_and_the_sessions_left_empty() {
        let (_db, store) = store().await;
        let now = Utc::now();
        let live = open_session(&store, "12345", [1_u8; 32], Duration::days(30)).await;
        open_session(&store, "12345", [2_u8; 32], Duration::seconds(-1)).await;

        assert_eq!(store.gc_expired(now).await.unwrap(), 1);
        assert!(
            store
                .find_session_by_token_hash(&[2_u8; 32])
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            store
                .find_session_by_token_hash(&[1_u8; 32])
                .await
                .unwrap()
                .map(|session| session.id),
            Some(live)
        );
        // Idempotent: a second sweep finds nothing left to remove.
        assert_eq!(store.gc_expired(now).await.unwrap(), 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_rotation_lets_exactly_one_caller_win() {
        let (_fixture, store) = concurrent_store().await;
        let store = Arc::new(store);
        let now = Utc::now();
        open_session(&store, "12345", [0_u8; 32], Duration::days(30)).await;

        let barrier = Arc::new(Barrier::new(8));
        let mut tasks = JoinSet::new();
        for index in 1..=8_u8 {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            tasks.spawn(async move {
                barrier.wait().await;
                store
                    .rotate(
                        &[0_u8; 32],
                        &[index; 32],
                        now + Duration::days(30),
                        "ua",
                        now,
                    )
                    .await
                    .unwrap()
            });
        }

        let mut rotated = 0;
        let mut replayed_and_revoked = 0;
        let mut not_found = 0;
        while let Some(outcome) = tasks.join_next().await {
            match outcome.unwrap() {
                RotateOutcome::Rotated(_) => rotated += 1,
                RotateOutcome::ReplayedAndRevoked(_) => replayed_and_revoked += 1,
                RotateOutcome::NotFound => not_found += 1,
                other @ RotateOutcome::Expired => panic!("unexpected outcome {other:?}"),
            }
        }
        // The lock on the owning session serialises the callers (SQLite's
        // write lock, or PostgreSQL's row lock), so the losers cannot race past
        // replay detection. The first loser revokes the session, and later
        // callers then find no session or token rows.
        assert_eq!(rotated, 1);
        assert_eq!(replayed_and_revoked, 1);
        assert_eq!(not_found, 6);
    }

    #[tokio::test]
    async fn nul_characters_are_rejected_before_writing() {
        let (_db, store) = store().await;
        let now = Utc::now();
        let mut record = session(Uuid::new_v4(), "12345");
        record.email = "octocat\0@example.com".to_string();

        let err = store
            .create_session(&record, &token([1_u8; 32], Duration::days(30)))
            .await
            .unwrap_err();
        assert!(
            matches!(&err, Error::Nul(nul) if nul.field == "email"),
            "unexpected error: {err:?}"
        );
        assert!(
            store
                .find_session_by_token_hash(&[1_u8; 32])
                .await
                .unwrap()
                .is_none()
        );

        open_session(&store, "12345", [2_u8; 32], Duration::days(30)).await;
        let err = store
            .rotate(
                &[2_u8; 32],
                &[3_u8; 32],
                now + Duration::days(30),
                "fabro-cli\0",
                now,
            )
            .await
            .unwrap_err();
        assert!(
            matches!(&err, Error::Nul(nul) if nul.field == "user_agent"),
            "unexpected error: {err:?}"
        );
        // The rejected rotation left the presented token unspent.
        let outcome = store
            .rotate(
                &[2_u8; 32],
                &[3_u8; 32],
                now + Duration::days(30),
                "fabro-cli",
                now,
            )
            .await
            .unwrap();
        assert!(matches!(outcome, RotateOutcome::Rotated(_)), "{outcome:?}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_replay_of_spent_token_and_rotation_of_live_token_do_not_deadlock() {
        let (_fixture, store) = concurrent_store().await;
        let store = Arc::new(store);
        let now = Utc::now();

        for round in 0..60_u32 {
            let mut spent_hash = [0_u8; 32];
            spent_hash[0] = 1;
            spent_hash[1..5].copy_from_slice(&round.to_be_bytes());
            let mut live_hash = [0_u8; 32];
            live_hash[0] = 2;
            live_hash[1..5].copy_from_slice(&round.to_be_bytes());
            let mut next_hash = [0_u8; 32];
            next_hash[0] = 3;
            next_hash[1..5].copy_from_slice(&round.to_be_bytes());
            let mut replay_next_hash = [0_u8; 32];
            replay_next_hash[0] = 4;
            replay_next_hash[1..5].copy_from_slice(&round.to_be_bytes());

            open_session(&store, "12345", spent_hash, Duration::days(30)).await;
            let initial = store
                .rotate(&spent_hash, &live_hash, now + Duration::days(30), "ua", now)
                .await
                .unwrap();
            assert!(matches!(initial, RotateOutcome::Rotated(_)));

            let barrier = Arc::new(Barrier::new(2));
            let s1 = Arc::clone(&store);
            let b1 = Arc::clone(&barrier);
            let replay_task = tokio::spawn(async move {
                b1.wait().await;
                s1.rotate(
                    &spent_hash,
                    &replay_next_hash,
                    now + Duration::days(30),
                    "ua",
                    now,
                )
                .await
            });
            let s2 = Arc::clone(&store);
            let b2 = Arc::clone(&barrier);
            let rotate_task = tokio::spawn(async move {
                b2.wait().await;
                s2.rotate(&live_hash, &next_hash, now + Duration::days(30), "ua", now)
                    .await
            });

            let replay_res = replay_task.await.unwrap().expect("replay must not fail");
            let rotate_res = rotate_task.await.unwrap().expect("rotate must not fail");
            assert!(
                matches!(replay_res, RotateOutcome::ReplayedAndRevoked(_)),
                "round {round}: replay must revoke the session, got {replay_res:?} (live rotate got {rotate_res:?})"
            );
            assert!(
                matches!(
                    rotate_res,
                    RotateOutcome::Rotated(_) | RotateOutcome::NotFound
                ),
                "round {round}: unexpected live rotate outcome {rotate_res:?}"
            );
            for hash in [spent_hash, live_hash, next_hash] {
                assert!(
                    store
                        .find_session_by_token_hash(&hash)
                        .await
                        .unwrap()
                        .is_none(),
                    "round {round}: session must be revoked after replay"
                );
            }
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_delete_session_and_rotation_do_not_deadlock() {
        let (_fixture, store) = concurrent_store().await;
        let store = Arc::new(store);
        let now = Utc::now();

        for round in 0..40_u32 {
            let mut live_hash = [0_u8; 32];
            live_hash[0] = 5;
            live_hash[1..5].copy_from_slice(&round.to_be_bytes());
            let mut next_hash = [0_u8; 32];
            next_hash[0] = 6;
            next_hash[1..5].copy_from_slice(&round.to_be_bytes());

            let session_id = open_session(&store, "12345", live_hash, Duration::days(30)).await;
            let barrier = Arc::new(Barrier::new(2));

            let s1 = Arc::clone(&store);
            let b1 = Arc::clone(&barrier);
            let delete_task = tokio::spawn(async move {
                b1.wait().await;
                s1.delete_session(session_id).await
            });
            let s2 = Arc::clone(&store);
            let b2 = Arc::clone(&barrier);
            let rotate_task = tokio::spawn(async move {
                b2.wait().await;
                s2.rotate(&live_hash, &next_hash, now + Duration::days(30), "ua", now)
                    .await
            });

            delete_task
                .await
                .unwrap()
                .expect("delete_session must not fail");
            let rotate_res = rotate_task.await.unwrap().expect("rotate must not fail");
            assert!(
                matches!(
                    rotate_res,
                    RotateOutcome::Rotated(_) | RotateOutcome::NotFound
                ),
                "round {round}: unexpected rotate outcome {rotate_res:?}"
            );
            for hash in [live_hash, next_hash] {
                assert!(
                    store
                        .find_session_by_token_hash(&hash)
                        .await
                        .unwrap()
                        .is_none(),
                    "round {round}: session must be deleted"
                );
            }
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_delete_active_session_for_identity_and_rotation_do_not_deadlock() {
        let (_fixture, store) = concurrent_store().await;
        let store = Arc::new(store);
        let now = Utc::now();

        for round in 0..40_u32 {
            let mut live_hash = [0_u8; 32];
            live_hash[0] = 7;
            live_hash[1..5].copy_from_slice(&round.to_be_bytes());
            let mut next_hash = [0_u8; 32];
            next_hash[0] = 8;
            next_hash[1..5].copy_from_slice(&round.to_be_bytes());

            let session_id = open_session(&store, "12345", live_hash, Duration::days(30)).await;
            let barrier = Arc::new(Barrier::new(2));

            let s1 = Arc::clone(&store);
            let b1 = Arc::clone(&barrier);
            let delete_task = tokio::spawn(async move {
                b1.wait().await;
                s1.delete_active_session_for_identity(&identity("12345"), session_id, now)
                    .await
            });
            let s2 = Arc::clone(&store);
            let b2 = Arc::clone(&barrier);
            let rotate_task = tokio::spawn(async move {
                b2.wait().await;
                s2.rotate(&live_hash, &next_hash, now + Duration::days(30), "ua", now)
                    .await
            });

            let deleted = delete_task
                .await
                .unwrap()
                .expect("delete_active_session_for_identity must not fail");
            assert_eq!(deleted, 1, "round {round}: live session must be deleted");
            let rotate_res = rotate_task.await.unwrap().expect("rotate must not fail");
            assert!(
                matches!(
                    rotate_res,
                    RotateOutcome::Rotated(_) | RotateOutcome::NotFound
                ),
                "round {round}: unexpected rotate outcome {rotate_res:?}"
            );
            for hash in [live_hash, next_hash] {
                assert!(
                    store
                        .find_session_by_token_hash(&hash)
                        .await
                        .unwrap()
                        .is_none(),
                    "round {round}: session must be deleted"
                );
            }
        }
    }

    #[tokio::test]
    async fn rotate_missing_token_keeps_pooled_connection_alive() {
        let (db, store) = store().await;
        let now = Utc::now();

        if db.is_postgres() {
            // Fill the default 5-connection pool so every slot's backend PID is
            // known; then any connection closed on drop must be replaced by a
            // new backend with a different PID.
            async fn pool_pids(db: &sqly::Database) -> BTreeSet<i32> {
                let mut txs = Vec::with_capacity(5);
                let mut pids = BTreeSet::new();
                for _ in 0..5 {
                    let mut tx = db.begin_write().await.unwrap();
                    let pid: i32 = tx
                        .query("SELECT pg_backend_pid() AS pid")
                        .fetch_one()
                        .await
                        .unwrap()
                        .try_get("pid")
                        .unwrap();
                    pids.insert(pid);
                    txs.push(tx);
                }
                for tx in txs {
                    tx.rollback().await.unwrap();
                }
                pids
            }

            let pids_before = pool_pids(&db).await;
            assert_eq!(pids_before.len(), 5);

            let outcome = store
                .rotate(
                    &[9_u8; 32],
                    &[8_u8; 32],
                    now + Duration::days(30),
                    "ua",
                    now,
                )
                .await
                .unwrap();
            assert_eq!(outcome, RotateOutcome::NotFound);

            let pids_after = pool_pids(&db).await;
            assert_eq!(
                pids_before, pids_after,
                "rotating an unknown token must return the pooled connection instead of closing it"
            );
        } else {
            // In-memory SQLite has a 1-connection pool. A TEMP table lives only
            // for the lifetime of that connection.
            db.query("CREATE TEMP TABLE conn_marker (id INTEGER)")
                .execute()
                .await
                .unwrap();

            let outcome = store
                .rotate(
                    &[9_u8; 32],
                    &[8_u8; 32],
                    now + Duration::days(30),
                    "ua",
                    now,
                )
                .await
                .unwrap();
            assert_eq!(outcome, RotateOutcome::NotFound);

            let marker_exists: i64 = db
                .query(
                    "SELECT COUNT(*) AS count FROM sqlite_temp_master WHERE name = 'conn_marker'",
                )
                .fetch_one()
                .await
                .unwrap()
                .try_get("count")
                .unwrap();
            assert_eq!(
                marker_exists, 1,
                "rotating an unknown token must return the SQLite connection to the pool instead of closing it"
            );
        }
    }
}
