use std::str::FromStr as _;

use fabro_db::NulCharacter;
use fabro_types::{GitRunTarget, RunTarget};
use sqly::{Database, Row, Transaction};

use crate::{
    ApiTrigger, Automation, AutomationDraft, AutomationGitWorkflowSource, AutomationId,
    AutomationReplace, AutomationRevision, AutomationStoreError, AutomationTrigger,
    AutomationTriggerId, ScheduleTrigger,
};

/// Shared projection for loading automations with their schedule triggers.
/// A macro rather than a `const` because sqly requires `&'static str` SQL.
macro_rules! select_automations_sql {
    ($suffix:expr) => {
        concat!(
            "SELECT
                a.id,
                a.revision,
                a.name,
                a.description,
                a.environment_id,
                a.last_error,
                a.api_enabled,
                a.target_repository,
                a.target_branch,
                a.target_tag,
                a.target_sha,
                a.target_workflow,
                a.workflow_source_repository,
                a.workflow_source_branch,
                a.workflow_source_tag,
                a.workflow_source_sha,
                t.id AS trigger_id,
                t.enabled AS trigger_enabled,
                t.expression AS trigger_expression
            FROM automations AS a
            LEFT JOIN automation_triggers AS t ON t.automation_id = a.id
            ",
            $suffix
        )
    };
}

#[derive(Clone)]
pub struct AutomationStore {
    db: Database,
}

impl std::fmt::Debug for AutomationStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AutomationStore").finish_non_exhaustive()
    }
}

impl AutomationStore {
    #[must_use]
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    pub async fn list(&self) -> Result<Vec<Automation>, AutomationStoreError> {
        let rows = self
            .db
            .query(select_automations_sql!("ORDER BY a.id, t.id"))
            .fetch_all()
            .await?;
        automations_from_rows(&rows)
    }

    pub async fn get(&self, id: &AutomationId) -> Result<Option<Automation>, AutomationStoreError> {
        let rows = self
            .db
            .query(select_automations_sql!("WHERE a.id = $1 ORDER BY t.id"))
            .bind(id.as_str())
            .fetch_all()
            .await?;
        Ok(automations_from_rows(&rows)?.into_iter().next())
    }

    pub async fn exists(&self, id: &AutomationId) -> Result<bool, AutomationStoreError> {
        let row = self
            .db
            .query("SELECT 1 AS found FROM automations WHERE id = $1")
            .bind(id.as_str())
            .fetch_optional()
            .await?;
        Ok(row.is_some())
    }

    pub async fn references_environment(
        &self,
        environment_id: &str,
    ) -> Result<bool, AutomationStoreError> {
        let row = self
            .db
            .query("SELECT 1 AS found FROM automations WHERE environment_id = $1 LIMIT 1")
            .bind(environment_id)
            .fetch_optional()
            .await?;
        Ok(row.is_some())
    }

    pub async fn set_last_error(
        &self,
        id: &AutomationId,
        message: Option<&str>,
    ) -> Result<(), AutomationStoreError> {
        if let Some(message) = message {
            fabro_db::reject_nul("last_error", message)?;
        }
        let result = self
            .db
            .query("UPDATE automations SET last_error = $1 WHERE id = $2")
            .bind(message)
            .bind(id.as_str())
            .execute()
            .await?;
        if result.rows_affected() == 0 {
            return Err(AutomationStoreError::NotFound { id: id.clone() });
        }
        Ok(())
    }

    pub async fn create(&self, draft: AutomationDraft) -> Result<Automation, AutomationStoreError> {
        let (id, replace) = draft.into();
        let (automation, _) = Automation::from_replace(id.clone(), replace)?;
        reject_nul_text(&automation)?;
        let mut transaction = self.db.begin_write().await?;
        if !insert_automation_ignoring_conflict(&mut transaction, &automation).await? {
            // Dropping an unfinished transaction closes its pooled connection.
            transaction.rollback().await?;
            return Err(AutomationStoreError::AlreadyExists { id });
        }
        transaction.commit().await?;
        Ok(automation)
    }

    pub async fn replace(
        &self,
        id: &AutomationId,
        expected: &AutomationRevision,
        draft: AutomationReplace,
    ) -> Result<Automation, AutomationStoreError> {
        let (automation, _) = Automation::from_replace(id.clone(), draft)?;
        reject_nul_text(&automation)?;
        let target = stored_git_target(&automation);
        let workflow_source = automation.workflow_source.as_ref();
        let mut transaction = self.db.begin_write().await?;
        let result = transaction
            .query(
                r"
            UPDATE automations SET
                revision = $1,
                name = $2,
                description = $3,
                environment_id = $4,
                last_error = NULL,
                api_enabled = $5,
                target_repository = $6,
                target_branch = $7,
                target_tag = $8,
                target_sha = $9,
                target_workflow = $10,
                workflow_source_repository = $11,
                workflow_source_branch = $12,
                workflow_source_tag = $13,
                workflow_source_sha = $14
            WHERE id = $15 AND revision = $16
            ",
            )
            .bind(automation.revision.as_str())
            .bind(&automation.name)
            .bind(automation.description.as_deref())
            .bind(automation.environment_id.as_deref())
            .bind(automation.api_enabled())
            .bind(&target.repo)
            .bind(&target.branch)
            .bind(target.tag.as_deref())
            .bind(target.sha.as_deref())
            .bind(&automation.workflow)
            .bind(workflow_source.map(|source| source.repo.as_str()))
            .bind(workflow_source.map(|source| source.branch.as_str()))
            .bind(workflow_source.and_then(|source| source.tag.as_deref()))
            .bind(workflow_source.and_then(|source| source.sha.as_deref()))
            .bind(id.as_str())
            .bind(expected.as_str())
            .execute()
            .await?;
        if result.rows_affected() == 0 {
            transaction.rollback().await?;
            return Err(revision_mismatch_error(&self.db, id, expected).await?);
        }

        transaction
            .query("DELETE FROM automation_triggers WHERE automation_id = $1")
            .bind(id.as_str())
            .execute()
            .await?;
        insert_schedule_triggers(&mut transaction, &automation).await?;
        transaction.commit().await?;
        Ok(automation)
    }

    pub async fn delete(
        &self,
        id: &AutomationId,
        expected: &AutomationRevision,
    ) -> Result<(), AutomationStoreError> {
        let result = self
            .db
            .query("DELETE FROM automations WHERE id = $1 AND revision = $2")
            .bind(id.as_str())
            .bind(expected.as_str())
            .execute()
            .await?;
        if result.rows_affected() == 0 {
            return Err(revision_mismatch_error(&self.db, id, expected).await?);
        }
        Ok(())
    }
}

struct StoredAutomation {
    id:                AutomationId,
    revision:          AutomationRevision,
    name:              String,
    description:       Option<String>,
    environment_id:    Option<String>,
    last_error:        Option<String>,
    api_enabled:       bool,
    target:            RunTarget,
    workflow:          String,
    workflow_source:   Option<AutomationGitWorkflowSource>,
    schedule_triggers: Vec<ScheduleTrigger>,
}

impl StoredAutomation {
    fn from_row(row: &Row) -> Result<Self, AutomationStoreError> {
        let id_value = row.try_get::<String>("id")?;
        let id = AutomationId::new(id_value.clone()).map_err(|source| {
            AutomationStoreError::StoredId {
                value: id_value,
                source,
            }
        })?;
        let revision = AutomationRevision::from_str(&row.try_get::<String>("revision")?).map_err(
            |source| AutomationStoreError::InvalidRevision {
                id: id.clone(),
                source,
            },
        )?;
        let workflow_source = stored_workflow_source(row, &id)?;
        Ok(Self {
            id,
            revision,
            name: row.try_get("name")?,
            description: row.try_get("description")?,
            environment_id: row.try_get("environment_id")?,
            last_error: row.try_get("last_error")?,
            api_enabled: row.try_get("api_enabled")?,
            target: RunTarget::Git(GitRunTarget {
                repo:   row.try_get("target_repository")?,
                branch: row.try_get("target_branch")?,
                tag:    row.try_get("target_tag")?,
                sha:    row.try_get("target_sha")?,
            }),
            workflow: row.try_get("target_workflow")?,
            workflow_source,
            schedule_triggers: Vec::new(),
        })
    }

    fn push_trigger_row(&mut self, row: &Row) -> Result<(), AutomationStoreError> {
        let Some(id_value) = row.try_get::<Option<String>>("trigger_id")? else {
            return Ok(());
        };
        let id = AutomationTriggerId::new(id_value).map_err(|source| {
            AutomationStoreError::StoredValidation {
                id: self.id.clone(),
                source,
            }
        })?;
        self.schedule_triggers.push(ScheduleTrigger {
            id,
            enabled: row
                .try_get::<Option<bool>>("trigger_enabled")?
                .ok_or_else(|| AutomationStoreError::StoredTriggerShape {
                    id: self.id.clone(),
                })?,
            expression: row
                .try_get::<Option<String>>("trigger_expression")?
                .ok_or_else(|| AutomationStoreError::StoredTriggerShape {
                    id: self.id.clone(),
                })?,
        });
        Ok(())
    }

    fn finish(self) -> Result<Automation, AutomationStoreError> {
        // `from_stored` canonicalizes trigger order and the manual API trigger.
        let mut triggers = self
            .schedule_triggers
            .into_iter()
            .map(AutomationTrigger::Schedule)
            .collect::<Vec<_>>();
        if self.api_enabled {
            triggers.push(AutomationTrigger::Api(ApiTrigger::manual()));
        }
        let id = self.id;
        let mut automation =
            Automation::from_stored(id.clone(), self.revision, AutomationReplace {
                name: self.name,
                description: self.description,
                environment_id: self.environment_id,
                target: self.target,
                workflow: self.workflow,
                workflow_source: self.workflow_source,
                triggers,
            })
            .map_err(|source| AutomationStoreError::StoredValidation { id, source })?;
        automation.last_error = self.last_error;
        Ok(automation)
    }
}

fn automations_from_rows(rows: &[Row]) -> Result<Vec<Automation>, AutomationStoreError> {
    let mut automations = Vec::new();
    let mut current: Option<StoredAutomation> = None;

    for row in rows {
        let row_id = row.try_get::<String>("id")?;
        if current
            .as_ref()
            .is_some_and(|automation| automation.id.as_str() != row_id)
        {
            automations.push(
                current
                    .take()
                    .expect("current automation exists")
                    .finish()?,
            );
        }
        if current.is_none() {
            current = Some(StoredAutomation::from_row(row)?);
        }
        current
            .as_mut()
            .expect("current automation exists")
            .push_trigger_row(row)?;
    }

    if let Some(automation) = current {
        automations.push(automation.finish()?);
    }
    Ok(automations)
}

/// Fails when a text value the automation writes holds a NUL character,
/// which PostgreSQL cannot store in text while SQLite does.
pub(crate) fn reject_nul_text(automation: &Automation) -> Result<(), NulCharacter> {
    fabro_db::reject_nul("name", &automation.name)?;
    if let Some(description) = &automation.description {
        fabro_db::reject_nul("description", description)?;
    }
    if let Some(environment_id) = &automation.environment_id {
        fabro_db::reject_nul("environment_id", environment_id)?;
    }
    let target = stored_git_target(automation);
    fabro_db::reject_nul("target.repo", &target.repo)?;
    fabro_db::reject_nul("target.branch", &target.branch)?;
    if let Some(tag) = &target.tag {
        fabro_db::reject_nul("target.tag", tag)?;
    }
    fabro_db::reject_nul("workflow", &automation.workflow)?;
    if let Some(source) = &automation.workflow_source {
        fabro_db::reject_nul("workflow_source.repo", &source.repo)?;
        fabro_db::reject_nul("workflow_source.branch", &source.branch)?;
        if let Some(tag) = &source.tag {
            fabro_db::reject_nul("workflow_source.tag", tag)?;
        }
    }
    for trigger in automation.schedule_triggers() {
        fabro_db::reject_nul("triggers.expression", &trigger.expression)?;
    }
    Ok(())
}

pub(crate) async fn insert_automation_ignoring_conflict(
    transaction: &mut Transaction,
    automation: &Automation,
) -> Result<bool, AutomationStoreError> {
    let target = stored_git_target(automation);
    let workflow_source = automation.workflow_source.as_ref();
    let result = transaction
        .query(
            r"
        INSERT INTO automations (
            id,
            revision,
            name,
            description,
            environment_id,
            api_enabled,
            target_repository,
            target_branch,
            target_tag,
            target_sha,
            target_workflow,
            workflow_source_repository,
            workflow_source_branch,
            workflow_source_tag,
            workflow_source_sha
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT(id) DO NOTHING
        ",
        )
        .bind(automation.id.as_str())
        .bind(automation.revision.as_str())
        .bind(&automation.name)
        .bind(automation.description.as_deref())
        .bind(automation.environment_id.as_deref())
        .bind(automation.api_enabled())
        .bind(&target.repo)
        .bind(&target.branch)
        .bind(target.tag.as_deref())
        .bind(target.sha.as_deref())
        .bind(&automation.workflow)
        .bind(workflow_source.map(|source| source.repo.as_str()))
        .bind(workflow_source.map(|source| source.branch.as_str()))
        .bind(workflow_source.and_then(|source| source.tag.as_deref()))
        .bind(workflow_source.and_then(|source| source.sha.as_deref()))
        .execute()
        .await?;
    if result.rows_affected() == 0 {
        return Ok(false);
    }
    insert_schedule_triggers(transaction, automation).await?;
    Ok(true)
}

fn stored_workflow_source(
    row: &Row,
    id: &AutomationId,
) -> Result<Option<AutomationGitWorkflowSource>, AutomationStoreError> {
    let repository = row.try_get::<Option<String>>("workflow_source_repository")?;
    let branch = row.try_get::<Option<String>>("workflow_source_branch")?;
    let tag = row.try_get::<Option<String>>("workflow_source_tag")?;
    let sha = row.try_get::<Option<String>>("workflow_source_sha")?;
    match (repository, branch) {
        (None, None) if tag.is_none() && sha.is_none() => Ok(None),
        (Some(repo), Some(branch)) => Ok(Some(AutomationGitWorkflowSource {
            repo,
            branch,
            tag,
            sha,
        })),
        _ => Err(AutomationStoreError::StoredWorkflowSourceShape { id: id.clone() }),
    }
}

fn stored_git_target(automation: &Automation) -> &GitRunTarget {
    automation
        .git_target()
        .expect("stored automations have already passed Git-only validation")
}

async fn insert_schedule_triggers(
    transaction: &mut Transaction,
    automation: &Automation,
) -> Result<(), AutomationStoreError> {
    for trigger in automation.schedule_triggers() {
        transaction
            .query(
                r"
            INSERT INTO automation_triggers (automation_id, id, enabled, expression)
            VALUES ($1, $2, $3, $4)
            ",
            )
            .bind(automation.id.as_str())
            .bind(trigger.id.as_str())
            .bind(trigger.enabled)
            .bind(&trigger.expression)
            .execute()
            .await?;
    }
    Ok(())
}

async fn current_revision(
    db: &Database,
    id: &AutomationId,
) -> Result<Option<AutomationRevision>, AutomationStoreError> {
    let row = db
        .query("SELECT revision FROM automations WHERE id = $1")
        .bind(id.as_str())
        .fetch_optional()
        .await?;
    row.map(|row| row.try_get::<String>("revision"))
        .transpose()?
        .map(|revision| {
            AutomationRevision::from_str(&revision).map_err(|source| {
                AutomationStoreError::InvalidRevision {
                    id: id.clone(),
                    source,
                }
            })
        })
        .transpose()
}

async fn revision_mismatch_error(
    db: &Database,
    id: &AutomationId,
    expected: &AutomationRevision,
) -> Result<AutomationStoreError, AutomationStoreError> {
    let Some(actual) = current_revision(db, id).await? else {
        return Err(AutomationStoreError::NotFound { id: id.clone() });
    };
    Ok(AutomationStoreError::StaleRevision {
        id: id.clone(),
        expected: expected.clone(),
        actual,
    })
}
