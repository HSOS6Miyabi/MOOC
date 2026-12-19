use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, id, missing, required},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{pbkdf2, rand::SecureRandom};
use serde_json::{Value, json};
use std::{num::NonZeroU32, sync::Arc};
use uuid::Uuid;

const ITERATIONS: u32 = 600_000;
static PASSWORD_WORK: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/local", post(login))
        .route("/admin/local-accounts", get(list).post(create))
        .route("/admin/local-accounts/{name}/password", post(reset))
        .route("/me/local-credentials", get(own_credentials))
        .route("/me/local-credentials/password", post(change))
        .route("/admin/identity-merge", post(merge))
        .route("/admin/users/{user}/identities", get(identities))
}

pub(crate) async fn admin(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" && !crate::rbac::request_admin(user.id) {
        return Err(forbidden());
    }
    Ok(user)
}

fn login_name(raw: &str) -> Result<String> {
    let name = raw.trim().to_ascii_lowercase();
    if name.is_empty()
        || name.len() > 80
        || name == "admin"
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b'@'))
    {
        return Err(bad("账号须为 1 至 80 个字母、数字或 _-.@ 字符"));
    }
    Ok(name)
}

fn new_password(body: &Value) -> Result<String> {
    let password = body["password"].as_str().unwrap_or("");
    if password.chars().count() < 12 || password.len() > 1024 {
        return Err(bad("密码至少需要 12 个字符，且不得超过 1024 字节"));
    }
    Ok(password.to_owned())
}

type PasswordPermit = Arc<tokio::sync::SemaphorePermit<'static>>;

fn password_permit() -> Result<PasswordPermit> {
    PASSWORD_WORK.try_acquire().map(Arc::new).map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "登录请求较多，请稍后重试".into(),
        )
    })
}

async fn password_work(password: String, existing: Option<String>) -> Result<(bool, String)> {
    password_work_reserved(password, existing, password_permit()?).await
}

async fn password_work_reserved(
    password: String,
    existing: Option<String>,
    permit: PasswordPermit,
) -> Result<(bool, String)> {
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<(bool, String)> {
        let _permit = permit;
        let count = NonZeroU32::new(ITERATIONS).unwrap();
        if let Some(stored) = existing {
            let (salt, hash) = stored
                .split_once('.')
                .ok_or_else(|| anyhow::anyhow!("invalid credential"))?;
            let salt = URL_SAFE_NO_PAD.decode(salt)?;
            let hash = URL_SAFE_NO_PAD.decode(hash)?;
            anyhow::ensure!(salt.len() == 16 && hash.len() == 32, "invalid credential");
            let valid = pbkdf2::verify(
                pbkdf2::PBKDF2_HMAC_SHA256,
                count,
                &salt,
                password.as_bytes(),
                &hash,
            )
            .is_ok();
            Ok((valid, stored))
        } else {
            let mut salt = [0u8; 16];
            ring::rand::SystemRandom::new()
                .fill(&mut salt)
                .map_err(|_| anyhow::anyhow!("random generator unavailable"))?;
            let mut hash = [0u8; 32];
            pbkdf2::derive(
                pbkdf2::PBKDF2_HMAC_SHA256,
                count,
                &salt,
                password.as_bytes(),
                &mut hash,
            );
            Ok((
                false,
                format!(
                    "{}.{}",
                    URL_SAFE_NO_PAD.encode(salt),
                    URL_SAFE_NO_PAD.encode(hash)
                ),
            ))
        }
    })
    .await
    .map_err(anyhow::Error::from)?;
    Ok(result?)
}

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('login_name',c.login_name,'user_id',u.id,'username',u.username,'display_name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'platform_role',u.platform_role,'locked_until',c.locked_until) FROM local_credentials c JOIN users u ON u.id=c.user_id ORDER BY c.login_name",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":rows})))
}

async fn own_credentials(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT login_name FROM local_credentials WHERE user_id=$1 ORDER BY login_name",
    )
    .bind(user.id)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(json!({"items":names})))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let name = login_name(required(&body, "username")?)?;
    let display_name = required(&body, "display_name")?;
    let role = required(&body, "role")?;
    if role == "admin" {
        if actor.platform_role != "admin" || headers.contains_key("authorization") {
            return Err(forbidden());
        }
        if required(&body, "confirm_username")? != required(&body, "username")? {
            return Err(bad("请再次输入新管理员的登录账号"));
        }
    }
    if !matches!(role, "teacher" | "student" | "admin") || display_name.chars().count() > 200 {
        return Err(bad("姓名或角色无效"));
    }
    let (_, hash) = password_work(new_password(&body)?, None).await?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187, 32)")
        .execute(&mut *tx)
        .await?;
    let user_id = Uuid::new_v4();
    let account = format!("local:{name}");
    let inserted = sqlx::query("INSERT INTO users(id,username,display_name,platform_role,identity_source) VALUES($1,$2,$3,$4,'local') ON CONFLICT(username) DO NOTHING")
        .bind(user_id).bind(&account).bind(display_name).bind(role).execute(&mut *tx).await?;
    if inserted.rows_affected() != 1 {
        return Err(bad("账号已存在"));
    }
    let inserted = sqlx::query("INSERT INTO local_credentials(login_name,user_id,password_hash) VALUES($1,$2,$3) ON CONFLICT(login_name) DO NOTHING")
        .bind(&name).bind(user_id).bind(hash).execute(&mut *tx).await?;
    if inserted.rows_affected() != 1 {
        return Err(bad("账号已存在"));
    }
    audit(
        &mut tx,
        actor.id,
        "local_account_created",
        json!({"user_id":user_id,"username":account,"platform_role":role}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":user_id,"username":account})))
}

async fn login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<(HeaderMap, Json<Value>)> {
    let name = login_name(body["username"].as_str().unwrap_or(""))
        .map_err(|_| crate::domain::invalid_login())?;
    let password = body["password"].as_str().unwrap_or("");
    if password.is_empty() || password.len() > 1024 {
        return Err(crate::domain::invalid_login());
    }
    let remember_login = body
        .get("remember_login")
        .map(|value| value.as_bool().ok_or_else(|| bad("保持登录选项无效")))
        .transpose()?;
    let permit = password_permit()?;
    let policy = crate::security::load(&app).await?;
    let mut tx = app.db.begin().await?;
    let candidate: Option<Uuid> =
        sqlx::query_scalar("SELECT user_id FROM local_credentials WHERE login_name=$1")
            .bind(&name)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(user_id) = candidate {
        let enabled: Option<bool> =
            sqlx::query_scalar("SELECT enabled FROM users WHERE id=$1 FOR UPDATE")
                .bind(user_id)
                .fetch_optional(&mut *tx)
                .await?;
        if enabled != Some(true) {
            return Err(crate::domain::invalid_login());
        }
    }
    let row: Option<(Uuid, String, bool)> = sqlx::query_as("SELECT user_id,password_hash,COALESCE(locked_until>now(),false) FROM local_credentials WHERE login_name=$1 FOR UPDATE")
        .bind(&name).fetch_optional(&mut *tx).await?;
    let Some((user_id, hash, locked)) = row else {
        tx.rollback().await?;
        let _ = password_work_reserved(password.to_owned(), None, permit).await?;
        return Err(crate::domain::invalid_login());
    };
    if locked || candidate != Some(user_id) {
        return Err(crate::domain::invalid_login());
    }
    let (valid, _) =
        password_work_reserved(password.to_owned(), Some(hash), permit.clone()).await?;
    if !valid {
        sqlx::query("UPDATE local_credentials SET failed_attempts=CASE WHEN locked_until<=now() THEN 1 ELSE failed_attempts+1 END, locked_until=CASE WHEN (CASE WHEN locked_until<=now() THEN 1 ELSE failed_attempts+1 END)>=8 THEN now()+interval '10 minutes' ELSE NULL END WHERE login_name=$1")
            .bind(&name).execute(&mut *tx).await?;
        tx.commit().await?;
        return Err(crate::domain::invalid_login());
    }
    sqlx::query(
        "UPDATE local_credentials SET failed_attempts=0,locked_until=NULL WHERE login_name=$1",
    )
    .bind(&name)
    .execute(&mut *tx)
    .await?;
    let user: auth::User = sqlx::query_as("SELECT id,username,display_name,email,student_no,department,platform_role,avatar_asset_id FROM users WHERE id=$1")
        .bind(user_id).fetch_one(&mut *tx).await?;
    let response = crate::identity::session_on(
        &app,
        user,
        &headers,
        &mut tx,
        policy.session_hours,
        remember_login,
    )
    .await?;
    tx.commit().await?;
    Ok(response)
}

pub(crate) async fn revoke_access(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<()> {
    sqlx::query("DELETE FROM sessions WHERE user_id=$1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "UPDATE integration_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn reset(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let name = login_name(&name)?;
    let (_, hash) = password_work(new_password(&body)?, None).await?;
    let mut tx = app.db.begin().await?;
    let user: Uuid = sqlx::query_scalar("SELECT u.id FROM users u JOIN local_credentials c ON c.user_id=u.id WHERE c.login_name=$1 AND u.platform_role<>'admin' FOR UPDATE OF u")
        .bind(&name).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
    let updated = sqlx::query("UPDATE local_credentials c SET password_hash=$2,failed_attempts=0,locked_until=NULL,updated_at=now() FROM users u WHERE c.login_name=$1 AND u.id=c.user_id AND u.platform_role<>'admin' AND c.user_id=$3")
        .bind(&name).bind(hash).bind(user).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(missing());
    }
    revoke_access(&mut tx, user).await?;
    audit(
        &mut tx,
        actor.id,
        "local_password_reset",
        json!({"user_id":user}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn change(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = auth::current(&app, &headers).await?;
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let name = login_name(required(&body, "username")?)?;
    let previous = body["current_password"].as_str().unwrap_or("");
    if previous.is_empty() || previous.len() > 1024 {
        return Err(forbidden());
    }
    let replacement = new_password(&body)?;
    let permit = password_permit()?;
    let mut tx = app.db.begin().await?;
    let enabled: Option<bool> =
        sqlx::query_scalar("SELECT enabled FROM users WHERE id=$1 FOR UPDATE")
            .bind(actor.id)
            .fetch_optional(&mut *tx)
            .await?;
    if enabled != Some(true) {
        return Err(forbidden());
    }
    let hash: String = sqlx::query_scalar(
        "SELECT password_hash FROM local_credentials WHERE login_name=$1 AND user_id=$2 AND COALESCE(locked_until<=now(),true) FOR UPDATE",
    )
    .bind(&name)
    .bind(actor.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(forbidden)?;
    if !password_work_reserved(previous.to_owned(), Some(hash), permit.clone())
        .await?
        .0
    {
        sqlx::query("UPDATE local_credentials SET failed_attempts=CASE WHEN locked_until<=now() THEN 1 ELSE failed_attempts+1 END, locked_until=CASE WHEN (CASE WHEN locked_until<=now() THEN 1 ELSE failed_attempts+1 END)>=8 THEN now()+interval '10 minutes' ELSE NULL END WHERE login_name=$1")
            .bind(&name).execute(&mut *tx).await?;
        tx.commit().await?;
        return Err(forbidden());
    }
    let (_, hash) = password_work_reserved(replacement, None, permit.clone()).await?;
    sqlx::query("UPDATE local_credentials SET password_hash=$2,failed_attempts=0,locked_until=NULL,updated_at=now() WHERE login_name=$1")
        .bind(&name).bind(hash).execute(&mut *tx).await?;
    revoke_access(&mut tx, actor.id).await?;
    audit(&mut tx, actor.id, "local_password_changed", json!({})).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

pub(crate) async fn audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    actor: Uuid,
    action: &str,
    details: Value,
) -> Result<()> {
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(actor)
        .bind(action)
        .bind(details)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn identities(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(user): Path<Uuid>,
) -> Result<Json<Value>> {
    admin(&app, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('account_name',username,'identity_source',identity_source) FROM users WHERE id=$1 UNION ALL SELECT jsonb_build_object('account_name',account_name,'identity_source',identity_source) FROM identity_aliases WHERE user_id=$1 UNION ALL SELECT jsonb_build_object('account_name',login_name,'identity_source','local_password') FROM local_credentials WHERE user_id=$1")
        .bind(user).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}

async fn merge(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let actor = admin(&app, &headers).await?;
    let source = id(&body, "source_id")?;
    let target = id(&body, "target_id")?;
    if source == target || body["confirm"] != true || headers.contains_key("authorization") {
        return Err(bad("请选择不同账号并确认合并"));
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187, 32)")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT pg_advisory_xact_lock(603502831)")
        .execute(&mut *tx)
        .await?;
    let rows: Vec<(Uuid, String, String, String, bool, Option<Uuid>)> = sqlx::query_as("SELECT id,username,identity_source,platform_role,enabled,avatar_asset_id FROM users WHERE id IN ($1,$2) ORDER BY id FOR UPDATE")
        .bind(source).bind(target).fetch_all(&mut *tx).await?;
    let from = rows.iter().find(|r| r.0 == source).ok_or_else(missing)?;
    let to = rows.iter().find(|r| r.0 == target).ok_or_else(missing)?;
    if !from.4 || !to.4 {
        return Err(bad("仅可合并已启用的账号"));
    }
    if from.3 != to.3 || from.3 == "admin" {
        return Err(bad("仅可合并系统角色相同的非管理员账号"));
    }
    let assigned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM authorization_assignments WHERE user_id IN ($1,$2))",
    )
    .bind(source)
    .bind(target)
    .fetch_one(&mut *tx)
    .await?;
    if assigned {
        return Err(bad("账号存在角色授权，请先撤销并在合并后重新审核授权"));
    }
    let has_mfa: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM mfa_factors WHERE user_id IN ($1,$2))")
            .bind(source)
            .bind(target)
            .fetch_one(&mut *tx)
            .await?;
    if has_mfa {
        return Err(bad("已登记多因素认证的账号不能合并，请先完成账号安全审核"));
    }
    let busy: bool = sqlx::query_scalar("SELECT active_restricted_exam($1) IS NOT NULL OR active_restricted_exam($2) IS NOT NULL OR EXISTS(SELECT 1 FROM attempts WHERE user_id IN ($1,$2) AND status='working') OR EXISTS(SELECT 1 FROM jobs WHERE owner_id IN ($1,$2) AND status IN ('queued','running')) OR EXISTS(SELECT 1 FROM uploads WHERE owner_id IN ($1,$2) AND state='uploading') OR EXISTS(SELECT 1 FROM storage_uploads WHERE owner_id IN ($1,$2) AND NOT completed) OR EXISTS(SELECT 1 FROM ai_model_usage WHERE user_id IN ($1,$2) AND status='pending' AND created_at>now()-interval '15 minutes') OR EXISTS(SELECT 1 FROM user_notifications WHERE user_id IN ($1,$2) AND email_status='sending')")
        .bind(source).bind(target).fetch_one(&mut *tx).await?;
    if busy {
        return Err(bad(
            "账号存在进行中的考试、上传、AI 请求或后台任务，请先完成相关操作",
        ));
    }
    sqlx::query("SET CONSTRAINTS ALL DEFERRED")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM members a USING members b WHERE a.user_id=$1 AND b.user_id=$2 AND a.class_id=b.class_id AND a.role=b.role AND a.status=b.status AND a.recycle_status IS NOT DISTINCT FROM b.recycle_status").bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM collaborators a USING collaborators b WHERE a.user_id=$1 AND b.user_id=$2 AND a.collection_id=b.collection_id").bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM secure_exam_participants a USING secure_exam_participants b WHERE a.user_id=$1 AND b.user_id=$2 AND a.policy_id=b.policy_id").bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("UPDATE audit_log SET details=details||jsonb_build_object('original_actor_id',$1::uuid) WHERE actor_id=$1").bind(source).execute(&mut *tx).await?;
    sqlx::query(
        "SELECT id FROM user_notifications WHERE user_id IN ($1,$2) ORDER BY id FOR UPDATE",
    )
    .bind(source)
    .bind(target)
    .fetch_all(&mut *tx)
    .await?;
    let sending: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM user_notifications WHERE user_id IN ($1,$2) AND email_status='sending')")
        .bind(source).bind(target).fetch_one(&mut *tx).await?;
    if sending {
        return Err(bad("账号存在正在投递的邮件，请在投递完成后合并"));
    }
    sqlx::query("UPDATE user_notifications t SET read_at=COALESCE(t.read_at,s.read_at),email_status=CASE WHEN 'sent' IN (t.email_status,s.email_status) THEN 'sent' WHEN 'pending' IN (t.email_status,s.email_status) THEN 'pending' ELSE t.email_status END FROM user_notifications s WHERE t.user_id=$2 AND s.user_id=$1 AND t.event_key=s.event_key AND t.title=s.title AND t.body=s.body AND t.kind=s.kind AND t.class_id IS NOT DISTINCT FROM s.class_id AND t.announcement_id IS NOT DISTINCT FROM s.announcement_id")
        .bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM user_notifications s USING user_notifications t WHERE s.user_id=$1 AND t.user_id=$2 AND t.event_key=s.event_key AND t.title=s.title AND t.body=s.body AND t.kind=s.kind AND t.class_id IS NOT DISTINCT FROM s.class_id AND t.announcement_id IS NOT DISTINCT FROM s.announcement_id")
        .bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO ai_daily_quotas(scope,subject,requests,tokens) SELECT scope,$2::uuid::text,requests,tokens FROM ai_daily_quotas WHERE scope='user' AND subject=$1::uuid::text ON CONFLICT(scope,subject) DO UPDATE SET requests=LEAST(ai_daily_quotas.requests,EXCLUDED.requests),tokens=LEAST(ai_daily_quotas.tokens,EXCLUDED.tokens)")
        .bind(source).bind(target).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM ai_daily_quotas WHERE scope='user' AND subject=$1::uuid::text")
        .bind(source)
        .execute(&mut *tx)
        .await?;
    revoke_access(&mut tx, source).await?;
    revoke_access(&mut tx, target).await?;
    sqlx::query(
        "INSERT INTO identity_aliases(account_name,identity_source,user_id) VALUES($1,$2,$3)",
    )
    .bind(&from.1)
    .bind(&from.2)
    .bind(target)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM profile_email_challenges WHERE user_id IN ($1,$2)")
        .bind(source)
        .bind(target)
        .execute(&mut *tx)
        .await?;
    // Every foreign key to users.id is transferred within the same transaction.
    // Unique constraints reject ambiguous overlapping records.
    let references: Vec<(String, String, String)> = sqlx::query_as("SELECT n.nspname::text,c.relname::text,a.attname::text FROM pg_constraint f JOIN pg_class c ON c.oid=f.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=f.conkey[1] WHERE f.contype='f' AND f.confrelid='users'::regclass AND cardinality(f.conkey)=1 ORDER BY n.nspname,c.relname,a.attname")
        .fetch_all(&mut *tx).await?;
    for (schema, table, column) in references {
        if matches!(
            table.as_str(),
            "mfa_factors" | "mfa_recovery_codes" | "mfa_attempt_limits"
        ) {
            continue;
        }
        let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        let query = format!(
            "UPDATE {}.{} SET {}=$2 WHERE {}=$1",
            quote(&schema),
            quote(&table),
            quote(&column),
            quote(&column),
        );
        if let Err(error) = sqlx::query(&query)
            .bind(source)
            .bind(target)
            .execute(&mut *tx)
            .await
        {
            if error
                .as_database_error()
                .is_some_and(|e| e.is_unique_violation())
            {
                return Err(bad(&format!(
                    "账号在 {table} 中存在重复业务记录，合并已取消"
                )));
            }
            return Err(error.into());
        }
    }
    // Keep the retained account's avatar; adopt the source avatar only when needed.
    if to.5.is_none() && from.5.is_some() {
        sqlx::query("UPDATE users SET avatar_asset_id=NULL WHERE id=$1")
            .bind(source)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE users SET avatar_asset_id=$2 WHERE id=$1")
            .bind(target)
            .bind(from.5)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM users WHERE id=$1")
        .bind(source)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        actor.id,
        "accounts_merged",
        json!({"source_id":source,"target_id":target,"source_username":from.1}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":target})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_account_namespace() {
        assert_eq!(login_name(" Alice.1 ").unwrap(), "alice.1");
        assert!(login_name("admin").is_err());
        assert!(login_name("cas:other").is_err());
    }

    #[tokio::test]
    async fn passwords_are_salted_and_verified() {
        let password = "example secure password".to_owned();
        let (_, first) = password_work(password.clone(), None).await.unwrap();
        let (_, second) = password_work(password.clone(), None).await.unwrap();
        assert_ne!(first, second);
        assert!(
            password_work(password, Some(first.clone()))
                .await
                .unwrap()
                .0
        );
        assert!(
            !password_work("incorrect".to_owned(), Some(first))
                .await
                .unwrap()
                .0
        );
    }
}
