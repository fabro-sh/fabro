//! Database storage for Ask Fabro conversations.
//!
//! The run event log streams a session's turns live and projects its
//! metadata; the conversation the model sees is pebble's session record,
//! kept here as JSON and written after every turn. Resuming a session reads
//! the record back and continues it on the model it recorded.

use chrono::{DateTime, Utc};
use fabro_types::{RunId, SessionId};
use pebble_coding_agent::state::SessionRecord;
use sqly::{Database, Row};

use crate::{Error, Result, row};

const RECORD_NAME: &str = "run session record";

/// A stored conversation and when it was last written.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredSessionRecord {
    pub run_id:     RunId,
    pub record:     SessionRecord,
    pub updated_at: DateTime<Utc>,
}

/// Reads and writes pebble session records.
pub struct RunSessionRecordStore {
    db: Database,
}

impl std::fmt::Debug for RunSessionRecordStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RunSessionRecordStore")
            .finish_non_exhaustive()
    }
}

impl RunSessionRecordStore {
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    /// Replace the stored record for `session_id`.
    pub async fn put(
        &self,
        session_id: SessionId,
        run_id: RunId,
        record: &SessionRecord,
        updated_at: DateTime<Utc>,
    ) -> Result<()> {
        // JSON escapes a NUL character, so the record holds none to reject.
        let record_json = serde_json::to_string(record)?;
        self.db
            .query(
                r"
INSERT INTO run_session_records (session_id, run_id, record_json, updated_at_ms)
VALUES ($1, $2, $3, $4)
ON CONFLICT(session_id) DO UPDATE SET
    run_id = excluded.run_id,
    record_json = excluded.record_json,
    updated_at_ms = excluded.updated_at_ms
",
            )
            .bind(session_id.to_string())
            .bind(run_id.to_string())
            .bind(record_json)
            .bind(updated_at.timestamp_millis())
            .execute()
            .await?;
        Ok(())
    }

    /// The stored record for `session_id`, if a turn has been persisted.
    pub async fn get(&self, session_id: SessionId) -> Result<Option<StoredSessionRecord>> {
        let row = self
            .db
            .query(
                "SELECT run_id, record_json, updated_at_ms FROM run_session_records WHERE session_id = $1",
            )
            .bind(session_id.to_string())
            .fetch_optional()
            .await?;
        row.as_ref().map(record_from_row).transpose()
    }

    /// Forget the stored record for `session_id`.
    pub async fn delete(&self, session_id: SessionId) -> Result<bool> {
        let result = self
            .db
            .query("DELETE FROM run_session_records WHERE session_id = $1")
            .bind(session_id.to_string())
            .execute()
            .await?;
        Ok(result.rows_affected() > 0)
    }
}

fn record_from_row(row: &Row) -> Result<StoredSessionRecord> {
    let run_id: String = row.try_get("run_id")?;
    let run_id = run_id
        .parse::<RunId>()
        .map_err(|error| Error::InvalidEvent(format!("stored {RECORD_NAME} run id: {error}")))?;
    let record_json: String = row.try_get("record_json")?;
    let record: SessionRecord = serde_json::from_str(&record_json)?;
    let updated_at = row::timestamp_from_row(row, RECORD_NAME, "updated_at_ms")?;
    Ok(StoredSessionRecord {
        run_id,
        record,
        updated_at,
    })
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use fabro_db::test_support::TestDatabase;
    use fabro_types::fixtures;
    use pebble_coding_agent::SessionScope;
    use pebble_coding_agent::state::SESSION_RECORD_FORMAT_VERSION;

    use super::*;

    async fn store() -> (TestDatabase, RunSessionRecordStore) {
        let db = TestDatabase::new().await;
        let store = RunSessionRecordStore::new((*db).clone());
        (db, store)
    }

    fn record(session_id: &SessionId) -> SessionRecord {
        let mut record = SessionRecord::new(SessionScope::root(
            pebble_coding_agent::SessionId::new(session_id.to_string()),
        ));
        record.provider = Some("openai".to_string());
        record.model = Some("gpt-5.4".to_string());
        record.last_event_seq = 7;
        // The record stores timestamps at millisecond precision, so a fixture
        // that expects to read back what it wrote must not carry finer ones.
        let millis = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_789_156_874_678);
        record.created_at = millis;
        record.updated_at = millis;
        record
    }

    #[tokio::test]
    async fn put_then_get_round_trips_the_record() {
        let (_db, store) = store().await;
        let session_id = SessionId::new();
        let record = record(&session_id);
        let updated_at = Utc.with_ymd_and_hms(2026, 9, 11, 12, 0, 0).unwrap();

        store
            .put(session_id, fixtures::RUN_1, &record, updated_at)
            .await
            .unwrap();

        let stored = store.get(session_id).await.unwrap().expect("stored record");
        assert_eq!(stored.run_id, fixtures::RUN_1);
        assert_eq!(stored.record, record);
        assert_eq!(stored.updated_at, updated_at);
    }

    /// A record an older build wrote is read back as it was stored: the
    /// store parses the previous format, and pebble's version check, not a
    /// parse error, is what refuses it on resume. Old runs get no migration.
    #[tokio::test]
    async fn get_reads_a_record_in_the_previous_format_for_pebble_to_refuse() {
        const PREVIOUS_RECORD: &str = include_str!("fixtures/session_record_v4.json");

        let (_db, store) = store().await;
        let session_id = SessionId::new();
        store
            .db
            .query(
                "INSERT INTO run_session_records (session_id, run_id, record_json, updated_at_ms) \
                 VALUES ($1, $2, $3, $4)",
            )
            .bind(session_id.to_string())
            .bind(fixtures::RUN_1.to_string())
            .bind(PREVIOUS_RECORD)
            .bind(1_789_156_874_678_i64)
            .execute()
            .await
            .unwrap();

        let stored = store.get(session_id).await.unwrap().expect("stored record");
        assert_eq!(stored.run_id, fixtures::RUN_1);
        assert_eq!(
            stored.record.format_version,
            SESSION_RECORD_FORMAT_VERSION - 1,
            "the fixture is the previous format"
        );
        assert!(
            !stored.record.is_supported(),
            "pebble refuses the previous format on resume rather than reading it"
        );
        assert_eq!(stored.record.provider.as_deref(), Some("anthropic"));
        assert_eq!(stored.record.model.as_deref(), Some("claude-sonnet-5"));
    }

    #[tokio::test]
    async fn put_replaces_an_earlier_record() {
        let (_db, store) = store().await;
        let session_id = SessionId::new();
        let first = record(&session_id);
        let mut second = first.clone();
        second.last_event_seq = 12;
        let now = Utc::now();

        store
            .put(session_id, fixtures::RUN_1, &first, now)
            .await
            .unwrap();
        store
            .put(session_id, fixtures::RUN_1, &second, now)
            .await
            .unwrap();

        let stored = store.get(session_id).await.unwrap().expect("stored record");
        assert_eq!(stored.record.last_event_seq, 12);
        assert!(store.delete(session_id).await.unwrap());
        assert!(store.get(session_id).await.unwrap().is_none());
    }
}
