//! [`crate::row`] for the stores still on the sqlx pool.

use chrono::{DateTime, Utc};
use sqlx::Row as _;
use sqlx::sqlite::SqliteRow;

use crate::{Result, row};

pub(crate) fn timestamp_from_row(
    row: &SqliteRow,
    record: &'static str,
    field: &'static str,
) -> Result<DateTime<Utc>> {
    row::timestamp(record, field, row.try_get(field)?)
}
