use sqlx::{PgPool, migrate::Migrator};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

type LedgerRow = (i64, bool, Vec<u8>);

#[derive(Debug, PartialEq, Eq)]
enum LedgerMismatch {
    EmptyEmbedded,
    DuplicateEmbedded(i64),
    EmbeddedChecksumLength(i64),
    DuplicateApplied(i64),
    Failed(i64),
    AppliedMissingFromSource(i64),
    Checksum(i64),
    HistoricalGap(i64),
    Pending { first: i64, count: usize },
}

fn compare(migrator: &Migrator, rows: &[LedgerRow]) -> Result<(), LedgerMismatch> {
    let mut expected = BTreeMap::new();
    for migration in migrator
        .iter()
        .filter(|m| m.migration_type.is_up_migration())
    {
        // SQLx 0.8.6 stores SHA-384 migration checksums.
        if migration.checksum.len() != 48 {
            return Err(LedgerMismatch::EmbeddedChecksumLength(migration.version));
        }
        if expected
            .insert(migration.version, migration.checksum.as_ref())
            .is_some()
        {
            return Err(LedgerMismatch::DuplicateEmbedded(migration.version));
        }
    }
    if expected.is_empty() {
        return Err(LedgerMismatch::EmptyEmbedded);
    }
    let mut seen = BTreeSet::new();
    for (version, success, checksum) in rows {
        if !seen.insert(*version) {
            return Err(LedgerMismatch::DuplicateApplied(*version));
        }
        if !success {
            return Err(LedgerMismatch::Failed(*version));
        }
        let embedded = expected
            .remove(version)
            .ok_or(LedgerMismatch::AppliedMissingFromSource(*version))?;
        if checksum.as_slice() != embedded {
            return Err(LedgerMismatch::Checksum(*version));
        }
    }
    if let Some(first) = expected.keys().next().copied() {
        // Only a strictly newer suffix can be pending. A hole at or below the
        // highest applied version is a historical ledger inconsistency.
        if seen
            .iter()
            .next_back()
            .is_some_and(|highest| first <= *highest)
        {
            return Err(LedgerMismatch::HistoricalGap(first));
        }
        return Err(LedgerMismatch::Pending {
            first,
            count: expected.len(),
        });
    }
    Ok(())
}

/// Read-only consistency check against the same embedded migrator used by normal startup.
/// This is a snapshot of the migration ledger, not a proof of arbitrary database DDL.
pub(crate) async fn check(pool: &PgPool) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '10s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    // SQLx 0.8 uses the unqualified _sqlx_migrations name. Refuse an absent,
    // ambiguous, temporary, or non-table resolution instead of creating a ledger.
    let ordinary_unique: bool = sqlx::query_scalar(
        "SELECT count(*) = 1 AND COALESCE(bool_and(\
         c.oid = pg_catalog.to_regclass('_sqlx_migrations')::oid \
         AND c.relkind = 'r' AND c.relpersistence = 'p' \
         AND NOT pg_catalog.row_security_active(c.oid)), false) \
         FROM pg_catalog.pg_class c \
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE c.relname = '_sqlx_migrations' \
           AND n.nspname = ANY(pg_catalog.current_schemas(true))",
    )
    .fetch_one(&mut *tx)
    .await?;
    if !ordinary_unique {
        tx.rollback().await?;
        anyhow::bail!(
            "migration ledger absent, ambiguous, filtered by row security, or not an ordinary persistent table"
        );
    }
    let limit = i64::try_from(
        MIGRATOR
            .iter()
            .filter(|m| m.migration_type.is_up_migration())
            .count(),
    )?
    .checked_add(1)
    .ok_or_else(|| anyhow::anyhow!("migration ledger row bound overflow"))?;
    let rows: Vec<LedgerRow> = sqlx::query_as(
        "SELECT version, success, \
         CASE WHEN pg_catalog.octet_length(checksum) = 48 THEN checksum ELSE ''::bytea END \
         FROM _sqlx_migrations ORDER BY version LIMIT $1",
    )
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.rollback().await?;
    compare(&MIGRATOR, &rows)
        .map_err(|failure| anyhow::anyhow!("migration ledger check failed: {failure:?}"))?;
    println!(
        "migration ledger matches {} embedded migrations",
        rows.len()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exact_rows() -> Vec<LedgerRow> {
        MIGRATOR
            .iter()
            .filter(|m| m.migration_type.is_up_migration())
            .map(|m| (m.version, true, m.checksum.to_vec()))
            .collect()
    }

    #[test]
    fn actual_embedded_migrations_match_exact_ledger() {
        let rows = exact_rows();
        assert!(rows.len() >= 92);
        assert!(rows.iter().any(|row| row.0 == 20261220110000));
        assert_eq!(compare(&MIGRATOR, &rows), Ok(()));
    }

    #[test]
    fn pending_suffix_is_distinct_from_a_historical_ledger_gap() {
        let mut rows = exact_rows();
        rows.sort_by_key(|row| row.0);
        let newest = rows.pop().unwrap().0;
        assert_eq!(
            compare(&MIGRATOR, &rows),
            Err(LedgerMismatch::Pending {
                first: newest,
                count: 1
            })
        );
        let first = rows[0].0;
        assert_eq!(
            compare(&MIGRATOR, &[]),
            Err(LedgerMismatch::Pending {
                first,
                count: rows.len() + 1
            })
        );
    }

    #[test]
    fn actual_embedded_migration_checks_reject_incomplete_or_changed_ledger() {
        let rows = exact_rows();
        let version = 20261220110000;
        let position = rows.iter().position(|row| row.0 == version).unwrap();
        let mut missing = rows.clone();
        missing.remove(position);
        assert_eq!(
            compare(&MIGRATOR, &missing),
            Err(LedgerMismatch::HistoricalGap(version))
        );
        let mut failed = rows.clone();
        failed[position].1 = false;
        assert_eq!(
            compare(&MIGRATOR, &failed),
            Err(LedgerMismatch::Failed(version))
        );
        let mut changed = rows.clone();
        changed[position].2[0] ^= 1;
        assert_eq!(
            compare(&MIGRATOR, &changed),
            Err(LedgerMismatch::Checksum(version))
        );
        let mut unknown = rows.clone();
        unknown.push((i64::MAX, true, vec![0]));
        assert_eq!(
            compare(&MIGRATOR, &unknown),
            Err(LedgerMismatch::AppliedMissingFromSource(i64::MAX))
        );
        let mut duplicate = rows.clone();
        duplicate.push(rows[position].clone());
        assert_eq!(
            compare(&MIGRATOR, &duplicate),
            Err(LedgerMismatch::DuplicateApplied(version))
        );
    }
}
