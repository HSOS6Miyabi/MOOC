use crate::{
    App,
    domain::{Error, Result, bad, missing, required},
    settings::AiRuntimeConfig,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{future::Future, sync::Arc};
use uuid::Uuid;

const FEATURES: [&str; 5] = ["default", "assistant", "teaching", "quality", "insights"];

#[derive(Clone)]
pub struct Context {
    feature: &'static str,
    user: Option<Uuid>,
    class: Option<Uuid>,
    courses: Vec<Uuid>,
    provider: Option<Uuid>,
    group: Uuid,
    job: Option<(Uuid, Uuid, i32)>,
}

impl Context {
    pub fn new(
        feature: &'static str,
        user: Option<Uuid>,
        class: Option<Uuid>,
        courses: Vec<Uuid>,
    ) -> Self {
        Self {
            feature,
            user,
            class,
            courses,
            provider: None,
            group: Uuid::new_v4(),
            job: None,
        }
    }

    pub fn with_job(mut self, id: Uuid, lease: Uuid, attempt: i32) -> Self {
        self.job = Some((id, lease, attempt));
        self
    }
}

tokio::task_local! {
    static CONTEXT: Context;
}

pub async fn scoped<T>(context: Context, future: impl Future<Output = T>) -> T {
    CONTEXT.scope(context, future).await
}

fn context() -> Context {
    CONTEXT
        .try_with(Clone::clone)
        .unwrap_or_else(|_| Context::new("default", None, None, vec![]))
}

pub struct SelectedModel {
    pub config: AiRuntimeConfig,
    pub provider_id: Option<Uuid>,
    pub provider_name: String,
}

pub async fn model(app: &App, feature: &str, provider: Option<Uuid>) -> Result<SelectedModel> {
    let selected: Option<(Uuid,String,String,String,String,i32,bool,String,String)> = sqlx::query_as("SELECT p.id,p.name,p.base_url,p.model,p.api_key,p.timeout_seconds,p.enabled,p.protocol,p.reasoning_style FROM ai_model_providers p WHERE p.id=COALESCE($2,(SELECT provider_id FROM ai_model_assignments WHERE feature=$1),(SELECT provider_id FROM ai_model_assignments WHERE feature='default'))")
        .bind(feature).bind(provider).fetch_optional(&app.db).await?;
    let mut config = crate::settings::ai_runtime(app).await?;
    if let Some((
        id,
        name,
        base_url,
        model,
        api_key,
        timeout_seconds,
        enabled,
        protocol,
        reasoning_style,
    )) = selected
    {
        if !enabled {
            return Err(bad("指定的 AI 模型服务已停用"));
        }
        config.protocol = protocol;
        config.reasoning_style = reasoning_style;
        config.base_url = base_url;
        config.model = model;
        config.api_key = (!api_key.is_empty()).then_some(api_key);
        config.timeout_seconds = timeout_seconds as u64;
        Ok(SelectedModel {
            config,
            provider_id: Some(id),
            provider_name: name,
        })
    } else if provider.is_some() {
        Err(missing())
    } else {
        Ok(SelectedModel {
            config,
            provider_id: None,
            provider_name: "默认服务".into(),
        })
    }
}

pub async fn selected(app: &App) -> Result<SelectedModel> {
    let ctx = context();
    model(app, ctx.feature, ctx.provider).await
}

pub async fn feature_reasoning_efforts(app: &App, feature: &str) -> &'static [&'static str] {
    match model(app, feature, None).await {
        Ok(selected) if selected.config.configured() => {
            let cfg = &selected.config;
            crate::llm::reasoning_efforts(&cfg.model, &cfg.base_url, &cfg.reasoning_style)
        }
        _ => &["off"],
    }
}

pub async fn validate_effort(
    app: &App,
    feature: &str,
    effort: Option<crate::llm::Effort>,
) -> Result<()> {
    if effort.is_some() {
        let selected = model(app, feature, None).await?;
        crate::llm::check_effort(&selected.config, effort)?;
    }
    Ok(())
}

pub async fn configured(app: &App, feature: &str) -> bool {
    model(app, feature, None)
        .await
        .is_ok_and(|selected| selected.config.configured())
}

fn exhausted() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "AI 当日使用额度不足，请联系管理员或次日重试".into(),
    )
}

pub async fn reserve(
    app: &App,
    provider: Option<Uuid>,
    name: &str,
    model: &str,
    tokens: Option<i64>,
) -> Result<Uuid> {
    reserve_linked(app, provider, name, model, tokens, None).await
}

pub async fn reserve_linked(
    app: &App,
    provider: Option<Uuid>,
    name: &str,
    model: &str,
    tokens: Option<i64>,
    retry_of: Option<Uuid>,
) -> Result<Uuid> {
    let ctx = context();
    let mut tx = app.db.begin().await?;
    // Serialize the short reservation transaction across API and worker processes.
    sqlx::query("SELECT pg_advisory_xact_lock(603502831)")
        .execute(&mut *tx)
        .await?;
    let role: String = if let Some(user) = ctx.user {
        sqlx::query_scalar("SELECT platform_role FROM users WHERE id=$1 AND enabled")
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(crate::domain::forbidden)?
    } else {
        "system".into()
    };
    if let (Some(user), Some(class)) = (ctx.user, ctx.class) {
        if role != "admin" {
            let allowed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM members WHERE class_id=$1 AND user_id=$2 AND status='active' AND ($3='assistant' OR role='teacher'))")
                .bind(class).bind(user).bind(ctx.feature).fetch_one(&mut *tx).await?;
            if !allowed {
                return Err(crate::domain::forbidden());
            }
        }
    }
    let limits: Vec<(String,String,Option<i64>,Option<i64>)> = sqlx::query_as("SELECT scope,subject,requests,tokens FROM ai_daily_quotas WHERE (scope='role' AND subject=$1) OR (scope='user' AND subject=$2::uuid::text) OR (scope='class' AND subject=$3::uuid::text) OR (scope='course' AND subject=ANY(ARRAY(SELECT x::text FROM unnest($4::uuid[]) AS x)))")
        .bind(&role).bind(ctx.user).bind(ctx.class).bind(&ctx.courses).fetch_all(&mut *tx).await?;
    for (scope, subject, request_limit, token_limit) in limits {
        let predicate = match scope.as_str() {
            "role" => "platform_role=$1",
            "user" => "user_id=$1::text::uuid",
            "class" => "class_id=$1::text::uuid",
            "course" => "course_ids @> ARRAY[$1::text::uuid]",
            _ => return Err(bad("AI 额度类型无效")),
        };
        let sql = format!(
            "SELECT count(*),COALESCE(sum(COALESCE(total_tokens,reserved_tokens,0)),0)::bigint FROM ai_model_usage WHERE created_at>=date_trunc('day',now(),'UTC') AND {predicate}"
        );
        let (calls, charged): (i64, i64) = sqlx::query_as(&sql)
            .bind(subject)
            .fetch_one(&mut *tx)
            .await?;
        if request_limit.is_some_and(|limit| calls >= limit) {
            return Err(exhausted());
        }
        if let Some(limit) = token_limit {
            let estimate = tokens
                .ok_or_else(|| bad("此外部服务无法预留 Token 额度，请使用已配置的兼容模型服务"))?;
            if charged.saturating_add(estimate) > limit {
                return Err(exhausted());
            }
        }
    }
    let id = Uuid::new_v4();
    let (job_id, job_lease, job_attempt) =
        ctx.job.map_or((None, None, None), |(id, lease, attempt)| {
            (Some(id), Some(lease), Some(attempt))
        });
    sqlx::query("INSERT INTO ai_model_usage(id,user_id,class_id,course_ids,platform_role,feature,provider_id,provider_name,model,reserved_tokens,request_group,retry_of,job_id,job_lease,job_attempt) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)")
        .bind(id).bind(ctx.user).bind(ctx.class).bind(&ctx.courses).bind(role).bind(ctx.feature).bind(provider).bind(name).bind(model).bind(tokens).bind(ctx.group).bind(retry_of).bind(job_id).bind(job_lease).bind(job_attempt).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(id)
}

fn token_usage(value: &Value) -> (Option<i64>, Option<i64>, Option<i64>) {
    let read = |key: &str| {
        value[key]
            .as_i64()
            .filter(|n| *n >= 0 && *n <= 1_000_000_000)
    };
    let input = read("prompt_tokens").or_else(|| read("input_tokens"));
    let output = read("completion_tokens").or_else(|| read("output_tokens"));
    let total = read("total_tokens").or_else(|| input.zip(output).map(|(a, b)| a + b));
    (input, output, total)
}

pub async fn finish(
    app: &App,
    id: Uuid,
    success: bool,
    usage: &Value,
    error_code: Option<&str>,
    upstream_status: Option<u16>,
) -> Result<()> {
    let (input, output, total) = token_usage(usage);
    sqlx::query("UPDATE ai_model_usage SET status=$2,input_tokens=$3,output_tokens=$4,total_tokens=$5,finished_at=now(),error_code=$6,upstream_status=$7 WHERE id=$1 AND status='pending'")
        .bind(id).bind(if success {"success"} else {"failed"}).bind(input).bind(output).bind(total).bind(error_code).bind(upstream_status.map(i32::from)).execute(&app.db).await?;
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) enum AssistantUsageCancellation {
    Disconnected,
    Shutdown,
}

impl AssistantUsageCancellation {
    const fn code(self) -> &'static str {
        match self {
            Self::Disconnected => "client_disconnected",
            Self::Shutdown => "service_shutdown",
        }
    }
}

/// Finalize reservations only for a cancelled SSE request's server-owned context.
/// Unknown billed tokens remain unknown and continue to use the original reservation.
pub(crate) async fn settle_cancelled_assistant_usage(
    app: &App,
    context: &Context,
    reason: AssistantUsageCancellation,
) -> Result<u64> {
    settle_cancelled_usage_in(&app.db, context, reason).await
}

async fn settle_cancelled_usage_in(
    db: &sqlx::PgPool,
    context: &Context,
    reason: AssistantUsageCancellation,
) -> Result<u64> {
    let (Some(user), Some(class), None) = (context.user, context.class, context.job) else {
        return Err(crate::domain::forbidden());
    };
    if context.feature != "assistant" {
        return Err(crate::domain::forbidden());
    }

    let settle = async {
        let mut tx = db.begin().await?;
        sqlx::query("SET LOCAL lock_timeout = '750ms'")
            .execute(&mut *tx)
            .await?;
        sqlx::query("SET LOCAL statement_timeout = '1250ms'")
            .execute(&mut *tx)
            .await?;
        // Order cleanup behind any reserve COMMIT already sent by the cancelled
        // future. Its transaction otherwise rolls back before releasing the lock.
        sqlx::query("SELECT pg_advisory_xact_lock(603502831)")
            .execute(&mut *tx)
            .await?;
        let result = sqlx::query(
            "UPDATE ai_model_usage
             SET status='failed', error_code=$4, finished_at=clock_timestamp()
             WHERE request_group=$1 AND user_id=$2 AND class_id=$3
               AND feature='assistant' AND status='pending'
               AND job_id IS NULL AND job_lease IS NULL AND job_attempt IS NULL",
        )
        .bind(context.group)
        .bind(user)
        .bind(class)
        .bind(reason.code())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(result.rows_affected())
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), settle)
        .await
        .map_err(|_| {
            Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "AI usage cleanup timed out".into(),
            )
        })?
}

#[cfg(test)]
mod assistant_usage_cleanup_tests {
    use super::*;
    use sqlx::{PgConnection, PgPool};
    use std::time::Duration;

    struct Usage {
        user: Uuid,
        class: Uuid,
        group: Uuid,
        status: &'static str,
        feature: &'static str,
        worker_attempt: Option<i32>,
    }

    async fn insert_usage(conn: &mut PgConnection, example: Usage) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO ai_model_usage(id,user_id,class_id,platform_role,feature,provider_name,model,request_group,
               status,reserved_tokens,input_tokens,output_tokens,total_tokens,error_code,finished_at,job_attempt)
             VALUES($1,$2,$3,'student',$4,'fixture','synthetic',$5,$6,80,
               CASE WHEN $6='success' THEN 8 END,CASE WHEN $6='success' THEN 9 END,
               CASE WHEN $6='success' THEN 17 END,CASE WHEN $6='failed' THEN 'provider_failure' END,
               CASE WHEN $6<>'pending' THEN now() END,$7)",
        )
        .bind(id)
        .bind(example.user)
        .bind(example.class)
        .bind(example.feature)
        .bind(example.group)
        .bind(example.status)
        .bind(example.worker_attempt)
        .execute(conn)
        .await
        .expect("seed synthetic model use");
        id
    }

    async fn snapshot(db: &PgPool, id: Uuid) -> Value {
        sqlx::query_scalar("SELECT to_jsonb(r) FROM ai_model_usage r WHERE id=$1")
            .bind(id)
            .fetch_one(db)
            .await
            .expect("read scoped synthetic use")
    }

    #[tokio::test]
    async fn assistant_cancelled_usage_scopes_rows_and_preserves_quota() {
        let Ok(url) = std::env::var("SMARTCOURSE_AI_CANCEL_TEST_DATABASE_URL") else {
            eprintln!(
                "set SMARTCOURSE_AI_CANCEL_TEST_DATABASE_URL to a disposable PostgreSQL instance"
            );
            return;
        };
        let db = PgPool::connect(&url).await.expect("isolated PostgreSQL");
        sqlx::migrate!("./migrations")
            .run(&db)
            .await
            .expect("fixture migrations");
        let [owner, other, class] = std::array::from_fn(|_| Uuid::new_v4());
        for user in [owner, other] {
            sqlx::query("INSERT INTO users(id,username,display_name) VALUES($1,$2,'synthetic')")
                .bind(user)
                .bind(format!("fixture-{user}"))
                .execute(&db)
                .await
                .unwrap();
        }
        let context = Context::new("assistant", Some(owner), Some(class), vec![]);
        let example = |user, class, group, status, feature, worker_attempt| Usage {
            user,
            class,
            group,
            status,
            feature,
            worker_attempt,
        };
        let mut c = db.acquire().await.unwrap();
        let target = insert_usage(
            &mut c,
            example(owner, class, context.group, "pending", "assistant", None),
        )
        .await;
        let unrelated = [
            insert_usage(
                &mut c,
                example(owner, class, context.group, "success", "assistant", None),
            )
            .await,
            insert_usage(
                &mut c,
                example(owner, class, context.group, "failed", "assistant", None),
            )
            .await,
            insert_usage(
                &mut c,
                example(other, class, context.group, "pending", "assistant", None),
            )
            .await,
            insert_usage(
                &mut c,
                example(
                    owner,
                    Uuid::new_v4(),
                    context.group,
                    "pending",
                    "assistant",
                    None,
                ),
            )
            .await,
            insert_usage(
                &mut c,
                example(owner, class, Uuid::new_v4(), "pending", "assistant", None),
            )
            .await,
            insert_usage(
                &mut c,
                example(owner, class, context.group, "pending", "default", None),
            )
            .await,
            insert_usage(
                &mut c,
                example(owner, class, context.group, "pending", "assistant", Some(1)),
            )
            .await,
        ];
        drop(c);
        let mut before = Vec::new();
        for id in unrelated {
            before.push(snapshot(&db, id).await);
        }
        let invalid = Context::new("default", Some(owner), Some(class), vec![]);
        assert!(
            settle_cancelled_usage_in(&db, &invalid, AssistantUsageCancellation::Disconnected)
                .await
                .is_err()
        );

        // Hold the same reservation transaction lock, then commit its pending
        // record while cancellation is waiting from a separate connection.
        let mut tx = db.begin().await.unwrap();
        sqlx::query("SELECT pg_advisory_xact_lock(603502831)")
            .execute(&mut *tx)
            .await
            .unwrap();
        let late = insert_usage(
            &mut tx,
            example(owner, class, context.group, "pending", "assistant", None),
        )
        .await;
        let job = {
            let db = db.clone();
            let context = context.clone();
            tokio::spawn(async move {
                settle_cancelled_usage_in(&db, &context, AssistantUsageCancellation::Disconnected)
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(!job.is_finished());
        tx.commit().await.unwrap();
        assert_eq!(job.await.unwrap().unwrap(), 2);
        for id in [target, late] {
            let row = snapshot(&db, id).await;
            assert_eq!(row["status"], "failed");
            assert_eq!(row["error_code"], "client_disconnected");
            assert!(row["finished_at"].is_string());
            assert_eq!(row["reserved_tokens"], 80);
            for field in [
                "input_tokens",
                "output_tokens",
                "total_tokens",
                "upstream_status",
            ] {
                assert_eq!(row[field], Value::Null);
            }
        }
        for (id, row) in unrelated.into_iter().zip(before) {
            assert_eq!(snapshot(&db, id).await, row);
        }
        assert_eq!(
            settle_cancelled_usage_in(&db, &context, AssistantUsageCancellation::Shutdown)
                .await
                .unwrap(),
            0
        );
        let shutdown = Context::new("assistant", Some(owner), Some(class), vec![]);
        let mut c = db.acquire().await.unwrap();
        let id = insert_usage(
            &mut c,
            example(owner, class, shutdown.group, "pending", "assistant", None),
        )
        .await;
        assert_eq!(
            settle_cancelled_usage_in(&db, &shutdown, AssistantUsageCancellation::Shutdown)
                .await
                .unwrap(),
            1
        );
        assert_eq!(snapshot(&db, id).await["error_code"], "service_shutdown");
    }
}
pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/admin/ai-management", get(management))
        .route("/admin/ai-providers", post(create_provider))
        .route(
            "/admin/ai-providers/{id}",
            axum::routing::patch(update_provider).delete(delete_provider),
        )
        .route("/admin/ai-providers/{id}/test", post(test_provider))
        .route("/admin/ai-assignments", axum::routing::patch(assign))
        .route("/admin/ai-quotas", post(save_quota))
        .route("/admin/ai-usage", get(usage))
}

async fn management(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let mut providers: Vec<Value>=sqlx::query_scalar("SELECT (to_jsonb(p)-'api_key')||jsonb_build_object('api_key_configured',api_key<>'') FROM ai_model_providers p ORDER BY name,id").fetch_all(&app.db).await?;
    for provider in &mut providers {
        provider["reasoning_efforts"] = json!(crate::llm::reasoning_efforts(
            provider["model"].as_str().unwrap_or(""),
            provider["base_url"].as_str().unwrap_or(""),
            provider["reasoning_style"].as_str().unwrap_or("auto"),
        ));
    }
    let assignments: Vec<Value> =
        sqlx::query_scalar("SELECT to_jsonb(a) FROM ai_model_assignments a ORDER BY feature")
            .fetch_all(&app.db)
            .await?;
    let quotas: Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(q)||jsonb_build_object('label',CASE q.scope WHEN 'user' THEN (SELECT display_name FROM users WHERE id::text=q.subject) WHEN 'class' THEN (SELECT name FROM classes WHERE id::text=q.subject) WHEN 'course' THEN (SELECT name FROM collections WHERE id::text=q.subject) ELSE q.subject END) FROM ai_daily_quotas q ORDER BY scope,subject").fetch_all(&app.db).await?;
    Ok(Json(
        json!({"providers":providers,"assignments":assignments,"quotas":quotas,"features":FEATURES}),
    ))
}

#[derive(Deserialize)]
struct Provider {
    name: String,
    base_url: String,
    model: String,
    timeout_seconds: i32,
    enabled: bool,
    api_key: Option<String>,
    clear_api_key: Option<bool>,
    protocol: Option<String>,
    reasoning_style: Option<String>,
}

impl Provider {
    fn validate(&self) -> Result<()> {
        let url = url::Url::parse(&self.base_url).map_err(|_| bad("模型服务地址无效"))?;
        if self
            .protocol
            .as_deref()
            .is_some_and(|v| !crate::llm::valid_protocol(v))
            || self
                .reasoning_style
                .as_deref()
                .is_some_and(|v| !crate::llm::valid_reasoning_style(v))
            || !["http", "https"].contains(&url.scheme())
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || self.base_url.len() > 2048
            || self.name.trim().is_empty()
            || self.name.chars().count() > 100
            || self.model.trim().is_empty()
            || self.model.chars().count() > 200
            || !(1..=600).contains(&self.timeout_seconds)
            || self
                .api_key
                .as_ref()
                .is_some_and(|v| v.len() > 4096 || v.chars().any(char::is_control))
        {
            return Err(bad("模型服务配置无效"));
        }
        Ok(())
    }
}

async fn create_provider(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Provider>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    body.validate()?;
    let id = Uuid::new_v4();
    let result=sqlx::query("INSERT INTO ai_model_providers(id,name,base_url,model,api_key,timeout_seconds,enabled,protocol,reasoning_style) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(name) DO NOTHING")
        .bind(id).bind(body.name.trim()).bind(body.base_url.trim_end_matches('/')).bind(body.model.trim()).bind(body.api_key.unwrap_or_default()).bind(body.timeout_seconds).bind(body.enabled).bind(body.protocol.as_deref().unwrap_or("chat_completions")).bind(body.reasoning_style.as_deref().unwrap_or("auto")).execute(&app.db).await?;
    if result.rows_affected() == 0 {
        return Err(bad("模型服务名称已存在"));
    }
    Ok(Json(json!({"id":id})))
}

async fn update_provider(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Provider>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    body.validate()?;
    let mut tx = app.db.begin().await?;
    let previous: String =
        sqlx::query_scalar("SELECT api_key FROM ai_model_providers WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(missing)?;
    let key = if body.clear_api_key == Some(true) {
        String::new()
    } else {
        body.api_key.filter(|v| !v.is_empty()).unwrap_or(previous)
    };
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM ai_model_providers WHERE name=$1 AND id<>$2)",
    )
    .bind(body.name.trim())
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate {
        return Err(bad("模型服务名称已存在"));
    }
    sqlx::query("UPDATE ai_model_providers SET name=$2,base_url=$3,model=$4,api_key=$5,timeout_seconds=$6,enabled=$7,protocol=COALESCE($8,protocol),reasoning_style=COALESCE($9,reasoning_style),updated_at=now() WHERE id=$1")
        .bind(id).bind(body.name.trim()).bind(body.base_url.trim_end_matches('/')).bind(body.model.trim()).bind(key).bind(body.timeout_seconds).bind(body.enabled).bind(body.protocol).bind(body.reasoning_style).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn delete_provider(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM ai_model_providers WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if found.is_none() {
        return Err(missing());
    }
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM ai_model_assignments WHERE provider_id=$1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if used {
        return Err(bad("请先取消该模型服务的功能分配"));
    }
    sqlx::query("DELETE FROM ai_model_providers WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

async fn test_provider(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>> {
    let user = crate::notifications::admin(&app, &headers).await?;
    let mut context = Context::new("default", Some(user.id), None, vec![]);
    context.provider = Some(id);
    let effort = body
        .as_ref()
        .map_or(Ok(None), |Json(body)| crate::llm::Effort::from_body(body))?;
    let start = std::time::Instant::now();
    let (output, _) = scoped(
        context,
        crate::llm::complete_output(
            &app,
            vec![json!({"role":"user","content":"Respond with OK."})],
            false,
            16,
            0,
            None,
            effort,
        ),
    )
    .await?;
    Ok(Json(
        json!({"ok":true,"elapsed_ms":start.elapsed().as_millis(),"reasoning":output.reasoning}),
    ))
}

async fn assign(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let feature = required(&body, "feature")?;
    if !FEATURES.contains(&feature) {
        return Err(bad("AI 功能无效"));
    }
    if body.get("provider_id").is_none() {
        return Err(bad("缺少模型服务编号"));
    }
    if body["provider_id"].is_null() {
        sqlx::query("DELETE FROM ai_model_assignments WHERE feature=$1")
            .bind(feature)
            .execute(&app.db)
            .await?;
    } else {
        let id = crate::domain::id(&body, "provider_id")?;
        let mut tx = app.db.begin().await?;
        let enabled: Option<bool> =
            sqlx::query_scalar("SELECT enabled FROM ai_model_providers WHERE id=$1 FOR KEY SHARE")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        if enabled != Some(true) {
            return Err(bad("模型服务不存在或未启用"));
        }
        sqlx::query("INSERT INTO ai_model_assignments(feature,provider_id) VALUES($1,$2) ON CONFLICT(feature) DO UPDATE SET provider_id=EXCLUDED.provider_id").bind(feature).bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct Quota {
    scope: String,
    subject: String,
    requests: Option<i64>,
    tokens: Option<i64>,
}

async fn save_quota(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Quota>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    if !["role", "user", "class", "course"].contains(&body.scope.as_str())
        || [body.requests, body.tokens]
            .into_iter()
            .flatten()
            .any(|v| !(0..=1_000_000_000_000).contains(&v))
    {
        return Err(bad("额度配置无效"));
    }
    let subject = if body.scope == "role" {
        if !["admin", "teacher", "student"].contains(&body.subject.as_str()) {
            return Err(bad("角色无效"));
        }
        body.subject
    } else {
        let id: Uuid = body.subject.parse().map_err(|_| bad("对象编号无效"))?;
        if body.requests.is_some() || body.tokens.is_some() {
            let sql = match body.scope.as_str() {
                "user" => "SELECT EXISTS(SELECT 1 FROM users WHERE id=$1)",
                "class" => "SELECT EXISTS(SELECT 1 FROM classes WHERE id=$1)",
                _ => {
                    "SELECT EXISTS(SELECT 1 FROM collections WHERE id=$1 AND kind='course' AND NOT deleted)"
                }
            };
            let exists: bool = sqlx::query_scalar(sql).bind(id).fetch_one(&app.db).await?;
            if !exists {
                return Err(missing());
            }
        }
        id.to_string()
    };
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(603502831)")
        .execute(&mut *tx)
        .await?;
    if body.requests.is_none() && body.tokens.is_none() {
        sqlx::query("DELETE FROM ai_daily_quotas WHERE scope=$1 AND subject=$2")
            .bind(body.scope)
            .bind(subject)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("INSERT INTO ai_daily_quotas(scope,subject,requests,tokens) VALUES($1,$2,$3,$4) ON CONFLICT(scope,subject) DO UPDATE SET requests=EXCLUDED.requests,tokens=EXCLUDED.tokens").bind(body.scope).bind(subject).bind(body.requests).bind(body.tokens).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct UsageFilter {
    days: Option<i32>,
}

async fn usage(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(filter): Query<UsageFilter>,
) -> Result<Json<Value>> {
    crate::notifications::admin(&app, &headers).await?;
    let days = filter.days.unwrap_or(30);
    if !(1..=90).contains(&days) {
        return Err(bad("统计时段必须为 1 至 90 天"));
    }
    let data: Value = sqlx::query_scalar(include_str!("ai_global_usage.sql"))
        .bind(days)
        .fetch_one(&app.db)
        .await?;
    Ok(Json(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usage_without_inventing_missing_tokens() {
        assert_eq!(
            token_usage(&json!({"prompt_tokens":12,"completion_tokens":5})),
            (Some(12), Some(5), Some(17))
        );
        assert_eq!(
            token_usage(&json!({"input_tokens":4,"output_tokens":2,"total_tokens":6})),
            (Some(4), Some(2), Some(6))
        );
        assert_eq!(token_usage(&json!({"total_tokens":-5})), (None, None, None));
        assert_eq!(token_usage(&Value::Null), (None, None, None));
    }
}
