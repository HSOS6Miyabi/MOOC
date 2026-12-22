mod diagnostics;

use crate::{App, assessment};
use assessment::Language;
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

// Observability only: no operator details, case sequence or hidden data are emitted.
pub(crate) struct JudgeLifecycle {
    job: Uuid,
    lease: Uuid,
    dispatched: std::sync::atomic::AtomicBool,
}

impl JudgeLifecycle {
    pub(crate) fn new(job: Uuid, lease: Uuid) -> Self {
        Self {
            job,
            lease,
            dispatched: std::sync::atomic::AtomicBool::new(false),
        }
    }

    async fn provider_requested(&self, app: &App) {
        if !self
            .dispatched
            .swap(true, std::sync::atomic::Ordering::Relaxed)
        {
            self.publish(app, 1).await;
        }
    }

    async fn publish(&self, app: &App, phase: i16) {
        const SQL: &str = "WITH moved AS (
            UPDATE jobs SET judge_phase=$3
            WHERE id=$1 AND lease_id=$2 AND status='running'
              AND kind IN ('judge','java_run') AND COALESCE(judge_phase,0)<$3
            RETURNING id
        ) SELECT pg_notify($4,'job:'||id::text) FROM moved";
        let write = sqlx::query(SQL)
            .bind(self.job)
            .bind(self.lease)
            .bind(phase)
            .bind(crate::job_events::CHANNEL)
            .execute(&app.db);
        // A slow phase write must not prevent or materially delay judge work.
        // The lease and mandatory final writes keep their existing semantics.
        if !matches!(
            tokio::time::timeout(std::time::Duration::from_millis(100), write).await,
            Ok(Ok(_))
        ) {
            tracing::debug!(job_id=%self.job, phase, "judge phase update deferred");
        }
    }
}

const JAVA_25: &str = "25.0.5.1+2";
const JAVA_21_JDK: &str = "21.0.13.1+2-LTS";
const KOTLIN: &str = "2.5.0";
const PYTHON: &str = "3.15.3";
pub(crate) const LEGACY_JAVA: &str = "java:21";

/// Operator reason from known judge producers, never inferred from output text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i16)]
pub(crate) enum InfrastructureFailure {
    Timeout = 1,
    Protocol = 2,
    UnsupportedRuntime = 3,
}

fn response_protocol_error(error: anyhow::Error) -> anyhow::Error {
    error.context(InfrastructureFailure::Protocol)
}

impl std::fmt::Display for InfrastructureFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Timeout => f.write_str("judge infrastructure timeout"),
            Self::Protocol => f.write_str("judge response protocol error"),
            Self::UnsupportedRuntime => f.write_str("unsupported programming runtime"),
        }
    }
}

pub(crate) fn infrastructure_failure(error: &anyhow::Error) -> Option<InfrastructureFailure> {
    error
        .downcast_ref::<InfrastructureFailure>()
        .copied()
        .or_else(|| {
            error
                .downcast_ref::<reqwest::Error>()
                .filter(|error| error.is_timeout())
                .map(|_| InfrastructureFailure::Timeout)
        })
}

fn runtime_key(lang: Language, target: i64) -> Option<&'static str> {
    match (lang, target) {
        (Language::Java, 21) => Some(LEGACY_JAVA),
        (Language::Java, 25) => Some("java:25"),
        (Language::Kotlin, 21) => Some("kotlin:21"),
        (Language::Kotlin, 25) => Some("kotlin:25"),
        (Language::Python, 21) => Some("python:21"),
        _ => None,
    }
}

pub(crate) fn required_runtime(question: &Value) -> crate::domain::Result<&'static str> {
    runtime_key(Language::of(question)?, assessment::jdk_target(question)?)
        .ok_or_else(|| crate::domain::bad("Unsupported programming runtime"))
}

#[derive(Debug)]
pub(crate) struct AnswerRuntime {
    pub language: Language,
    pub mixed: bool,
    pub key: &'static str,
}

fn execution_key(lang: Language, target: i64, mixed: bool) -> Option<&'static str> {
    if !mixed {
        return runtime_key(lang, target);
    }
    match (lang, target) {
        (Language::Java | Language::Kotlin, 21) => Some("jvm-mixed:21"),
        (Language::Java | Language::Kotlin, 25) => Some("jvm-mixed:25"),
        _ => None,
    }
}

fn has_other_language(value: &Value, selected: Language) -> bool {
    value.as_array().into_iter().flatten().any(|file| {
        file["name"]
            .as_str()
            .is_some_and(|name| !name.ends_with(selected.ext()))
    })
}

pub(crate) fn answer_runtime(
    question: &Value,
    answer: &Value,
    include_junit: bool,
) -> crate::domain::Result<AnswerRuntime> {
    let language = assessment::answer_language(question, answer)?;
    let target = assessment::jdk_target(question)?;
    let original = Language::of(question)?;
    // An explicitly different answer must not be executable on an old JVM
    // worker, even when only one source suffix is present.
    let mixed = language != Language::Python
        && (language != original
            || has_other_language(&answer["files"], language)
            || has_other_language(&question["dependencies"], language)
            || (include_junit && has_other_language(&question["junit"], language)));
    let key = execution_key(language, target, mixed)
        .ok_or_else(|| crate::domain::bad("不支持的编程运行环境"))?;
    Ok(AnswerRuntime {
        language,
        mixed,
        key,
    })
}

fn advertised_runtimes(response: &Value, java_21_version: &str) -> Vec<&'static str> {
    let Some(rows) = response.as_array() else {
        return Vec::new();
    };
    let includes = |lang: &str, version: &str| {
        !version.is_empty()
            && rows
                .iter()
                .any(|r| r["language"] == lang && r["version"] == version)
    };
    let java_21 = includes("java", java_21_version);
    let java_25 = includes("java", JAVA_25);
    let kotlin = includes("kotlin", KOTLIN);
    let mixed = includes("jvm-mixed", "1");
    [
        (LEGACY_JAVA, java_21),
        ("java:25", java_25),
        ("kotlin:21", kotlin && java_21),
        ("kotlin:25", kotlin && java_25),
        ("jvm-mixed:21", mixed && kotlin && java_21),
        ("jvm-mixed:25", mixed && kotlin && java_25),
        ("python:21", includes("python", PYTHON)),
    ]
    .into_iter()
    .filter_map(|(key, supported)| supported.then_some(key))
    .collect()
}

async fn probe_runtimes(app: &App, base: &str, java_version: &str) -> Vec<&'static str> {
    if !base.is_empty()
        && let Ok(response) = app
            .http
            .get(format!("{}/api/v2/runtimes", base.trim_end_matches('/')))
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await
        && let Ok(runtimes) = read_response(response).await
    {
        return advertised_runtimes(&runtimes, java_version);
    }
    Vec::new()
}

pub(crate) async fn worker_runtimes(app: &App) -> Vec<&'static str> {
    let Ok(config) = crate::runtime_settings::load(app).await else {
        return Vec::new();
    };
    probe_runtimes(
        app,
        &config.text("PISTON_URL"),
        &config.text("JAVA_RUNTIME_VERSION"),
    )
    .await
}

pub async fn available(app: &App) -> bool {
    worker_runtimes(app).await.contains(&LEGACY_JAVA)
}

// Authoring offers only known tuples from fresh workers. Publishing does not
// depend on a temporary administrative pause; dispatch separately honors pauses.
pub(crate) async fn authoring_options<'e>(
    db: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        r#"SELECT offered.runtime
           FROM jsonb_array_elements_text($1::jsonb) AS offered(runtime)
           WHERE EXISTS (
             SELECT 1 FROM worker_capabilities
             WHERE updated_at > now() - interval '60 seconds'
               AND capabilities->'judge_runtimes' @> jsonb_build_array(offered.runtime)
           )
           ORDER BY offered.runtime"#,
    )
    .bind(json!([
        LEGACY_JAVA,
        "java:25",
        "kotlin:21",
        "kotlin:25",
        "python:21"
    ]))
    .fetch_all(db)
    .await
}

pub(crate) async fn jvm_workspace_options(
    pool: &sqlx::PgPool,
    teacher: bool,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT v.runtime FROM (VALUES ('jvm-mixed:21'), ('jvm-mixed:25')) AS v(runtime)
         WHERE EXISTS (
             SELECT 1 FROM worker_capabilities
             WHERE updated_at > now() - interval '60 seconds'
               AND (NOT $1 OR capabilities @> '{\"teacher_trial\":true}'::jsonb)
               AND capabilities->'judge_runtimes' @> jsonb_build_array(v.runtime)
         ) AND NOT EXISTS (
             SELECT 1 FROM job_scheduling WHERE paused
               AND (kind IN ('*','java_run') OR ($1 AND kind='teacher_trial') OR (NOT $1 AND kind='judge'))
         )",
    )
    .bind(teacher)
    .fetch_all(pool)
    .await
}

pub(crate) async fn compatible_worker(
    connection: &mut sqlx::PgConnection,
    kind: &str,
    required: &[&str],
) -> sqlx::Result<bool> {
    // Require one worker with the full set; never combine the claims of several workers.
    // A fresh old worker without an explicit runtime advertisement may only support legacy Java.
    sqlx::query_scalar(
        r#"SELECT EXISTS (
              SELECT 1 FROM worker_capabilities
              WHERE updated_at > now() - interval '60 seconds'
                AND ($1 <> 'teacher_trial' OR capabilities @> '{"teacher_trial":true}'::jsonb)
                AND (capabilities->'judge_runtimes' @> $2::jsonb
                     OR ($3 AND NOT (capabilities ? 'judge_runtimes')
                         AND capabilities @> '{"java":true}'::jsonb))
           ) AND NOT EXISTS (
              SELECT 1 FROM job_scheduling
              WHERE paused AND (kind IN ('*',$1) OR (kind='java_run' AND $1='teacher_trial'))
           )"#,
    )
    .bind(kind)
    .bind(json!(required))
    .bind(required == [LEGACY_JAVA])
    .fetch_one(connection)
    .await
}

fn exact_runtime_receipt(runtime: &Value, lang: Language, target: i64, version: &str) -> bool {
    runtime["language"] == lang.id()
        && runtime["version"] == version
        && match lang {
            Language::Python => runtime["jdk_target"].is_null() && runtime["jdk_version"].is_null(),
            _ => {
                runtime["jdk_target"] == target
                    && runtime["jdk_version"] == if target == 25 { JAVA_25 } else { JAVA_21_JDK }
            }
        }
}

fn files(
    value: &Value,
    prefix: &str,
    lang: Language,
    workspace: bool,
) -> anyhow::Result<Vec<Value>> {
    (if workspace {
        assessment::validate_workspace_files(value, lang)
    } else {
        assessment::validate_language_files(value, lang)
    })
    .map_err(|e| anyhow::anyhow!(e.1))?;
    Ok(value.as_array().unwrap().iter().map(|file|json!({"name":format!("{prefix}/{}",file["name"].as_str().unwrap()),"content":file["content"].as_str().unwrap().trim_start_matches('\u{feff}')})).collect())
}

fn optional_files(value: &Value, prefix: &str, lang: Language) -> anyhow::Result<Vec<Value>> {
    if value.as_array().is_some_and(Vec::is_empty) || value.is_null() {
        Ok(Vec::new())
    } else {
        files(value, prefix, lang, false)
    }
}

const MAX_JUDGE_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_CAPTURE_BASE64: usize = 16 * 1024 * 1024;
const MAX_CAPTURE_ENVELOPE: usize = MAX_JUDGE_RESPONSE_BYTES + MAX_CAPTURE_BASE64;
async fn response_bytes(mut response: reqwest::Response, limit: usize) -> anyhow::Result<Vec<u8>> {
    anyhow::ensure!(
        response.status().is_success(),
        "判题服务响应错误：{}",
        response.status()
    );
    anyhow::ensure!(
        !response
            .content_length()
            .is_some_and(|size| size > limit as u64),
        "判题服务输出超过限制"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url())? {
        anyhow::ensure!(
            chunk.len() <= limit.saturating_sub(bytes.len()),
            "判题服务输出超过限制"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

// Runtime discovery has no images; retain its original 2 MiB limit.
async fn read_response(response: reqwest::Response) -> anyhow::Result<Value> {
    Ok(serde_json::from_slice(
        &response_bytes(response, MAX_JUDGE_RESPONSE_BYTES).await?,
    )?)
}

// Only the typed run.window_png field earns a separate image budget.
// Count the raw JSON bytes, not a re-serialization that would drop padding or duplicate keys.
fn decode_response(bytes: &[u8]) -> anyhow::Result<Value> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::ImageDecoder;
    anyhow::ensure!(bytes.len() <= MAX_CAPTURE_ENVELOPE, "判题服务输出超过限制");
    let value: Value = serde_json::from_slice(bytes).map_err(|e| {
        if bytes.len() > MAX_JUDGE_RESPONSE_BYTES {
            anyhow::anyhow!("判题服务输出超过限制")
        } else {
            e.into()
        }
    })?;
    let capture = value
        .pointer("/run/window_png")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str()
                .ok_or_else(|| anyhow::anyhow!("判题截图格式无效"))
        })
        .transpose()?;
    let n = capture.map_or(0, str::len);
    anyhow::ensure!(
        n <= MAX_CAPTURE_BASE64 && bytes.len().saturating_sub(n) <= MAX_JUDGE_RESPONSE_BYTES,
        "判题服务输出超过限制"
    );
    if let Some(png) = capture.filter(|v| !v.is_empty()) {
        let raw = STANDARD
            .decode(png)
            .map_err(|_| anyhow::anyhow!("判题截图编码无效"))?;
        anyhow::ensure!(
            raw.starts_with(b"\x89PNG\r\n\x1a\n")
                && raw.ends_with(b"\x00\x00\x00\x00IEND\xaeB\x60\x82"),
            "判题截图格式无效"
        );
        let decoder = image::codecs::png::PngDecoder::new(std::io::Cursor::new(&raw))?;
        let (w, h) = decoder.dimensions();
        anyhow::ensure!(
            w > 0
                && h > 0
                && w <= 4096
                && h <= 4096
                && u64::from(w) * u64::from(h) <= 8_388_608
                && decoder.total_bytes() <= 32 * 1024 * 1024,
            "判题截图尺寸超限"
        );
        let mut pixels = vec![0; usize::try_from(decoder.total_bytes())?];
        decoder.read_image(&mut pixels)?;
    }
    validate_response(value)
}

fn validate_response(value: Value) -> anyhow::Result<Value> {
    let valid_stage = |stage: &Value| {
        stage.is_object()
            && (stage["code"].as_i64().is_some()
                || (stage["code"].is_null() && stage["signal"].is_string()))
    };
    let compile = value.get("compile").filter(|stage| !stage.is_null());
    let run = value.get("run").filter(|stage| !stage.is_null());
    anyhow::ensure!(
        compile.is_none_or(valid_stage)
            && run.is_none_or(valid_stage)
            && (run.is_some()
                || compile.is_some_and(|stage| {
                    stage["code"].as_i64() != Some(0) || !stage["signal"].is_null()
                })),
        "判题服务响应格式无效"
    );
    Ok(value)
}

async fn execute(
    app: &App,
    lang: Language,
    jdk_target: i64,
    mixed: bool,
    source: Vec<Value>,
    data: &[Value],
    args: Vec<String>,
    stdin: &str,
    time: i64,
    memory: i64,
    lifecycle: Option<&JudgeLifecycle>,
) -> anyhow::Result<Value> {
    let config = crate::runtime_settings::load(app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let base = config.text("PISTON_URL");
    anyhow::ensure!(!base.is_empty(), "尚未配置判题服务");
    let java_version = config.text("JAVA_RUNTIME_VERSION");
    let key = execution_key(lang, jdk_target, mixed)
        .ok_or_else(|| anyhow::anyhow!("Unsupported programming runtime"))
        .map_err(|error| error.context(InfrastructureFailure::UnsupportedRuntime))?;
    let advanced = key != LEGACY_JAVA;
    if advanced {
        // Recheck the same endpoint immediately before dispatch. A stale heartbeat cannot
        // authorize a request after the runner switches back to its legacy runtime.
        anyhow::ensure!(
            probe_runtimes(app, &base, &java_version)
                .await
                .contains(&key),
            "Selected judge runtime unavailable: {key}"
        );
    }
    let version = match lang {
        Language::Java if jdk_target == 25 => JAVA_25,
        Language::Java => &java_version,
        Language::Kotlin => KOTLIN,
        Language::Python => PYTHON,
    };
    let mut request = json!({"language":lang.id(),"jdk_target":jdk_target,"version":version,"files":source,"runtime_files":data,"args":args,"stdin":stdin,"compile_timeout":60000,"compile_cpu_time":30000,"compile_memory_limit":1024_i64*1024*1024,"run_timeout":time+2000,"run_cpu_time":time,"run_memory_limit":memory*1024*1024});
    if mixed {
        request["jvm_mixed"] = json!(true);
    }
    if let Some(lifecycle) = lifecycle {
        lifecycle.provider_requested(app).await;
    }
    let dispatch_started = std::time::Instant::now();
    let response = app
        .http
        .post(format!("{}/api/v2/execute", base.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(185))
        .json(&request)
        .send()
        .await
        .map_err(|error| error.without_url())?;
    let headers_elapsed = dispatch_started.elapsed();
    let bytes = response_bytes(response, MAX_CAPTURE_ENVELOPE).await?;
    let response_elapsed = dispatch_started.elapsed();
    let mut result = decode_response(&bytes).map_err(response_protocol_error)?;
    if advanced {
        let receipt_version = if mixed && lang == Language::Java && jdk_target == 21 {
            JAVA_21_JDK
        } else {
            version
        };
        if !exact_runtime_receipt(&result["runtime"], lang, jdk_target, receipt_version)
            || (mixed && result["runtime"]["jvm_mixed"] != 1)
        {
            return Err(response_protocol_error(anyhow::anyhow!(
                "Judge did not attest the exact runtime: {key}"
            )));
        }
    }
    if let Some(r) = result.get("runtime") {
        let clean = |x: &Value| {
            x.as_str().is_some_and(|s| {
                !s.is_empty()
                    && s.len() <= 48
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".+-_".contains(&b))
            })
        };
        anyhow::ensure!(
            r["language"] == lang.id()
                && clean(&r["version"])
                && (lang == Language::Python
                    || (r["jdk_target"] == jdk_target && clean(&r["jdk_version"]))),
            "判题环境回执无效"
        );
        result["runtime"] = json!({"language":r["language"],"version":r["version"],"jdk_target":r["jdk_target"],"jdk_version":r["jdk_version"]});
        if mixed {
            result["runtime"]["jvm_mixed"] = json!(1);
        }
    }
    if !data.is_empty() {
        let expected = Value::Array(
            data.iter()
                .map(|x| json!({"name":x["name"],"sha256":x["sha256"]}))
                .collect(),
        );
        anyhow::ensure!(
            result["runtime_input_receipt"] == expected,
            "判题节点未确认题目运行资料，请更新节点"
        );
    }
    if let Some(lifecycle) = lifecycle {
        tracing::debug!(
            job_id=%lifecycle.job,
            provider_headers_ms=headers_elapsed.as_millis() as u64,
            provider_response_ms=response_elapsed.as_millis() as u64,
            "judge provider receipt verified"
        );
    }
    Ok(result)
}

fn window_png(result: &Value) -> Option<&str> {
    result
        .pointer("/run/window_png")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn failure(result: &Value) -> Option<&'static str> {
    if let Some(compile) = result.get("compile").filter(|stage| !stage.is_null()) {
        if compile["code"].as_i64() != Some(0) || !compile["signal"].is_null() {
            return Some("compile_error");
        }
    }
    let run = &result["run"];
    if !run["signal"].is_null() {
        return Some(if run["signal"].as_str() == Some("SIGKILL") {
            "time_or_memory_limit"
        } else {
            "runtime_error"
        });
    }
    if run["code"].as_i64() != Some(0) {
        return Some("runtime_error");
    }
    None
}

fn output_matches(actual: &str, expected: &str, exact: bool) -> bool {
    let actual = actual.replace("\r\n", "\n");
    let expected = expected.replace("\r\n", "\n");
    if exact {
        actual == expected
    } else {
        actual.split_whitespace().eq(expected.split_whitespace())
    }
}

fn junit_summary(result: &Value) -> anyhow::Result<Value> {
    let stdout = result["run"]["stdout"].as_str().unwrap_or("");
    let mut receipts = stdout
        .lines()
        .filter_map(|line| line.strip_prefix("SMARTCOURSE_JUNIT_RESULT "));
    let receipt = receipts
        .next()
        .ok_or_else(|| anyhow::anyhow!("JUnit 未返回有效结果"))?;
    anyhow::ensure!(receipts.next().is_none(), "JUnit 返回了多个评分结果");
    let summary: Value = serde_json::from_str(receipt)?;
    anyhow::ensure!(
        summary["protocol"].as_u64() == Some(2),
        "JUnit 运行环境版本过旧，请更新判题节点"
    );
    let started = summary["started"].as_u64().unwrap_or(0);
    let passed = summary["passed"].as_u64().unwrap_or(0);
    anyhow::ensure!(
        started > 0 && passed <= started,
        "JUnit 没有执行可评分的测试"
    );
    Ok(summary)
}

fn diagnostic_manifest(files: &[Value]) -> Vec<Value> {
    files
        .iter()
        .map(|file| json!({"name":file["name"]}))
        .collect()
}

fn compiler_diagnostics(
    result: &Value,
    lang: Language,
    student: &Value,
    manifest: &[Value],
    teacher_preview: bool,
) -> Vec<Value> {
    let text = result["compile"]["stderr"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| result["compile"]["stdout"].as_str())
        .unwrap_or("");
    let parse = |language| {
        if teacher_preview {
            diagnostics::compile_teacher(language, text, student, manifest)
        } else {
            diagnostics::compile(language, text, student, manifest)
        }
    };
    let mut visible = parse(lang);
    if visible.is_empty() && result["runtime"]["jvm_mixed"] == 1 {
        visible = parse(if lang == Language::Java {
            Language::Kotlin
        } else {
            Language::Java
        });
    }
    visible
}

pub(crate) fn archived_teacher_run_output(job: &mut Value) {
    if job["kind"] != "teacher_trial" || job["result"]["output_policy"] == "student-safe-v1" {
        return;
    }
    let Some(result) = job["result"].as_object_mut() else {
        return;
    };
    if let Some(stdout) = result.get_mut("stdout") {
        *stdout = json!(diagnostics::public_output(
            stdout.as_str().unwrap_or(""),
            16000
        ));
    }
    let compiler_failure = result.get("status").is_some_and(|v| v == "compile_error");
    if let Some(stderr) = result.get_mut("stderr") {
        *stderr = if compiler_failure {
            json!("")
        } else {
            json!(diagnostics::public_output(
                stderr.as_str().unwrap_or(""),
                4000
            ))
        };
    }
    if compiler_failure {
        result.insert(
            "diagnostics".into(),
            json!(diagnostics::fallback("compile_error", false)),
        );
    }
}

pub(crate) async fn run(
    app: &App,
    payload: &Value,
    job: Uuid,
    lease: Uuid,
) -> anyhow::Result<Value> {
    let lifecycle = JudgeLifecycle::new(job, lease);
    run_for(app, payload, false, Some(&lifecycle)).await
}

pub(crate) async fn run_teacher(app: &App, payload: &Value) -> anyhow::Result<Value> {
    run_for(app, payload, true, None).await
}

async fn run_for(
    app: &App,
    payload: &Value,
    teacher_preview: bool,
    lifecycle: Option<&JudgeLifecycle>,
) -> anyhow::Result<Value> {
    let lang = Language::of(payload).map_err(|e| anyhow::anyhow!(e.1))?;
    let target = assessment::jdk_target(payload).map_err(|e| anyhow::anyhow!(e.1))?;
    let mixed = payload["jvm_mixed"].as_bool().unwrap_or(false);
    let dependencies_lang = if let Some(source_lang) = payload.get("dependency_language") {
        Language::of(&json!({"language": source_lang})).map_err(|e| anyhow::anyhow!(e.1))?
    } else {
        lang
    };
    let mut source = files(&payload["files"], "student", lang, true)?;
    let student_files = source.len();
    source.extend(optional_files(
        &payload["dependencies"],
        "student/__smartcourse_dependencies",
        dependencies_lang,
    )?);
    let entry = payload["entrypoint"].as_str().unwrap_or(lang.entry());
    anyhow::ensure!(lang.valid_entry(entry), "invalid entrypoint");
    let memory = payload["memory_limit_mb"].as_i64().unwrap_or(512);
    let time = payload["time_limit_ms"].as_i64().unwrap_or(3000);
    let data = crate::question_data::materialize(app, payload).await?;
    // An explicit run never executes hidden tests. Public stdout remains
    // available with teacher support code, but raw stderr and captures can
    // contain internals from that source and are not returned in that case.
    let public_data = data.is_empty()
        || payload["runtime_files"]
            .as_array()
            .is_some_and(|items| items.iter().all(|item| item["visibility"] == "public"));
    let public_errors = teacher_preview || (public_data && student_files == source.len());
    let manifest = diagnostic_manifest(&source);
    let value = execute(
        app,
        lang,
        target,
        mixed,
        source,
        &data,
        vec![
            "stdin".into(),
            (memory / 2).clamp(16, 1536).to_string(),
            entry.into(),
        ],
        payload["stdin"].as_str().unwrap_or(""),
        time,
        memory,
        lifecycle,
    )
    .await?;
    let status = failure(&value).unwrap_or("completed");
    let runtime_stderr = value["run"]["stderr"].as_str().unwrap_or("");
    let mut visible = if status == "compile_error" {
        compiler_diagnostics(&value, lang, &payload["files"], &manifest, teacher_preview)
    } else if public_errors && lang == Language::Python && status == "runtime_error" {
        // Some compatible runners report Python syntax errors in the run stage.
        diagnostics::compile(lang, runtime_stderr, &payload["files"], &manifest)
    } else {
        Vec::new()
    };
    if visible.is_empty() {
        visible = if public_errors
            && status == "runtime_error"
            && runtime_stderr.lines().take(64).any(|line| {
                let line = line.trim_start();
                line.starts_with("AssertionError")
                    || line.starts_with("java.lang.AssertionError")
                    || (line.starts_with("Exception in thread ")
                        && line.contains(" java.lang.AssertionError"))
            }) {
            vec![
                json!({"code":"assertion_failed","message":"公开运行中的断言失败。请检查自己的断言条件。"}),
            ]
        } else {
            diagnostics::fallback(status, false)
        };
    }
    Ok(json!({
        "runtime":value["runtime"],
        "window_png":public_errors.then(|| window_png(&value)).flatten(),
        "status":status,
        "diagnostics":visible,
        "output_hidden":!public_errors,
        "output_policy":"student-safe-v1",
        "stdout":if (teacher_preview || public_data) && status != "compile_error" {
            diagnostics::public_output(value["run"]["stdout"].as_str().unwrap_or(""), 16000)
        } else { String::new() },
        // Compiler output never crosses the student-facing API. Here we keep
        // only bounded/redacted stderr from runs without private materials.
        "stderr":if public_errors && status != "compile_error" {
            diagnostics::public_output(runtime_stderr, 4000)
        } else { String::new() }
    }))
}

fn current_judge_entry(grading: &Value, key: &str, job: Uuid) -> bool {
    grading[key]["job_id"].as_str() == Some(job.to_string().as_str())
        && !grading[key]["manual_override"].as_bool().unwrap_or(false)
        && matches!(grading[key]["status"].as_str(), Some("queued" | "error"))
}

pub(crate) async fn grade_teacher(
    app: &App,
    question: &Value,
    answer: &Value,
) -> anyhow::Result<Value> {
    grade_for(app, question, answer, true, None).await
}

async fn grade_for(
    app: &App,
    question: &Value,
    answer: &Value,
    teacher_preview: bool,
    lifecycle: Option<&JudgeLifecycle>,
) -> anyhow::Result<Value> {
    let spec = answer_runtime(question, answer, question["judge_mode"] == "junit")
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let lang = spec.language;
    let mixed = spec.mixed;
    let authored = Language::of(question).map_err(|e| anyhow::anyhow!(e.1))?;
    let target = assessment::jdk_target(question).map_err(|e| anyhow::anyhow!(e.1))?;
    let mut sources = files(&answer["files"], "student", lang, true)?;
    sources.extend(optional_files(
        &question["dependencies"],
        "student/__smartcourse_dependencies",
        authored,
    )?);
    let time = question["time_limit_ms"].as_i64().unwrap_or(3000);
    let memory = question["memory_limit_mb"].as_i64().unwrap_or(512);
    let heap = (memory / 2).clamp(16, 1536).to_string();
    let max = question["points"].as_f64().unwrap_or(1.0);
    let data = crate::question_data::materialize(app, question).await?;
    let mut screenshot = None;
    let mut runtime = Value::Null;
    let mut compile_errors = Vec::new();
    let junit = question["judge_mode"] == "junit";
    let (earned, status, details) = if junit {
        let mut junit_sources = sources;
        junit_sources.extend(files(&question["junit"], "tests", authored, false)?);
        let manifest = diagnostic_manifest(&junit_sources);
        let classes = question["junit_classes"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("missing JUnit classes"))?
            .iter()
            .map(|value| {
                let name = value
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("invalid JUnit class"))?;
                anyhow::ensure!(assessment::java_identifier(name), "invalid test class");
                Ok(name)
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        let weights = question["junit_weights"]
            .as_object()
            .filter(|weights| !weights.is_empty());
        if let Some(weights) = weights {
            'weighted: {
                let mut total = 0.0;
                let mut passed = 0.0;
                let mut results = Vec::new();
                let mut verdict = "accepted";
                for (index, name) in classes.iter().enumerate() {
                    let weight = weights.get(*name).and_then(Value::as_f64).unwrap_or(1.0);
                    total += weight;
                    let result = execute(
                        app,
                        lang,
                        target,
                        mixed,
                        junit_sources.clone(),
                        &data,
                        vec!["junit".into(), heap.clone(), (*name).into()],
                        "",
                        time,
                        memory,
                        lifecycle,
                    )
                    .await?;
                    if let Some(stamp) = result.get("runtime") {
                        anyhow::ensure!(
                            runtime.is_null() || runtime == *stamp,
                            "本次各测试运行环境不一致"
                        );
                        runtime = stamp.clone();
                    }
                    screenshot = screenshot.or_else(|| window_png(&result).map(str::to_owned));
                    if let Some(status) = failure(&result) {
                        if status == "compile_error" {
                            compile_errors = compiler_diagnostics(
                                &result,
                                lang,
                                &answer["files"],
                                &manifest,
                                teacher_preview,
                            );
                        }
                        break 'weighted (
                            0.0,
                            status,
                            json!({"classes":results,"failed_index":index+1,"status":status}),
                        );
                    }
                    let summary = junit_summary(&result)?;
                    let started = summary["started"].as_u64().unwrap_or(0);
                    let class_passed = summary["passed"].as_u64().unwrap_or(0);
                    passed += weight * class_passed as f64 / started as f64;
                    if class_passed != started {
                        verdict = "wrong_answer";
                    }
                    results.push(json!({
                        "index":index+1,
                        "weight":weight,
                        "started":started,
                        "passed":class_passed
                    }));
                }
                anyhow::ensure!(total > 0.0, "no JUnit weight");
                (max * passed / total, verdict, json!({"classes":results}))
            }
        } else {
            let mut args = vec!["junit".into(), heap];
            for name in &classes {
                args.push((*name).into());
            }
            let result = execute(
                app,
                lang,
                target,
                mixed,
                junit_sources,
                &data,
                args,
                "",
                time,
                memory,
                lifecycle,
            )
            .await?;
            if let Some(stamp) = result.get("runtime") {
                anyhow::ensure!(
                    runtime.is_null() || runtime == *stamp,
                    "本次各测试运行环境不一致"
                );
                runtime = stamp.clone();
            }
            screenshot = window_png(&result).map(str::to_owned);
            if let Some(status) = failure(&result) {
                if status == "compile_error" {
                    compile_errors = compiler_diagnostics(
                        &result,
                        lang,
                        &answer["files"],
                        &manifest,
                        teacher_preview,
                    );
                }
                (0.0, status, json!({"status":status}))
            } else {
                let summary = junit_summary(&result)?;
                let started = summary["started"].as_u64().unwrap_or(0);
                let passed = summary["passed"].as_u64().unwrap_or(0);
                (
                    max * passed as f64 / started as f64,
                    if passed == started {
                        "accepted"
                    } else {
                        "wrong_answer"
                    },
                    summary,
                )
            }
        }
    } else {
        let tests = question["tests"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("missing tests"))?;
        let mut passed = 0.0;
        let mut total = 0.0;
        let mut results = Vec::new();
        let mut status = "accepted";
        let manifest = diagnostic_manifest(&sources);
        for (index, test) in tests.iter().enumerate() {
            let weight = test["weight"].as_f64().unwrap_or(1.0);
            total += weight;
            let result = execute(
                app,
                lang,
                target,
                mixed,
                sources.clone(),
                &data,
                vec![
                    "stdin".into(),
                    heap.clone(),
                    assessment::answer_entrypoint(question, lang)
                        .map_err(|e| anyhow::anyhow!(e.1))?
                        .into(),
                ],
                test["input"].as_str().unwrap_or(""),
                time,
                memory,
                lifecycle,
            )
            .await?;
            if let Some(stamp) = result.get("runtime") {
                anyhow::ensure!(
                    runtime.is_null() || runtime == *stamp,
                    "本次各测试运行环境不一致"
                );
                runtime = stamp.clone();
            }
            screenshot = screenshot.or_else(|| window_png(&result).map(str::to_owned));
            let state = if let Some(error) = failure(&result) {
                if error == "compile_error" && compile_errors.is_empty() {
                    compile_errors = compiler_diagnostics(
                        &result,
                        lang,
                        &answer["files"],
                        &manifest,
                        teacher_preview,
                    );
                }
                error
            } else {
                if output_matches(
                    result["run"]["stdout"].as_str().unwrap_or(""),
                    test["expected"].as_str().unwrap_or(""),
                    question["exact_output"].as_bool().unwrap_or(false),
                ) {
                    "accepted"
                } else {
                    "wrong_answer"
                }
            };
            if state == "accepted" {
                passed += weight;
            } else {
                status = state;
            }
            results.push(json!({"index":index+1,"status":state}));
        }
        anyhow::ensure!(total > 0.0, "no tests");
        (max * passed / total, status, json!({"cases":results}))
    };
    let visible = if status == "compile_error" && !compile_errors.is_empty() {
        compile_errors
    } else {
        diagnostics::fallback(status, junit)
    };
    let grade = json!({"status":"graded","runtime":runtime,"score":earned,"max_score":max,"verdict":status,"details":details,"diagnostics":visible});
    let mut grade = grade;
    if let Some(png) = screenshot {
        grade["window_png"] = json!(png);
    }
    Ok(grade)
}

pub async fn judge(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let attempt = crate::domain::id(payload, "attempt_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let key = payload["question_id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing question"))?;
    let generation = i32::try_from(payload["generation"].as_i64().unwrap_or(1))?;
    let job = crate::domain::id(payload, "_job_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let lease = crate::domain::id(payload, "_lease_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let row =
        sqlx::query("SELECT questions,answers,grading,grading_revision FROM attempts WHERE id=$1")
            .bind(attempt)
            .fetch_one(&app.db)
            .await?;
    if row.get::<i32, _>("grading_revision") != generation {
        return Ok(json!({"superseded":true}));
    }
    let grading: Value = row.get("grading");
    if !current_judge_entry(&grading, key, job) {
        return Ok(json!({"superseded":true}));
    }
    let questions: Value = row.get("questions");
    let answers: Value = row.get("answers");
    let question = questions
        .as_array()
        .and_then(|values| values.iter().find(|q| q["id"] == key))
        .ok_or_else(|| anyhow::anyhow!("question not found"))?;
    let lifecycle = JudgeLifecycle::new(job, lease);
    let mut grade = grade_for(app, question, &answers[key], false, Some(&lifecycle)).await?;
    lifecycle.publish(app, 2).await;
    let earned = grade["score"].clone();
    let status = grade["verdict"].clone();
    // A hidden input may have been drawn by the student program. Keep window
    // captures in authorized teacher trials, never in a formal student's job.
    if let Some(entry) = grade.as_object_mut() {
        entry.remove("window_png");
    }
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT grading,grading_revision FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(attempt)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<i32, _>("grading_revision") != generation {
        return Ok(json!({"superseded":true}));
    }
    let mut grading: Value = row.get("grading");
    if !current_judge_entry(&grading, key, job) {
        return Ok(json!({"superseded":true}));
    }
    let active = sqlx::query("SELECT status,lease_id FROM jobs WHERE id=$1 FOR UPDATE")
        .bind(job)
        .fetch_optional(&mut *tx)
        .await?
        .is_some_and(|row| {
            row.get::<String, _>("status") == "running"
                && row.get::<Option<Uuid>, _>("lease_id") == Some(lease)
        });
    if !active {
        return Ok(json!({"cancelled":true}));
    }
    grade["job_id"] = json!(job);
    grading[key] = grade;
    assessment::update_grade(&mut tx, attempt, &grading)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let summary = json!({"attempt_id":attempt,"question_id":key,"score":earned,"verdict":status});
    crate::worker::complete_job(&mut tx, job, lease, &summary).await?;
    tx.commit().await?;
    Ok(summary)
}

#[cfg(test)]
mod tests {
    #[test]
    fn infrastructure_reasons_use_source_types_not_text() {
        use super::{InfrastructureFailure, infrastructure_failure, response_protocol_error};

        assert_eq!(
            infrastructure_failure(&anyhow::anyhow!("judge response protocol error")),
            None
        );
        assert_eq!(
            infrastructure_failure(&anyhow::anyhow!("任务执行超时")),
            None
        );
        assert_eq!(
            infrastructure_failure(&response_protocol_error(anyhow::anyhow!(
                "invalid response"
            ))),
            Some(InfrastructureFailure::Protocol)
        );
        assert_eq!(
            infrastructure_failure(
                &anyhow::anyhow!("opaque").context(InfrastructureFailure::UnsupportedRuntime)
            ),
            Some(InfrastructureFailure::UnsupportedRuntime)
        );
    }

    #[test]
    fn legacy_advertisement_only_enables_java_21() {
        let rows = serde_json::json!([{"language":"java","version":"21.0.0"}]);
        assert_eq!(super::advertised_runtimes(&rows, "21.0.0"), ["java:21"]);
        assert!(super::advertised_runtimes(&rows, "21.0.1").is_empty());
        assert!(super::advertised_runtimes(&serde_json::json!({"java":true}), "21.0.0").is_empty());
    }

    #[test]
    fn advanced_runtime_versions_and_jdk_are_exact() {
        let rows = serde_json::json!([
            {"language":"java","version":"21.0.0"},
            {"language":"java","version":"25.0.5.1"},
            {"language":"kotlin","version":"2.5.0"},
            {"language":"python","version":"3.15.2"},
            {"language":"python","version":3.15}
        ]);
        assert_eq!(
            super::advertised_runtimes(&rows, "21.0.0"),
            ["java:21", "kotlin:21"]
        );
        let mut rows = rows;
        rows[1]["version"] = serde_json::json!("25.0.5.1+2");
        rows[3]["version"] = serde_json::json!("3.15.3");
        assert_eq!(
            super::advertised_runtimes(&rows, "21.0.0"),
            ["java:21", "java:25", "kotlin:21", "kotlin:25", "python:21"]
        );
    }

    #[test]
    fn advanced_result_refuses_missing_or_different_runtime() {
        use super::{Language, exact_runtime_receipt};
        let mut receipt = serde_json::json!({
            "language":"kotlin","version":"2.5.0","jdk_target":25,"jdk_version":"25.0.5.1+2"
        });
        assert!(exact_runtime_receipt(
            &receipt,
            Language::Kotlin,
            25,
            "2.5.0"
        ));
        receipt["jdk_version"] = serde_json::json!("21.0.13.1+2-LTS");
        assert!(!exact_runtime_receipt(
            &receipt,
            Language::Kotlin,
            25,
            "2.5.0"
        ));
        assert!(!exact_runtime_receipt(
            &serde_json::Value::Null,
            Language::Python,
            21,
            "3.15.3"
        ));
    }

    use super::{
        MAX_JUDGE_RESPONSE_BYTES, decode_response, junit_summary, output_matches, read_response,
    };
    use serde_json::json;

    #[test]
    fn windows_capture_keeps_text_bounded_and_requires_a_decodable_png() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
        let mut pixels = vec![0u8; 1024 * 768 * 3];
        let mut x = 727u32;
        for px in &mut pixels {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            *px = x as u8;
        }
        let mut raw = vec![];
        PngEncoder::new(&mut raw)
            .write_image(&pixels, 1024, 768, ExtendedColorType::Rgb8)
            .unwrap();
        let capture = STANDARD.encode(&raw);
        let envelope = |png: &str, out: &str| {
            serde_json::to_vec(&json!({"run":{"code":0,"stdout":out,"window_png":png}})).unwrap()
        };
        let b = envelope(&capture, "42");
        assert!(b.len() > MAX_JUDGE_RESPONSE_BYTES);
        assert_eq!(
            super::window_png(&decode_response(&b).unwrap()),
            Some(capture.as_str())
        );
        assert!(
            decode_response(&envelope(&capture, &"x".repeat(MAX_JUDGE_RESPONSE_BYTES))).is_err()
        );
        assert!(
            decode_response(&envelope(&"A".repeat(super::MAX_CAPTURE_BASE64 + 4), "")).is_err()
        );
        assert!(decode_response(&envelope("bad!!", "")).is_err());
        assert!(decode_response(&envelope(&STANDARD.encode(b"not png"), "")).is_err());
        assert!(decode_response(&envelope(&STANDARD.encode(&raw[..33]), "")).is_err());
        assert!(decode_response(br#"{"run":{"code":0,"window_png":17}}"#).is_err());
        assert!(decode_response(br#"{"run": broken"#).is_err());
    }

    #[test]
    fn output_comparison_supports_whitespace_and_exact_modes() {
        assert!(output_matches("42\n", "42", false));
        assert!(output_matches("a  b\n", "a\tb", false));
        assert!(!output_matches("42\n", "42", true));
        assert!(output_matches("42\r\n", "42\n", true));
    }

    #[test]
    fn judge_response_size_is_bounded_before_json_parsing() {
        let oversized = vec![b' '; MAX_JUDGE_RESPONSE_BYTES + 1];
        let error = decode_response(&oversized).expect_err("oversized judge output must fail");
        assert!(error.to_string().contains("判题服务输出超过限制"));
    }

    #[tokio::test]
    async fn chunked_judge_response_is_bounded_during_download() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            let _ = socket.read(&mut request).await.unwrap();
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            let chunk = vec![b' '; 65536];
            for _ in 0..33 {
                if socket.write_all(b"10000\r\n").await.is_err()
                    || socket.write_all(&chunk).await.is_err()
                    || socket.write_all(b"\r\n").await.is_err()
                {
                    return;
                }
            }
            let _ = socket.write_all(b"0\r\n\r\n").await;
        });
        let response = reqwest::get(url).await.unwrap();
        let error = read_response(response).await.unwrap_err();
        assert!(error.to_string().contains("判题服务输出超过限制"));
        server.await.unwrap();
    }

    #[test]
    fn judge_response_distinguishes_invalid_protocol_and_program_failure() {
        assert!(decode_response(br#"{"compile":null,"run":null}"#).is_err());
        assert!(decode_response(br#"{"compile":{"code":0}}"#).is_err());
        assert!(decode_response(br#"{"compile":{"code":1}}"#).is_ok());
        assert!(decode_response(br#"{"run":{"code":null,"signal":"SIGKILL"}}"#).is_ok());
        assert!(decode_response(br#"{"compile":null,"run":{"code":0,"stdout":"42"}}"#).is_ok());
    }

    #[test]
    fn junit_requires_one_receipt_from_the_current_runtime_protocol() {
        let receipt = r#"SMARTCOURSE_JUNIT_RESULT {"found":2,"started":2,"passed":1,"failed":1,"protocol":2}"#;
        let response = json!({"run":{"stdout":receipt}});
        assert_eq!(junit_summary(&response).unwrap()["passed"], 1);
        let legacy = receipt.replace(",\"protocol\":2", "");
        assert!(junit_summary(&json!({"run":{"stdout":legacy}})).is_err());
        assert!(junit_summary(&json!({"run":{"stdout":format!("{receipt}\n{receipt}")}})).is_err());
    }

    #[test]
    fn judge_response_requires_compile_or_run_object() {
        let error = decode_response(br#"{"status":"ok"}"#)
            .expect_err("unexpected judge response shape must fail");
        assert!(error.to_string().contains("判题服务响应格式无效"));
    }
}

#[cfg(test)]
mod jvm_answer_tests {
    use super::*;

    #[test]
    fn opposite_answers_preserve_question_and_select_runtime() {
        let java = json!({"type":"java","language":"java","entrypoint":"Main"});
        let kotlin = json!({"type":"java","language":"kotlin","entrypoint":"MainKt"});
        let kt_answer =
            json!({"language":"kotlin","files":[{"name":"Main.kt","content":"fun main() {}"}]});
        let java_answer =
            json!({"language":"java","files":[{"name":"Main.java","content":"class Main {}"}]});
        assert_eq!(
            answer_runtime(&java, &kt_answer, false).unwrap().key,
            "jvm-mixed:21"
        );
        assert_eq!(
            answer_runtime(&kotlin, &java_answer, false).unwrap().key,
            "jvm-mixed:21"
        );
        assert_eq!(
            assessment::answer_entrypoint(&java, Language::Kotlin).unwrap(),
            "MainKt"
        );
        assert_eq!(
            assessment::answer_entrypoint(&kotlin, Language::Java).unwrap(),
            "Main"
        );
        let custom = json!({"language":"java","entrypoint":"demo.App"});
        assert_eq!(
            assessment::answer_entrypoint(&custom, Language::Kotlin).unwrap(),
            "demo.App"
        );
        let archived = json!({"files":[{"name":"Solution.java","content":"class Solution {}"}]});
        assert_eq!(
            answer_runtime(&java, &archived, false).unwrap().key,
            "java:21"
        );
        assert!(assessment::answer_language(&java, &json!({"language":"python"})).is_err());
        assert!(assessment::answer_language(&json!({"language":"python"}), &kt_answer).is_err());
        assert!(assessment::answer_language(&java, &json!({"language":false})).is_err());
    }

    #[test]
    fn mixed_sources_and_fixed_junit_route_only_to_new_capability() {
        let question = json!({"type":"java","language":"java", "judge_mode":"junit",
            "junit":[{"name":"FixedTest.java","content":"class FixedTest {}"}]});
        let answer =
            json!({"language":"kotlin", "files":[{"name":"Main.kt","content":"class Main"}]});
        assert_eq!(
            answer_runtime(&question, &answer, false).unwrap().key,
            "jvm-mixed:21"
        );
        assert_eq!(
            answer_runtime(&question, &answer, true).unwrap().key,
            "jvm-mixed:21"
        );
        let mixed = json!([{"name":"Main.kt","content":"class Main"},
            {"name":"java/Support.java","content":"class Support {}"}]);
        assert!(assessment::validate_workspace_files(&mixed, Language::Java).is_ok());
        assert!(assessment::validate_workspace_files(&mixed, Language::Python).is_err());
        assert!(assessment::validate_language_files(&mixed, Language::Java).is_err());
        let outside = json!([{"name":"Note.txt","content":"no"}]);
        assert!(assessment::validate_workspace_files(&outside, Language::Kotlin).is_err());
        let supported = json!([{"language":"java","version":"21.0.0"},
            {"language":"kotlin","version":"2.5.0"},{"language":"jvm-mixed","version":"1"}]);
        assert_eq!(
            advertised_runtimes(&supported, "21.0.0"),
            ["java:21", "kotlin:21", "jvm-mixed:21"]
        );
    }
}
