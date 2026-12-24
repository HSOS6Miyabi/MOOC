use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, patch, post},
};
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};
use sqlx::{Acquire, PgConnection, Row};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/classes/{class}/question-data",
            post(crate::question_data::upload),
        )
        .route(
            "/classes/{class}/question-data/{file}",
            get(crate::question_data::for_teacher),
        )
        .route(
            "/attempts/{id}/questions/{key}/data/{file}",
            get(crate::question_data::for_attempt),
        )
        .route(
            "/attempts/{id}/editor-context/{key}",
            get(attempt_editor_context),
        )
        .route(
            "/assessments/{id}/editor-context/{key}",
            get(teacher_editor_context),
        )
        .route("/classes/{class}/questions", get(bank).post(bank_create))
        .route(
            "/classes/{class}/questions/{id}",
            patch(bank_update).delete(bank_delete),
        )
        .route("/classes/{class}/assessments", get(list).post(create))
        .route("/assessments/{id}", get(detail).patch(update))
        .route("/assessments/{id}/start", post(start))
        .route("/assessments/{id}/trial", post(trial))
        .route("/assessments/{id}/attempts", get(attempts))
        .route("/assessments/{id}/regrade", post(batch_regrade))
        .route("/assessments/{id}/secure", get(secure_get).post(secure_set))
        .route("/attempts/{id}", get(attempt_detail))
        .route("/attempts/{id}/updates", get(attempt_grade_events))
        .route("/attempts/{id}/assets/{asset}", get(attempt_asset))
        .route(
            "/attempts/{id}/assets/{asset}/preview",
            get(attempt_asset_preview),
        )
        .route("/attempts/{id}/answers", patch(save))
        .route("/attempts/{id}/submit", post(submit))
        .route("/attempts/{id}/events", post(event))
        .route("/attempts/{id}/grade", post(manual_grade))
        .route("/attempts/{id}/regrade", post(regrade))
        .route("/attempts/{id}/reset-session", post(reset_session))
        .route("/attempts/{id}/run", post(run))
        .route("/attempts/{id}/import-code", post(import_code))
        .route("/attempts/{id}/jobs/{job}", get(attempt_job))
        .route("/attempts/{id}/jobs/{job}/events", get(attempt_job_events))
        .layer(DefaultBodyLimit::max(8 * 1024 * 1024))
}

pub fn public_config(config: &Value) -> Value {
    let mut config = config.clone();
    if let Some(fields) = config.as_object_mut() {
        fields.retain(|key, _| {
            [
                "instructions",
                "opens_at",
                "closes_at",
                "duration_minutes",
                "max_attempts",
                "score_policy",
                "release_scores",
                "answer_release_at",
                "allow_late",
                "late_until",
            ]
            .contains(&key.as_str())
        });
    }
    config
}

fn public_attempt_config(config: &Value, working: bool) -> Value {
    let mut visible = public_config(config);
    if working {
        for key in [
            "single_session",
            "disable_copy_paste",
            "require_fullscreen",
            "restrict_browser",
        ] {
            if let Some(value) = config.get(key) {
                visible[key] = value.clone();
            }
        }
    }
    visible
}

pub fn timestamp(config: &Value, key: &str) -> Result<Option<DateTime<Utc>>> {
    config
        .get(key)
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str()
                .ok_or(bad("时间格式无效"))?
                .parse()
                .map_err(|_| bad("时间格式无效"))
        })
        .transpose()
}

pub fn validate_question(question: &mut Value) -> Result<()> {
    let Some(fields) = question.as_object_mut() else {
        return Err(bad("题目必须是对象"));
    };
    // Availability is a fresh worker projection, never authored data.
    fields.remove("jvm_answer_languages");
    if question["id"].is_null() {
        question["id"] = json!(Uuid::new_v4());
    }
    let id = crate::domain::required(question, "id")?;
    if question["id"].as_str() != Some(id) || id.len() > 100 {
        return Err(bad("题目编号过长"));
    }
    crate::domain::required(question, "prompt")?;
    if !question["description"].is_null() && !question["description"].is_string() {
        return Err(bad("题目说明须为文本"));
    }
    let points = match &question["points"] {
        Value::Null => 1.0,
        value => value.as_f64().ok_or_else(|| bad("题目分值必须为数字"))?,
    };
    if !points.is_finite() || points <= 0.0 || points > 1000.0 {
        return Err(bad("题目分值无效"));
    }
    question["points"] = json!(points);
    let difficulty = match &question["difficulty"] {
        Value::Null => "medium",
        value => value.as_str().ok_or_else(|| bad("题目难度无效"))?,
    }
    .to_string();
    if !["easy", "medium", "hard"].contains(&difficulty.as_str()) {
        return Err(bad("题目难度无效"));
    }
    question["difficulty"] = json!(difficulty);
    if question.get("topics").is_none() || question["topics"].is_null() {
        question["topics"] = json!([]);
    }
    let topics = question["topics"].as_array().ok_or(bad("知识点格式无效"))?;
    if topics.len() > 30
        || topics.iter().any(|value| {
            !value
                .as_str()
                .is_some_and(|topic| !topic.trim().is_empty() && topic.chars().count() <= 100)
        })
    {
        return Err(bad("知识点数量或长度无效"));
    }
    crate::security::attachment_limit(&question["attachment_max_mib"])?;
    if question.get("attachments").is_none() || question["attachments"].is_null() {
        question["attachments"] = json!([]);
    }
    let attachments = question["attachments"]
        .as_array()
        .ok_or(bad("题目附件格式无效"))?;
    if attachments.len() > 8 {
        return Err(bad("每道题最多添加 8 个附件"));
    }
    let mut attachment_ids = BTreeSet::new();
    for attachment in attachments {
        let id = attachment["id"]
            .as_str()
            .and_then(|value| value.parse::<Uuid>().ok())
            .ok_or(bad("题目附件编号无效"))?;
        if !attachment_ids.insert(id) {
            return Err(bad("题目附件不能重复"));
        }
        if attachment["name"]
            .as_str()
            .is_some_and(|value| value.chars().count() > 255)
            || attachment["media_type"]
                .as_str()
                .is_some_and(|value| value.chars().count() > 200)
        {
            return Err(bad("题目附件信息过长"));
        }
    }
    match crate::domain::text(question, "type") {
        "single" | "multiple" => {
            let options = question["options"]
                .as_array()
                .ok_or(bad("选择题缺少选项"))?;
            if !(2..=26).contains(&options.len()) {
                return Err(bad("选择题需要 2 至 26 个选项"));
            }
            let mut ids = BTreeSet::new();
            for option in options {
                let id = crate::domain::required(option, "id")?;
                crate::domain::required(option, "text")?;
                if option["id"].as_str() != Some(id) {
                    return Err(bad("选项编号不能包含首尾空白字符"));
                }
                if !ids.insert(id.to_string()) {
                    return Err(bad("选项编号重复"));
                }
            }
            if question["type"] == "single" {
                if !question["answer"].as_str().is_some_and(|v| ids.contains(v)) {
                    return Err(bad("单选题正确答案无效"));
                }
            } else {
                let answers = question["answer"]
                    .as_array()
                    .ok_or(bad("多选题正确答案无效"))?;
                if answers.is_empty()
                    || answers
                        .iter()
                        .any(|v| !v.as_str().is_some_and(|s| ids.contains(s)))
                {
                    return Err(bad("多选题正确答案无效"));
                }
            }
        }
        "fill" => {
            let trim = question["trim"].as_bool().unwrap_or(true);
            let answers = question["answer"]
                .as_array_mut()
                .ok_or(bad("填空题需要认可答案列表"))?;
            if answers.len() > 30
                || answers
                    .iter()
                    .any(|v| !v.as_str().is_some_and(|s| s.len() <= 1000))
            {
                return Err(bad("填空题认可答案无效"));
            }
            answers.retain(|v| {
                v.as_str().is_some_and(|s| {
                    if trim {
                        !s.trim().is_empty()
                    } else {
                        !s.is_empty()
                    }
                })
            });
            if answers.is_empty() {
                return Err(bad("请至少填写一个有效的填空题答案"));
            }
        }
        "open" => {}
        "java" => {
            let mode = question["judge_mode"]
                .as_str()
                .unwrap_or("stdin")
                .to_owned();
            let lang = Language::of(question)?;
            let _ = jdk_target(question)?;
            if !matches!(mode.as_str(), "stdin" | "junit")
                || (mode == "junit" && lang == Language::Python)
            {
                return Err(bad("编程题判题方式无效"));
            }
            let entry = question["entrypoint"].as_str().unwrap_or(lang.entry());
            if !lang.valid_entry(entry) {
                return Err(bad("程序入口无效"));
            }
            if question.get("samples").is_none() || question["samples"].is_null() {
                question["samples"] = json!([]);
            }
            let samples = question["samples"]
                .as_array()
                .ok_or(bad("公开样例格式无效"))?;
            if samples.len() > 20
                || samples.iter().any(|sample| {
                    !sample["input"].is_string()
                        || !sample["expected"].is_string()
                        || sample["input"].as_str().unwrap().len() > 65536
                        || sample["expected"].as_str().unwrap().len() > 65536
                })
            {
                return Err(bad("公开样例数量、格式或长度无效"));
            }
            if question.get("starter_files").is_none() || question["starter_files"].is_null() {
                question["starter_files"] = json!([]);
            }
            let starter_files = question["starter_files"]
                .as_array()
                .ok_or(bad("学生初始源码格式无效"))?;
            if !starter_files.is_empty() {
                validate_language_files(&question["starter_files"], lang)?;
            }
            if question.get("dependencies").is_none() || question["dependencies"].is_null() {
                question["dependencies"] = json!([]);
            }
            let dependencies = question["dependencies"]
                .as_array()
                .ok_or(bad("教师依赖源码格式无效"))?;
            if dependencies.len() > 20 {
                return Err(bad("教师依赖源码最多 20 份"));
            }
            if !dependencies.is_empty() {
                validate_language_files(&question["dependencies"], lang)?;
            }
            if mode == "stdin" {
                if question.get("exact_output").is_some()
                    && !question["exact_output"].is_null()
                    && !question["exact_output"].is_boolean()
                {
                    return Err(bad("输出比较规则无效"));
                }
                let tests = question["tests"]
                    .as_array()
                    .ok_or(bad("编程题需要测试用例"))?;
                if tests.is_empty() || tests.len() > 100 {
                    return Err(bad("测试用例数量无效"));
                }
                for test in tests {
                    if !test["input"].is_string()
                        || !test["expected"].is_string()
                        || test["input"].as_str().unwrap().len() > 65536
                        || test["expected"].as_str().unwrap().len() > 65536
                    {
                        return Err(bad("测试用例格式或长度无效"));
                    }
                    let weight = test["weight"].as_f64().unwrap_or(1.0);
                    if !weight.is_finite() || weight <= 0.0 || weight > 1000.0 {
                        return Err(bad("测试权重无效"));
                    }
                }
            } else {
                validate_language_files(&question["junit"], lang)?;
                let classes = question["junit_classes"]
                    .as_array()
                    .ok_or(bad("请选择 JUnit 测试类"))?;
                if classes.is_empty()
                    || classes.len() > 30
                    || classes
                        .iter()
                        .any(|v| !v.as_str().is_some_and(java_identifier))
                    || classes
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<BTreeSet<_>>()
                        .len()
                        != classes.len()
                {
                    return Err(bad("JUnit 测试类无效"));
                }
                if let Some(weights) = question
                    .get("junit_weights")
                    .filter(|value| !value.is_null())
                {
                    let weights = weights.as_object().ok_or(bad("JUnit 测试权重格式无效"))?;
                    if weights.keys().any(|name| {
                        !classes
                            .iter()
                            .any(|class| class.as_str() == Some(name.as_str()))
                    }) {
                        return Err(bad("JUnit 测试权重包含未知测试类"));
                    }
                    for class in classes {
                        let Some(name) = class.as_str() else {
                            continue;
                        };
                        if let Some(weight) = weights.get(name) {
                            let weight = weight.as_f64().ok_or(bad("JUnit 测试权重无效"))?;
                            if !weight.is_finite() || weight <= 0.0 || weight > 1000.0 {
                                return Err(bad("JUnit 测试权重无效"));
                            }
                        }
                    }
                }
            }
            let time = question["time_limit_ms"].as_i64().unwrap_or(3000);
            let memory = question["memory_limit_mb"].as_i64().unwrap_or(512);
            if !(100..=30000).contains(&time) || !(64..=2048).contains(&memory) {
                return Err(bad("编程题资源限制无效"));
            }
        }
        _ => return Err(bad("题型无效")),
    }
    Ok(())
}

// The stored question stays authoritative for JDK, grading and the default
// language. An explicit answer choice may only switch Java and Kotlin.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Language {
    Java,
    Kotlin,
    Python,
}
impl Language {
    pub fn of(question: &Value) -> Result<Self> {
        match question.get("language").map(Value::as_str) {
            None | Some(Some("java")) => Ok(Self::Java),
            Some(Some("kotlin")) => Ok(Self::Kotlin),
            Some(Some("python")) => Ok(Self::Python),
            _ => Err(bad("不支持的编程语言")),
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Java => "java",
            Self::Kotlin => "kotlin",
            Self::Python => "python",
        }
    }
    pub fn ext(self) -> &'static str {
        match self {
            Self::Java => ".java",
            Self::Kotlin => ".kt",
            Self::Python => ".py",
        }
    }
    pub fn entry(self) -> &'static str {
        match self {
            Self::Java => "Main",
            Self::Kotlin => "MainKt",
            Self::Python => "main.py",
        }
    }
    pub(crate) fn workspace_extension(self, name: &str) -> bool {
        name.ends_with(self.ext())
            || (matches!(self, Self::Java | Self::Kotlin)
                && (name.ends_with(Self::Java.ext()) || name.ends_with(Self::Kotlin.ext())))
    }

    pub fn valid_entry(self, v: &str) -> bool {
        if self == Self::Python {
            v.strip_suffix(".py").is_some_and(|p| {
                !p.is_empty()
                    && p.len() < 200
                    && p.split('/').all(|s| {
                        !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || c == '_')
                    })
            })
        } else {
            java_identifier(v)
        }
    }
}

pub(crate) fn answer_language(question: &Value, answer: &Value) -> Result<Language> {
    let original = Language::of(question)?;
    let Some(selected) = answer.get("language") else {
        return Ok(original);
    };
    let selected = match selected.as_str() {
        Some("java") => Language::Java,
        Some("kotlin") => Language::Kotlin,
        Some("python") if original == Language::Python => Language::Python,
        _ => return Err(bad("不支持的作答语言")),
    };
    if (selected == Language::Python) != (original == Language::Python) {
        return Err(bad("只允许 Java 与 Kotlin 编程题互选作答语言"));
    }
    Ok(selected)
}

pub(crate) fn answer_entrypoint(question: &Value, selected: Language) -> Result<&str> {
    let original = Language::of(question)?;
    let entry = question["entrypoint"].as_str().unwrap_or(original.entry());
    // Do not guess a new name for custom entrypoints: JVM binary names apply
    // to either language. Only switch the established default Main/MainKt.
    let entry = if selected != original && entry == original.entry() {
        selected.entry()
    } else {
        entry
    };
    if !selected.valid_entry(entry) {
        return Err(bad("入口名称无效"));
    }
    Ok(entry)
}

pub fn jdk_target(q: &Value) -> Result<i64> {
    let target = match q.get("jdk_target") {
        None => 21,
        Some(v) => v.as_i64().ok_or(bad("JDK 版本无效"))?,
    };
    if !matches!(target, 21 | 25)
        || (q["judge_mode"] == "junit" && target != 21)
        || (q["language"] == "python" && target != 21)
    {
        return Err(bad("该运行方式不支持所选 JDK"));
    }
    Ok(target)
}
pub fn java_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.split('.').all(|part| {
            let mut chars = part.chars();
            chars
                .next()
                .is_some_and(|c| c.is_alphabetic() || c == '_' || c == '$')
                && chars.all(|c| c.is_alphanumeric() || c == '_' || c == '$')
        })
}
const MAX_JAVA_SOURCE_BYTES: usize = 2 * 1024 * 1024;

pub fn validate_files(value: &Value) -> Result<()> {
    validate_language_files(value, Language::Java)
}
pub fn validate_language_files(value: &Value, lang: Language) -> Result<()> {
    validate_source_files(value, |name| name.ends_with(lang.ext()))
}

pub(crate) fn validate_workspace_files(value: &Value, lang: Language) -> Result<()> {
    validate_source_files(value, |name| lang.workspace_extension(name))
}

fn validate_source_files(value: &Value, accepts_ext: impl Fn(&str) -> bool) -> Result<()> {
    let files = value.as_array().ok_or(bad("代码文件列表无效"))?;
    if files.is_empty() || files.len() > 50 {
        return Err(bad("需要 1 至 50 份源文件"));
    }
    let mut size = 0;
    let mut names = BTreeSet::new();
    for file in files {
        let name = crate::domain::required(file, "name")?;
        if file["name"].as_str() != Some(name)
            || !accepts_ext(name)
            || name.len() > 240
            || name.contains('\\')
            || name.split('/').any(|s| {
                s.is_empty()
                    || s == "."
                    || s == ".."
                    || !s.chars().all(|c| c.is_alphanumeric() || "._-$".contains(c))
            })
            || !names.insert(name.to_lowercase())
        {
            return Err(bad("文件路径无效或重复"));
        }
        let content = file["content"].as_str().ok_or(bad("代码内容无效"))?;
        if content.contains('\0') {
            return Err(bad("代码不能包含空字符"));
        }
        size += content.len();
    }
    if size > MAX_JAVA_SOURCE_BYTES {
        return Err(bad("代码总长度不能超过 2 MiB"));
    }
    Ok(())
}

async fn normalize_question_attachments(
    app: &App,
    user: &auth::User,
    class: Uuid,
    question: &mut Value,
) -> Result<()> {
    normalize_attachments(app, user, class, std::slice::from_mut(question)).await
}

async fn normalize_attachments(
    app: &App,
    user: &auth::User,
    class: Uuid,
    questions: &mut [Value],
) -> Result<()> {
    for q in questions.iter_mut() {
        crate::question_data::normalize(app, class, q).await?;
    }
    let mut ids = BTreeSet::new();
    for question in questions.iter() {
        for attachment in question["attachments"].as_array().into_iter().flatten() {
            let id = attachment["id"]
                .as_str()
                .and_then(|value| value.parse::<Uuid>().ok())
                .ok_or(bad("题目附件编号无效"))?;
            ids.insert(id);
        }
    }
    if ids.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = ids.into_iter().collect();
    let rows = sqlx::query("SELECT id,owner_id,name,media_type,size,state,recycle_at,metadata->>'codec' AS codec,(preview_path IS NOT NULL OR media_type='application/pdf') AS preview_ready FROM assets WHERE id=ANY($1)")
        .bind(&ids).fetch_all(&app.db).await?;
    let rows: BTreeMap<Uuid, _> = rows.into_iter().map(|row| (row.get("id"), row)).collect();
    let foreign: Vec<String> = if user.platform_role == "admin" {
        Vec::new()
    } else {
        rows.iter()
            .filter(|(_, row)| row.get::<Uuid, _>("owner_id") != user.id)
            .map(|(id, _)| id.to_string())
            .collect()
    };
    let reused: BTreeSet<String> = if foreign.is_empty() {
        BTreeSet::new()
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT ref.id FROM unnest($2::text[]) AS ref(id)
             WHERE EXISTS(SELECT 1 FROM assessments e
                 WHERE e.class_id=$1 AND NOT e.deleted
                 AND e.questions @> jsonb_build_array(jsonb_build_object(
                     'attachments',jsonb_build_array(jsonb_build_object('id',ref.id)))))
                OR EXISTS(SELECT 1 FROM question_bank b
                 WHERE b.class_id=$1 AND b.deleted_at IS NULL
                 AND b.spec @> jsonb_build_object(
                     'attachments',jsonb_build_array(jsonb_build_object('id',ref.id))))",
        )
        .bind(class)
        .bind(&foreign)
        .fetch_all(&app.db)
        .await?
        .into_iter()
        .collect()
    };
    let policy = crate::security::load(app).await?;
    let course_limit = crate::security::class_attachment_limit(app, class).await?;
    for question in questions.iter_mut() {
        let limit = crate::security::attachment_limit(&question["attachment_max_mib"])?;
        let maximum =
            crate::security::effective_attachment_bytes(policy.upload_max_mib, course_limit, limit);
        for attachment in question
            .get_mut("attachments")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            let asset = attachment["id"]
                .as_str()
                .and_then(|value| value.parse::<Uuid>().ok())
                .ok_or(bad("题目附件编号无效"))?;
            let row = rows.get(&asset).ok_or(bad("题目附件不存在"))?;
            crate::security::check_attachment_size(row.get::<i64, _>("size") as u64, maximum)?;
            let media_type: String = row.get("media_type");
            if media_type.starts_with("image/")
                && !matches!(media_type.as_str(), "image/avif" | "image/webp")
            {
                return Err(bad("题目图片格式无效"));
            }
            if row.get::<String, _>("state") != "ready"
                || row.get::<Option<DateTime<Utc>>, _>("recycle_at").is_some()
            {
                return Err(bad("题目附件尚未就绪"));
            }
            if row.get::<Uuid, _>("owner_id") != user.id
                && user.platform_role != "admin"
                && !reused.contains(&asset.to_string())
            {
                return Err(forbidden());
            }
            *attachment = json!({
                "id": asset,
                "name": row.get::<String, _>("name"),
                "media_type": media_type,
                "size": row.get::<i64, _>("size"),
                "preview_ready": row.get::<bool, _>("preview_ready")
            });
            if row.get::<String, _>("media_type").starts_with("video/") {
                attachment["codec"] = json!(row.get::<Option<String>, _>("codec"));
            }
        }
    }
    Ok(())
}

async fn normalize_question_list_attachments(
    app: &App,
    user: &auth::User,
    class: Uuid,
    questions: &mut Value,
) -> Result<()> {
    let list = questions.as_array_mut().ok_or(bad("题目列表无效"))?;
    normalize_attachments(app, user, class, list).await
}

fn validate_config(config: &Value, mode: &str) -> Result<()> {
    if !config["instructions"].is_null() && !config["instructions"].is_string() {
        return Err(bad("说明须为文本"));
    }
    if !config.is_object() {
        return Err(bad("考试配置无效"));
    }
    for key in [
        "shuffle_questions",
        "shuffle_options",
        "single_session",
        "disable_copy_paste",
        "require_fullscreen",
        "restrict_browser",
        "release_scores",
        "allow_late",
    ] {
        if !config[key].is_null() && !config[key].is_boolean() {
            return Err(bad("考试开关必须为布尔值"));
        }
    }
    for key in ["duration_minutes", "max_attempts", "random_count"] {
        if !config[key].is_null() && config[key].as_i64().is_none() {
            return Err(bad("作答时长、次数和随机抽题数量必须为整数"));
        }
    }
    if config["random_count"]
        .as_i64()
        .is_some_and(|v| !(1..=200).contains(&v))
    {
        return Err(bad("随机抽题数量无效"));
    }
    let opens = timestamp(config, "opens_at")?;
    let closes = timestamp(config, "closes_at")?;
    if opens.zip(closes).is_some_and(|(a, b)| a >= b) {
        return Err(bad("关闭时间必须晚于开放时间"));
    }
    let late_until = timestamp(config, "late_until")?;
    if config["allow_late"].as_bool().unwrap_or(false) {
        let closes = closes.ok_or(bad("启用迟交时必须设置正常截止时间"))?;
        let late_until = late_until.ok_or(bad("启用迟交时必须设置迟交截止时间"))?;
        if late_until <= closes {
            return Err(bad("迟交截止时间必须晚于正常截止时间"));
        }
    }
    timestamp(config, "answer_release_at")?;
    let minutes = config["duration_minutes"]
        .as_i64()
        .unwrap_or(if mode == "exam" { 60 } else { 10080 });
    if !(1..=43200).contains(&minutes) {
        return Err(bad("作答时长无效"));
    }
    let tries = config["max_attempts"]
        .as_i64()
        .unwrap_or(if mode == "exam" { 1 } else { 100 });
    if !(1..=1000).contains(&tries) {
        return Err(bad("作答次数无效"));
    }
    if !config["score_policy"].is_null()
        && !matches!(config["score_policy"].as_str(), Some("highest" | "latest"))
    {
        return Err(bad("成绩选取策略无效"));
    }
    Ok(())
}

fn validate_secure_window(config: &Value, start: DateTime<Utc>, end: DateTime<Utc>) -> Result<()> {
    let closes = timestamp(config, "closes_at")?;
    let effective_end = if config["allow_late"].as_bool().unwrap_or(false) {
        timestamp(config, "late_until")?.or(closes)
    } else {
        closes
    };
    if timestamp(config, "opens_at")?.is_some_and(|opens| start < opens)
        || effective_end.is_some_and(|closes| end > closes)
    {
        return Err(bad("安全考试时段必须位于考试开放时间与最终截止时间之间"));
    }
    Ok(())
}

async fn exam_access(
    app: &App,
    user: &auth::User,
    id: Uuid,
    manage: bool,
) -> Result<sqlx::postgres::PgRow> {
    let row = sqlx::query("SELECT * FROM assessments WHERE id=$1")
        .bind(id)
        .fetch_optional(&app.db)
        .await?
        .ok_or(missing())?;
    let class: Uuid = row.get("class_id");
    if row.get::<bool, _>("deleted") && auth::class_access(app, user, class, true).await.is_err() {
        return Err(missing());
    }
    if let Some(required) = auth::restricted_exam(app, user.id).await? {
        if manage || required != id {
            return Err(forbidden());
        }
        let member:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM members WHERE class_id=$1 AND user_id=$2 AND status='active')").bind(class).bind(user.id).fetch_one(&app.db).await?;
        if !member && user.platform_role != "admin" {
            return Err(forbidden());
        }
    } else {
        auth::class_access(app, user, class, manage).await?;
    }
    Ok(row)
}

fn needs_new_runtime(
    next: &[Value],
    previous: &[Value],
    publishing: bool,
) -> Result<BTreeSet<&'static str>> {
    let mut required = BTreeSet::new();
    for question in next.iter().filter(|q| q["type"] == "java") {
        let key = crate::judging::required_runtime(question)?;
        // Java 21 is the authoring compatibility baseline. Actual execution
        // still requires a healthy worker (see judging admission/claim gates).
        if key == crate::judging::LEGACY_JAVA {
            continue;
        }
        let same_draft_runtime = !publishing
            && question["id"].as_str().is_some_and(|id| {
                previous.iter().any(|old| {
                    old["id"] == id
                        && old["type"] == "java"
                        && crate::judging::required_runtime(old).ok() == Some(key)
                })
            });
        if !same_draft_runtime {
            required.insert(key);
        }
    }
    Ok(required)
}

pub(crate) async fn enforce_offered_runtimes<'e>(
    db: impl sqlx::Executor<'e, Database = sqlx::Postgres>,
    next: &[Value],
    previous: &[Value],
    publishing: bool,
) -> Result<()> {
    let required = needs_new_runtime(next, previous, publishing)?;
    if !required.is_empty() {
        let available = crate::judging::authoring_options(db).await?;
        if let Some(unavailable) = required
            .into_iter()
            .find(|key| !available.iter().any(|v| v.as_str() == *key))
        {
            let name = match unavailable {
                "java:25" => "Java / JDK 25",
                "kotlin:21" => "Kotlin / JDK 21",
                "kotlin:25" => "Kotlin / JDK 25",
                "python:21" => "Python",
                _ => unavailable,
            };
            return Err(Error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!(
                    "{name} \u{6682}\u{65f6}\u{6ca1}\u{6709}\u{53ef}\u{7528}\u{7684}\u{5224}\u{9898}\u{8282}\u{70b9}\u{3002}\u{8bf7}\u{9009}\u{62e9}\u{53ef}\u{7528}\u{7684}\u{73af}\u{5883}\u{ff0c}\u{6216}\u{7b49}\u{8282}\u{70b9}\u{6062}\u{590d}\u{540e}\u{91cd}\u{8bd5}\u{3002}"
                ),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod authoring_runtime_tests {
    use super::*;

    #[test]
    fn authoring_gate_keeps_legacy_and_requires_new_advanced_tuple() {
        let java_21 = json!({"id":"q","type":"java"});
        let java_25 = json!({"id":"q","type":"java","language":"java","jdk_target":25});
        let python = json!({"id":"q","type":"java","language":"python"});
        let open = json!({"id":"open","type":"open"});
        assert!(
            needs_new_runtime(&[java_21.clone(), open], &[], true)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            needs_new_runtime(&[java_25.clone(), python], &[java_21], false).unwrap(),
            BTreeSet::from(["java:25", "python:21"])
        );
    }

    #[test]
    fn historical_draft_runtime_is_not_rewritten_or_inherited_by_a_copy() {
        let old = json!({"id":"old","type":"java","language":"kotlin","jdk_target":25});
        let mut edited = old.clone();
        edited["prompt"] = json!("updated wording");
        assert!(
            needs_new_runtime(&[edited.clone()], &[old.clone()], false)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            needs_new_runtime(&[edited.clone()], &[old.clone()], true).unwrap(),
            BTreeSet::from(["kotlin:25"])
        );
        edited["id"] = json!("copy");
        assert_eq!(
            needs_new_runtime(&[edited], &[old], false).unwrap(),
            BTreeSet::from(["kotlin:25"])
        );
    }
}

#[derive(serde::Deserialize)]
struct BankOptions {
    #[serde(rename = "type")]
    question_type: Option<String>,
    topic: Option<String>,
    difficulty: Option<String>,
}

async fn bank(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(options): Query<BankOptions>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    if options
        .difficulty
        .as_deref()
        .is_some_and(|value| !["easy", "medium", "hard"].contains(&value))
    {
        return Err(bad("题目难度筛选条件无效"));
    }
    if options
        .question_type
        .as_deref()
        .is_some_and(|value| !["single", "multiple", "fill", "open", "java"].contains(&value))
    {
        return Err(bad("题型筛选条件无效"));
    }
    let topic = options
        .topic
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'spec',spec) FROM question_bank WHERE class_id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR spec->>'type'=$2) AND ($3::text IS NULL OR spec->>'difficulty'=$3) AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(COALESCE(spec->'topics','[]'::jsonb)) topic WHERE topic=$4)) ORDER BY created_at DESC")
        .bind(class)
        .bind(options.question_type.as_deref())
        .bind(options.difficulty.as_deref())
        .bind(topic)
        .fetch_all(&app.db)
        .await?;
    let offered = crate::judging::authoring_options(&app.db)
        .await
        .unwrap_or_default();
    Ok(Json(json!({"items":rows,"judge_runtimes":offered})))
}
async fn bank_create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(mut spec): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let id = Uuid::new_v4();
    if !spec.is_object() {
        return Err(bad("题目必须是对象"));
    }
    spec["id"] = json!(id);
    validate_question(&mut spec)?;
    enforce_offered_runtimes(&app.db, std::slice::from_ref(&spec), &[], false).await?;
    normalize_question_attachments(&app, &user, class, &mut spec).await?;
    sqlx::query("INSERT INTO question_bank(id,class_id,spec) VALUES($1,$2,$3)")
        .bind(id)
        .bind(class)
        .bind(&spec)
        .execute(&app.db)
        .await?;
    Ok(Json(json!({"id":id,"spec":spec})))
}
async fn bank_update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(mut spec): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    if !spec.is_object() {
        return Err(bad("题目必须是对象"));
    }
    spec["id"] = json!(id);
    validate_question(&mut spec)?;
    normalize_question_attachments(&app, &user, class, &mut spec).await?;
    let mut tx = app.db.begin().await?;
    let previous: Value = sqlx::query_scalar(
        "SELECT spec FROM question_bank WHERE class_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(class)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(missing())?;
    enforce_offered_runtimes(&mut *tx, std::slice::from_ref(&spec), &[previous], false).await?;
    let result = sqlx::query(
        "UPDATE question_bank SET spec=$3 WHERE class_id=$1 AND id=$2 AND deleted_at IS NULL",
    )
    .bind(class)
    .bind(id)
    .bind(spec)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
async fn bank_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    sqlx::query("UPDATE question_bank SET deleted_at=now() WHERE class_id=$1 AND id=$2 AND deleted_at IS NULL")
        .bind(class)
        .bind(id)
        .execute(&app.db)
        .await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(serde::Deserialize)]
struct ListOptions {
    include_deleted: Option<bool>,
}

async fn list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(options): Query<ListOptions>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, false).await?;
    let manager = auth::class_access(&app, &user, class, true).await.is_ok();
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',a.id,'title',a.title,'mode',a.mode,'published',a.published,'deleted',a.deleted,'config',a.config,'question_count',jsonb_array_length(a.questions),'revision',a.revision,'attempt_count',(SELECT count(*) FROM attempts WHERE assessment_id=a.id AND user_id=$3)) FROM assessments a WHERE class_id=$1 AND purged_at IS NULL AND (NOT deleted OR ($2 AND $4)) AND ($2 OR published) ORDER BY created_at DESC").bind(class).bind(manager).bind(user.id).bind(options.include_deleted.unwrap_or(false)).fetch_all(&app.db).await?;
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|mut value| {
            if !manager {
                value["config"] = public_config(&value["config"]);
            }
            value
        })
        .collect();
    let mut response = json!({"items":rows,"can_manage":manager});
    if manager {
        response["judge_runtimes"] = json!(
            crate::judging::authoring_options(&app.db)
                .await
                .unwrap_or_default()
        );
    }
    Ok(Json(response))
}

fn exam_body(body: &mut Value) -> Result<()> {
    crate::domain::required(body, "title")?;
    let mode = crate::domain::text(body, "mode").to_string();
    if !["exam", "homework", "lab"].contains(&mode.as_str()) {
        return Err(bad("作业、实验或考试类型无效"));
    }
    if body.get("config").is_none() {
        body["config"] = json!({});
    }
    validate_config(&body["config"], &mode)?;
    if mode == "exam" {
        let config = body["config"].as_object_mut().unwrap();
        for key in [
            "single_session",
            "disable_copy_paste",
            "require_fullscreen",
            "restrict_browser",
            "shuffle_questions",
            "shuffle_options",
        ] {
            config.entry(key).or_insert(json!(true));
        }
    }
    if !body["published"].is_null() && !body["published"].is_boolean() {
        return Err(bad("发布状态必须为布尔值"));
    }
    let published = body["published"].as_bool().unwrap_or(false);
    let random_count = body["config"]["random_count"].as_u64();
    let questions = body["questions"]
        .as_array_mut()
        .ok_or(bad("题目列表无效"))?;
    if questions.len() > 200 {
        return Err(bad("每份作业或试卷最多 200 题"));
    }
    let mut ids = BTreeSet::new();
    for question in questions.iter_mut() {
        validate_question(question)?;
        if !ids.insert(question["id"].as_str().unwrap().to_string()) {
            return Err(bad("题目编号重复"));
        }
    }
    if published && questions.is_empty() {
        return Err(bad("没有题目的作业不能发布"));
    }
    if let Some(count) = random_count {
        if count == 0 || count > questions.len() as u64 {
            return Err(bad("随机抽题数量无效"));
        }
    }
    Ok(())
}
async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(mut body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    exam_body(&mut body)?;
    enforce_offered_runtimes(
        &app.db,
        body["questions"].as_array().unwrap(),
        &[],
        body["published"].as_bool().unwrap_or(false),
    )
    .await?;
    normalize_question_list_attachments(&app, &user, class, &mut body["questions"]).await?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO assessments(id,class_id,title,mode,config,questions,published) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(class).bind(body["title"].as_str().unwrap()).bind(body["mode"].as_str().unwrap()).bind(&body["config"]).bind(&body["questions"]).bind(body["published"].as_bool().unwrap_or(false)).execute(&app.db).await?;
    Ok(Json(json!({"id":id})))
}
async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(mut body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let exam = exam_access(&app, &user, id, true).await?;
    let class: Uuid = exam.get("class_id");
    let mut tx = app.db.begin().await?;
    let locked_exam = sqlx::query(
        "SELECT mode,config,questions,published,deleted FROM assessments WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(missing())?;
    let evaluation_open:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM evaluation_policies WHERE assessment_id=$1 AND state<>'draft')").bind(id).fetch_one(&mut *tx).await?;
    if evaluation_open {
        return Err(bad("评价开放后不能修改或删除作业"));
    }
    if body["deleted"] == true && body.get("title").is_some() {
        return Err(bad("请单独提交删除操作"));
    }
    if let Some(deleted) = body["deleted"]
        .as_bool()
        .filter(|_| body.get("title").is_none())
    {
        if deleted {
            let active: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM attempts WHERE assessment_id=$1 AND status='working')",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            if active {
                return Err(bad("仍有学生作答，不能删除"));
            }
        }
        if !deleted
            && locked_exam.get::<bool, _>("deleted")
            && locked_exam.get::<bool, _>("published")
        {
            let previous: Value = locked_exam.get("questions");
            enforce_offered_runtimes(
                &mut *tx,
                previous.as_array().map(Vec::as_slice).unwrap_or_default(),
                &[],
                true,
            )
            .await?;
        }
        sqlx::query("UPDATE assessments SET deleted=$2 WHERE id=$1")
            .bind(id)
            .bind(deleted)
            .execute(&mut *tx)
            .await?;
        if deleted {
            sqlx::query("UPDATE secure_exams SET enabled=false WHERE assessment_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        return Ok(Json(json!({"ok":true})));
    }
    exam_body(&mut body)?;
    let secure_windows: Vec<(DateTime<Utc>, DateTime<Utc>)> = sqlx::query_as(
        "SELECT starts_at,ends_at FROM secure_exams WHERE assessment_id=$1 AND enabled AND ends_at>now()",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    if !secure_windows.is_empty() {
        if body["mode"] != "exam" || body["published"].as_bool() != Some(true) {
            return Err(bad("请先解除安全考试模式，再更改考试类型或取消发布"));
        }
        for (start, end) in secure_windows {
            validate_secure_window(&body["config"], start, end)?;
        }
    }
    let working: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM attempts WHERE assessment_id=$1 AND status='working' AND deadline>now())",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if working {
        let mode: String = locked_exam.get("mode");
        let config: Value = locked_exam.get("config");
        if body["mode"].as_str() != Some(mode.as_str()) {
            return Err(bad("仍有学生作答，不能更改考核类型"));
        }
        if mode == "exam" {
            if body["published"].as_bool() != Some(true) {
                return Err(bad("仍有学生作答，不能取消发布考试"));
            }
            for key in [
                "single_session",
                "disable_copy_paste",
                "require_fullscreen",
                "restrict_browser",
            ] {
                if config[key].as_bool().unwrap_or(true)
                    != body["config"][key].as_bool().unwrap_or(true)
                {
                    return Err(bad("仍有学生作答，不能更改考试安全设置"));
                }
            }
        }
    }
    let previous: Value = locked_exam.get("questions");
    enforce_offered_runtimes(
        &mut *tx,
        body["questions"].as_array().unwrap(),
        previous.as_array().map(Vec::as_slice).unwrap_or_default(),
        body["published"].as_bool().unwrap_or(false),
    )
    .await?;
    normalize_question_list_attachments(&app, &user, class, &mut body["questions"]).await?;
    let updated=sqlx::query("UPDATE assessments SET title=$2,mode=$3,config=$4,questions=$5,published=$6,revision=revision+1 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM evaluation_policies WHERE assessment_id=$1 AND state<>'draft')").bind(id).bind(body["title"].as_str().unwrap()).bind(body["mode"].as_str().unwrap()).bind(&body["config"]).bind(&body["questions"]).bind(body["published"].as_bool().unwrap_or(false)).execute(&mut *tx).await?;
    if updated.rows_affected() == 0 {
        return Err(bad("评价开放后不能修改作业设置"));
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
async fn project_jvm_answer_languages(app: &App, questions: &mut Value, teacher: bool) {
    let Some(items) = questions.as_array_mut() else {
        return;
    };
    let eligible = |q: &Value| {
        q["type"] == "java" && matches!(Language::of(q), Ok(Language::Java | Language::Kotlin))
    };
    let capabilities = if items.iter().any(eligible) {
        crate::judging::jvm_workspace_options(&app.db, teacher)
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    for q in items {
        if let Some(fields) = q.as_object_mut() {
            fields.remove("jvm_answer_languages");
        }
        let mixed = match jdk_target(q) {
            Ok(21) => "jvm-mixed:21",
            Ok(25) => "jvm-mixed:25",
            _ => continue,
        };
        if eligible(q) && capabilities.iter().any(|key| key == mixed) {
            q["jvm_answer_languages"] = json!(["java", "kotlin"]);
        }
    }
}

async fn detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = exam_access(&app, &user, id, false).await?;
    if row.get::<Option<DateTime<Utc>>, _>("purged_at").is_some() {
        return Err(missing());
    }
    let manager = auth::class_access(&app, &user, row.get("class_id"), true)
        .await
        .is_ok();
    if !manager && !row.get::<bool, _>("published") {
        return Err(forbidden());
    }
    let mut presented_questions = if manager {
        row.get::<Value, _>("questions")
    } else {
        json!([])
    };
    if manager {
        project_jvm_answer_languages(&app, &mut presented_questions, true).await;
    }
    Ok(Json(
        json!({"editor_gateway_enabled":std::env::var("SMARTCOURSE_EDITOR_ENABLED").as_deref()==Ok("1"),"id":id,"class_id":row.get::<Uuid,_>("class_id"),"title":row.get::<String,_>("title"),"mode":row.get::<String,_>("mode"),"config":if manager{row.get::<Value,_>("config")}else{public_config(&row.get::<Value,_>("config"))},"published":row.get::<bool,_>("published"),"deleted":row.get::<bool,_>("deleted"),"revision":row.get::<i32,_>("revision"),"questions":presented_questions,"question_count":row.get::<Value,_>("questions").as_array().map_or(0,Vec::len),"can_manage":manager}),
    ))
}

fn session_token(headers: &HeaderMap) -> String {
    if let Some(token) = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
        .map(|(_, token)| token)
    {
        return format!("integration:{}", crate::integration::hash(token));
    }
    auth::session_token(headers).to_owned()
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn assessment_session_matches_authentication_across_cookie_headers() {
        let mut headers = HeaderMap::new();
        headers.append("cookie", HeaderValue::from_static("theme=light"));
        headers.append(
            "cookie",
            HeaderValue::from_static("smartcourse_session=first-session; locale=zh"),
        );
        assert_eq!(session_token(&headers), auth::session_token(&headers));
        assert_eq!(session_token(&headers), "first-session");

        headers.remove("cookie");
        headers.append("cookie", HeaderValue::from_static("theme=light"));
        headers.append(
            "cookie",
            HeaderValue::from_static("smartcourse_session=second-session"),
        );
        assert_eq!(session_token(&headers), "second-session");
    }

    #[test]
    fn assessment_integration_session_uses_token_digest() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "cookie",
            HeaderValue::from_static("smartcourse_session=browser"),
        );
        headers.insert(
            "authorization",
            HeaderValue::from_static("Bearer integration-token"),
        );
        assert_eq!(
            session_token(&headers),
            format!(
                "integration:{}",
                crate::integration::hash("integration-token")
            )
        );
    }
}

fn trial_error(error: anyhow::Error) -> Error {
    if let Some(request) = error.downcast_ref::<reqwest::Error>() {
        if request.is_timeout() {
            return bad("判题服务响应超时，请稍后重试");
        }
        if request.is_connect() {
            return bad("无法连接判题服务，请检查服务地址和网络");
        }
    }
    let message = error.to_string();
    if message == "尚未配置判题服务" || message.starts_with("判题服务响应错误") {
        return bad(&message);
    }
    bad("判题服务未返回有效结果，请检查 Java 运行时和测试配置")
}

fn judge_runtime_unavailable() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "所选运行环境暂时不可用。请稍后使用后台运行功能重试。".into(),
    )
}

fn trial_runtimes(questions: &Value, body: &Value) -> Result<Vec<&'static str>> {
    let by_id = questions_by_id(questions);
    let run_question = body["run_question"].as_str();
    let mut required = BTreeSet::new();
    for k in body["question_ids"].as_array().into_iter().flatten() {
        if let Some(key) = k.as_str()
            && run_question.is_none_or(|selected| selected == key)
            && !body["answers"][key].is_null()
            && let Some(question) = by_id.get(key)
            && question["type"] == "java"
        {
            required.insert(
                crate::judging::answer_runtime(
                    question,
                    &body["answers"][key],
                    question["judge_mode"] == "junit",
                )?
                .key,
            );
        }
    }
    Ok(required.into_iter().collect())
}

async fn trial(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = exam_access(&app, &user, id, true).await?;
    if row.get::<bool, _>("deleted") || row.get::<Option<DateTime<Utc>>, _>("purged_at").is_some() {
        return Err(missing());
    }
    if body["revision"] != row.get::<i32, _>("revision") {
        return Err(bad("题目已更新，请重新进入试答"));
    }
    let questions: Value = row.get("questions");
    let _ = evaluate_trial(&app, &questions, &body, true).await?;
    let runtimes = trial_runtimes(&questions, &body)?;
    if let Some(request_id) = body.get("async_id") {
        let job = request_id
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
            .ok_or(bad("试运行请求编号无效"))?;
        if !runtimes.is_empty() {
            let mut payload = json!({"assessment_id":id,"trial":body});
            let mut tx = app.db.begin().await?;
            sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
                .bind(user.id)
                .fetch_one(&mut *tx)
                .await?;
            let same: Option<bool> = sqlx::query_scalar(
                "SELECT owner_id=$2 AND kind='teacher_trial' AND payload - 'judge_runtimes'=$3 FROM jobs WHERE id=$1",
            )
            .bind(job)
            .bind(user.id)
            .bind(&payload)
            .fetch_optional(&mut *tx)
            .await?;
            if same == Some(false) {
                return Err(bad("试运行请求编号冲突，请重新打开试答"));
            }
            if same.is_none() {
                if !crate::judging::compatible_worker(&mut tx, "teacher_trial", &runtimes).await? {
                    return Err(judge_runtime_unavailable());
                }
                payload["judge_runtimes"] = json!(runtimes);
                sqlx::query("UPDATE jobs SET status='failed',error='等待 Java 判题节点超过 5 分钟。未执行，请检查节点后重试。',updated_at=now() WHERE owner_id=$1 AND kind='teacher_trial' AND status='queued' AND created_at<=now()-interval '5 minutes'").bind(user.id).execute(&mut *tx).await?;
                let queued:i64=sqlx::query_scalar("SELECT count(*) FROM jobs WHERE owner_id=$1 AND kind IN ('teacher_trial','java_run') AND status IN ('queued','running')").bind(user.id).fetch_one(&mut *tx).await?;
                if queued >= 3 {
                    return Err(Error(
                        StatusCode::TOO_MANY_REQUESTS,
                        "请等待已有运行任务完成。".into(),
                    ));
                }
                sqlx::query("INSERT INTO jobs(id,kind,payload,owner_id,class_id) VALUES($1,'teacher_trial',$2,$3,$4)").bind(job).bind(payload).bind(user.id).bind(row.get::<Uuid,_>("class_id")).execute(&mut *tx).await?;
            }
            tx.commit().await?;
            return Ok(Json(json!({"job_id":job})));
        }
    }
    if runtimes
        .iter()
        .any(|runtime| *runtime != crate::judging::LEGACY_JAVA)
    {
        return Err(judge_runtime_unavailable());
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(45),
        evaluate_trial(&app, &questions, &body, false),
    )
    .await
    .map_err(|_| {
        Error(
            StatusCode::SERVICE_UNAVAILABLE,
            "同步试答超过 45 秒。请使用新版页面提交后台试运行。".into(),
        )
    })?
}

pub(crate) async fn run_teacher_trial(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let id = crate::domain::id(payload, "assessment_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let body = &payload["trial"];
    let questions:Value=sqlx::query_scalar("SELECT questions FROM assessments WHERE id=$1 AND revision=$2 AND NOT deleted AND purged_at IS NULL").bind(id).bind(body["revision"].as_i64().unwrap_or(-1) as i32).fetch_optional(&app.db).await?.ok_or_else(||anyhow::anyhow!("题目已更新或不可用，请重新进入试答。"))?;
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(300),
        evaluate_trial(app, &questions, body, false),
    )
    .await
    .map_err(|_| anyhow::anyhow!("试运行总时限已到，未更改任何成绩。"))?
    .map_err(|e| anyhow::anyhow!(e.1))?;
    Ok(result.0)
}
async fn evaluate_trial(
    app: &App,
    questions: &Value,
    body: &Value,
    validate_only: bool,
) -> Result<Json<Value>> {
    let answers = &body["answers"];
    validate_answers(questions, answers)?;
    let selected = body["question_ids"].as_array().ok_or(bad("请选择试题"))?;
    let by_id = questions_by_id(questions);
    let mut ids = BTreeSet::new();
    for value in selected {
        let key = value.as_str().ok_or(bad("题目编号无效"))?;
        if !by_id.contains_key(key) || !ids.insert(key) {
            return Err(bad("题目编号不存在或重复"));
        }
    }
    if ids.is_empty()
        || answers
            .as_object()
            .is_some_and(|a| a.keys().any(|key| !ids.contains(key.as_str())))
    {
        return Err(bad("试答题目与答案不匹配"));
    }
    if ["run_question", "stdin"]
        .iter()
        .any(|key| body.get(*key).is_some_and(|value| !value.is_string()))
    {
        return Err(bad("运行题目编号和标准输入须为文本"));
    }
    if let Some(key) = body["run_question"].as_str() {
        if !ids.contains(key) || by_id[key]["type"] != "java" {
            return Err(bad("请选择编程题"));
        }
        let input = body["stdin"].as_str().unwrap_or("");
        if input.len() > 65536 {
            return Err(bad("输入过长"));
        }
        let mut payload = by_id[key].clone();
        let spec = crate::judging::answer_runtime(
            &payload,
            &answers[key],
            payload["judge_mode"] == "junit",
        )?;
        validate_workspace_files(&answers[key]["files"], spec.language)?;
        if validate_only {
            return Ok(Json(Value::Null));
        }
        if payload["judge_mode"] == "junit" {
            return crate::judging::grade_teacher(app, &payload, &answers[key])
                .await
                .map(Json)
                .map_err(trial_error);
        }
        let entry = answer_entrypoint(&payload, spec.language)?.to_owned();
        if let Some(fields) = payload.as_object_mut() {
            fields.remove("jvm_mixed");
            fields.remove("dependency_language");
        }
        if spec.language != Language::of(&payload)? {
            payload["dependency_language"] = json!(Language::of(&payload)?.id());
            payload["language"] = json!(spec.language.id());
        }
        payload["entrypoint"] = json!(entry);
        if spec.mixed {
            payload["jvm_mixed"] = json!(true);
        }
        payload["files"] = answers[key]["files"].clone();
        payload["stdin"] = json!(input);
        return crate::judging::run_teacher(app, &payload)
            .await
            .map(Json)
            .map_err(trial_error);
    }
    if validate_only {
        return Ok(Json(Value::Null));
    }
    let mut grading = json!({});
    let mut score = 0.0;
    for key in ids {
        let question = by_id[key];
        let answer = &answers[key];
        let grade = if question["type"] == "java" && !answer.is_null() {
            crate::judging::grade_teacher(app, question, answer)
                .await
                .map_err(trial_error)?
        } else if question["type"] == "open" {
            json!({"status":"manual"})
        } else {
            json!({"status":"graded","score":crate::domain::objective_grade(question, answer).unwrap_or(0.0)})
        };
        score += grade["score"].as_f64().unwrap_or(0.0);
        grading[key] = grade;
    }
    Ok(Json(json!({"grading":grading,"score":score})))
}

async fn start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    exam_access(&app, &user, id, false).await?;
    let mut tx = app.db.begin().await?;
    let exam = sqlx::query("SELECT * FROM assessments WHERE id=$1 AND NOT deleted FOR SHARE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(missing())?;
    if !exam.get::<bool, _>("published") {
        return Err(bad("尚未发布"));
    }
    let evaluation_open:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM evaluation_policies WHERE assessment_id=$1 AND state<>'draft')").bind(id).fetch_one(&mut *tx).await?;
    if evaluation_open {
        return Err(bad("本作业已进入评价阶段"));
    }
    let config: Value = exam.get("config");
    let mode: String = exam.get("mode");
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE")
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await?;
    let now = Utc::now();
    let closes = timestamp(&config, "closes_at")?;
    let allow_late = config["allow_late"].as_bool().unwrap_or(false);
    let effective_end = if allow_late {
        timestamp(&config, "late_until")?.or(closes)
    } else {
        closes
    };
    if timestamp(&config, "opens_at")?.is_some_and(|v| v > now)
        || effective_end.is_some_and(|v| v <= now)
    {
        return Err(bad("当前不在作答时间内"));
    }
    let late = closes.is_some_and(|v| v <= now);
    if auth::restricted_exam_on(&mut tx, user.id)
        .await?
        .is_some_and(|required| required != id)
    {
        return Err(forbidden());
    }
    let secure_end = secure_window(&mut tx, id, user.id).await?;
    if headers.contains_key("authorization")
        && (secure_end.is_some() || strict_exam(&mode, &config))
    {
        return Err(forbidden());
    }
    let working=sqlx::query("SELECT id,deadline,session_token FROM attempts WHERE assessment_id=$1 AND user_id=$2 AND status='working' FOR UPDATE").bind(id).bind(user.id).fetch_optional(&mut *tx).await?;
    if let Some(working) = working {
        let attempt: Uuid = working.get("id");
        let deadline: DateTime<Utc> = working.get("deadline");
        if deadline <= now {
            finalize(&mut tx, attempt).await?;
            tx.commit().await?;
            return Err(bad("上次作答已截止并提交，请重新进入"));
        }
        if working.get::<String, _>("session_token").is_empty() {
            sqlx::query("UPDATE attempts SET session_token=$2 WHERE id=$1")
                .bind(attempt)
                .bind(session_token(&headers))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        } else if (secure_end.is_some()
            || strict_exam(&mode, &config)
            || config["single_session"].as_bool().unwrap_or(mode == "exam"))
            && working.get::<String, _>("session_token") != session_token(&headers)
        {
            sqlx::query("INSERT INTO exam_events(id,attempt_id,kind,details) VALUES($1,$2,'device_conflict',$3)")
                .bind(Uuid::new_v4())
                .bind(attempt)
                .bind(json!({"source":"assessment_start"}))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Err(Error(
                StatusCode::CONFLICT,
                "暂时无法进入作答，请联系教师".into(),
            ));
        }
        return Ok(Json(
            json!({"attempt_id":attempt,"deadline":deadline,"resumed":true,"late":late,"browser_restricted":secure_end.is_some()||strict_exam(&mode,&config)}),
        ));
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM attempts WHERE assessment_id=$1 AND user_id=$2")
            .bind(id)
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
    if count
        >= config["max_attempts"]
            .as_i64()
            .unwrap_or(if mode == "exam" { 1 } else { 100 })
    {
        return Err(bad("作答次数已用尽"));
    }
    let mut questions: Vec<Value> =
        serde_json::from_value(exam.get("questions")).map_err(anyhow::Error::from)?;
    if config["shuffle_questions"]
        .as_bool()
        .unwrap_or(mode == "exam")
        || config["random_count"].is_number()
    {
        questions.sort_by_cached_key(|_| Uuid::new_v4());
    }
    if let Some(count) = config["random_count"].as_u64() {
        questions.truncate(count as usize);
    }
    if config["shuffle_options"]
        .as_bool()
        .unwrap_or(mode == "exam")
    {
        for question in &mut questions {
            if let Some(options) = question["options"].as_array_mut() {
                options.sort_by_cached_key(|_| Uuid::new_v4());
            }
        }
    }
    let configured_minutes = config["duration_minutes"].as_i64();
    let mut deadline = if mode != "exam" && configured_minutes.is_none() {
        effective_end.unwrap_or(now + Duration::minutes(10080))
    } else {
        now + Duration::minutes(configured_minutes.unwrap_or(if mode == "exam" {
            60
        } else {
            10080
        }))
    };
    if let Some(end) = effective_end {
        deadline = deadline.min(end);
    }
    if let Some(end) = secure_end {
        deadline = deadline.min(end);
    }
    if mode == "exam" {
        let overlap: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id JOIN assessments a ON a.id=s.assessment_id JOIN members m ON m.class_id=a.class_id AND m.user_id=p.user_id AND m.status='active' WHERE p.user_id=$1 AND s.assessment_id<>$2 AND s.enabled AND a.mode='exam' AND a.published AND NOT a.deleted AND s.starts_at<$3 AND s.ends_at>clock_timestamp())",
        )
        .bind(user.id)
        .bind(id)
        .bind(deadline)
        .fetch_one(&mut *tx)
        .await?;
        if overlap {
            return Err(bad("暂时无法开始作答，请联系教师"));
        }
    }
    let attempt = Uuid::new_v4();
    let deadline: DateTime<Utc> = sqlx::query_scalar("INSERT INTO attempts(id,assessment_id,user_id,questions,deadline,session_token,assessment_revision) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING deadline").bind(attempt).bind(id).bind(user.id).bind(json!(questions)).bind(deadline).bind(session_token(&headers)).bind(exam.get::<i32,_>("revision")).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"attempt_id":attempt,"deadline":deadline,"resumed":false,"late":late,"browser_restricted":secure_end.is_some()||strict_exam(&mode,&config)}),
    ))
}

// An enabled roster defines who may open the paper and its examination window.
async fn secure_window(
    connection: &mut PgConnection,
    assessment: Uuid,
    user: Uuid,
) -> Result<Option<DateTime<Utc>>> {
    let (configured, end): (bool, Option<DateTime<Utc>>) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM secure_exams WHERE assessment_id=$1 AND enabled), (SELECT min(s.ends_at) FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id WHERE s.assessment_id=$1 AND p.user_id=$2 AND s.enabled AND s.starts_at<=clock_timestamp() AND s.ends_at>clock_timestamp())",
    )
    .bind(assessment)
    .bind(user)
    .fetch_one(connection)
    .await?;
    if configured && end.is_none() {
        return Err(forbidden());
    }
    Ok(end)
}

fn strict_exam(mode: &str, config: &Value) -> bool {
    mode == "exam" && config["restrict_browser"].as_bool().unwrap_or(true)
}

fn check_bound_session(
    row: &sqlx::postgres::PgRow,
    required: bool,
    headers: &HeaderMap,
) -> Result<()> {
    if required && row.get::<String, _>("session_token") != session_token(headers) {
        return Err(Error(
            StatusCode::CONFLICT,
            "暂时无法继续作答，请联系教师".into(),
        ));
    }
    Ok(())
}

async fn lock_attempt_policy(
    connection: &mut PgConnection,
    assessment: Uuid,
    user: Uuid,
) -> Result<(bool, bool)> {
    let assessment_row =
        sqlx::query("SELECT mode,config FROM assessments WHERE id=$1 AND NOT deleted FOR SHARE")
            .bind(assessment)
            .fetch_optional(&mut *connection)
            .await?
            .ok_or(missing())?;
    let config: Value = assessment_row.get("config");
    let mode: String = assessment_row.get("mode");
    // Check roster membership and the current time again within the mutation transaction.
    let (configured, active): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM secure_exams WHERE assessment_id=$1 AND enabled), EXISTS(SELECT 1 FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id WHERE s.assessment_id=$1 AND p.user_id=$2 AND s.enabled AND s.starts_at<=clock_timestamp() AND s.ends_at>clock_timestamp())",
    ).bind(assessment).bind(user).fetch_one(&mut *connection).await?;
    if configured && !active {
        return Err(forbidden());
    }
    if auth::restricted_exam_on(connection, user)
        .await?
        .is_some_and(|required| required != assessment)
    {
        return Err(forbidden());
    }
    let strict = strict_exam(&mode, &config);
    Ok((
        active || strict || config["single_session"].as_bool().unwrap_or(mode == "exam"),
        active
            || strict
            || (mode == "exam" && config["disable_copy_paste"].as_bool().unwrap_or(true)),
    ))
}

async fn authorized_attempt_row(
    app: &App,
    user: &auth::User,
    id: Uuid,
    manage: bool,
) -> Result<sqlx::postgres::PgRow> {
    let row=sqlx::query("SELECT t.*,a.class_id,a.config,a.mode,a.title FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE t.id=$1").bind(id).fetch_optional(&app.db).await?.ok_or(missing())?;
    exam_access(app, user, row.get("assessment_id"), manage).await?;
    Ok(row)
}

pub(crate) async fn attempt_access(
    app: &App,
    user: &auth::User,
    id: Uuid,
    headers: &HeaderMap,
    manage: bool,
) -> Result<sqlx::postgres::PgRow> {
    let row = authorized_attempt_row(app, user, id, manage).await?;
    if manage {
        return Ok(row);
    }
    if row.get::<Uuid, _>("user_id") != user.id {
        auth::class_access(app, user, row.get("class_id"), true).await?;
    } else if row.get::<String, _>("status") == "working" {
        let mut connection = app.db.acquire().await?;
        let secure_end = if row.get::<DateTime<Utc>, _>("deadline") > Utc::now() {
            secure_window(&mut connection, row.get("assessment_id"), user.id).await?
        } else {
            None
        };
        drop(connection);
        let config: Value = row.get("config");
        if check_bound_session(
            &row,
            secure_end.is_some()
                || strict_exam(&row.get::<String, _>("mode"), &config)
                || config["single_session"]
                    .as_bool()
                    .unwrap_or(row.get::<String, _>("mode") == "exam"),
            headers,
        )
        .is_err()
        {
            sqlx::query("INSERT INTO exam_events(id,attempt_id,kind,details) VALUES($1,$2,'device_conflict',$3)")
                .bind(Uuid::new_v4())
                .bind(id)
                .bind(json!({"source":"attempt_access"}))
                .execute(&app.db)
                .await?;
            return Err(Error(
                StatusCode::CONFLICT,
                "暂时无法继续作答，请联系教师".into(),
            ));
        }
    }
    Ok(row)
}

fn question_attachment_allowed(questions: &Value, asset: Uuid) -> bool {
    let asset = asset.to_string();
    questions
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|question| question["attachments"].as_array().into_iter().flatten())
        .any(|attachment| attachment["id"].as_str() == Some(asset.as_str()))
}

pub(crate) async fn question_data_access(
    app: &App,
    user: &auth::User,
    row: &sqlx::postgres::PgRow,
) -> Result<()> {
    if row.get::<Uuid, _>("user_id") == user.id
        && ((row.get::<String, _>("status") == "working"
            && row.get::<DateTime<Utc>, _>("deadline") <= Utc::now())
            || (row.get::<String, _>("status") != "working"
                && (auth::restricted_exam(app, user.id).await?.is_some()
                    || results_embargoed(
                        app,
                        row.get("assessment_id"),
                        &row.get::<String, _>("mode"),
                        &row.get::<Value, _>("config"),
                    )
                    .await?)))
    {
        return Err(forbidden());
    }
    Ok(())
}
async fn attempt_asset_response(
    app: Arc<App>,
    headers: HeaderMap,
    attempt: Uuid,
    asset: Uuid,
    preview: bool,
) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &user, attempt, &headers, false).await?;
    question_data_access(&app, &user, &row).await?;
    if !question_attachment_allowed(&row.get::<Value, _>("questions"), asset) {
        return Err(missing());
    }
    crate::assets::authorized_response(app, headers, asset, preview).await
}

async fn attempt_asset(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((attempt, asset)): Path<(Uuid, Uuid)>,
) -> Result<Response> {
    attempt_asset_response(app, headers, attempt, asset, false).await
}

async fn attempt_asset_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((attempt, asset)): Path<(Uuid, Uuid)>,
) -> Result<Response> {
    attempt_asset_response(app, headers, attempt, asset, true).await
}

async fn attempt_detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let mut row = attempt_access(&app, &user, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") == user.id
        && row.get::<String, _>("status") == "working"
        && row.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        let mut tx = app.db.begin().await?;
        finalize(&mut tx, id).await?;
        tx.commit().await?;
        row = attempt_access(&app, &user, id, &headers, false).await?;
    }
    let manager = auth::class_access(&app, &user, row.get("class_id"), true)
        .await
        .is_ok();
    let mut config: Value = row.get("config");
    let status: String = row.get("status");
    let late = if let Some(close) = timestamp(&config, "closes_at")? {
        row.get::<Option<DateTime<Utc>>, _>("submitted_at")
            .unwrap_or_else(|| Utc::now().min(row.get("deadline")))
            > close
    } else {
        false
    };
    let secure = auth::restricted_exam(&app, user.id).await?.is_some();
    let mode: String = row.get("mode");
    if mode == "exam" && !manager {
        let settings = config.as_object_mut().ok_or(bad("考试配置无效"))?;
        for key in [
            "single_session",
            "disable_copy_paste",
            "require_fullscreen",
            "restrict_browser",
        ] {
            settings.entry(key).or_insert(json!(true));
        }
    }
    if secure && !manager {
        config["single_session"] = json!(true);
        config["disable_copy_paste"] = json!(true);
        config["restrict_browser"] = json!(true);
    }
    let embargo =
        !manager && results_embargoed(&app, row.get("assessment_id"), &mode, &config).await?;
    let scores = may_read_attempt_scores(manager, secure, embargo, &status, &config);
    let reveal = manager
        || (!secure
            && !embargo
            && status != "working"
            && timestamp(&config, "answer_release_at")?.is_some_and(|v| v <= Utc::now()));
    let questions: Value = row.get("questions");
    let mut visible_questions = crate::domain::public_questions(&questions, manager);
    if status == "working" && row.get::<Uuid, _>("user_id") == user.id {
        project_jvm_answer_languages(&app, &mut visible_questions, false).await;
    }
    if !manager && mode == "exam" {
        if let (Some(original), Some(visible)) =
            (questions.as_array(), visible_questions.as_array_mut())
        {
            for (original, visible) in original.iter().zip(visible) {
                if original["type"] == "java" && has_private_dependencies(original) {
                    visible["public_run_allowed"] = json!(false);
                }
            }
        }
    }
    if reveal && !manager {
        if let (Some(original), Some(visible)) =
            (questions.as_array(), visible_questions.as_array_mut())
        {
            for (original, visible) in original.iter().zip(visible) {
                for field in ["answer", "explanation"] {
                    if let Some(value) = original.get(field) {
                        visible[field] = value.clone();
                    }
                }
            }
        }
    }
    let grading: Value = row.get("grading");
    let judge_jobs = if !secure && !embargo && status != "working" {
        grading
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(question, grade)| {
                grade["job_id"]
                    .as_str()
                    .map(|job| json!({"question_id":question,"job_id":job}))
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let events = if manager {
        sqlx::query_scalar::<_, Value>(
            "SELECT to_jsonb(e) FROM exam_events e WHERE attempt_id=$1 ORDER BY created_at",
        )
        .bind(id)
        .fetch_all(&app.db)
        .await?
    } else {
        Vec::new()
    };
    let student: Option<Value> = if manager && !secure {
        sqlx::query_scalar("SELECT jsonb_build_object('name',display_name,'username',username,'student_no',student_no,'avatar_asset_id',avatar_asset_id) FROM users WHERE id=$1")
            .bind(row.get::<Uuid, _>("user_id"))
            .fetch_optional(&app.db)
            .await?
    } else {
        None
    };
    Ok(Json(
        json!({"editor_gateway_enabled":std::env::var("SMARTCOURSE_EDITOR_ENABLED").as_deref()==Ok("1"),"id":id,"student":student,"assessment_id":row.get::<Uuid,_>("assessment_id"),"title":row.get::<String,_>("title"),"mode":row.get::<String,_>("mode"),"config":if manager{config.clone()}else{public_attempt_config(&config,status=="working")},"status":status,"deadline":row.get::<DateTime<Utc>,_>("deadline"),"server_time":Utc::now(),"version":row.get::<i32,_>("version"),"questions":if (secure||embargo)&&status!="working"{json!([])}else{visible_questions},"answers":if (secure||embargo)&&status!="working"{json!({})}else{row.get::<Value,_>("answers")},"grading":if scores{grading}else{json!({})},"judge_jobs":judge_jobs,"score":if scores{row.get::<Option<f64>,_>("score")}else{None},"events":events,"late":late,"can_manage":manager}),
    ))
}

fn configured_result_embargo_end(config: &Value) -> Result<Option<DateTime<Utc>>> {
    if config["allow_late"].as_bool().unwrap_or(false) {
        Ok(timestamp(config, "late_until")?.or(timestamp(config, "closes_at")?))
    } else {
        timestamp(config, "closes_at")
    }
}

fn may_read_attempt_scores(
    manager: bool,
    secure: bool,
    embargo: bool,
    status: &str,
    config: &Value,
) -> bool {
    manager
        || (!secure
            && !embargo
            && status != "working"
            && config["release_scores"].as_bool().unwrap_or(false))
}

const ATTEMPT_GRADE_STREAM_MINUTES: i64 = 5;
const ATTEMPT_GRADE_STREAMS: usize = 128;

// Keep only already-visible result fields. Working/returned can change what the
// learner may do; hidden changes between submitted/graded never produce a hint.
#[derive(Debug, PartialEq)]
struct AttemptGradeView {
    working: bool,
    has_score: bool,
    visible_digest: Option<[u8; 32]>,
}

impl AttemptGradeView {
    fn projected(status: &str, score: Option<f64>, grading: Option<Value>) -> Self {
        use sha2::{Digest, Sha256};
        let score = score.filter(|score| score.is_finite());
        let grading = grading.filter(|grade| grade != &json!({}));
        let visible_digest = (score.is_some() || grading.is_some())
            .then(|| Sha256::digest(json!([score, grading]).to_string()).into());
        Self {
            working: status == "working",
            has_score: score.is_some(),
            visible_digest,
        }
    }

    fn done(&self) -> bool {
        self.working || self.has_score
    }
}

struct AttemptGradeSnapshot {
    view: AttemptGradeView,
    next_boundary: Option<DateTime<Utc>>,
}

async fn attempt_grade_learner(
    app: &App,
    user: &auth::User,
    id: Uuid,
) -> Result<sqlx::postgres::PgRow> {
    // The result stream is read-only, including if a teacher returns an attempt.
    // Device binding itself is still enforced by the normal working-attempt GET.
    let row = authorized_attempt_row(app, user, id, false).await?;
    if row.get::<Uuid, _>("user_id") != user.id
        || auth::class_access(app, user, row.get("class_id"), true)
            .await
            .is_ok()
        || auth::restricted_exam(app, user.id).await?.is_some()
    {
        return Err(forbidden());
    }
    Ok(row)
}

async fn attempt_grade_snapshot(
    app: &App,
    headers: &HeaderMap,
    path: &str,
    user_id: Uuid,
    attempt: Uuid,
    assessment: Uuid,
) -> Result<AttemptGradeSnapshot> {
    let identity = crate::api::stream_identity(app, headers, path).await?;
    if identity.user.id != user_id {
        return Err(forbidden());
    }
    let grant =
        crate::rbac::request_grant(app, &identity.user, &axum::http::Method::GET, path, false)
            .await?;
    crate::rbac::scoped(grant, true, async {
        let row = attempt_grade_learner(app, &identity.user, attempt).await?;
        if row.get::<Uuid, _>("assessment_id") != assessment {
            return Err(forbidden());
        }
        let status: String = row.get("status");
        let mode: String = row.get("mode");
        let config: Value = row.get("config");
        let embargo = results_embargoed(app, assessment, &mode, &config).await?;
        let scores = may_read_attempt_scores(false, false, embargo, &status, &config);
        let embargo_edge = if embargo && status != "working" && config["release_scores"] == true {
            // Only the final applicable embargo edge can reveal grades. It is
            // a one-off calendar deadline, not a repeating DB permission check.
            let (secure_end, now): (Option<DateTime<Utc>>, DateTime<Utc>) = sqlx::query_as(
                "SELECT (SELECT max(ends_at) FROM secure_exams WHERE assessment_id=$1 AND enabled), now()",
            ).bind(assessment).fetch_one(&app.db).await?;
            [configured_result_embargo_end(&config)?, secure_end]
                .into_iter().flatten().max()
                .map(|deadline| Utc::now() + (deadline - now).max(Duration::zero()))
        } else {
            None
        };
        let access_edge = crate::job_events::access_deadline(app, headers, user_id).await?;
        Ok(AttemptGradeSnapshot {
            view: AttemptGradeView::projected(
                &status,
                scores.then(|| row.get::<Option<f64>, _>("score")).flatten(),
                scores.then(|| row.get("grading")),
            ),
            next_boundary: crate::job_events::earlier(access_edge, embargo_edge),
        })
    }).await
}

struct AttemptGradeStream {
    app: Arc<App>,
    headers: HeaderMap,
    path: String,
    user_id: Uuid,
    attempt: Uuid,
    assessment: Uuid,
    signals: crate::job_events::Signals,
    state: AttemptGradeSnapshot,
    expires: DateTime<Utc>,
    initial: bool,
    ended: bool,
    _permit: tokio::sync::OwnedSemaphorePermit,
}

impl AttemptGradeStream {
    async fn next(
        mut self,
    ) -> Option<(std::result::Result<Event, std::convert::Infallible>, Self)> {
        if self.ended {
            return None;
        }
        let kind = if self.initial {
            self.initial = false;
            "attempt"
        } else {
            loop {
                if self.state.view.done() || Utc::now() >= self.expires {
                    self.ended = true;
                    break "end";
                }
                let boundary =
                    crate::job_events::earlier(self.state.next_boundary, Some(self.expires));
                if crate::job_events::wait(&mut self.signals, boundary)
                    .await
                    .is_err()
                {
                    return None; // The listener went away: the client may reconnect with a new snapshot.
                }
                if Utc::now() >= self.expires {
                    self.ended = true;
                    break "end";
                }
                match attempt_grade_snapshot(
                    &self.app,
                    &self.headers,
                    &self.path,
                    self.user_id,
                    self.attempt,
                    self.assessment,
                )
                .await
                {
                    Ok(snapshot) => {
                        let changed = snapshot.view != self.state.view;
                        self.state = snapshot;
                        if changed {
                            break "attempt";
                        }
                    }
                    Err(error)
                        if matches!(
                            error.0,
                            StatusCode::UNAUTHORIZED
                                | StatusCode::FORBIDDEN
                                | StatusCode::NOT_FOUND
                                | StatusCode::CONFLICT
                        ) =>
                    {
                        self.ended = true;
                        break "revoked";
                    }
                    Err(_) => return None,
                }
            }
        };
        self.signals.ensure_connected().ok()?;
        Some((Ok(Event::default().event(kind).data("{}")), self))
    }
}

async fn attempt_grade_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(attempt): Path<Uuid>,
) -> Result<Response> {
    // Only a same-site browser session may open this stream; integration
    // tokens continue using the ordinary API, with its existing permissions.
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(&app, &headers).await?;
    let row = attempt_grade_learner(&app, &user, attempt).await?;
    if row.get::<String, _>("status") == "working" {
        return Err(forbidden());
    }
    let assessment = row.get("assessment_id");
    let signals = app
        .job_events
        .subscribe_attempt(user.id, attempt, assessment);
    signals.ensure_connected()?;
    let path = format!("/attempts/{attempt}/updates");
    let state = attempt_grade_snapshot(&app, &headers, &path, user.id, attempt, assessment).await?;
    signals.ensure_connected()?;
    static PERMITS: std::sync::OnceLock<Arc<tokio::sync::Semaphore>> = std::sync::OnceLock::new();
    let permit = PERMITS
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(ATTEMPT_GRADE_STREAMS)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "评分状态连接已满".into()))?;
    let stream = futures_util::stream::unfold(
        AttemptGradeStream {
            app,
            headers,
            path,
            user_id: user.id,
            attempt,
            assessment,
            signals,
            state,
            expires: Utc::now() + Duration::minutes(ATTEMPT_GRADE_STREAM_MINUTES),
            initial: true,
            ended: false,
            _permit: permit,
        },
        AttemptGradeStream::next,
    );
    Ok((
        [("cache-control", "no-store"), ("x-accel-buffering", "no")],
        Sse::new(stream).keep_alive(KeepAlive::new().interval(std::time::Duration::from_secs(15))),
    )
        .into_response())
}

async fn results_embargoed(
    app: &App,
    assessment: Uuid,
    mode: &str,
    config: &Value,
) -> Result<bool> {
    if mode != "exam" {
        return Ok(false);
    }
    let end = configured_result_embargo_end(config)?;
    if end.is_some_and(|end| end > Utc::now()) {
        return Ok(true);
    }
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM secure_exams WHERE assessment_id=$1 AND enabled AND ends_at>now())")
        .bind(assessment).fetch_one(&app.db).await?)
}

fn has_private_dependencies(question: &Value) -> bool {
    question["dependencies"]
        .as_array()
        .is_some_and(|files| !files.is_empty())
}

fn questions_by_id(questions: &Value) -> BTreeMap<&str, &Value> {
    let mut by_id = BTreeMap::new();
    for question in questions.as_array().into_iter().flatten() {
        if let Some(id) = question["id"].as_str() {
            by_id.entry(id).or_insert(question);
        }
    }
    by_id
}

fn validate_answers(questions: &Value, answers: &Value) -> Result<()> {
    let object = answers.as_object().ok_or(bad("答案格式无效"))?;
    if object.len() > 200 {
        return Err(bad("答案数量过多"));
    }
    let by_id = questions_by_id(questions);
    for (id, answer) in object {
        let question = by_id
            .get(id.as_str())
            .copied()
            .ok_or_else(|| bad("答案包含未知题目"))?;
        match crate::domain::text(question, "type") {
            "single" => {
                if !answer.is_null()
                    && !answer.as_str().is_some_and(|v| {
                        question["options"]
                            .as_array()
                            .is_some_and(|options| options.iter().any(|o| o["id"] == v))
                    })
                {
                    return Err(bad("选择题答案无效"));
                }
            }
            "multiple" => {
                let values = answer.as_array().ok_or(bad("多选题答案无效"))?;
                if values.len() > 26
                    || values.iter().any(|v| {
                        !v.as_str().is_some_and(|v| {
                            question["options"]
                                .as_array()
                                .is_some_and(|options| options.iter().any(|o| o["id"] == v))
                        })
                    })
                {
                    return Err(bad("多选题答案无效"));
                }
            }
            "fill" | "open" => {
                if !answer.as_str().is_some_and(|v| v.len() <= 100000) {
                    return Err(bad("文本答案无效或过长"));
                }
            }
            "java" => {
                let lang = answer_language(question, answer)?;
                validate_workspace_files(&answer["files"], lang)?;
            }
            _ => return Err(bad("题型无效")),
        }
    }
    Ok(())
}

async fn save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &user, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") != user.id {
        return Err(forbidden());
    }
    validate_answers(&row.get::<Value, _>("questions"), &body["answers"])?;
    let mut tx = app.db.begin().await?;
    let (required, _) = lock_attempt_policy(&mut tx, row.get("assessment_id"), user.id).await?;
    let current = sqlx::query(
        "SELECT status,deadline,version,session_token FROM attempts WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if current.get::<String, _>("status") != "working" {
        return Err(bad("本次作答已经提交"));
    }
    check_bound_session(&current, required, &headers)?;
    if current.get::<DateTime<Utc>, _>("deadline") <= Utc::now() {
        finalize(&mut tx, id).await?;
        tx.commit().await?;
        return Err(Error(
            StatusCode::CONFLICT,
            "作答已截止，已提交保存的答案".into(),
        ));
    }
    if body["version"].as_i64() != Some(current.get::<i32, _>("version") as i64) {
        return Err(Error(
            StatusCode::CONFLICT,
            "答案版本已变化，请刷新后恢复最新内容".into(),
        ));
    }
    let version: i32 = sqlx::query_scalar(
        "UPDATE attempts SET answers=$2,version=version+1 WHERE id=$1 RETURNING version",
    )
    .bind(id)
    .bind(&body["answers"])
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"version":version,"saved_at":Utc::now()})))
}

pub async fn finalize(connection: &mut PgConnection, id: Uuid) -> Result<()> {
    let row = sqlx::query("SELECT * FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *connection)
        .await?;
    if row.get::<String, _>("status") != "working" {
        return Ok(());
    }
    grade_submission(connection, &row, false).await
}
async fn grade_submission(
    connection: &mut PgConnection,
    row: &sqlx::postgres::PgRow,
    regrade: bool,
) -> Result<()> {
    let id: Uuid = row.get("id");
    if regrade {
        sqlx::query("UPDATE jobs SET status='cancelled',updated_at=now() WHERE kind='judge' AND payload->>'attempt_id'=$1 AND status IN ('queued','running')").bind(id.to_string()).execute(&mut *connection).await?;
    }
    let questions: Value = row.get("questions");
    let answers: Value = row.get("answers");
    let previous_grading: Value = row.get("grading");
    let generation = row.get::<i32, _>("grading_revision") + if regrade { 1 } else { 0 };
    let class: Uuid = sqlx::query_scalar("SELECT class_id FROM assessments WHERE id=$1")
        .bind(row.get::<Uuid, _>("assessment_id"))
        .fetch_one(&mut *connection)
        .await?;
    let mut grading = serde_json::Map::new();
    let mut pending = false;
    let mut score = 0.0;
    for question in questions.as_array().ok_or(bad("试题数据无效"))? {
        let key = question["id"].as_str().ok_or(bad("题目编号无效"))?;
        let answer = &answers[key];
        let max = question["points"].as_f64().unwrap_or(1.0);
        if regrade
            && previous_grading[key]["manual_override"]
                .as_bool()
                .unwrap_or(false)
        {
            score += previous_grading[key]["score"].as_f64().unwrap_or(0.0);
            grading.insert(key.into(), previous_grading[key].clone());
            continue;
        }
        if let Some(points) = crate::domain::objective_grade(question, answer) {
            score += points;
            grading.insert(
                key.into(),
                json!({"status":"graded","score":points,"max_score":max}),
            );
        } else if answer.is_null() || answer.as_str() == Some("") {
            grading.insert(
                key.into(),
                json!({"status":"graded","score":0,"max_score":max}),
            );
        } else if question["type"] == "java" {
            let job = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO jobs(id,kind,payload,owner_id,class_id) VALUES($1,'judge',$2,$3,$4)",
            )
            .bind(job)
            // Save the submission even when its execution environment is offline.
            // The runtime requirement comes from the immutable attempt question snapshot.
            .bind(json!({
                "attempt_id":id,"question_id":key,"generation":generation,
                "judge_runtimes":[crate::judging::answer_runtime(question, answer, question["judge_mode"] == "junit").map(|plan| plan.key).unwrap_or("unsupported")]
            }))
            .bind(row.get::<Uuid, _>("user_id"))
            .bind(class)
            .execute(&mut *connection)
            .await?;
            grading.insert(
                key.into(),
                json!({"status":"queued","score":null,"max_score":max,"job_id":job}),
            );
            pending = true;
        } else {
            grading.insert(
                key.into(),
                json!({"status":"manual","score":null,"max_score":max}),
            );
            pending = true;
        }
    }
    sqlx::query("UPDATE attempts SET status=$2,grading=$3,score=$4,submitted_at=COALESCE(submitted_at,LEAST(deadline,now())),version=version+1,grading_revision=$5,auto_submit_retry_at=NULL WHERE id=$1")
        .bind(id).bind(if pending{"submitted"}else{"graded"}).bind(json!(grading)).bind(if pending{None}else{Some(score)}).bind(generation).execute(&mut *connection).await?;
    Ok(())
}

async fn submit(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let prior = attempt_access(&app, &user, id, &headers, false).await?;
    if prior.get::<Uuid, _>("user_id") != user.id {
        return Err(forbidden());
    }
    let mut tx = app.db.begin().await?;
    let required = if prior.get::<String, _>("status") == "working"
        && prior.get::<DateTime<Utc>, _>("deadline") > Utc::now()
    {
        lock_attempt_policy(&mut tx, prior.get("assessment_id"), user.id)
            .await?
            .0
    } else {
        let config: Value = prior.get("config");
        strict_exam(&prior.get::<String, _>("mode"), &config)
            || config["single_session"]
                .as_bool()
                .unwrap_or(prior.get::<String, _>("mode") == "exam")
    };
    let row = sqlx::query("SELECT * FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<String, _>("status") == "working" {
        check_bound_session(&row, required, &headers)?;
        if row.get::<DateTime<Utc>, _>("deadline") > Utc::now() && body.get("answers").is_some() {
            validate_answers(&row.get::<Value, _>("questions"), &body["answers"])?;
            if body["version"].as_i64() != Some(row.get::<i32, _>("version") as i64) {
                return Err(Error(StatusCode::CONFLICT, "答案版本已变化".into()));
            }
            sqlx::query("UPDATE attempts SET answers=$2 WHERE id=$1")
                .bind(id)
                .bind(&body["answers"])
                .execute(&mut *tx)
                .await?;
        }
        finalize(&mut tx, id).await?;
    }
    let grading: Value = sqlx::query_scalar("SELECT grading FROM attempts WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let jobs = grading
        .as_object()
        .into_iter()
        .flat_map(|entries| entries.iter())
        .filter_map(|(question_id, grade)| {
            grade["job_id"]
                .as_str()
                .map(|job_id| json!({"question_id":question_id,"job_id":job_id}))
        })
        .collect::<Vec<_>>();
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"jobs":jobs})))
}

async fn attempts(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let exam = exam_access(&app, &user, id, false).await?;
    let manager = auth::class_access(&app, &user, exam.get("class_id"), true)
        .await
        .is_ok();
    let config: Value = exam.get("config");
    let secure = auth::restricted_exam(&app, user.id).await?.is_some();
    let mode: String = exam.get("mode");
    let embargo = !manager && results_embargoed(&app, id, &mode, &config).await?;
    let scores =
        manager || (config["release_scores"].as_bool().unwrap_or(false) && !secure && !embargo);
    let closes = timestamp(&config, "closes_at")?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',t.id,'user_id',u.id,'name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,'status',t.status,'score',CASE WHEN $4 THEN t.score ELSE NULL END,'evaluation_score',CASE WHEN $6 THEN NULL ELSE (SELECT (p.result->>'final_score')::double precision FROM evaluation_participants p JOIN evaluation_policies ep ON ep.assessment_id=p.assessment_id WHERE p.assessment_id=t.assessment_id AND p.attempt_id=t.id AND ep.state='published') END,'deadline',t.deadline,'started_at',t.started_at,'submitted_at',t.submitted_at,'assessment_revision',t.assessment_revision,'late',CASE WHEN $5::timestamptz IS NULL THEN false ELSE COALESCE(t.submitted_at,LEAST(t.deadline,now()))>$5 END) FROM attempts t JOIN users u ON u.id=t.user_id WHERE assessment_id=$1 AND ($2 OR t.user_id=$3) ORDER BY started_at DESC").bind(id).bind(manager).bind(user.id).bind(scores).bind(closes).bind(secure || embargo).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}
async fn manual_grade(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let access = attempt_access(&app, &user, id, &headers, true).await?;
    let class: Uuid = access.get("class_id");
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT * FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<String, _>("status") == "working" {
        return Err(bad("学生仍在作答"));
    }
    let questions: Value = row.get("questions");
    let mut grading: Value = row.get("grading");
    let scores = body["grades"].as_object().ok_or(bad("评分格式无效"))?;
    let by_id = questions_by_id(&questions);
    for (key, value) in scores {
        let question = by_id.get(key.as_str()).ok_or(bad("题目不存在"))?;
        let points = value["score"].as_f64().ok_or(bad("分值无效"))?;
        let max = question["points"].as_f64().unwrap_or(1.0);
        if !points.is_finite() || points < 0.0 || points > max {
            return Err(bad("评分超出题目分值"));
        }
        grading[key] = json!({"status":"graded","score":points,"max_score":max,"comment":value["comment"].as_str().unwrap_or(""),"manual_override":true});
    }
    let question_ids: Vec<_> = scores.keys().map(String::as_str).collect();
    sqlx::query("UPDATE jobs SET status='cancelled',updated_at=now() WHERE kind='judge' AND payload->>'attempt_id'=$1 AND payload->>'question_id'=ANY($2) AND status IN ('queued','running')")
        .bind(id.to_string())
        .bind(question_ids)
        .execute(&mut *tx)
        .await?;
    update_grade(&mut tx, id, &grading).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'manual_grade',$4)").bind(Uuid::new_v4()).bind(user.id).bind(class).bind(json!({"attempt_id":id,"grades":scores})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
async fn reset_session(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &user, id, &headers, true).await?;
    if row.get::<String, _>("mode") != "exam"
        && !crate::rbac::legacy_manager(&app, user.id, row.get("class_id")).await?
    {
        return Err(forbidden());
    }
    let mut tx = app.db.begin().await?;
    let result = sqlx::query(
        "UPDATE attempts SET session_token='' WHERE id=$1 AND status='working' AND deadline>clock_timestamp()",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(bad("只有仍在有效时间内的作答可以恢复会话"));
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'attempt_session_reset',$4)").bind(Uuid::new_v4()).bind(user.id).bind(row.get::<Uuid,_>("class_id")).bind(json!({"attempt_id":id})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
pub async fn update_grade(connection: &mut PgConnection, id: Uuid, grading: &Value) -> Result<()> {
    let entries = grading.as_object().ok_or(bad("评分数据无效"))?;
    let complete = entries.values().all(|g| g["status"] == "graded");
    let score = if complete {
        Some(
            entries
                .values()
                .filter_map(|g| g["score"].as_f64())
                .sum::<f64>(),
        )
    } else {
        None
    };
    sqlx::query("UPDATE attempts SET grading=$2,score=$3,status=$4 WHERE id=$1")
        .bind(id)
        .bind(grading)
        .bind(score)
        .bind(if complete { "graded" } else { "submitted" })
        .execute(connection)
        .await?;
    Ok(())
}
async fn regrade(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    attempt_access(&app, &user, id, &headers, true).await?;
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT * FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<String, _>("status") == "working" {
        return Err(bad("学生仍在作答"));
    }
    grade_submission(&mut tx, &row, true).await?;
    let grading: Value = sqlx::query_scalar("SELECT grading FROM attempts WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let jobs = grading
        .as_object()
        .into_iter()
        .flat_map(|entries| entries.iter())
        .filter_map(|(question_id, grade)| {
            grade["job_id"]
                .as_str()
                .map(|job_id| json!({"question_id":question_id,"job_id":job_id}))
        })
        .collect::<Vec<_>>();
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"jobs":jobs})))
}
#[derive(serde::Deserialize)]
#[serde(tag = "scope", rename_all = "snake_case", deny_unknown_fields)]
enum RegradeScope {
    All,
    Selected { attempt_ids: Vec<Uuid> },
}

async fn batch_regrade(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(scope): Json<RegradeScope>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let assessment = exam_access(&app, &user, id, true).await?;
    if assessment.get::<bool, _>("deleted") {
        return Err(bad("请先恢复已删除的考核"));
    }
    let class: Uuid = assessment.get("class_id");
    let selected = match scope {
        RegradeScope::All => None,
        RegradeScope::Selected { attempt_ids } => {
            if attempt_ids.is_empty() {
                return Err(bad("请选择需要重新评分的作答"));
            }
            let unique: BTreeSet<_> = attempt_ids.into_iter().collect();
            Some(unique.into_iter().collect::<Vec<_>>())
        }
    };
    let mut tx = app.db.begin().await?;
    let rows = sqlx::query("SELECT * FROM attempts WHERE assessment_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY id FOR UPDATE")
        .bind(id).bind(&selected).fetch_all(&mut *tx).await?;
    if selected.as_ref().is_some_and(|ids| ids.len() != rows.len()) {
        return Err(bad("所选作答包含不属于当前考核的记录"));
    }
    if selected.is_some()
        && rows
            .iter()
            .any(|row| row.get::<String, _>("status") == "working")
    {
        return Err(bad("所选作答中包含尚未提交的记录"));
    }
    let mut regraded = 0;
    let mut skipped = 0;
    let mut queued = 0;
    for row in &rows {
        if row.get::<String, _>("status") == "working" {
            skipped += 1;
            continue;
        }
        grade_submission(&mut tx, row, true).await?;
        let grading: Value = sqlx::query_scalar("SELECT grading FROM attempts WHERE id=$1")
            .bind(row.get::<Uuid, _>("id"))
            .fetch_one(&mut *tx)
            .await?;
        queued += grading
            .as_object()
            .into_iter()
            .flat_map(|entries| entries.values())
            .filter(|grade| grade["status"] == "queued")
            .count();
        regraded += 1;
    }
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'batch_regrade',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class)
        .bind(json!({"assessment_id":id,"attempt_ids":selected,"regraded":regraded,"skipped":skipped,"queued_jobs":queued}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"regraded":regraded,"skipped":skipped,"queued_jobs":queued}),
    ))
}

async fn event(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &user, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") != user.id {
        return Err(forbidden());
    }
    let kind = crate::domain::required(&body, "kind")?;
    if ![
        "visibility_hidden",
        "visibility_visible",
        "fullscreen_exit",
        "fullscreen_enter",
        "paste_blocked",
        "copy_blocked",
        "reconnected",
        "window_blur",
        "shortcut_blocked",
        "context_menu_blocked",
        "drag_blocked",
        "print_requested",
    ]
    .contains(&kind)
    {
        return Err(bad("事件类型无效"));
    }
    let details = body.get("details").cloned().unwrap_or(json!({}));
    if !details.is_object() || details.to_string().len() > 1024 {
        return Err(bad("事件详情格式无效或过长"));
    }
    let mut tx = app.db.begin().await?;
    let (required, _) = lock_attempt_policy(&mut tx, row.get("assessment_id"), user.id).await?;
    let locked =
        sqlx::query("SELECT status,deadline,session_token FROM attempts WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if locked.get::<String, _>("status") != "working"
        || locked.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    check_bound_session(&locked, required, &headers)?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM exam_events WHERE attempt_id=$1 AND created_at>now()-interval '1 minute'")
        .bind(id).fetch_one(&mut *tx).await?;
    if count >= 120 {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "事件上报过于频繁".into(),
        ));
    }
    sqlx::query("INSERT INTO exam_events(id,attempt_id,kind,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(id)
        .bind(kind)
        .bind(details)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
fn parse_run_request_id(raw: &str) -> Result<Uuid> {
    let value = Uuid::parse_str(raw).map_err(|_| bad("无效的运行请求编号"))?;
    if value.get_version_num() != 4 || value.get_variant() != uuid::Variant::RFC4122 {
        return Err(bad("无效的运行请求编号"));
    }
    Ok(value)
}

async fn run(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &user, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") != user.id
        || row.get::<String, _>("status") != "working"
        || row.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    let questions: Value = row.get("questions");
    let key = crate::domain::required(&body, "question_id")?;
    let question = questions
        .as_array()
        .unwrap()
        .iter()
        .find(|q| q["id"] == key && q["type"] == "java")
        .ok_or(bad("编程题不存在"))?;
    if row.get::<String, _>("mode") == "exam" && has_private_dependencies(question) {
        return Err(bad("当前题目不支持在线运行"));
    }
    let spec = crate::judging::answer_runtime(question, &body, false)?;
    let lang = spec.language;
    validate_workspace_files(&body["files"], lang)?;
    let stdin = body["stdin"].as_str().unwrap_or("");
    if stdin.len() > 65536 {
        return Err(bad("输入过长"));
    }
    let request_id = match body.get("request_id") {
        None => None,
        Some(Value::String(raw)) => Some(parse_run_request_id(raw)?),
        Some(_) => return Err(bad("无效的运行请求编号")),
    };
    let mut tx = app.db.begin().await?;
    let (required, _) = lock_attempt_policy(&mut tx, row.get("assessment_id"), user.id).await?;
    sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await?;
    let locked =
        sqlx::query("SELECT status,deadline,session_token FROM attempts WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if locked.get::<String, _>("status") != "working"
        || locked.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    check_bound_session(&locked, required, &headers)?;
    let runtime = spec.key;
    let files = if request_id.is_some() {
        let validated = body["files"].as_array().ok_or(bad("代码文件列表无效"))?;
        Value::Array(
            validated
                .iter()
                .map(|file| {
                    json!({
                        "name":file["name"],
                        "content":file["content"]
                    })
                })
                .collect(),
        )
    } else {
        body["files"].clone()
    };
    let mut payload = json!({
        "attempt_id":id,"question_id":key,"files":files,"dependencies":question["dependencies"],
        "runtime_files":question["runtime_files"],"stdin":stdin,"language":lang.id(),"jdk_target":jdk_target(question)?,
        "judge_runtimes":[runtime],"entrypoint":answer_entrypoint(question, lang)?,
        "time_limit_ms":question["time_limit_ms"].as_i64().unwrap_or(3000),
        "memory_limit_mb":question["memory_limit_mb"].as_i64().unwrap_or(512)
    });
    if lang != Language::of(question)? {
        payload["dependency_language"] = json!(Language::of(question)?.id());
    }
    if spec.mixed {
        payload["jvm_mixed"] = json!(true);
    }
    let class_id: Uuid = row.get("class_id");
    if let Some(request_id) = request_id {
        payload["run_request_id"] = json!(request_id);
        payload["run_assessment_id"] = json!(row.get::<Uuid, _>("assessment_id"));
        payload["run_mode"] = json!(row.get::<String, _>("mode"));
        // The owner and attempt locks above serialize the original action and its retries.
        let prior: Option<(Uuid, bool)> = sqlx::query_as(
            "SELECT id, payload = $4 AND class_id IS NOT DISTINCT FROM $5 FROM jobs
             WHERE owner_id=$1 AND payload->>'attempt_id'=$2 AND payload->>'run_request_id'=$3 AND kind='java_run' AND payload ? 'run_request_id'",
        )
        .bind(user.id)
        .bind(id.to_string())
        .bind(request_id.to_string())
        .bind(&payload)
        .bind(class_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((job_id, matches)) = prior {
            if !matches {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "此运行请求编号已用于不同的输入。".into(),
                ));
            }
            tx.commit().await?;
            return Ok(Json(json!({"job_id":job_id})));
        }
    }
    if !crate::judging::compatible_worker(&mut tx, "java_run", &[runtime]).await? {
        return Err(judge_runtime_unavailable());
    }
    let queued:i64=sqlx::query_scalar("SELECT count(*) FROM jobs WHERE owner_id=$1 AND kind='java_run' AND status IN ('queued','running')").bind(user.id).fetch_one(&mut *tx).await?;
    if queued >= 3 {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "请等待已有运行任务完成".into(),
        ));
    }
    let job = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO jobs(id,kind,payload,owner_id,class_id) VALUES($1,'java_run',$2,$3,$4)",
    )
    .bind(job)
    .bind(payload)
    .bind(user.id)
    .bind(class_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"job_id":job})))
}
// Minimal read-only grant for the internal editor gateway. Never return answers, tests, or credentials.
fn editor_context(
    qs: &Value,
    key: &str,
    user: Uuid,
    experiment: Uuid,
    attempt: Option<Uuid>,
) -> Result<Json<Value>> {
    let q = qs
        .as_array()
        .and_then(|v| v.iter().find(|q| q["id"] == key && q["type"] == "java"))
        .ok_or(missing())?;
    Ok(Json(
        json!({"user":user,"experiment":experiment,"attempt":attempt,"question":key,"language":Language::of(q)?.id(),"jdk":jdk_target(q)?}),
    ))
}
async fn attempt_editor_context(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, key)): Path<(Uuid, String)>,
) -> Result<Json<Value>> {
    let u = auth::current(&app, &headers).await?;
    let row = attempt_access(&app, &u, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") != u.id
        || row.get::<String, _>("status") != "working"
        || row.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    editor_context(
        &row.get("questions"),
        &key,
        u.id,
        row.get("assessment_id"),
        Some(id),
    )
}
async fn teacher_editor_context(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, key)): Path<(Uuid, String)>,
) -> Result<Json<Value>> {
    let u = auth::current(&app, &headers).await?;
    let row = exam_access(&app, &u, id, true).await?;
    if row.get::<bool, _>("deleted") {
        return Err(missing());
    }
    editor_context(&row.get("questions"), &key, u.id, id, None)
}

async fn attempt_job_state(
    app: &App,
    user: &auth::User,
    headers: &HeaderMap,
    id: Uuid,
    job: Uuid,
) -> Result<(Value, Option<DateTime<Utc>>)> {
    let row = attempt_access(app, user, id, headers, false).await?;
    if row.get::<Uuid, _>("user_id") == user.id
        && ((row.get::<String, _>("status") == "working"
            && row.get::<DateTime<Utc>, _>("deadline") <= Utc::now())
            || (row.get::<String, _>("status") != "working"
                && (auth::restricted_exam(app, user.id).await?.is_some()
                    || results_embargoed(
                        app,
                        row.get("assessment_id"),
                        &row.get::<String, _>("mode"),
                        &row.get::<Value, _>("config"),
                    )
                    .await?)))
    {
        return Err(forbidden());
    }
    // A formal judging task can expose its lifecycle but not hidden results, logs or errors.
    // Legacy run results stored raw runner output. A UI refresh must not
    // re-expose it after rollout. Keep the lifecycle without guessing at it.
    let result: Option<Value> = sqlx::query_scalar(
        r#"SELECT jsonb_build_object('id',id,'kind',kind,'status',status,'progress',progress)
           || CASE WHEN status IN ('queued','running') THEN jsonb_build_object(
                'judge_phase',CASE WHEN kind NOT IN ('judge','java_run') THEN NULL
        WHEN status='queued' THEN 'queued'
        WHEN status='running' THEN CASE judge_phase
            WHEN 1 THEN 'provider_requested' WHEN 2 THEN 'scoring' ELSE 'preparing' END
        ELSE NULL END
              ) ELSE '{}'::jsonb END
           || CASE WHEN kind='judge' THEN '{}'::jsonb ELSE jsonb_build_object(
             'result',CASE WHEN result IS NULL THEN NULL
               WHEN result->>'output_policy'='student-safe-v1' THEN result
               ELSE jsonb_build_object('status',result->'status','runtime',result->'runtime','output_unavailable',true)
             END,
             'error',CASE WHEN error IS NOT NULL THEN '运行服务暂不可用，请重试或联系教师。' ELSE NULL END
           ) END FROM jobs WHERE id=$1 AND payload->>'attempt_id'=$2 AND kind IN ('java_run','judge')"#,
    )
    .bind(job)
    .bind(id.to_string())
    .fetch_optional(&app.db)
    .await?;
    let working_deadline = (row.get::<Uuid, _>("user_id") == user.id
        && row.get::<String, _>("status") == "working")
        .then(|| row.get("deadline"));
    Ok((result.ok_or(missing())?, working_deadline))
}

#[derive(serde::Deserialize)]
struct AttemptJobQuery {
    lookup: Option<String>,
}

async fn attempt_job(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, job)): Path<(Uuid, Uuid)>,
    Query(query): Query<AttemptJobQuery>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let job = match query.lookup.as_deref() {
        None => job,
        Some("run_request") => {
            let row = attempt_access(&app, &user, id, &headers, false).await?;
            if row.get::<Uuid, _>("user_id") != user.id
                || row.get::<String, _>("status") != "working"
                || row.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
            {
                return Err(forbidden());
            }
            let request_id = parse_run_request_id(&job.to_string())?;
            sqlx::query_scalar(
                "SELECT id FROM jobs WHERE owner_id=$1 AND payload->>'attempt_id'=$2
                 AND payload->>'run_request_id'=$3 AND kind='java_run' AND payload ? 'run_request_id'",
            )
            .bind(user.id)
            .bind(id.to_string())
            .bind(request_id.to_string())
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(missing)?
        }
        Some(_) => return Err(bad("无效的运行查询方式")),
    };
    Ok(Json(
        attempt_job_state(&app, &user, &headers, id, job).await?.0,
    ))
}

async fn attempt_job_events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, job)): Path<(Uuid, Uuid)>,
) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    let user_id = user.id;
    let signals = app.job_events.subscribe_job(user_id, job, Some(id));
    signals.ensure_connected()?;
    attempt_job_state(&app, &user, &headers, id, job).await?;
    Ok(crate::tasks::job_state_events(signals, move || {
        let app = app.clone();
        let headers = headers.clone();
        async move {
            let path = format!("/attempts/{id}/jobs/{job}/events");
            let access_edge = crate::job_events::access_deadline(&app, &headers, user_id).await?;
            let identity = crate::api::stream_identity(&app, &headers, &path).await?;
            if identity.user.id != user_id {
                return Err(forbidden());
            }
            let bearer = headers.contains_key("authorization");
            let grant = crate::rbac::request_grant(
                &app,
                &identity.user,
                &axum::http::Method::GET,
                &path,
                bearer,
            )
            .await?;
            let (value, working_edge) = crate::rbac::scoped(
                grant,
                !bearer,
                attempt_job_state(&app, &identity.user, &headers, id, job),
            )
            .await?;
            Ok(crate::tasks::JobSnapshot {
                value,
                next_boundary: crate::job_events::earlier(access_edge, working_edge),
            })
        }
    }))
}

async fn secure_get(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let exam = exam_access(&app, &user, id, true).await?;
    let class: Uuid = exam.get("class_id");
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(s)||jsonb_build_object('participants',COALESCE((SELECT jsonb_agg(user_id) FROM secure_exam_participants WHERE policy_id=s.id),'[]'::jsonb)) FROM secure_exams s WHERE assessment_id=$1 ORDER BY starts_at DESC").bind(id).fetch_all(&app.db).await?;
    let history:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',l.id,'action',l.action,'actor_id',l.actor_id,'actor_name',COALESCE(u.display_name,u.username,''),'actor_username',u.username,'actor_avatar_asset_id',u.avatar_asset_id,'details',l.details,'created_at',l.created_at) FROM audit_log l LEFT JOIN users u ON u.id=l.actor_id WHERE l.class_id=$1 AND l.action IN ('secure_exam_enabled','secure_exam_disabled') AND l.details->>'assessment_id'=$2 ORDER BY l.created_at DESC").bind(class).bind(id.to_string()).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows,"history":history})))
}
async fn secure_set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    exam_access(&app, &user, id, true).await?;
    let mut tx = app.db.begin().await?;
    let exam = sqlx::query("SELECT * FROM assessments WHERE id=$1 AND NOT deleted FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(missing())?;
    let class: Uuid = exam.get("class_id");
    sqlx::query("LOCK TABLE secure_exams IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    if body["enabled"].as_bool() == Some(false) {
        let disabled: Vec<Uuid> = sqlx::query_scalar(
            "UPDATE secure_exams SET enabled=false WHERE assessment_id=$1 AND enabled RETURNING id",
        )
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'secure_exam_disabled',$4)")
            .bind(Uuid::new_v4())
            .bind(user.id)
            .bind(class)
            .bind(json!({"assessment_id":id,"policy_ids":disabled,"reason":"manual"}))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Json(json!({"ok":true,"disabled":disabled.len()})));
    }
    if exam.get::<String, _>("mode") != "exam" || !exam.get::<bool, _>("published") {
        return Err(bad("只能为已发布的考试启用安全模式"));
    }
    let start = timestamp(&body, "starts_at")?.unwrap_or_else(Utc::now);
    let end = timestamp(&body, "ends_at")?.ok_or(bad("必须设置统一结束时间"))?;
    if end <= start || end <= Utc::now() {
        return Err(bad("安全考试结束时间无效"));
    }
    validate_secure_window(&exam.get::<Value, _>("config"), start, end)?;
    let participants = body["participants"]
        .as_array()
        .ok_or(bad("请选择考试名单"))?;
    if participants.is_empty() || participants.len() > 10000 {
        return Err(bad("考试名单数量无效"));
    }
    let mut ids = BTreeSet::new();
    for participant in participants {
        let target = participant
            .as_str()
            .and_then(|v| v.parse::<Uuid>().ok())
            .ok_or(bad("考试名单编号无效"))?;
        ids.insert(target);
    }
    let participant_ids: Vec<Uuid> = ids.into_iter().collect();
    let active_members: Vec<Uuid> = sqlx::query_scalar(
        "SELECT m.user_id FROM members m JOIN users u ON u.id=m.user_id WHERE m.class_id=$1 AND m.user_id=ANY($2) AND m.role='student' AND m.status='active' ORDER BY m.user_id FOR SHARE OF m FOR NO KEY UPDATE OF u",
    )
    .bind(class)
    .bind(&participant_ids)
    .fetch_all(&mut *tx)
    .await?;
    if active_members.len() != participant_ids.len() {
        return Err(bad("考试名单只能包含本班已加入的学生"));
    }
    let conflict: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id WHERE p.user_id=ANY($1) AND s.enabled AND s.assessment_id<>$2 AND s.starts_at<$4 AND s.ends_at>$3)",
    )
    .bind(&participant_ids)
    .bind(id)
    .bind(start)
    .bind(end)
    .fetch_one(&mut *tx)
    .await?;
    if conflict {
        return Err(bad("名单中有学生的安全考试时间冲突"));
    }
    let interrupts_attempt: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM attempts t JOIN users u ON u.id=t.user_id WHERE t.assessment_id=$1 AND t.status='working' AND t.deadline>clock_timestamp() AND (u.platform_role='admin' OR EXISTS(SELECT 1 FROM members m WHERE m.class_id=$2 AND m.user_id=t.user_id AND m.status='active')) AND (NOT (t.user_id=ANY($3)) OR $4>clock_timestamp()))",
    )
    .bind(id)
    .bind(class)
    .bind(&participant_ids)
    .bind(start)
    .fetch_one(&mut *tx)
    .await?;
    if interrupts_attempt {
        return Err(bad("仍有学生作答，名单调整或开始时间不能中断现有作答"));
    }
    let other_attempt: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE t.user_id=ANY($1) AND t.assessment_id<>$2 AND t.status='working' AND t.deadline>GREATEST($3,clock_timestamp()) AND t.started_at<$4 AND a.mode='exam' AND NOT a.deleted AND EXISTS(SELECT 1 FROM members m WHERE m.class_id=a.class_id AND m.user_id=t.user_id AND m.status='active'))",
    )
    .bind(&participant_ids)
    .bind(id)
    .bind(start)
    .bind(end)
    .fetch_one(&mut *tx)
    .await?;
    if other_attempt {
        return Err(bad("名单中有学生正在参加其他考试，考试时段冲突"));
    }
    let replaced: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE secure_exams SET enabled=false WHERE assessment_id=$1 AND enabled RETURNING id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let policy = Uuid::new_v4();
    sqlx::query("INSERT INTO secure_exams(id,assessment_id,starts_at,ends_at,created_by) VALUES($1,$2,$3,$4,$5)").bind(policy).bind(id).bind(start).bind(end).bind(user.id).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO secure_exam_participants(policy_id,user_id) SELECT $1,member_id FROM unnest($2::uuid[]) AS member(member_id)",
    )
    .bind(policy)
    .bind(&participant_ids)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE attempts SET deadline=LEAST(deadline,$2) WHERE assessment_id=$1 AND user_id=ANY($3) AND status='working'")
        .bind(id).bind(end).bind(&participant_ids).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'secure_exam_enabled',$4)")
        .bind(Uuid::new_v4())
        .bind(user.id)
        .bind(class)
        .bind(json!({"assessment_id":id,"policy_id":policy,"starts_at":start,"ends_at":end,"participants":participant_ids,"replaced_policy_ids":replaced}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":policy})))
}

#[derive(serde::Deserialize)]
struct CodeImport {
    question_id: String,
}

fn append_imported_files(
    lang: Language,
    policy: &crate::security::Policy,
    role: &str,
    name: &str,
    bytes: axum::body::Bytes,
    files: &mut Vec<Value>,
    total: &mut usize,
) -> Result<()> {
    use std::io::Read;
    policy.upload(role, name, bytes.len() as u64)?;
    if name.to_ascii_lowercase().ends_with(".zip") {
        let mut archive =
            zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| bad("ZIP 文件无效"))?;
        if archive.len() > 1000 {
            return Err(bad("ZIP 内的文件数量过多"));
        }
        for index in 0..archive.len() {
            let file = archive
                .by_index(index)
                .map_err(|_| bad("ZIP 文件读取失败"))?;
            if file.is_dir() || !lang.workspace_extension(file.name()) {
                continue;
            }
            if files.len() >= 50 {
                return Err(bad("源文件数量过多"));
            }
            let name = file.name().to_string();
            let remaining = MAX_JAVA_SOURCE_BYTES - *total;
            let mut content = Vec::new();
            file.take((remaining + 1) as u64)
                .read_to_end(&mut content)
                .map_err(|_| bad("ZIP 解压失败"))?;
            if content.len() > remaining {
                return Err(bad("代码总长度不能超过 2 MiB"));
            }
            policy.upload(role, &name, content.len() as u64)?;
            *total += content.len();
            let content =
                String::from_utf8(content).map_err(|_| bad("源文件必须使用 UTF-8 编码"))?;
            files.push(json!({"name":name,"content":content}));
        }
    } else if lang.workspace_extension(name) {
        if files.len() >= 50 {
            return Err(bad("源文件数量过多"));
        }
        if bytes.len() > MAX_JAVA_SOURCE_BYTES - *total {
            return Err(bad("代码总长度不能超过 2 MiB"));
        }
        *total += bytes.len();
        let content =
            String::from_utf8(bytes.to_vec()).map_err(|_| bad("源文件必须使用 UTF-8 编码"))?;
        files.push(json!({"name":name,"content":content}));
    } else {
        return Err(bad("请选择与题目语言相符的源文件或 ZIP"));
    }
    Ok(())
}

async fn import_code(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(context): Query<CodeImport>,
    mut multipart: Multipart,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let policy = crate::security::load(&app).await?;
    let row = attempt_access(&app, &user, id, &headers, false).await?;
    if row.get::<Uuid, _>("user_id") != user.id
        || row.get::<String, _>("status") != "working"
        || row.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    let config: Value = row.get("config");
    if auth::restricted_exam(&app, user.id).await?.is_some()
        || (row.get::<String, _>("mode") == "exam"
            && config["disable_copy_paste"].as_bool().unwrap_or(true))
    {
        return Err(forbidden());
    }
    let questions: Value = row.get("questions");
    let question = questions
        .as_array()
        .unwrap()
        .iter()
        .find(|q| q["id"] == context.question_id && q["type"] == "java")
        .ok_or_else(|| bad("编程题不存在"))?;
    let class: Uuid = sqlx::query_scalar("SELECT class_id FROM assessments WHERE id=$1")
        .bind(row.get::<Uuid, _>("assessment_id"))
        .fetch_one(&app.db)
        .await?;
    let course_limit = crate::security::class_attachment_limit(&app, class).await?;
    let mut policy = policy;
    let maximum = crate::security::effective_attachment_bytes(
        policy.upload_max_mib,
        course_limit,
        crate::security::attachment_limit(&question["attachment_max_mib"])?,
    );
    policy.upload_max_mib = maximum / crate::security::MIB;
    let mut files = Vec::new();
    let mut total = 0;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| bad("上传数据无效"))?
    {
        if field.name() != Some("file") {
            continue;
        }
        let name = field.file_name().unwrap_or("").to_string();
        let bytes = field.bytes().await.map_err(|_| bad("代码文件读取失败"))?;
        let policy = policy.clone();
        let role = user.platform_role.clone();
        let lang = Language::of(question)?;
        (files, total) = tokio::task::spawn_blocking(move || -> Result<_> {
            append_imported_files(lang, &policy, &role, &name, bytes, &mut files, &mut total)?;
            Ok((files, total))
        })
        .await
        .map_err(anyhow::Error::from)??;
    }
    let files = json!(files);
    validate_workspace_files(&files, Language::of(question)?)?;
    // Recheck permissions after reading and decompressing the uploaded source files.
    let mut tx = app.db.begin().await?;
    let (required, block_import) =
        lock_attempt_policy(&mut tx, row.get("assessment_id"), user.id).await?;
    let locked =
        sqlx::query("SELECT status,deadline,session_token FROM attempts WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if block_import
        || locked.get::<String, _>("status") != "working"
        || locked.get::<DateTime<Utc>, _>("deadline") <= Utc::now()
    {
        return Err(forbidden());
    }
    check_bound_session(&locked, required, &headers)?;
    tx.commit().await?;
    Ok(Json(json!({"files":files})))
}

pub async fn submit_expired(app: &App) -> Result<()> {
    let mut first_error = None;
    for _ in 0..100 {
        let mut tx = app.db.begin().await?;
        let id:Option<Uuid>=sqlx::query_scalar("SELECT id FROM attempts WHERE status='working' AND GREATEST(deadline,auto_submit_retry_at)<=now() ORDER BY GREATEST(deadline,auto_submit_retry_at),id FOR UPDATE SKIP LOCKED LIMIT 1").fetch_optional(&mut *tx).await?;
        let Some(id) = id else {
            break;
        };
        let mut submission = tx.begin().await?;
        match finalize(&mut submission, id).await {
            Ok(()) => submission.commit().await?,
            Err(error) => {
                submission.rollback().await?;
                sqlx::query("UPDATE attempts SET auto_submit_retry_at=clock_timestamp()+interval '60 seconds' WHERE id=$1 AND status='working'")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
                tracing::warn!(attempt_id=%id, error=?error, "automatic submission deferred");
                first_error.get_or_insert(error);
            }
        }
        tx.commit().await?;
    }
    first_error.map_or(Ok(()), Err)
}

#[cfg(test)]
mod import_performance_tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn archive(files: &[(&str, &[u8])]) -> axum::body::Bytes {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in files {
            writer
                .start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(content).unwrap();
        }
        axum::body::Bytes::from(writer.finish().unwrap().into_inner())
    }

    #[test]
    fn import_enforces_one_budget_across_archive_and_plain_files() {
        let policy = crate::security::Policy::default();
        let mut files = Vec::new();
        let mut total = 0;
        let source = vec![b'a'; MAX_JAVA_SOURCE_BYTES - 3];
        append_imported_files(
            Language::Java,
            &policy,
            "student",
            "A.java",
            axum::body::Bytes::from(source),
            &mut files,
            &mut total,
        )
        .unwrap();
        append_imported_files(
            Language::Java,
            &policy,
            "student",
            "sources.zip",
            archive(&[("B.java", b"abc"), ("ignored.txt", b"ignored")]),
            &mut files,
            &mut total,
        )
        .unwrap();
        assert_eq!(total, MAX_JAVA_SOURCE_BYTES);
        assert_eq!(files.len(), 2);
        assert_eq!(files[1]["content"], "abc");
        let error = append_imported_files(
            Language::Java,
            &policy,
            "student",
            "overflow.zip",
            archive(&[("C.java", b"x")]),
            &mut files,
            &mut total,
        )
        .unwrap_err();
        assert_eq!(error.0, StatusCode::BAD_REQUEST);
        assert_eq!(total, MAX_JAVA_SOURCE_BYTES);
        assert_eq!(files.len(), 2);
    }

    #[test]
    fn import_rejects_excess_source_files_before_reading_them() {
        let policy = crate::security::Policy::default();
        let mut files = vec![json!({}); 50];
        let mut total = 0;
        assert!(
            append_imported_files(
                Language::Java,
                &policy,
                "student",
                "sources.zip",
                archive(&[("Extra.java", b"class Extra {}")]),
                &mut files,
                &mut total,
            )
            .is_err()
        );
        assert_eq!(files.len(), 50);
        assert_eq!(total, 0);
    }

    #[test]
    fn assessment_configuration_rejects_invalid_types_and_ranges() {
        for config in [
            json!({"random_count": -1}),
            json!({"random_count": 1.5}),
            json!({"random_count": "2"}),
            json!({"random_count": 201}),
            json!({"duration_minutes": "60"}),
            json!({"max_attempts": false}),
            json!({"restrict_browser": "false"}),
            json!({"release_scores": 1}),
            json!({"score_policy": false}),
        ] {
            assert!(validate_config(&config, "exam").is_err(), "{config}");
        }
        assert!(
            validate_config(&json!({"random_count":2,"restrict_browser":false}), "exam").is_ok()
        );
        assert!(validate_config(&json!({"random_count":null,"max_attempts":null}), "exam").is_ok());
    }

    #[test]
    fn question_and_source_identifiers_must_be_canonical() {
        let mut question = json!({"id":" a ","type":"open","prompt":"Explain"});
        assert!(validate_question(&mut question).is_err());
        let mut question = json!({"id":1,"type":"open","prompt":"Explain"});
        assert!(validate_question(&mut question).is_err());
        let mut question = json!({"id":"a","type":"single","prompt":"Choose","options":[{"id":" A ","text":"A"},{"id":"B","text":"B"}],"answer":"A"});
        assert!(validate_question(&mut question).is_err());
        assert!(
            validate_files(&json!([{"name":" Main.java ","content":"class Main {}"}])).is_err()
        );
        assert!(validate_files(&json!([{"name":"Main.java","content":"class Main {}"}])).is_ok());
        let mut question = json!({"id":"a","type":"java","prompt":"Implement","judge_mode":"junit","junit":[{"name":"A.java","content":"class A {}"}],"junit_classes":["A","A"]});
        assert!(validate_question(&mut question).is_err());
    }

    #[test]
    fn question_validation_rejects_invalid_scalar_types() {
        let mut question = json!({"id":"a","type":"open","prompt":"Explain","points":"5"});
        assert!(validate_question(&mut question).is_err());
        let mut question = json!({"id":"a","type":"open","prompt":"Explain","difficulty":true});
        assert!(validate_question(&mut question).is_err());
        let mut question = json!({"id":"a","type":"open","prompt":"Explain"});
        assert!(validate_question(&mut question).is_ok());
        assert_eq!(question["points"], json!(1.0));
        assert_eq!(question["difficulty"], "medium");
    }

    #[test]
    fn fill_questions_require_a_nonempty_answer_after_normalization() {
        let mut question = json!({"type":"fill","prompt":"Complete","answer":["answer", " "]});
        assert!(validate_question(&mut question).is_ok());
        assert_eq!(question["answer"], json!(["answer"]));
        question["answer"] = json!([" "]);
        assert!(validate_question(&mut question).is_err());
        question["trim"] = json!(false);
        question["answer"] = json!([" "]);
        assert!(validate_question(&mut question).is_ok());
        question["answer"] = json!([""]);
        assert!(validate_question(&mut question).is_err());
    }

    #[test]
    fn answer_validation_handles_invalid_saved_options() {
        let questions = json!([
            {"id":"a","type":"single"},
            {"id":"b","type":"multiple","options":null}
        ]);
        assert!(validate_answers(&questions, &json!({"a":"A"})).is_err());
        assert!(validate_answers(&questions, &json!({"b":["A"]})).is_err());
    }

    #[test]
    fn answer_validation_checks_indexed_question_ids() {
        let questions = json!([
            {"id":"a","type":"fill"},
            {"id":"b","type":"single","options":[{"id":"A"}]}
        ]);
        assert!(validate_answers(&questions, &json!({"b":"A","a":"中文"})).is_ok());
        assert!(validate_answers(&questions, &json!({"missing":"A"})).is_err());
        assert!(validate_answers(&questions, &json!({"b":"B"})).is_err());
    }
}

#[cfg(test)]
mod attempt_grade_projection_tests {
    use super::*;

    #[test]
    fn hidden_scores_never_create_browser_invalidations() {
        let config = json!({"release_scores":true});
        let hidden = |status: &str, secure: bool, embargo: bool, config: &Value| {
            let allowed = may_read_attempt_scores(false, secure, embargo, status, config);
            AttemptGradeView::projected(
                status,
                allowed.then_some(88.0),
                allowed.then(|| json!({"synthetic":{"status":"graded","score":88}})),
            )
        };
        let suppressed = AttemptGradeView::projected("submitted", None, None);
        assert_eq!(suppressed, hidden("graded", true, false, &config));
        assert_eq!(suppressed, hidden("graded", false, true, &config));
        assert_eq!(
            suppressed,
            hidden("graded", false, false, &json!({"release_scores":false}))
        );
        assert_ne!(suppressed, hidden("graded", false, false, &config));
        assert_ne!(suppressed, hidden("working", false, false, &config));
        assert_eq!(
            suppressed,
            AttemptGradeView::projected("submitted", None, Some(json!({})))
        );
        assert!(!suppressed.done());
        assert!(hidden("graded", false, false, &config).done());
    }
}
