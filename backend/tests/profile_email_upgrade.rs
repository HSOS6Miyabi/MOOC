use sqlx::{PgPool, migrate::Migrator};
use std::{env, path::Path};
use uuid::Uuid;

const V019: i64 = 20_261_221_032_000;
const ACCOUNT_STATE: i64 = 20_261_221_040_010;
const REMOVE_CHALLENGES: i64 = 20_261_221_040_011;
const FRESH: &str = "sc_ci_email_fresh";
const UPGRADE: &str = "sc_ci_email_upgrade";
static FINAL: Migrator = sqlx::migrate!("./migrations");

async fn database(parent: &PgPool, root: &url::Url, name: &str) -> anyhow::Result<PgPool> {
    anyhow::ensure!(matches!(name, FRESH | UPGRADE), "unexpected fixture name");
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

async fn verify(pool: &PgPool, actor: Uuid) -> anyhow::Result<()> {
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
    let versions: Vec<i64> = sqlx::query_scalar(
        "SELECT version FROM _sqlx_migrations WHERE success ORDER BY version DESC LIMIT 3",
    )
    .fetch_all(pool)
    .await?;
    anyhow::ensure!(
        versions == [REMOVE_CHALLENGES, ACCOUNT_STATE, V019],
        "unexpected migration ledger sequence"
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires the disposable CI TimescaleDB service and two new databases"]
async fn profile_email_upgrade_and_fresh_timescale_parity() -> anyhow::Result<()> {
    let raw = env::var("SMARTCOURSE_EMAIL_CI_PG_URL")?;
    let root = url::Url::parse(&raw)?;
    anyhow::ensure!(
        root.host_str() == Some("127.0.0.1") && root.path() == "/smartcourse",
        "fixture requires the isolated loopback service"
    );
    let parent = PgPool::connect(root.as_str()).await?;
    let prior_dir = env::var("SMARTCOURSE_EMAIL_CI_PRIOR_DIR")?;
    let prior = Migrator::new(Path::new(&prior_dir)).await?;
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
    FINAL.run(&upgraded).await?;
    FINAL.run(&upgraded).await?;
    verify(&upgraded, actor).await?;

    let fresh = database(&parent, &root, FRESH).await?;
    FINAL.run(&fresh).await?;
    insert_verified(&fresh, actor).await?;
    verify(&fresh, actor).await?;
    println!(
        "Verified .19 upgrade, fresh Timescale install, repeated startup, and no legacy challenge"
    );
    Ok(())
}
