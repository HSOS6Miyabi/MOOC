use serde_json::Value;
use sqlx::{PgPool, migrate::Migrator};
use std::{env, path::Path};
use uuid::Uuid;

static FINAL: Migrator = sqlx::migrate!("./migrations");
const EXCLUSIVE: i64 = 20_261_221_220_400;
const ORDINARY_ATTACHMENTS: i64 = 20_261_222_070_100;
const SESSION_REMEMBER: i64 = 20_261_225_090_000;
type LedgerRow = (
    i64,
    bool,
    Vec<u8>,
    String,
    i64,
    chrono::DateTime<chrono::Utc>,
);

async fn snapshot(pool: &PgPool, new: bool) -> anyhow::Result<Value> {
    let collection = if new {
        "to_jsonb(c)-ARRAY['exclusive_class_id','class_recycled']"
    } else {
        "to_jsonb(c)"
    };
    let query = format!("SELECT jsonb_build_object(
        'collections',(SELECT jsonb_agg({collection} ORDER BY id) FROM collections c),
        'classes',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM classes c),
        'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY class_id,user_id) FROM members m),
        'links',(SELECT jsonb_agg(to_jsonb(l) ORDER BY class_id,collection_id) FROM class_collections l),
        'collaborators',(SELECT jsonb_agg(to_jsonb(x) ORDER BY collection_id,user_id) FROM collaborators x),
        'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM items i))");
    Ok(sqlx::query_scalar(&query).fetch_one(pool).await?)
}

#[tokio::test]
#[ignore = "requires official disposable TimescaleDB CI and a new isolated database"]
async fn course_exclusive_old_shared_records_preserved() -> anyhow::Result<()> {
    anyhow::ensure!(
        env::var("GITHUB_ACTIONS").as_deref() == Ok("true"),
        "CI only"
    );
    let raw = env::var("SMARTCOURSE_EMAIL_CI_PG_URL")?;
    let root = url::Url::parse(&raw)?;
    anyhow::ensure!(
        root.host_str() == Some("127.0.0.1") && root.path() == "/smartcourse",
        "fixture service only"
    );
    let parent = PgPool::connect(root.as_str()).await?;
    let name = format!("sc_ci_exclusive_{}", Uuid::new_v4().simple());
    anyhow::ensure!(
        name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'),
        "invalid fixture name"
    );
    sqlx::query(&format!("CREATE DATABASE {name}"))
        .execute(&parent)
        .await?;
    let mut url = root;
    url.set_path(&name);
    let pool = PgPool::connect(url.as_str()).await?;
    let current: String = sqlx::query_scalar("SELECT current_database()")
        .fetch_one(&pool)
        .await?;
    assert_eq!(current, name);
    sqlx::query("CREATE EXTENSION IF NOT EXISTS timescaledb")
        .execute(&pool)
        .await?;
    let path = env::var("SMARTCOURSE_EXCLUSIVE_PRIOR_DIR")?;
    let prior = Migrator::new(Path::new(&path)).await?;
    let prior_versions: Vec<_> = prior.iter().map(|m| m.version).collect();
    assert_eq!(prior_versions.len(), 90);
    assert!(!prior_versions.contains(&EXCLUSIVE));
    assert!(!prior_versions.contains(&ORDINARY_ATTACHMENTS));
    assert!(!prior_versions.contains(&SESSION_REMEMBER));
    let mut expected_final_versions = prior_versions.clone();
    expected_final_versions.extend([EXCLUSIVE, ORDINARY_ATTACHMENTS, SESSION_REMEMBER]);
    expected_final_versions.sort_unstable();
    assert_eq!(
        FINAL.iter().map(|m| m.version).collect::<Vec<_>>(),
        expected_final_versions
    );
    prior.run(&pool).await?;
    assert!(!sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='collections' AND column_name='exclusive_class_id')").fetch_one(&pool).await?);
    sqlx::raw_sql("INSERT INTO users(id,username,display_name,platform_role) VALUES
        ('00000000-0000-4000-8000-000000000001','old-owner','旧拥有者','teacher'),
        ('00000000-0000-4000-8000-000000000002','old-collab','旧协作者','teacher');
        INSERT INTO classes(id,owner_id,name) VALUES
        ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','旧一班'),
        ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','旧二班');
        INSERT INTO members(class_id,user_id,role) SELECT id,owner_id,'teacher' FROM classes;
        INSERT INTO collections(id,owner_id,kind,name,published,deleted) VALUES
        ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000001','course','旧共享课程',true,false),
        ('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000001','resource','旧回收资料',false,true);
        INSERT INTO class_collections(class_id,collection_id,position,allow_download) SELECT cl.id,c.id,5,false FROM classes cl CROSS JOIN collections c;
        INSERT INTO collaborators(collection_id,user_id) VALUES ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000002');
        INSERT INTO items(id,collection_id,title,kind,body_markdown) VALUES
        ('00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000021','旧讲义','content','保留原文');").execute(&pool).await?;
    // An actual historical fixture session, inserted before the new column
    // exists, must retain identity, login method and expiry with default true.
    sqlx::query("INSERT INTO sessions(token,user_id,expires_at,login_method) VALUES('remember-upgrade-fixture-session','00000000-0000-4000-8000-000000000001',now()+interval '1 hour','ldap')")
        .execute(&pool).await?;
    let prior_session: (Uuid, String, String) = sqlx::query_as(
        "SELECT id,expires_at::text,login_method FROM sessions WHERE token='remember-upgrade-fixture-session'",
    ).fetch_one(&pool).await?;
    let before = snapshot(&pool, false).await?;
    let ledger_before: Vec<LedgerRow> =
        sqlx::query_as("SELECT version,success,checksum,description,execution_time,installed_on FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await?;
    assert_eq!(ledger_before.len(), 90);
    FINAL.run(&pool).await?;
    let (id, expiry, method, remembered): (Uuid, String, String, bool) = sqlx::query_as(
        "SELECT id,expires_at::text,login_method,remember_login FROM sessions WHERE token='remember-upgrade-fixture-session'",
    ).fetch_one(&pool).await?;
    assert_eq!((id, expiry, method), prior_session);
    assert!(
        remembered,
        "historical session must default to persistent mode"
    );
    assert_eq!(snapshot(&pool, true).await?, before);
    let old: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM collections WHERE exclusive_class_id IS NULL AND NOT class_recycled",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(old, 2);
    let ledger_after: Vec<LedgerRow> =
        sqlx::query_as("SELECT version,success,checksum,description,execution_time,installed_on FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await?;
    assert_eq!(ledger_after.len(), 93);
    assert_eq!(ledger_after.len(), ledger_before.len() + 3);
    let retained: Vec<_> = ledger_after
        .iter()
        .filter(|row| !matches!(row.0, EXCLUSIVE | ORDINARY_ATTACHMENTS | SESSION_REMEMBER))
        .cloned()
        .collect();
    assert_eq!(retained, ledger_before);
    let additions: Vec<_> = ledger_after
        .iter()
        .filter(|row| matches!(row.0, EXCLUSIVE | ORDINARY_ATTACHMENTS | SESSION_REMEMBER))
        .map(|row| (row.0, row.1))
        .collect();
    assert_eq!(
        additions,
        [
            (EXCLUSIVE, true),
            (ORDINARY_ATTACHMENTS, true),
            (SESSION_REMEMBER, true)
        ]
    );
    FINAL.run(&pool).await?;
    assert_eq!(snapshot(&pool, true).await?, before);
    let repeated: Vec<LedgerRow> =
        sqlx::query_as("SELECT version,success,checksum,description,execution_time,installed_on FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await?;
    assert_eq!(repeated, ledger_after);
    println!(
        "COURSE_EXCLUSIVE_UPGRADE_PASS old_collections=2 class_links=4 collaborators=1 old_ledger_unchanged=true"
    );
    pool.close().await;
    parent.close().await;
    Ok(())
}
