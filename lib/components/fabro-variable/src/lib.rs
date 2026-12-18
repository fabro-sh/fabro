use std::collections::HashMap;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use fabro_db::NulCharacter;
use fabro_types::{Variable, is_env_style_name};
use sqly::{Database, Row};
use tokio::fs;
use tracing::{info, warn};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid variable name: {0}")]
    InvalidName(String),

    #[error("variable not found: {0}")]
    NotFound(String),

    #[error(transparent)]
    Nul(#[from] NulCharacter),

    #[error("database error")]
    Db(#[from] sqly::Error),

    #[error("reading legacy variables file {path}")]
    LegacyRead {
        path:   PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("parsing legacy variables file {path}")]
    LegacyParse {
        path:   PathBuf,
        #[source]
        source: serde_json::Error,
    },

    #[error("legacy variables file {path} contains invalid variable name: {name}")]
    LegacyInvalidName { path: PathBuf, name: String },

    #[error("renaming legacy variables file {source_path} to backup {backup_path}")]
    LegacyBackup {
        source_path: PathBuf,
        backup_path: PathBuf,
        #[source]
        source:      std::io::Error,
    },

    #[error("parsing variable timestamp for {name}.{column}")]
    Timestamp {
        name:   String,
        column: &'static str,
        #[source]
        source: chrono::ParseError,
    },

    #[error("variable row count {count} exceeds the 64-bit integer range")]
    RowCountOverflow { count: usize },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReport {
    pub source_path:    PathBuf,
    pub backup_path:    PathBuf,
    pub imported_rows:  i64,
    pub skipped_rows:   i64,
    pub variable_names: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct LegacyVariableEntry {
    value:       String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    created_at:  DateTime<Utc>,
    updated_at:  DateTime<Utc>,
}

/// Writes a variable, keeping its stored description when `$3` is NULL and
/// its creation time when it exists. Binds name, value, description, now.
const UPSERT_SQL: &str = r"
    INSERT INTO variables (name, value, description, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $4)
    ON CONFLICT(name) DO UPDATE SET
        value = excluded.value,
        description = COALESCE(excluded.description, variables.description),
        updated_at = excluded.updated_at
    RETURNING description, created_at
";

/// [`UPSERT_SQL`] for a variable that must already exist: no row back means
/// it does not.
const UPDATE_EXISTING_SQL: &str = r"
    UPDATE variables SET
        value = $2,
        description = COALESCE($3, description),
        updated_at = $4
    WHERE name = $1
    RETURNING description, created_at
";

#[derive(Debug, Clone)]
pub struct VariableStore {
    db: Database,
}

impl VariableStore {
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    pub async fn set(
        &self,
        name: &str,
        value: &str,
        description: Option<&str>,
    ) -> Result<Variable, Error> {
        self.set_with_policy(name, value, description, false).await
    }

    pub async fn update_existing(
        &self,
        name: &str,
        value: &str,
        description: Option<&str>,
    ) -> Result<Variable, Error> {
        self.set_with_policy(name, value, description, true).await
    }

    async fn set_with_policy(
        &self,
        name: &str,
        value: &str,
        description: Option<&str>,
        require_existing: bool,
    ) -> Result<Variable, Error> {
        Self::validate_name(name)?;
        validate_text(value, description)?;

        // One statement reads and writes the row, so a concurrent write
        // cannot slip between reading the stored description and keeping it.
        let sql = if require_existing {
            UPDATE_EXISTING_SQL
        } else {
            UPSERT_SQL
        };
        let now = Utc::now();
        let Some(row) = self
            .db
            .query(sql)
            .bind(name)
            .bind(value)
            .bind(description)
            .bind(now.to_rfc3339())
            .fetch_optional()
            .await?
        else {
            return Err(Error::NotFound(name.to_string()));
        };
        let created_at_text = row.try_get::<String>("created_at")?;

        Ok(Variable {
            name:        name.to_string(),
            value:       value.to_string(),
            description: row.try_get("description")?,
            created_at:  parse_timestamp(name, "created_at", &created_at_text)?,
            updated_at:  now,
        })
    }

    pub async fn get(&self, name: &str) -> Result<Option<Variable>, Error> {
        let row = self
            .db
            .query(
                "SELECT name, value, description, created_at, updated_at FROM variables WHERE name = $1",
            )
            .bind(name)
            .fetch_optional()
            .await?;

        row.as_ref().map(variable_from_row).transpose()
    }

    pub async fn list(&self) -> Result<Vec<Variable>, Error> {
        let rows = self
            .db
            .query(
                "SELECT name, value, description, created_at, updated_at FROM variables ORDER BY name",
            )
            .fetch_all()
            .await?;

        rows.iter().map(variable_from_row).collect()
    }

    /// Snapshot every variable as a `name -> value` map, dropping descriptions
    /// and timestamps. Used to seed the template render context (`{{ vars.*
    /// }}`) at run creation.
    pub async fn value_map(&self) -> Result<HashMap<String, String>, Error> {
        let rows = self
            .db
            .query("SELECT name, value FROM variables")
            .fetch_all()
            .await?;

        rows.iter()
            .map(|row| Ok((row.try_get("name")?, row.try_get("value")?)))
            .collect()
    }

    pub async fn remove(&self, name: &str) -> Result<(), Error> {
        Self::validate_name(name)?;
        let result = self
            .db
            .query("DELETE FROM variables WHERE name = $1")
            .bind(name)
            .execute()
            .await?;

        if result.rows_affected() == 0 {
            return Err(Error::NotFound(name.to_string()));
        }

        Ok(())
    }

    pub fn validate_name(name: &str) -> Result<(), Error> {
        if is_env_style_name(name) {
            Ok(())
        } else {
            Err(Error::InvalidName(name.to_string()))
        }
    }
}

pub async fn import_legacy_json_once(
    db: &Database,
    source_path: impl AsRef<Path>,
) -> Result<Option<ImportReport>, Error> {
    let source_path = source_path.as_ref();
    let contents = match fs::read_to_string(source_path).await {
        Ok(contents) => contents,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(Error::LegacyRead {
                path: source_path.to_path_buf(),
                source,
            });
        }
    };

    let entries = parse_legacy_entries(source_path, &contents)?;
    let mut names = entries.keys().cloned().collect::<Vec<_>>();
    names.sort();

    for name in &names {
        if !is_env_style_name(name) {
            return Err(Error::LegacyInvalidName {
                path: source_path.to_path_buf(),
                name: name.clone(),
            });
        }
    }

    let mut transaction = db.begin_write().await?;
    let mut imported_names = Vec::new();
    let mut skipped_rows = 0usize;
    for name in &names {
        let entry = &entries[name];
        // The old file store accepted NUL, which the database refuses. The
        // renamed file keeps the value, so skip the entry rather than keep
        // the server from starting.
        if let Err(nul) = validate_text(&entry.value, entry.description.as_deref()) {
            warn!(
                source_path = %source_path.display(),
                variable = %name,
                field = nul.field,
                "skipped legacy variable containing a NUL character"
            );
            skipped_rows += 1;
            continue;
        }
        let result = transaction
            .query(
                r"
            INSERT INTO variables (name, value, description, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT(name) DO NOTHING
            ",
            )
            .bind(name)
            .bind(&entry.value)
            .bind(entry.description.as_deref())
            .bind(entry.created_at.to_rfc3339())
            .bind(entry.updated_at.to_rfc3339())
            .execute()
            .await?;

        if result.rows_affected() == 0 {
            skipped_rows += 1;
        } else {
            imported_names.push(name.clone());
        }
    }

    transaction.commit().await?;
    let backup_path = rename_imported_legacy_file(source_path).await?;

    let report = ImportReport {
        source_path: source_path.to_path_buf(),
        backup_path,
        imported_rows: row_count(imported_names.len())?,
        skipped_rows: row_count(skipped_rows)?,
        variable_names: imported_names,
    };

    info!(
        source_path = %source_path.display(),
        backup_path = %report.backup_path.display(),
        imported_rows = report.imported_rows,
        skipped_rows = report.skipped_rows,
        variable_names = ?report.variable_names,
        "imported legacy variables json into the database"
    );

    Ok(Some(report))
}

fn parse_legacy_entries(
    path: &Path,
    contents: &str,
) -> Result<HashMap<String, LegacyVariableEntry>, Error> {
    serde_json::from_str(contents).map_err(|source| Error::LegacyParse {
        path: path.to_path_buf(),
        source,
    })
}

async fn rename_imported_legacy_file(source_path: &Path) -> Result<PathBuf, Error> {
    let backup_path = fabro_db::legacy_backup_path(source_path, "variables.json", Utc::now());
    fs::rename(source_path, &backup_path)
        .await
        .map_err(|source| Error::LegacyBackup {
            source_path: source_path.to_path_buf(),
            backup_path: backup_path.clone(),
            source,
        })?;
    Ok(backup_path)
}

fn row_count(count: usize) -> Result<i64, Error> {
    i64::try_from(count).map_err(|_| Error::RowCountOverflow { count })
}

/// Every text value a write stores besides the name, which
/// [`VariableStore::validate_name`] already limits to ASCII.
fn validate_text(value: &str, description: Option<&str>) -> Result<(), NulCharacter> {
    fabro_db::reject_nul("value", value)?;
    if let Some(description) = description {
        fabro_db::reject_nul("description", description)?;
    }
    Ok(())
}

fn variable_from_row(row: &Row) -> Result<Variable, Error> {
    let name = row.try_get::<String>("name")?;
    let created_at_text = row.try_get::<String>("created_at")?;
    let updated_at_text = row.try_get::<String>("updated_at")?;
    let created_at = parse_timestamp(&name, "created_at", &created_at_text)?;
    let updated_at = parse_timestamp(&name, "updated_at", &updated_at_text)?;

    Ok(Variable {
        name,
        value: row.try_get("value")?,
        description: row.try_get("description")?,
        created_at,
        updated_at,
    })
}

fn parse_timestamp(name: &str, column: &'static str, value: &str) -> Result<DateTime<Utc>, Error> {
    fabro_db::parse_rfc3339(value).map_err(|source| Error::Timestamp {
        name: name.to_string(),
        column,
        source,
    })
}
