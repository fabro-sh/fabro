//! Shared decoding helpers for columns the stores have in common. `record`
//! names the stored domain type (e.g. "auth session") so corruption errors
//! say which table failed without repeating the schema.

use chrono::{DateTime, Utc};
use fabro_types::IdpIdentity;
use sqly::Row;

use crate::{Error, Result};

pub(crate) fn identity_from_row(row: &Row, record: &'static str) -> Result<IdpIdentity> {
    IdpIdentity::new(
        row.try_get::<String>("identity_issuer")?,
        row.try_get::<String>("identity_subject")?,
    )
    .map_err(|source| Error::InvalidStoredIdentity { record, source })
}

pub(crate) fn timestamp_from_row(
    row: &Row,
    record: &'static str,
    field: &'static str,
) -> Result<DateTime<Utc>> {
    timestamp(record, field, row.try_get(field)?)
}

pub(crate) fn timestamp(
    record: &'static str,
    field: &'static str,
    value: i64,
) -> Result<DateTime<Utc>> {
    DateTime::from_timestamp_millis(value).ok_or(Error::InvalidStoredTimestamp {
        record,
        field,
        value,
    })
}
