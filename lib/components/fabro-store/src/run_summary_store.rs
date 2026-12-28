//! The `runs` row: the summary the run list, the board and the scheduler
//! read, written by a Petri run's projector from its projection, beside
//! the platform records and the projection tables in the same database.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::{Arc, PoisonError, RwLock};

use chrono::{DateTime, Utc};
use fabro_types::{PullRequestCreationId, Run, RunId, RunSize, RunStatusKind, RunTiming, timing};
use serde::Deserialize;
use sqly::{Database, Query, Row, Transaction};
use strum::VariantArray as _;

use crate::platform_records::{PlatformRecordHook, PlatformRecordStore};
use crate::run_summary::{build_summary, projected_usage};
use crate::{Error, Result, RunProjection};

/// The `runs` row of a Petri run, written by its projector: every column the
/// list views and the scheduler read.
const UPSERT_PETRI_RUN_SQL: &str = r"
INSERT INTO runs (
    id, created_at_ms, started_at_ms, last_event_at_ms, completed_at_ms,
    status, archived_at_ms, parent_id, title, workflow_slug, workflow_name,
    repository_name, automation_id, diff_additions, diff_deletions,
    total_usd_micros, summary_json
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
)
ON CONFLICT(id) DO UPDATE SET
    created_at_ms = excluded.created_at_ms,
    started_at_ms = excluded.started_at_ms,
    last_event_at_ms = excluded.last_event_at_ms,
    completed_at_ms = excluded.completed_at_ms,
    status = excluded.status,
    archived_at_ms = excluded.archived_at_ms,
    parent_id = excluded.parent_id,
    title = excluded.title,
    workflow_slug = excluded.workflow_slug,
    workflow_name = excluded.workflow_name,
    repository_name = excluded.repository_name,
    automation_id = excluded.automation_id,
    diff_additions = excluded.diff_additions,
    diff_deletions = excluded.diff_deletions,
    total_usd_micros = excluded.total_usd_micros,
    summary_json = excluded.summary_json
";

/// What a run summary is decoded from, after `SELECT `.
const RUN_SUMMARIES_SQL: &str = r"
       runs.id, runs.summary_json,
       (SELECT COUNT(*) FROM runs AS child WHERE child.parent_id = runs.id) AS children_count
FROM runs";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunSummarySort {
    #[default]
    CreatedAt,
    UpdatedAt,
    Status,
    Elapsed,
    #[serde(rename = "repo")]
    Repository,
    Title,
    Workflow,
    Changes,
    Size,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunSummarySortDirection {
    Asc,
    #[default]
    Desc,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunSummaryVisibility {
    All,
    Default {
        include_archived: bool,
    },
    Selected {
        statuses: Vec<RunStatusKind>,
        archived: bool,
    },
}

impl Default for RunSummaryVisibility {
    fn default() -> Self {
        Self::Default {
            include_archived: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunSummaryListQuery {
    pub parent_id:     Option<RunId>,
    pub automation_id: Option<String>,
    pub visibility:    RunSummaryVisibility,
    pub sort:          RunSummarySort,
    pub direction:     RunSummarySortDirection,
    pub limit:         u32,
    pub offset:        u32,
}

impl Default for RunSummaryListQuery {
    fn default() -> Self {
        Self {
            parent_id:     None,
            automation_id: None,
            visibility:    RunSummaryVisibility::default(),
            sort:          RunSummarySort::default(),
            direction:     RunSummarySortDirection::default(),
            limit:         100,
            offset:        0,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunSummaryPage {
    pub data:     Vec<Run>,
    pub total:    u64,
    pub has_more: bool,
}

#[derive(Clone)]
pub struct RunSummaryStore {
    db:            Database,
    /// Called after a platform record of a run is committed: the
    /// projector's wake-up.
    platform_hook: Arc<RwLock<Option<PlatformRecordHook>>>,
}

impl std::fmt::Debug for RunSummaryStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RunSummaryStore").finish_non_exhaustive()
    }
}

impl RunSummaryStore {
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self {
            db,
            platform_hook: Arc::new(RwLock::new(None)),
        }
    }

    /// The database this store's tables live in: the `runs` row, the
    /// platform records and the Petri projection tables. The server's one
    /// database; a test fixture's own.
    #[must_use]
    pub fn database(&self) -> &Database {
        &self.db
    }

    /// The platform records in the same database.
    #[must_use]
    pub fn platform_records(&self) -> PlatformRecordStore {
        PlatformRecordStore::new(self.db.clone())
    }

    /// Install the wake-up called after a platform record of a run is
    /// committed.
    pub fn set_platform_record_hook(&self, hook: PlatformRecordHook) {
        *self
            .platform_hook
            .write()
            .unwrap_or_else(PoisonError::into_inner) = Some(hook);
    }

    /// Wake the run's projector: a platform record was committed for the run.
    pub fn notify_platform_record(&self, run_id: RunId) {
        let hook = self
            .platform_hook
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(hook) = hook {
            hook(run_id);
        }
    }

    /// The stored projection of a run, as the run's projector last
    /// committed it, or `None` when no view pass has run for it yet, or a
    /// pass found no `run.created` record, as one after a delete does.
    pub async fn load_petri_projection(
        &self,
        run_id: &RunId,
    ) -> Result<Option<Arc<RunProjection>>> {
        let row = self
            .db
            .query("SELECT projection_json FROM petri_projection WHERE run_id = $1")
            .bind(run_id.to_string())
            .fetch_optional()
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let json: String = row.try_get("projection_json")?;
        let projection: Option<RunProjection> = serde_json::from_str(&json)?;
        Ok(projection.map(Arc::new))
    }

    /// Write the `runs` row of a run from its projection, in the caller's
    /// transaction: the columns the list views and the scheduler read, and
    /// the summary JSON.
    pub async fn write_petri_run_row(
        transaction: &mut Transaction,
        run_id: &RunId,
        projection: &RunProjection,
    ) -> Result<()> {
        let record = PreparedRunSummary::from_projection(run_id, projection);
        let run = &record.run;
        let diff = run.diff.unwrap_or_default();
        let summary_json = serde_json::to_string(run)?;
        transaction
            .query(UPSERT_PETRI_RUN_SQL)
            .bind(run_id.to_string())
            .bind(run.timestamps.created_at.timestamp_millis())
            .bind(
                run.timestamps
                    .started_at
                    .map(|value| value.timestamp_millis()),
            )
            .bind(
                run.timestamps
                    .last_event_at
                    .unwrap_or(run.timestamps.created_at)
                    .timestamp_millis(),
            )
            .bind(
                run.timestamps
                    .completed_at
                    .map(|value| value.timestamp_millis()),
            )
            .bind(run.lifecycle.status.kind().to_string())
            .bind(
                run.lifecycle
                    .archived_at
                    .map(|value| value.timestamp_millis()),
            )
            .bind(run.parent_id.map(|value| value.to_string()))
            .bind(&*without_nul(&run.title))
            .bind(run.workflow.slug.as_deref().map(without_nul).as_deref())
            .bind(record.workflow_name.as_deref().map(without_nul).as_deref())
            .bind(
                record
                    .repository_name
                    .as_deref()
                    .map(without_nul)
                    .as_deref(),
            )
            .bind(
                run.automation
                    .as_ref()
                    .map(|automation| without_nul(&automation.id))
                    .as_deref(),
            )
            .bind(diff.additions)
            .bind(diff.deletions)
            .bind(record.total_usd_micros)
            .bind(summary_json)
            .execute()
            .await?;
        Ok(())
    }

    /// Delete the `runs` row of a run, in the caller's transaction.
    pub async fn delete_petri_run_row(transaction: &mut Transaction, run_id: &RunId) -> Result<()> {
        transaction
            .query("DELETE FROM runs WHERE id = $1")
            .bind(run_id.to_string())
            .execute()
            .await?;
        Ok(())
    }

    /// Whether a run with `run_id` is stored.
    pub async fn contains(&self, run_id: &RunId) -> Result<bool> {
        Ok(self
            .db
            .query("SELECT EXISTS(SELECT 1 FROM runs WHERE id = $1) AS stored")
            .bind(run_id.to_string())
            .fetch_one()
            .await?
            .try_get("stored")?)
    }

    pub async fn get(&self, run_id: &RunId, now: DateTime<Utc>) -> Result<Option<Run>> {
        let row = self
            .db
            .query("SELECT ")
            .push(RUN_SUMMARIES_SQL)
            .push(" WHERE runs.id = ")
            .push_bind(run_id.to_string())
            .fetch_optional()
            .await?;
        row.map(|row| decode_run_row(&row, now)).transpose()
    }

    /// Every current run row, without the bounded HTTP-list visibility or
    /// pagination semantics.
    pub async fn list_all(&self, now: DateTime<Utc>) -> Result<Vec<Run>> {
        let rows = push_order(
            self.db.query("SELECT ").push(RUN_SUMMARIES_SQL),
            RunSummarySort::CreatedAt,
            RunSummarySortDirection::Desc,
            now,
        )
        .fetch_all()
        .await?;
        decode_run_rows(&rows, now)
    }

    /// Every current run row whose durable status matches one of `statuses`.
    pub async fn list_by_statuses(
        &self,
        statuses: &[RunStatusKind],
        now: DateTime<Utc>,
    ) -> Result<Vec<Run>> {
        if statuses.is_empty() {
            return Ok(Vec::new());
        }
        let query = self
            .db
            .query("SELECT ")
            .push(RUN_SUMMARIES_SQL)
            .push(" WHERE status IN (");
        let rows = push_order(
            push_statuses(query, statuses).push(")"),
            RunSummarySort::CreatedAt,
            RunSummarySortDirection::Desc,
            now,
        )
        .fetch_all()
        .await?;
        decode_run_rows(&rows, now)
    }

    /// Run ids whose latest pull request creation request has no later
    /// record that resolves it. A newer request supersedes the old one;
    /// `created`, `linked` and `unlinked` resolve any pending request;
    /// `failed` resolves only the request whose creation id it names.
    /// Callers still read each candidate's projection to confirm, so this
    /// must never omit a genuinely pending run, but it keeps the set
    /// bounded by in-flight requests rather than by every run that ever
    /// asked for a pull request.
    pub async fn list_pull_request_creation_candidate_run_ids(&self) -> Result<Vec<RunId>> {
        // One row per unsuperseded request and later failure. The creation
        // ids are compared here because PostgreSQL's JSON functions fail on
        // a record holding `\u0000`, which a failure's error text can.
        let rows = self
            .db
            .query(
                "SELECT requested.run_id, requested.record_json AS requested_json, \
                 failed.record_json AS failed_json \
                 FROM platform_records AS requested \
                 LEFT JOIN platform_records AS failed \
                   ON failed.run_id = requested.run_id \
                   AND failed.seq > requested.seq \
                   AND failed.kind = 'pull_request.failed' \
                 WHERE requested.kind = 'pull_request.requested' \
                   AND NOT EXISTS ( \
                     SELECT 1 FROM platform_records AS later \
                     WHERE later.run_id = requested.run_id \
                       AND later.seq > requested.seq \
                       AND later.kind IN ( \
                         'pull_request.requested', \
                         'pull_request.created', \
                         'pull_request.linked', \
                         'pull_request.unlinked' \
                       ) \
                   )",
            )
            .fetch_all()
            .await?;
        // A run has at most one unsuperseded request: its latest.
        let mut pending = BTreeMap::new();
        for row in &rows {
            let run_id = parse_stored_run_id(row.try_get("run_id")?)?;
            let requested: CreationReference =
                serde_json::from_str(&row.try_get::<String>("requested_json")?)?;
            let failed = row
                .try_get::<Option<String>>("failed_json")?
                .map(|json| serde_json::from_str::<CreationReference>(&json))
                .transpose()?;
            let resolved = failed.is_some_and(|failed| {
                failed.creation_id.is_some() && failed.creation_id == requested.creation_id
            });
            *pending.entry(run_id).or_insert(true) &= !resolved;
        }
        Ok(pending
            .into_iter()
            .filter_map(|(run_id, pending)| pending.then_some(run_id))
            .collect())
    }

    /// Identity fields for every stored run, for selector resolution without
    /// decoding full summaries.
    pub async fn list_identities(&self) -> Result<Vec<RunSummaryIdentity>> {
        let rows = self
            .db
            .query("SELECT id, workflow_slug, summary_json FROM runs")
            .fetch_all()
            .await?;
        rows.iter()
            .map(|row| {
                let stored_id: String = row.try_get("id")?;
                let id = parse_stored_run_id(stored_id)?;
                let summary: IdentitySummary =
                    serde_json::from_str(&row.try_get::<String>("summary_json")?)?;
                Ok(RunSummaryIdentity {
                    id,
                    workflow_slug: row.try_get("workflow_slug")?,
                    workflow_name: summary.workflow.name,
                    repository_origin_url: summary
                        .repository
                        .and_then(|repository| repository.origin_url),
                })
            })
            .collect()
    }

    pub async fn list(
        &self,
        query: &RunSummaryListQuery,
        now: DateTime<Utc>,
    ) -> Result<RunSummaryPage> {
        // One statement, so the total counts the runs the page was cut from.
        let counted = push_filters(self.db.query("SELECT (SELECT COUNT(*) FROM runs"), query)
            .push(") AS total, ")
            .push(RUN_SUMMARIES_SQL);
        let rows = push_order(
            push_filters(counted, query),
            query.sort,
            query.direction,
            now,
        )
        .push(" LIMIT ")
        .push_bind(i64::from(query.limit))
        .push(" OFFSET ")
        .push_bind(i64::from(query.offset))
        .fetch_all()
        .await?;

        let total: i64 = match rows.first() {
            Some(row) => row.try_get("total")?,
            None if query.offset == 0 => 0,
            // A page past the end has no row to carry the total.
            None => push_filters(self.db.query("SELECT COUNT(*) AS total FROM runs"), query)
                .fetch_one()
                .await?
                .try_get("total")?,
        };
        let data = decode_run_rows(&rows, now)?;
        let total = u64::try_from(total).expect("COUNT(*) is non-negative");
        let consumed = u64::from(query.offset).saturating_add(data.len() as u64);
        Ok(RunSummaryPage {
            has_more: !data.is_empty() && consumed < total,
            data,
            total,
        })
    }
}

/// Identity fields of a stored run summary, cheap to list for selector
/// resolution.
#[derive(Debug, Clone)]
pub struct RunSummaryIdentity {
    pub id:                    RunId,
    pub workflow_slug:         Option<String>,
    pub workflow_name:         Option<String>,
    pub repository_origin_url: Option<String>,
}

/// The fields [`RunSummaryStore::list_identities`] reads from a stored
/// summary.
#[derive(Deserialize)]
struct IdentitySummary {
    workflow:   IdentityWorkflow,
    #[serde(default)]
    repository: Option<IdentityRepository>,
}

#[derive(Deserialize)]
struct IdentityWorkflow {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct IdentityRepository {
    #[serde(default)]
    origin_url: Option<String>,
}

/// The pull request creation a stored record names.
#[derive(Deserialize)]
struct CreationReference {
    #[serde(default)]
    creation_id: Option<PullRequestCreationId>,
}

#[derive(Debug)]
struct PreparedRunSummary {
    run:              Run,
    workflow_name:    Option<String>,
    repository_name:  Option<String>,
    total_usd_micros: Option<i64>,
}

impl PreparedRunSummary {
    fn from_projection(run_id: &RunId, projection: &RunProjection) -> Self {
        let mut run = build_summary(projection, run_id);
        if run.timing.is_none() {
            let at = run
                .timestamps
                .last_event_at
                .unwrap_or(run.timestamps.created_at);
            run.timing = projection.live_run_timing(at);
        }
        let usage = projected_usage(projection);
        let workflow_name = run.workflow.display_name().map(str::to_string);
        let repository_name = run
            .repository
            .as_ref()
            .map(|repository| repository.name.clone());

        Self {
            run,
            workflow_name,
            repository_name,
            total_usd_micros: usage.cost.map(|cost| column_count(cost.usd_micros)),
        }
    }
}

/// A usage count as the read model stores it: the columns are signed,
/// so a count past `i64::MAX` saturates rather than wrapping negative.
fn column_count(count: u64) -> i64 {
    i64::try_from(count).unwrap_or(i64::MAX)
}

/// `value` as the `runs` columns the list sorts and filters by hold it, with
/// any NUL character replaced. PostgreSQL refuses NUL in text, and refusing
/// the row instead would hold the run's view for good over text its records
/// already accepted. `summary_json` keeps the text as it was, escaped.
fn without_nul(value: &str) -> Cow<'_, str> {
    if value.contains('\0') {
        Cow::Owned(value.replace('\0', "\u{FFFD}"))
    } else {
        Cow::Borrowed(value)
    }
}

fn push_statuses<'q>(mut query: Query<'q, Row>, statuses: &[RunStatusKind]) -> Query<'q, Row> {
    for (index, status) in statuses.iter().enumerate() {
        if index > 0 {
            query = query.push(", ");
        }
        query = query.push_bind(status.to_string());
    }
    query
}

fn push_filters<'q>(mut query: Query<'q, Row>, filters: &RunSummaryListQuery) -> Query<'q, Row> {
    query = query.push(" WHERE 1 = 1");
    if let Some(parent_id) = filters.parent_id {
        query = query
            .push(" AND parent_id = ")
            .push_bind(parent_id.to_string());
    }
    if let Some(automation_id) = &filters.automation_id {
        query = query.push(" AND automation_id = ").push_bind(automation_id);
    }

    match &filters.visibility {
        RunSummaryVisibility::All => query,
        RunSummaryVisibility::Default { include_archived } => query
            .push(if *include_archived {
                " AND (archived_at_ms IS NOT NULL OR status <> "
            } else {
                " AND (archived_at_ms IS NULL AND status <> "
            })
            .push_bind(RunStatusKind::Removing.to_string())
            .push(")"),
        RunSummaryVisibility::Selected { statuses, archived } => {
            // `1 = 0` selects nothing when neither condition is asked for.
            query = query.push(if *archived {
                " AND (archived_at_ms IS NOT NULL"
            } else {
                " AND (1 = 0"
            });
            if !statuses.is_empty() {
                query = query.push(" OR (archived_at_ms IS NULL AND status IN (");
                query = push_statuses(query, statuses).push("))");
            }
            query.push(")")
        }
    }
}

/// Status sort rank from [`RunStatusKind::board_rank`], so the SQL order and
/// the board column order share one source. Archived runs rank 7, matching
/// the `archived` board column.
fn push_status_rank(mut query: Query<'_, Row>) -> Query<'_, Row> {
    query = query.push("CASE WHEN archived_at_ms IS NOT NULL THEN 7");
    for kind in RunStatusKind::VARIANTS {
        query = query
            .push(" WHEN status = ")
            .push_bind(kind.to_string())
            .push(" THEN ")
            .push_bind(i64::from(kind.board_rank()));
    }
    query.push(" ELSE 9 END")
}

/// Size sort rank from [`RunSize::BUCKET_MAX_USD_MICROS`], so the SQL order
/// and the displayed size buckets share one source.
fn push_size_rank(mut query: Query<'_, Row>) -> Query<'_, Row> {
    query = query.push("CASE");
    let mut rank = 0_i64;
    for (_, max_usd_micros) in RunSize::BUCKET_MAX_USD_MICROS {
        query = query
            .push(" WHEN COALESCE(total_usd_micros, 0) <= ")
            .push_bind(column_count(max_usd_micros))
            .push(" THEN ")
            .push_bind(rank);
        rank += 1;
    }
    query.push(" ELSE ").push_bind(rank).push(" END")
}

/// `LOWER` folds ASCII letters only on both databases: SQLite's always does,
/// and PostgreSQL's does for these columns' `C` collation.
fn push_order(
    mut query: Query<'_, Row>,
    sort: RunSummarySort,
    direction: RunSummarySortDirection,
    now: DateTime<Utc>,
) -> Query<'_, Row> {
    query = query.push(" ORDER BY ");
    query = match sort {
        RunSummarySort::CreatedAt => query.push("created_at_ms"),
        RunSummarySort::UpdatedAt => query.push("last_event_at_ms"),
        RunSummarySort::Status => push_status_rank(query),
        RunSummarySort::Elapsed => query
            .push("(COALESCE(completed_at_ms, ")
            .push_bind(now.timestamp_millis())
            .push(") - COALESCE(started_at_ms, created_at_ms))"),
        RunSummarySort::Repository => query.push("LOWER(COALESCE(repository_name, ''))"),
        RunSummarySort::Title => query.push("LOWER(TRIM(title))"),
        RunSummarySort::Workflow => query.push("LOWER(COALESCE(workflow_name, ''))"),
        RunSummarySort::Changes => query.push("(diff_additions + diff_deletions)"),
        RunSummarySort::Size => push_size_rank(query),
    };
    query.push(match direction {
        RunSummarySortDirection::Asc => " ASC, id DESC",
        RunSummarySortDirection::Desc => " DESC, id DESC",
    })
}

fn parse_stored_run_id(stored_id: String) -> Result<RunId> {
    stored_id
        .parse::<RunId>()
        .map_err(|_| Error::RunSummaryMismatch {
            run_id: stored_id,
            field:  "id",
        })
}

fn decode_run_row(row: &Row, now: DateTime<Utc>) -> Result<Run> {
    let stored_id: String = row.try_get("id")?;
    let summary_json: String = row.try_get("summary_json")?;
    let children_count: i64 = row.try_get("children_count")?;
    let mut run: Run = serde_json::from_str(&summary_json)?;
    if stored_id != run.id.to_string() {
        return Err(Error::RunSummaryMismatch {
            run_id: stored_id,
            field:  "id",
        });
    }
    run.children_count = u64::try_from(children_count).map_err(|_| Error::RunSummaryMismatch {
        run_id: run.id.to_string(),
        field:  "children_count",
    })?;
    overlay_live_wall_time(&mut run, now);
    Ok(run)
}

fn decode_run_rows(rows: &[Row], now: DateTime<Utc>) -> Result<Vec<Run>> {
    rows.iter().map(|row| decode_run_row(row, now)).collect()
}

fn overlay_live_wall_time(run: &mut Run, now: DateTime<Utc>) {
    if run.timestamps.completed_at.is_some() {
        return;
    }
    let Some(started_at) = run.timestamps.started_at else {
        return;
    };
    let wall_time_ms = timing::elapsed_ms(started_at, now);
    run.timing = Some(
        run.timing
            .unwrap_or_else(|| RunTiming::wall_only(wall_time_ms))
            .with_wall_time(wall_time_ms),
    );
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use chrono::{DateTime, Utc};
    use fabro_db::test_support::TestDatabase;
    use fabro_types::{
        AutomationRef, BlockedReason, Conclusion, DiffSummary, DirtyStatus, FailureReason,
        GitContext, PendingReason, PetriAdmission, PullRequestCreationId, RunDiff, RunGraph, RunId,
        RunProjection, RunSize, RunSpec, RunStatus, RunStatusKind, RunTiming, StageOutcome,
        SuccessReason, WorkflowSettings, test_support,
    };
    use lithos_llm::types::{Cost, CostSource, TokenCounts, Usage};
    use strum::VariantArray as _;
    use tokio::task::JoinSet;
    use ulid::Ulid;

    use super::{
        RunSummaryListQuery, RunSummarySort, RunSummarySortDirection, RunSummaryStore,
        RunSummaryVisibility,
    };
    use crate::platform_records::{
        PlatformRecord, PullRequestCreatedRecord, PullRequestFailedRecord,
        PullRequestRequestedRecord,
    };

    fn dt(value: &str) -> DateTime<Utc> {
        value.parse().unwrap()
    }

    fn run_id(timestamp_ms: u64, random: u128) -> RunId {
        RunId::from(Ulid::from_parts(timestamp_ms, random))
    }

    fn projection(run_id: RunId, title: &str, created_at: DateTime<Utc>) -> RunProjection {
        RunProjection::new(
            title.to_string(),
            RunSpec {
                run_id,
                settings: WorkflowSettings::default(),
                graph: RunGraph::new("test"),
                graph_source: None,
                workflow_slug: Some("test-workflow".to_string()),
                workflow_version_id: None,
                target: None,
                automation: None,
                source_directory: None,
                labels: HashMap::new(),
                provenance: test_support::test_run_provenance(),
                definition_blob: None,
                spec_blob: None,
                git: None,
                fork_source_ref: None,
                admission: PetriAdmission::default(),
            },
            created_at,
        )
    }

    async fn store() -> (TestDatabase, RunSummaryStore) {
        let db = TestDatabase::new().await;
        let store = RunSummaryStore::new((*db).clone());
        (db, store)
    }

    /// Write the run's row as its projector does.
    async fn write(store: &RunSummaryStore, projection: &RunProjection) {
        let mut transaction = store.db.begin_write().await.unwrap();
        RunSummaryStore::write_petri_run_row(&mut transaction, &projection.spec.run_id, projection)
            .await
            .unwrap();
        transaction.commit().await.unwrap();
    }

    fn sample_status(kind: RunStatusKind) -> RunStatus {
        match kind {
            RunStatusKind::Submitted => RunStatus::Submitted,
            RunStatusKind::Pending => RunStatus::Pending {
                reason: PendingReason::ApprovalRequired,
            },
            RunStatusKind::Runnable => RunStatus::Runnable,
            RunStatusKind::Starting => RunStatus::Starting,
            RunStatusKind::Running => RunStatus::Running,
            RunStatusKind::Blocked => RunStatus::Blocked {
                blocked_reason: BlockedReason::HumanInputRequired,
            },
            RunStatusKind::Paused => RunStatus::Paused { prior_block: None },
            RunStatusKind::Removing => RunStatus::Removing,
            RunStatusKind::Succeeded => RunStatus::Succeeded {
                reason: SuccessReason::Completed,
            },
            RunStatusKind::Failed => RunStatus::Failed {
                reason: FailureReason::WorkflowError,
            },
            RunStatusKind::Dead => RunStatus::Dead,
        }
    }

    #[tokio::test]
    async fn every_status_kind_writes_within_schema_check() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        for (index, kind) in RunStatusKind::VARIANTS.iter().enumerate() {
            let id = run_id(
                created_at.timestamp_millis().cast_unsigned(),
                u128::try_from(index).unwrap() + 1,
            );
            let mut projected = projection(id, "status", created_at);
            projected.status = sample_status(*kind);
            write(&store, &projected).await;
        }
    }

    #[tokio::test]
    async fn a_rewrite_replaces_the_row_and_get_applies_children_count() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let parent_id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let child_id = run_id(created_at.timestamp_millis().cast_unsigned() + 1, 2);

        write(&store, &projection(parent_id, "parent", created_at)).await;
        let mut child = projection(child_id, "first title", created_at);
        child.parent_id = Some(parent_id);
        write(&store, &child).await;
        child.title = "new title".to_string();
        child.last_event_at = created_at + chrono::Duration::seconds(2);
        write(&store, &child).await;

        let parent = store.get(&parent_id, created_at).await.unwrap().unwrap();
        let child = store.get(&child_id, created_at).await.unwrap().unwrap();
        assert_eq!(parent.children_count, 1);
        assert_eq!(child.title, "new title");
        assert!(store.contains(&child_id).await.unwrap());
        assert!(!store.contains(&run_id(1, 99)).await.unwrap());
    }

    #[tokio::test]
    async fn list_filters_sorts_and_paginates() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let first_id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let second_id = run_id(created_at.timestamp_millis().cast_unsigned() + 1, 2);
        let archived_id = run_id(created_at.timestamp_millis().cast_unsigned() + 2, 3);

        let mut first = projection(first_id, "bravo", created_at);
        first.spec.automation = Some(AutomationRef {
            id:              "nightly".to_string(),
            name:            None,
            trigger_id:      None,
            workflow_source: None,
        });
        let mut second = projection(second_id, "alpha", created_at);
        second.spec.automation = Some(AutomationRef {
            id:              "nightly".to_string(),
            name:            None,
            trigger_id:      None,
            workflow_source: None,
        });
        let mut archived = projection(archived_id, "charlie", created_at);
        archived.archived_at = Some(created_at);
        for projected in [first, second, archived] {
            write(&store, &projected).await;
        }

        let page = store
            .list(
                &RunSummaryListQuery {
                    automation_id: Some("nightly".to_string()),
                    sort: RunSummarySort::Title,
                    direction: RunSummarySortDirection::Asc,
                    limit: 1,
                    ..RunSummaryListQuery::default()
                },
                created_at,
            )
            .await
            .unwrap();
        assert_eq!(page.total, 2);
        assert!(page.has_more);
        assert_eq!(page.data[0].title, "alpha");

        let archived = store
            .list(
                &RunSummaryListQuery {
                    visibility: RunSummaryVisibility::Selected {
                        statuses: Vec::new(),
                        archived: true,
                    },
                    ..RunSummaryListQuery::default()
                },
                created_at,
            )
            .await
            .unwrap();
        assert_eq!(archived.data.len(), 1);
        assert_eq!(archived.data[0].id, archived_id);
    }

    #[tokio::test]
    async fn a_page_past_the_end_carries_the_total() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        write(&store, &projection(id, "only", created_at)).await;
        let past = RunSummaryListQuery {
            offset: 5,
            ..RunSummaryListQuery::default()
        };
        let page = store.list(&past, created_at).await.unwrap();
        assert_eq!((page.data.len(), page.total, page.has_more), (0, 1, false));
    }

    /// The default list hides an archived run, so each page read while the
    /// one run is archived and unarchived holds it and counts it, or neither.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_page_and_its_total_agree_while_runs_change() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        write(&store, &projection(id, "toggled", created_at)).await;

        let toggling = store.clone();
        let writer = tokio::spawn(async move {
            for archived_at in [Some(1_i64), None].into_iter().cycle().take(200) {
                toggling
                    .db
                    .query("UPDATE runs SET archived_at_ms = $1")
                    .bind(archived_at)
                    .execute()
                    .await
                    .unwrap();
            }
        });
        let mut readers = JoinSet::new();
        for _ in 0..4 {
            let store = store.clone();
            readers.spawn(async move {
                for _ in 0..100 {
                    let page = store
                        .list(&RunSummaryListQuery::default(), created_at)
                        .await
                        .unwrap();
                    assert_eq!(page.data.len() as u64, page.total);
                    assert!(!page.has_more);
                }
            });
        }
        while let Some(reader) = readers.join_next().await {
            reader.unwrap();
        }
        writer.await.unwrap();
    }

    /// Every sort in both directions, over rows whose text differs only in
    /// ways the databases could order differently: letter case, padding and
    /// missing values.
    #[tokio::test]
    async fn list_orders_by_every_sort() {
        let (_db, store) = store().await;
        let at = dt("2026-07-11T12:00:00Z");
        let at_ms = at.timestamp_millis();
        let columns = [
            // title, status, repository, workflow, diff, cost, started, completed, updated
            (
                " bravo",
                "running",
                Some("beta"),
                None,
                5,
                None,
                None,
                None,
                30,
            ),
            (
                "Alpha",
                "succeeded",
                None,
                Some("Zed"),
                9,
                Some(300_000_000),
                Some(0),
                Some(50),
                10,
            ),
            (
                "charlie",
                "submitted",
                Some("Alpha"),
                Some("build"),
                1,
                Some(20_000_000),
                Some(80),
                None,
                40,
            ),
            (
                "Delta",
                "failed",
                Some("Gamma"),
                Some("Ask"),
                7,
                Some(20_000_001),
                Some(10),
                Some(20),
                20,
            ),
        ];
        let mut ids = Vec::new();
        for (index, row) in columns.into_iter().enumerate() {
            let offset = u64::try_from(index).unwrap();
            let id = run_id(at_ms.cast_unsigned() + offset, 1);
            write(&store, &projection(id, row.0, id.created_at())).await;
            store
                .db
                .query(
                    "UPDATE runs SET status = $1, repository_name = $2, workflow_name = $3, \
                     diff_additions = $4, total_usd_micros = $5, started_at_ms = $6, \
                     completed_at_ms = $7, last_event_at_ms = $8 WHERE id = $9",
                )
                .bind(row.1)
                .bind(row.2)
                .bind(row.3)
                .bind(i64::from(row.4))
                .bind(row.5.map(i64::from))
                .bind(row.6.map(|ms: i64| at_ms + ms))
                .bind(row.7.map(|ms: i64| at_ms + ms))
                .bind(at_ms + row.8)
                .bind(id.to_string())
                .execute()
                .await
                .unwrap();
            ids.push(id);
        }

        // `now` is 100 ms in: run 0 has 100 ms from its creation, run 1 has
        // 50, run 2 has 20 so far, run 3 has 10.
        let now = at + chrono::Duration::milliseconds(100);
        for (sort, ascending) in [
            (RunSummarySort::CreatedAt, [0, 1, 2, 3]),
            (RunSummarySort::UpdatedAt, [1, 3, 0, 2]),
            (RunSummarySort::Status, [2, 0, 1, 3]),
            (RunSummarySort::Elapsed, [3, 2, 1, 0]),
            (RunSummarySort::Repository, [1, 2, 0, 3]),
            (RunSummarySort::Title, [1, 0, 2, 3]),
            (RunSummarySort::Workflow, [0, 3, 2, 1]),
            (RunSummarySort::Changes, [2, 0, 3, 1]),
            // Runs 0 and 2 share the smallest size; ties go newest first.
            (RunSummarySort::Size, [2, 0, 3, 1]),
        ] {
            let mut descending = ascending;
            descending.reverse();
            if sort == RunSummarySort::Size {
                descending = [1, 3, 2, 0];
            }
            for (direction, expected) in [
                (RunSummarySortDirection::Asc, ascending),
                (RunSummarySortDirection::Desc, descending),
            ] {
                let page = store
                    .list(
                        &RunSummaryListQuery {
                            sort,
                            direction,
                            ..RunSummaryListQuery::default()
                        },
                        now,
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    page.data.iter().map(|run| run.id).collect::<Vec<_>>(),
                    expected.map(|index| ids[index]),
                    "{sort:?} {direction:?}"
                );
            }
        }
    }

    /// PostgreSQL refuses NUL in text, and a refused row would hold the
    /// run's view for good.
    #[tokio::test]
    async fn a_nul_character_in_a_title_does_not_hold_the_row() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        write(&store, &projection(id, "before\0after", created_at)).await;

        let run = store.get(&id, created_at).await.unwrap().unwrap();
        assert_eq!(run.title, "before\0after");
    }

    #[tokio::test]
    async fn identities_carry_the_fields_a_selector_matches() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let mut projected = projection(id, "NUL \0 elsewhere in the summary", created_at);
        projected.spec.graph = RunGraph::new("Release");
        projected.spec.git = Some(GitContext {
            origin_url: "https://github.com/acme/widgets".to_string(),
            branch:     "main".to_string(),
            sha:        None,
            dirty:      DirtyStatus::Clean,
        });
        write(&store, &projected).await;

        let run = store.get(&id, created_at).await.unwrap().unwrap();
        let identities = store.list_identities().await.unwrap();
        assert_eq!(identities.len(), 1);
        assert_eq!(identities[0].id, id);
        assert_eq!(
            identities[0].workflow_slug.as_deref(),
            Some("test-workflow")
        );
        assert_eq!(identities[0].workflow_name, run.workflow.name);
        assert_eq!(
            identities[0].repository_origin_url.as_deref(),
            Some("https://github.com/acme/widgets")
        );
    }

    #[tokio::test]
    async fn list_all_is_unbounded_complete_and_newest_first() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let parent_id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let child_id = run_id(created_at.timestamp_millis().cast_unsigned() + 1, 2);
        let archived_id = run_id(created_at.timestamp_millis().cast_unsigned() + 2, 3);
        let removing_id = run_id(created_at.timestamp_millis().cast_unsigned() + 3, 4);
        let tied_low_id = run_id(created_at.timestamp_millis().cast_unsigned() + 4, 5);
        let tied_high_id = run_id(created_at.timestamp_millis().cast_unsigned() + 4, 6);

        let mut projections = vec![projection(parent_id, "parent", created_at)];
        let mut child = projection(
            child_id,
            "child",
            created_at + chrono::Duration::milliseconds(1),
        );
        child.parent_id = Some(parent_id);
        projections.push(child);
        let mut archived = projection(
            archived_id,
            "archived",
            created_at + chrono::Duration::milliseconds(2),
        );
        archived.archived_at = Some(created_at + chrono::Duration::milliseconds(2));
        projections.push(archived);
        let mut removing = projection(
            removing_id,
            "removing",
            created_at + chrono::Duration::milliseconds(3),
        );
        removing.status = RunStatus::Removing;
        projections.push(removing);
        projections.push(projection(
            tied_low_id,
            "tied-low",
            created_at + chrono::Duration::milliseconds(4),
        ));
        projections.push(projection(
            tied_high_id,
            "tied-high",
            created_at + chrono::Duration::milliseconds(4),
        ));
        for index in 0_u64..101 {
            let timestamp_ms = created_at.timestamp_millis().cast_unsigned() + 10 + index;
            projections.push(projection(
                run_id(timestamp_ms, u128::from(index) + 10),
                "bulk",
                DateTime::from_timestamp_millis(timestamp_ms.cast_signed()).unwrap(),
            ));
        }

        let mut expected_ids = Vec::new();
        for projected in projections {
            expected_ids.push(projected.spec.run_id);
            write(&store, &projected).await;
        }
        expected_ids.sort_by(|left, right| {
            right
                .created_at()
                .cmp(&left.created_at())
                .then_with(|| right.cmp(left))
        });

        let listed = store.list_all(created_at).await.unwrap();
        assert_eq!(listed.len(), 107);
        assert_eq!(
            listed.iter().map(|run| run.id).collect::<Vec<_>>(),
            expected_ids
        );
        assert!(listed.iter().any(|run| run.id == archived_id));
        assert!(listed.iter().any(|run| run.id == removing_id));
        assert_eq!(
            listed
                .iter()
                .find(|run| run.id == parent_id)
                .unwrap()
                .children_count,
            1
        );
        let tied = listed
            .iter()
            .filter(|run| run.id == tied_low_id || run.id == tied_high_id)
            .map(|run| run.id)
            .collect::<Vec<_>>();
        assert_eq!(tied, vec![tied_high_id, tied_low_id]);
    }

    #[tokio::test]
    async fn list_by_statuses_is_exact_and_empty_is_empty() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        for (index, kind) in RunStatusKind::VARIANTS.iter().enumerate() {
            let id = run_id(
                created_at.timestamp_millis().cast_unsigned() + u64::try_from(index).unwrap(),
                u128::try_from(index).unwrap() + 1,
            );
            let mut projected = projection(id, &kind.to_string(), id.created_at());
            projected.status = sample_status(*kind);
            write(&store, &projected).await;
        }

        let startup_statuses = [
            RunStatusKind::Starting,
            RunStatusKind::Running,
            RunStatusKind::Blocked,
            RunStatusKind::Paused,
            RunStatusKind::Removing,
        ];
        let listed = store
            .list_by_statuses(&startup_statuses, created_at)
            .await
            .unwrap();
        assert_eq!(
            listed
                .iter()
                .map(|run| run.lifecycle.status.kind())
                .collect::<std::collections::HashSet<_>>(),
            startup_statuses.into_iter().collect()
        );
        assert_eq!(listed.len(), startup_statuses.len());
        assert!(
            store
                .list_by_statuses(&[], created_at)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn pull_request_creation_candidates_are_the_runs_with_an_unresolved_request() {
        let (_db, store) = store().await;
        let created_at = dt("2026-08-27T12:00:00Z");
        let pending_id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let created_id = run_id(created_at.timestamp_millis().cast_unsigned() + 1, 2);
        let failed_id = run_id(created_at.timestamp_millis().cast_unsigned() + 2, 3);
        let renewed_id = run_id(created_at.timestamp_millis().cast_unsigned() + 3, 4);
        let records = store.platform_records();
        let requested = |creation_id: PullRequestCreationId| {
            PlatformRecord::PullRequestRequested(PullRequestRequestedRecord {
                creation_id,
                model: "test-model".to_string(),
                force: false,
            })
        };
        let first = PullRequestCreationId::new();
        let second = PullRequestCreationId::new();

        // A request with nothing after it is pending.
        records
            .append(&pending_id, &requested(first), None)
            .await
            .unwrap();
        // A created pull request resolves the request before it.
        records
            .append(&created_id, &requested(first), None)
            .await
            .unwrap();
        records
            .append(
                &created_id,
                &PlatformRecord::PullRequestCreated(PullRequestCreatedRecord {
                    number:    7,
                    owner:     "acme".to_string(),
                    repo:      "widgets".to_string(),
                    html_url:  "https://github.com/acme/widgets/pull/7".to_string(),
                    head_sha:  None,
                    draft:     false,
                    operation: None,
                }),
                None,
            )
            .await
            .unwrap();
        // A failure resolves only the request it names.
        records
            .append(&failed_id, &requested(first), None)
            .await
            .unwrap();
        records
            .append(
                &failed_id,
                &PlatformRecord::PullRequestFailed(PullRequestFailedRecord {
                    creation_id: Some(second),
                    error:       "boom".to_string(),
                }),
                None,
            )
            .await
            .unwrap();
        // A newer request supersedes the old one and is itself pending.
        records
            .append(&renewed_id, &requested(first), None)
            .await
            .unwrap();
        records
            .append(&renewed_id, &requested(second), None)
            .await
            .unwrap();

        let mut candidates = store
            .list_pull_request_creation_candidate_run_ids()
            .await
            .unwrap();
        candidates.sort();
        let mut expected = vec![pending_id, failed_id, renewed_id];
        expected.sort();
        assert_eq!(candidates, expected);
    }

    #[tokio::test]
    async fn projection_persists_usage_diff_and_derived_size() {
        let (_db, store) = store().await;
        let created_at = dt("2026-07-11T12:00:00Z");
        let run_id = run_id(created_at.timestamp_millis().cast_unsigned(), 1);
        let mut projection = projection(run_id, "billed", created_at);
        projection.spec.automation = Some(AutomationRef {
            id:              "nightly".to_string(),
            name:            None,
            trigger_id:      None,
            workflow_source: None,
        });
        projection.status = RunStatus::Succeeded {
            reason: SuccessReason::Completed,
        };
        projection.last_event_at = created_at + chrono::Duration::minutes(1);
        projection.conclusion = Some(Conclusion {
            timestamp:            projection.last_event_at,
            status:               StageOutcome::Succeeded,
            timing:               RunTiming::wall_only(60_000),
            failure:              None,
            final_git_commit_sha: None,
            stages:               Vec::new(),
            usage:                Some(Usage {
                tokens: TokenCounts {
                    input:            100,
                    output:           20,
                    reasoning:        5,
                    cache_read:       10,
                    cache_write:      0,
                    long_cache_write: 0,
                },
                cost:   Some(Cost {
                    usd_micros: 21_000_000,
                    source:     CostSource::Catalog,
                }),
            }),
            total_retries:        0,
            diff:                 RunDiff {
                patch:   None,
                summary: Some(DiffSummary {
                    files_changed: 2,
                    additions:     10,
                    deletions:     3,
                }),
            },
        });
        write(&store, &projection).await;

        let row = store
            .db
            .query(
                "SELECT created_at_ms, last_event_at_ms, status, title, workflow_slug, \
                 automation_id, total_usd_micros, diff_additions, diff_deletions \
                 FROM runs WHERE id = $1",
            )
            .bind(run_id.to_string())
            .fetch_one()
            .await
            .unwrap();
        let number = |column| row.try_get::<i64>(column).unwrap();
        let text = |column| row.try_get::<String>(column).unwrap();
        assert_eq!(number("created_at_ms"), created_at.timestamp_millis());
        assert_eq!(
            number("last_event_at_ms"),
            (created_at + chrono::Duration::minutes(1)).timestamp_millis()
        );
        assert_eq!(text("status"), "succeeded");
        assert_eq!(text("title"), "billed");
        assert_eq!(text("workflow_slug"), "test-workflow");
        assert_eq!(text("automation_id"), "nightly");
        assert_eq!(number("total_usd_micros"), 21_000_000);
        assert_eq!(number("diff_additions"), 10);
        assert_eq!(number("diff_deletions"), 3);

        let run = store.get(&run_id, created_at).await.unwrap().unwrap();
        assert_eq!(run.size, RunSize::S);
    }
}
