use sqlx::{PgPool, migrate::Migrator};
use std::{env, path::Path};
use uuid::Uuid;

const V019: i64 = 20_261_221_032_000;
const ACCOUNT_STATE: i64 = 20_261_221_040_010;
const REMOVE_CHALLENGES: i64 = 20_261_221_040_011;
const FRESH: &str = "sc_ci_email_fresh";
const HISTORICAL_FRESH: &str = "sc_ci_email_historical_fresh";
const UPGRADE: &str = "sc_ci_email_upgrade";
const CURRENT_UPGRADE: &str = "sc_ci_email_current_upgrade";
const DEPLOYED_UPGRADE: &str = "sc_ci_email_deployed_upgrade";
const ORDINARY_ATTACHMENT_VERSION: i64 = 20_261_222_070_100;
const SESSION_REMEMBER_VERSION: i64 = 20_261_225_090_000;
const COMBINED_ADDITIONS: [i64; 6] = [
    20_261_221_032_200,
    20_261_221_032_300,
    20_261_221_043_301,
    20_261_221_220_400,
    ORDINARY_ATTACHMENT_VERSION,
    SESSION_REMEMBER_VERSION,
];
// Exact migration manifest from pre-product master 691502dbb2e6f70f50db45e738212bd7037747c4.
const CURRENT_VERSIONS: &[i64] = &[
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    9,
    10,
    11,
    12,
    13,
    14,
    15,
    16,
    17,
    18,
    20_261_205_011_200,
    20_261_205_032_000,
    20_261_205_110_100,
    20_261_205_121_500,
    20_261_205_131_000,
    20_261_205_162_600,
    20_261_205_195_200,
    20_261_205_200_000,
    20_261_205_213_500,
    20_261_205_231_600,
    20_261_205_234_500,
    20_261_205_234_830,
    20_261_205_234_831,
    20_261_205_234_832,
    20_261_206_000_100,
    20_261_206_003_000,
    20_261_206_003_001,
    20_261_206_003_100,
    20_261_206_003_200,
    20_261_206_003_300,
    20_261_206_015_000,
    20_261_206_100_000,
    20_261_206_100_100,
    20_261_206_160_000,
    20_261_206_170_000,
    20_261_206_180_000,
    20_261_206_190_000,
    20_261_206_190_001,
    20_261_206_190_002,
    20_261_207_221_100,
    20_261_207_221_200,
    20_261_208_000_100,
    20_261_208_000_200,
    20_261_208_013_900,
    20_261_208_014_000,
    20_261_208_014_100,
    20_261_208_014_200,
    20_261_208_031_000,
    20_261_208_032_000,
    20_261_208_032_100,
    20_261_208_032_200,
    20_261_209_000_100,
    20_261_209_000_200,
    20_261_209_000_300,
    20_261_213_000_100,
    20_261_218_000_100,
    20_261_219_000_200,
    20_261_220_000_100,
    20_261_220_000_300,
    20_261_220_000_400,
    20_261_220_000_500,
    20_261_220_000_600,
    20_261_220_000_700,
    20_261_220_000_800,
    20_261_220_000_900,
    20_261_220_001_000,
    20_261_220_001_100,
    20_261_220_001_200,
    20_261_220_001_300,
    20_261_220_110_000,
    20_261_220_203_700,
    20_261_220_203_701,
    20_261_220_204_501,
    20_261_220_204_601,
    20_261_220_204_701,
    20_261_221_032_000,
    20_261_221_032_100,
];
static FINAL: Migrator = sqlx::migrate!("./migrations");

async fn database(parent: &PgPool, root: &url::Url, name: &str) -> anyhow::Result<PgPool> {
    anyhow::ensure!(
        matches!(
            name,
            FRESH | HISTORICAL_FRESH | UPGRADE | CURRENT_UPGRADE | DEPLOYED_UPGRADE
        ),
        "unexpected fixture name"
    );
    sqlx::query(&format!("CREATE DATABASE {name}"))
        .execute(parent)
        .await?;
    let mut target = root.clone();
    target.set_path(name);
    let pool = PgPool::connect(target.as_str()).await?;
    let active: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&pool)
        .await?;
    anyhow::ensure!(active == name, "refusing a non-fixture database");
    sqlx::query("CREATE EXTENSION IF NOT EXISTS timescaledb")
        .execute(&pool)
        .await?;
    Ok(pool)
}

async fn insert_verified(pool: &PgPool, actor: Uuid) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO users(id, username, display_name, email, email_verified_at, platform_role)
         VALUES($1, 'email-fixture', 'Email fixture', 'actor@example.test',
                TIMESTAMPTZ '2026-12-01 00:00:00+00', 'student')",
    )
    .bind(actor)
    .execute(pool)
    .await?;
    Ok(())
}

async fn verify(pool: &PgPool, actor: Uuid, manifest: &Migrator) -> anyhow::Result<()> {
    let preserved: bool = sqlx::query_scalar(
        "SELECT email = 'actor@example.test'
             AND email_verified_at = TIMESTAMPTZ '2026-12-01 00:00:00+00'
             AND enabled AND email_verification_revision = 0
             AND email_verification_last_sent_at IS NULL
         FROM users WHERE id=$1",
    )
    .bind(actor)
    .fetch_one(pool)
    .await?;
    anyhow::ensure!(preserved, "verified profile changed during migration");
    let no_legacy: bool =
        sqlx::query_scalar("SELECT to_regclass('public.profile_email_challenges') IS NULL")
            .fetch_one(pool)
            .await?;
    anyhow::ensure!(no_legacy, "obsolete token storage survives");
    let ledger: Vec<(i64, bool)> =
        sqlx::query_as("SELECT version, success FROM _sqlx_migrations ORDER BY version")
            .fetch_all(pool)
            .await?;
    let mut expected: Vec<i64> = manifest.iter().map(|migration| migration.version).collect();
    expected.sort_unstable();
    anyhow::ensure!(
        expected.windows(2).all(|pair| pair[0] < pair[1]),
        "duplicate expected migration version"
    );
    anyhow::ensure!(
        expected.contains(&ACCOUNT_STATE) && expected.contains(&REMOVE_CHALLENGES),
        "missing email migrations in final manifest"
    );
    let actual_expected: Vec<(i64, bool)> = expected
        .into_iter()
        .map(|version| (version, true))
        .collect();
    anyhow::ensure!(
        ledger == actual_expected,
        "complete migration ledger differs from final manifest"
    );
    Ok(())
}

type LedgerRow = (i64, bool, Vec<u8>, String, i64);
async fn ledger_rows(pool: &PgPool) -> anyhow::Result<Vec<LedgerRow>> {
    Ok(sqlx::query_as("SELECT version, success, checksum, installed_on::text, execution_time FROM _sqlx_migrations ORDER BY version")
        .fetch_all(pool)
        .await?)
}

async fn combine_after_deployed(pool: &PgPool, actor: Uuid) -> anyhow::Result<()> {
    let old = ledger_rows(pool).await?;
    anyhow::ensure!(old.len() == 87, "expected exact deployed 87-row ledger");
    FINAL.run(pool).await?;
    let updated = ledger_rows(pool).await?;
    anyhow::ensure!(updated.len() == 93, "expected complete 93-row ledger");
    let retained: Vec<_> = updated
        .iter()
        .filter(|row| old.iter().any(|previous| previous.0 == row.0))
        .cloned()
        .collect();
    anyhow::ensure!(retained == old, "existing installed migration rows changed");
    let appended: Vec<_> = updated
        .iter()
        .filter(|row| !old.iter().any(|previous| previous.0 == row.0))
        .map(|row| (row.0, row.1))
        .collect();
    anyhow::ensure!(
        appended == COMBINED_ADDITIONS.map(|version| (version, true)).to_vec(),
        "missing or unexpected newly applied migrations"
    );
    verify(pool, actor, &FINAL).await?;
    FINAL.run(pool).await?;
    anyhow::ensure!(
        ledger_rows(pool).await? == updated,
        "repeat migration changed ledger"
    );
    verify(pool, actor, &FINAL).await
}

#[tokio::test]
#[ignore = "requires the disposable CI TimescaleDB service and five new databases"]
async fn profile_email_upgrade_and_fresh_timescale_parity() -> anyhow::Result<()> {
    let raw = env::var("SMARTCOURSE_EMAIL_CI_PG_URL")?;
    let root = url::Url::parse(&raw)?;
    anyhow::ensure!(
        root.host_str() == Some("127.0.0.1") && root.path() == "/smartcourse",
        "fixture requires the isolated loopback service"
    );
    let parent = PgPool::connect(root.as_str()).await?;
    let deployed_dir = env::var("SMARTCOURSE_EMAIL_CI_DEPLOYED_DIR")?;
    let deployed = Migrator::new(Path::new(&deployed_dir)).await?;
    let mut deployed_expected = CURRENT_VERSIONS.to_vec();
    deployed_expected.extend([ACCOUNT_STATE, REMOVE_CHALLENGES]);
    deployed_expected.sort_unstable();
    let mut deployed_versions: Vec<_> =
        deployed.iter().map(|migration| migration.version).collect();
    deployed_versions.sort_unstable();
    anyhow::ensure!(
        deployed_expected.len() == 87 && deployed_versions == deployed_expected,
        "deployed 87-version snapshot differs"
    );
    let mut final_expected = deployed_expected.clone();
    final_expected.extend(COMBINED_ADDITIONS);
    final_expected.sort_unstable();
    let mut final_versions: Vec<_> = FINAL.iter().map(|migration| migration.version).collect();
    final_versions.sort_unstable();
    let historical_combined_expected: Vec<_> = final_expected
        .iter()
        .copied()
        .filter(|version| {
            !matches!(
                *version,
                ORDINARY_ATTACHMENT_VERSION | SESSION_REMEMBER_VERSION
            )
        })
        .collect();
    let historical_combined_versions: Vec<_> = final_versions
        .iter()
        .copied()
        .filter(|version| {
            !matches!(
                *version,
                ORDINARY_ATTACHMENT_VERSION | SESSION_REMEMBER_VERSION
            )
        })
        .collect();
    anyhow::ensure!(
        historical_combined_expected.len() == 91
            && historical_combined_versions == historical_combined_expected,
        "historical combined 91-version manifest differs"
    );
    let previous_expected: Vec<_> = final_expected
        .iter()
        .copied()
        .filter(|version| *version != SESSION_REMEMBER_VERSION)
        .collect();
    let previous_versions: Vec<_> = final_versions
        .iter()
        .copied()
        .filter(|version| *version != SESSION_REMEMBER_VERSION)
        .collect();
    anyhow::ensure!(
        previous_expected.len() == 92 && previous_versions == previous_expected,
        "historical 92-version manifest differs"
    );
    anyhow::ensure!(
        final_expected.len() == 93 && final_versions == final_expected,
        "combined 93-version manifest differs"
    );
    let prior_dir = env::var("SMARTCOURSE_EMAIL_CI_PRIOR_DIR")?;
    let prior = Migrator::new(Path::new(&prior_dir)).await?;
    let mut prior_versions: Vec<_> = prior.iter().map(|migration| migration.version).collect();
    prior_versions.sort_unstable();
    let prior_expected: Vec<_> = CURRENT_VERSIONS
        .iter()
        .copied()
        .filter(|version| *version != 20_261_221_032_100)
        .collect();
    anyhow::ensure!(
        prior_expected.len() == 84 && prior_versions == prior_expected,
        "historical 84-version manifest differs"
    );
    let baseline = prior.iter().map(|migration| migration.version).max();
    anyhow::ensure!(
        baseline == Some(V019),
        "expected exact 0.1.19 migration set"
    );

    let upgraded = database(&parent, &root, UPGRADE).await?;
    prior.run(&upgraded).await?;
    let actor = Uuid::new_v4();
    insert_verified(&upgraded, actor).await?;
    sqlx::query(
        "INSERT INTO profile_email_challenges(user_id, email, code_hash, expires_at)
         VALUES($1, 'actor@example.test', 'synthetic-obsolete-code', now()+INTERVAL '10 minutes')",
    )
    .bind(actor)
    .execute(&upgraded)
    .await?;
    deployed.run(&upgraded).await?;
    deployed.run(&upgraded).await?;
    verify(&upgraded, actor, &deployed).await?;
    combine_after_deployed(&upgraded, actor).await?;

    let current_dir = env::var("SMARTCOURSE_EMAIL_CI_CURRENT_DIR")?;
    let current = Migrator::new(Path::new(&current_dir)).await?;
    let mut current_versions: Vec<i64> =
        current.iter().map(|migration| migration.version).collect();
    current_versions.sort_unstable();
    anyhow::ensure!(
        current_versions.as_slice() == CURRENT_VERSIONS,
        "expected exact current 691502d migration set"
    );
    let current_upgraded = database(&parent, &root, CURRENT_UPGRADE).await?;
    current.run(&current_upgraded).await?;
    let actor = Uuid::new_v4();
    insert_verified(&current_upgraded, actor).await?;
    sqlx::query(
        "INSERT INTO profile_email_challenges(user_id, email, code_hash, expires_at)
         VALUES($1, 'actor@example.test', 'synthetic-obsolete-code', now()+INTERVAL '10 minutes')",
    )
    .bind(actor)
    .execute(&current_upgraded)
    .await?;
    deployed.run(&current_upgraded).await?;
    deployed.run(&current_upgraded).await?;
    verify(&current_upgraded, actor, &deployed).await?;
    combine_after_deployed(&current_upgraded, actor).await?;

    let fresh = database(&parent, &root, HISTORICAL_FRESH).await?;
    deployed.run(&fresh).await?;
    deployed.run(&fresh).await?;
    insert_verified(&fresh, actor).await?;
    verify(&fresh, actor, &deployed).await?;
    combine_after_deployed(&fresh, actor).await?;

    let deployed_upgraded = database(&parent, &root, DEPLOYED_UPGRADE).await?;
    deployed.run(&deployed_upgraded).await?;
    let actor = Uuid::new_v4();
    insert_verified(&deployed_upgraded, actor).await?;
    verify(&deployed_upgraded, actor, &deployed).await?;
    combine_after_deployed(&deployed_upgraded, actor).await?;

    let full_fresh = database(&parent, &root, FRESH).await?;
    FINAL.run(&full_fresh).await?;
    FINAL.run(&full_fresh).await?;
    let actor = Uuid::new_v4();
    insert_verified(&full_fresh, actor).await?;
    verify(&full_fresh, actor, &FINAL).await?;
    println!(
        "Verified .19 and current master upgrade, fresh Timescale install, complete ledger, repeated startup and no legacy challenge"
    );
    Ok(())
}
