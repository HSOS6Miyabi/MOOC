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

// The public login request still uses "username". Only a syntactically valid,
// uniquely verified profile email may add a second lookup path.
fn local_login_input(raw: &str) -> (Option<String>, Option<String>) {
    let alias = login_name(raw).ok();
    let email = raw.trim();
    let email = crate::mail::address(email).then(|| email.to_ascii_lowercase());
    (alias, email)
}

type LoginCandidate = (Uuid, String);

// An exact legacy local alias remains valid unless it conflicts with a verified
// email identity. Email-only lookup is intentionally unavailable when it cannot
// unambiguously resolve a single local credential.
fn select_login_candidate(
    direct: Option<LoginCandidate>,
    verified: &[Uuid],
    email_credentials: &[LoginCandidate],
) -> Option<LoginCandidate> {
    match verified {
        [] => direct,
        [user] => match direct {
            Some(candidate) if candidate.0 == *user => Some(candidate),
            Some(_) => None,
            None => match email_credentials {
                [candidate] if candidate.0 == *user => Some(candidate.clone()),
                _ => None,
            },
        },
        _ => None,
    }
}

async fn resolve_login_candidate(
    connection: &mut sqlx::PgConnection,
    alias: Option<&str>,
    email: Option<&str>,
) -> Result<Option<LoginCandidate>> {
    let direct = if let Some(name) = alias {
        sqlx::query_as::<_, LoginCandidate>(
            "SELECT user_id,login_name FROM local_credentials WHERE login_name=$1",
        )
        .bind(name)
        .fetch_optional(&mut *connection)
        .await?
    } else {
        None
    };
    let Some(email) = email else {
        return Ok(direct);
    };
    // Include disabled verified owners for ambiguity detection; an unverified
    // profile address alone grants no local login authority.
    let verified: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE email_verified_at IS NOT NULL AND lower(email COLLATE \"C\")=$1 ORDER BY id LIMIT 2",
    )
    .bind(email)
    .fetch_all(&mut *connection)
    .await?;
    let email_credentials = if direct.is_none() && verified.len() == 1 {
        sqlx::query_as::<_, LoginCandidate>(
            "SELECT user_id,login_name FROM local_credentials WHERE user_id=$1 ORDER BY login_name LIMIT 2",
        )
        .bind(verified[0])
        .fetch_all(connection)
        .await?
    } else {
        Vec::new()
    };
    Ok(select_login_candidate(
        direct,
        &verified,
        &email_credentials,
    ))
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

#[derive(sqlx::FromRow)]
struct InitialPasswordContext {
    eligible: bool,
    sso_session: bool,
    primary_recent: bool,
    fresh_mfa: bool,
    requires_fresh_mfa: bool,
}

fn initial_password_state(
    credential_exists: bool,
    context: Option<&InitialPasswordContext>,
) -> &'static str {
    if credential_exists {
        return "existing";
    }
    let Some(context) = context.filter(|ctx| ctx.eligible) else {
        return "not_available";
    };
    if !context.sso_session
        || !(context.primary_recent || context.fresh_mfa)
        || (context.requires_fresh_mfa && !context.fresh_mfa)
    {
        return "reauth_required";
    }
    "available"
}

const INITIAL_PASSWORD_CONTEXT_SQL: &str =
    "SELECT (u.username<>'admin' AND
        (u.external_id IS NOT NULL OR EXISTS(
         SELECT 1 FROM identity_aliases a WHERE a.user_id=u.id AND a.identity_source<>'local'))) AS eligible,
      COALESCE(s.login_method IN ('cas','ldap','oidc','oauth2'),false) AS sso_session,
      COALESCE(s.primary_authenticated_at>now()-interval '10 minutes' AND s.primary_authenticated_at<=now(),false) AS primary_recent,
      COALESCE(s.mfa_verified_at>now()-interval '10 minutes' AND s.mfa_verified_at<=now()
        AND EXISTS(SELECT 1 FROM mfa_factors f WHERE f.user_id=u.id),false) AS fresh_mfa,
      (u.platform_role='admin' OR COALESCE(cardinality(authorization_codes(u.id)),0)>0
        OR EXISTS(SELECT 1 FROM mfa_factors f WHERE f.user_id=u.id)) AS requires_fresh_mfa
      FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token=$1 AND s.user_id=$2 AND s.expires_at>now() AND u.enabled";

async fn initial_password_context(
    connection: &mut sqlx::PgConnection,
    headers: &HeaderMap,
    user_id: Uuid,
    lock_session: bool,
) -> Result<Option<InitialPasswordContext>> {
    if headers.contains_key("authorization") || auth::session_token(headers).is_empty() {
        return Ok(None);
    }
    let sql = if lock_session {
        format!("{INITIAL_PASSWORD_CONTEXT_SQL} FOR UPDATE OF s")
    } else {
        INITIAL_PASSWORD_CONTEXT_SQL.to_owned()
    };
    Ok(sqlx::query_as::<_, InitialPasswordContext>(&sql)
        .bind(auth::session_token(headers))
        .bind(user_id)
        .fetch_optional(connection)
        .await?)
}

async fn own_credentials(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT login_name FROM local_credentials WHERE user_id=$1 ORDER BY login_name",
    )
    .bind(user.id)
    .fetch_all(&app.db)
    .await?;
    let state = if names.is_empty() {
        let mut connection = app.db.acquire().await?;
        let context = initial_password_context(&mut connection, &headers, user.id, false).await?;
        initial_password_state(false, context.as_ref())
    } else {
        "existing"
    };
    Ok(Json(
        json!({"items":names,"can_set_initial_password":state=="available","initial_password_state":state}),
    ))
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
    let remember = crate::identity::remember_login_from_body(&body)?.unwrap_or(true);
    let (alias, email) = local_login_input(body["username"].as_str().unwrap_or(""));
    if alias.is_none() && email.is_none() {
        return Err(crate::domain::invalid_login());
    }
    let password = body["password"].as_str().unwrap_or("");
    if password.is_empty() || password.len() > 1024 {
        return Err(crate::domain::invalid_login());
    }
    let permit = password_permit()?;
    let policy = crate::security::load(&app).await?;
    let mut tx = app.db.begin().await?;
    // The email and local alias must be resolved in one consistent snapshot.
    // No retry or fallback to a different account on a concurrent change.
    if email.is_some() {
        sqlx::query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE")
            .execute(&mut *tx)
            .await?;
    }
    let Some((candidate, name)) =
        resolve_login_candidate(&mut tx, alias.as_deref(), email.as_deref()).await?
    else {
        tx.rollback().await?;
        let _ = password_work_reserved(password.to_owned(), None, permit).await?;
        return Err(crate::domain::invalid_login());
    };
    let enabled: Option<bool> =
        sqlx::query_scalar("SELECT enabled FROM users WHERE id=$1 FOR UPDATE")
            .bind(candidate)
            .fetch_optional(&mut *tx)
            .await?;
    if enabled != Some(true) {
        return Err(crate::domain::invalid_login());
    }
    let row: Option<(Uuid, String, bool)> = sqlx::query_as("SELECT user_id,password_hash,COALESCE(locked_until>now(),false) FROM local_credentials WHERE login_name=$1 FOR UPDATE")
        .bind(&name).fetch_optional(&mut *tx).await?;
    let Some((user_id, hash, locked)) = row else {
        tx.rollback().await?;
        let _ = password_work_reserved(password.to_owned(), None, permit).await?;
        return Err(crate::domain::invalid_login());
    };
    if locked || candidate != user_id {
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
        remember,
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

fn initial_login_name(raw: &str) -> Result<String> {
    let name = login_name(raw)?;
    // Keep email alias resolution separate from newly chosen local login handles.
    // Exact historical local aliases containing @ continue to be supported.
    if name.contains('@') {
        return Err(bad(
            "首次设置本地密码请使用不含 @ 的用户名；已验证且唯一的电子邮箱可用于登录",
        ));
    }
    Ok(name)
}

async fn initialize_password(
    app: &App,
    headers: &HeaderMap,
    actor: &auth::User,
    body: &Value,
) -> Result<Json<Value>> {
    if headers.contains_key("authorization")
        || app.allowed_origins.browser_origin(headers).is_none()
        || !body["current_password"].as_str().unwrap_or("").is_empty()
    {
        return Err(forbidden());
    }
    crate::mfa::origin(app, headers)?;
    let name = initial_login_name(required(body, "username")?)?;
    let replacement = new_password(body)?;
    let permit = password_permit()?;
    let mut tx = app.db.begin().await?;
    // Match the existing account namespace mutation and merge lock ordering.
    sqlx::query("SELECT pg_advisory_xact_lock(1935897187, 32)")
        .execute(&mut *tx)
        .await?;
    let enabled: Option<bool> =
        sqlx::query_scalar("SELECT enabled FROM users WHERE id=$1 FOR UPDATE")
            .bind(actor.id)
            .fetch_optional(&mut *tx)
            .await?;
    if enabled != Some(true) {
        return Err(forbidden());
    }
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM local_credentials WHERE user_id=$1)")
            .bind(actor.id)
            .fetch_one(&mut *tx)
            .await?;
    let context = initial_password_context(&mut tx, headers, actor.id, true).await?;
    match initial_password_state(exists, context.as_ref()) {
        "available" => {}
        "reauth_required" => return Err(bad("请重新完成单点登录或所需的多因素认证后设置本地密码")),
        _ => return Err(forbidden()),
    }
    // Do not create a new user or reuse/remap an existing federated identity.
    // The local alias is linked only to this locked, authenticated account.
    let account = format!("local:{name}");
    let collision: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE username=$1 AND id<>$2)
          OR EXISTS(SELECT 1 FROM identity_aliases WHERE account_name=$1 AND user_id<>$2)",
    )
    .bind(&account)
    .bind(actor.id)
    .fetch_one(&mut *tx)
    .await?;
    if collision {
        return Err(bad("账号已存在"));
    }
    let (_, hash) = password_work_reserved(replacement, None, permit).await?;
    let inserted = sqlx::query("INSERT INTO local_credentials(login_name,user_id,password_hash) VALUES($1,$2,$3) ON CONFLICT(login_name) DO NOTHING")
        .bind(&name).bind(actor.id).bind(hash).execute(&mut *tx).await?;
    if inserted.rows_affected() != 1 {
        return Err(bad("账号已存在"));
    }
    revoke_access(&mut tx, actor.id).await?;
    audit(&mut tx, actor.id, "local_password_initialized", json!({})).await?;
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
    if let Some(mode) = body.get("mode") {
        if mode.as_str() == Some("initial") {
            return initialize_password(&app, &headers, &actor, &body).await;
        }
        return Err(bad("密码操作模式无效"));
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
    sqlx::query("UPDATE users SET email_verification_revision=email_verification_revision+1 WHERE id IN ($1,$2)")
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

    #[test]
    fn verified_email_login_collision_policy_preserves_legacy_aliases() {
        let a = Uuid::from_u128(1);
        let b = Uuid::from_u128(2);
        let alias_a = (a, "alice".to_owned());
        let alias_b = (b, "bob".to_owned());
        assert_eq!(
            local_login_input(" Alice.1 "),
            (Some("alice.1".into()), None)
        );
        assert_eq!(
            local_login_input("A+Tag@Example.test"),
            (None, Some("a+tag@example.test".into()))
        );
        assert_eq!(
            select_login_candidate(Some(alias_a.clone()), &[], &[]),
            Some(alias_a.clone())
        );
        assert_eq!(
            select_login_candidate(None, &[a], &[alias_a.clone()]),
            Some(alias_a.clone())
        );
        assert_eq!(
            select_login_candidate(Some(alias_a.clone()), &[a], &[]),
            Some(alias_a.clone())
        );
        assert!(select_login_candidate(Some(alias_a.clone()), &[b], &[alias_b.clone()]).is_none());
        assert!(select_login_candidate(Some(alias_a.clone()), &[a, b], &[]).is_none());
        assert!(
            select_login_candidate(None, &[a], &[alias_a.clone(), (a, "other".into())]).is_none()
        );
        assert!(select_login_candidate(None, &[], &[alias_a.clone()]).is_none());
        assert!(select_login_candidate(None, &[a], &[]).is_none());
        assert!(select_login_candidate(None, &[a], &[alias_b]).is_none());
    }

    #[test]
    fn initial_local_password_requires_current_sso_authority_and_no_existing_credential() {
        let mut context = InitialPasswordContext {
            eligible: true,
            sso_session: true,
            primary_recent: true,
            fresh_mfa: false,
            requires_fresh_mfa: false,
        };
        assert_eq!(initial_password_state(false, Some(&context)), "available");
        assert_eq!(initial_password_state(true, Some(&context)), "existing");
        assert_eq!(initial_password_state(false, None), "not_available");
        context.primary_recent = false;
        assert_eq!(
            initial_password_state(false, Some(&context)),
            "reauth_required"
        );
        context.fresh_mfa = true;
        assert_eq!(initial_password_state(false, Some(&context)), "available");
        context.sso_session = false;
        assert_eq!(
            initial_password_state(false, Some(&context)),
            "reauth_required"
        );
        context.sso_session = true;
        context.primary_recent = true;
        context.requires_fresh_mfa = true;
        context.fresh_mfa = false;
        assert_eq!(
            initial_password_state(false, Some(&context)),
            "reauth_required"
        );
        context.fresh_mfa = true;
        assert_eq!(initial_password_state(false, Some(&context)), "available");
        context.eligible = false;
        assert_eq!(
            initial_password_state(false, Some(&context)),
            "not_available"
        );
        assert!(initial_login_name("alice.1").is_ok());
        assert!(initial_login_name("alice@example.test").is_err());
        assert!(initial_login_name("admin").is_err());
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
