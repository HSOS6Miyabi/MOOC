use anyhow::{Context, ensure};
use sqlx::PgPool;

const MINIMUM: (u32, u32, u32) = (2, 29, 1);
const REQUIRED: &str = "SmartCourse requires TimescaleDB >= 2.29.1 in the database named by DATABASE_URL; plain PostgreSQL is not supported";

const EXTENSION_SQL: &str = r#"SELECT e.extversion, pg_catalog.quote_ident(n.nspname),
    (SELECT count(DISTINCT p.proname) = 2
       FROM pg_catalog.pg_proc p
       JOIN pg_catalog.pg_depend d ON d.objid = p.oid
      WHERE p.pronamespace = n.oid
        AND d.classid = 'pg_catalog.pg_proc'::regclass
        AND d.refclassid = 'pg_catalog.pg_extension'::regclass
        AND d.refobjid = e.oid AND d.deptype = 'e'
        AND p.proname IN ('create_hypertable', 'by_range'))
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'timescaledb'"#;

fn supported_version(version: &str) -> bool {
    fn part(value: &str) -> Option<u32> {
        (!value.is_empty() && value.bytes().all(|x| x.is_ascii_digit()))
            .then(|| value.parse().ok())
            .flatten()
    }

    let mut parts = version.split('.');
    match (
        parts.next().and_then(part),
        parts.next().and_then(part),
        parts.next().and_then(part),
        parts.next(),
    ) {
        (Some(major), Some(minor), Some(patch), None) => (major, minor, patch) >= MINIMUM,
        _ => false,
    }
}

/// Admission only: no CREATE EXTENSION, hypertable conversion or migration.
/// Call this before any SQLx migrations even on CLI/worker startup.
pub async fn require(db: &PgPool) -> anyhow::Result<()> {
    let row = sqlx::query_as::<_, (String, String, bool)>(EXTENSION_SQL)
        .fetch_optional(db)
        .await
        .context("could not read TimescaleDB extension metadata before migration")?;
    let (version, quoted_schema, has_api) = row.with_context(|| {
        format!("{REQUIRED}; provision the extension as a database administrator before startup")
    })?;
    ensure!(
        supported_version(&version),
        "{REQUIRED}; detected {version}, upgrade the extension before startup"
    );
    ensure!(
        has_api,
        "TimescaleDB hypertable APIs are incomplete; check the extension installation before startup"
    );
    // Schema is quoted by PostgreSQL, not taken from an environment variable.
    // This builds a dimension descriptor only; IS DISTINCT FROM NULL also
    // checks a non-null composite containing optional null fields correctly.
    let probe =
        format!("SELECT {quoted_schema}.by_range('day', INTERVAL '30 days') IS DISTINCT FROM NULL");
    let usable = sqlx::query_scalar::<_, bool>(&probe)
        .fetch_one(db)
        .await
        .context("TimescaleDB by_range is unusable; verify the server's preload configuration and extension permissions before startup")?;
    ensure!(
        usable,
        "TimescaleDB by_range returned no dimension descriptor"
    );
    tracing::info!(timescaledb_version = %version, "TimescaleDB capability check passed");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::supported_version;

    #[test]
    fn version_gate_requires_stable_minimum() {
        for version in ["2.29.1", "2.30.0", "2.100.0", "3.0.0"] {
            assert!(supported_version(version), "{version}");
        }
        for version in [
            "2.28.99",
            "2.29.0",
            "2.29",
            "2.29.1-dev",
            "2.29.1.0",
            "+2.29.1",
            "",
        ] {
            assert!(!supported_version(version), "{version}");
        }
    }
}
