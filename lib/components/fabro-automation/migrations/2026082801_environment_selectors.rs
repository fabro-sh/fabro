//! Assigns a safe environment selector to automations created before the
//! selector column existed. Remove this compatibility migration after
//! 2026-11-28, once supported upgrades no longer span that release.

use sqly::Database;
use tracing::{info, warn};

use crate::{AutomationReplace, AutomationStore, AutomationStoreError};

pub(crate) const REMOVAL_DEADLINE: &str = "2026-11-28";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentSelectorBackfillReport {
    pub updated_rows:   usize,
    pub environment_id: Option<String>,
}

/// Backfill incomplete automations only when selection is unambiguous:
/// prefer a clone-compatible `default`, otherwise use the sole compatible
/// environment. Zero or multiple candidates remain incomplete for an operator
/// to resolve in the UI.
pub async fn backfill_environment_selectors(
    db: &Database,
) -> Result<EnvironmentSelectorBackfillReport, AutomationStoreError> {
    let has_incomplete = db
        .query("SELECT 1 AS found FROM automations WHERE environment_id IS NULL LIMIT 1")
        .fetch_optional()
        .await?
        .is_some();
    if !has_incomplete {
        return Ok(EnvironmentSelectorBackfillReport {
            updated_rows:   0,
            environment_id: None,
        });
    }

    let compatible_ids = db
        .query("SELECT id FROM environments WHERE provider <> 'local' ORDER BY id")
        .fetch_all()
        .await?
        .iter()
        .map(|row| row.try_get::<String>("id"))
        .collect::<Result<Vec<_>, _>>()?;
    let environment_id = compatible_ids
        .iter()
        .find(|id| id.as_str() == "default")
        .cloned()
        .or_else(|| (compatible_ids.len() == 1).then(|| compatible_ids[0].clone()));

    let Some(environment_id) = environment_id else {
        return Ok(EnvironmentSelectorBackfillReport {
            updated_rows:   0,
            environment_id: None,
        });
    };

    let store = AutomationStore::new(db.clone());
    let mut updated_rows = 0;
    for automation in store
        .list()
        .await?
        .into_iter()
        .filter(|automation| automation.environment_id.is_none())
    {
        match store
            .replace(&automation.id, &automation.revision, AutomationReplace {
                name:            automation.name,
                description:     automation.description,
                environment_id:  Some(environment_id.clone()),
                target:          automation.target,
                workflow:        automation.workflow,
                workflow_source: automation.workflow_source,
                triggers:        automation.triggers,
            })
            .await
        {
            Ok(_) => updated_rows += 1,
            Err(AutomationStoreError::Nul { source }) => warn!(
                automation_id = %automation.id,
                field = source.field,
                "Skipped environment backfill for automation with a NUL character"
            ),
            Err(err) => return Err(err),
        }
    }

    if updated_rows > 0 {
        info!(
            updated_rows,
            environment_id,
            removal_deadline = REMOVAL_DEADLINE,
            "Backfilled automation environment selectors"
        );
    }

    Ok(EnvironmentSelectorBackfillReport {
        updated_rows,
        environment_id: Some(environment_id),
    })
}
