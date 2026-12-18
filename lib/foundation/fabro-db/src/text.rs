/// A text value a store refused to write because it holds a NUL character.
/// PostgreSQL rejects NUL in any text value, while SQLite stores it, so a
/// store rejects it on both databases rather than accept it only on SQLite.
/// Names only the field, since the value may be secret.
#[derive(Debug, thiserror::Error)]
#[error("{field} contains a NUL character")]
pub struct NulCharacter {
    pub field: &'static str,
}

/// Fails when `value` holds a NUL character. Call it in a store's write
/// validation for each text value it writes; `field` names the value in the
/// error.
pub fn reject_nul(field: &'static str, value: &str) -> Result<(), NulCharacter> {
    if value.contains('\0') {
        Err(NulCharacter { field })
    } else {
        Ok(())
    }
}
