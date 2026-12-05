use crate::{App, assessment};
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

pub async fn available(app: &App) -> bool {
    let Ok(config) = crate::runtime_settings::load(app).await else {
        return false;
    };
    let base = config.text("PISTON_URL");
    let version = config.text("JAVA_RUNTIME_VERSION");
    if base.is_empty() {
        return false;
    }
    let result = app
        .http
        .get(format!("{}/api/v2/runtimes", base.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await;
    if let Ok(response) = result {
        if let Ok(runtimes) = response.json::<Value>().await {
            return runtimes.as_array().is_some_and(|values| {
                values.iter().any(|v| {
                    v["language"] == "java"
                        && v["version"].as_str() == Some(version.as_str())
                })
            });
        }
    }
    false
}

fn files(value: &Value, prefix: &str) -> anyhow::Result<Vec<Value>> {
    assessment::validate_files(value).map_err(|e| anyhow::anyhow!(e.1))?;
    Ok(value.as_array().unwrap().iter().map(|file|json!({"name":format!("{prefix}/{}",file["name"].as_str().unwrap()),"content":file["content"].as_str().unwrap().trim_start_matches('\u{feff}')})).collect())
}

fn optional_files(value: &Value, prefix: &str) -> anyhow::Result<Vec<Value>> {
    if value.as_array().is_some_and(Vec::is_empty) || value.is_null() {
        Ok(Vec::new())
    } else {
        files(value, prefix)
    }
}

const MAX_JUDGE_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

fn decode_response(bytes: &[u8]) -> anyhow::Result<Value> {
    anyhow::ensure!(
        bytes.len() <= MAX_JUDGE_RESPONSE_BYTES,
        "判题服务输出超过限制"
    );
    let value: Value = serde_json::from_slice(bytes)?;
    anyhow::ensure!(
        value.get("run").is_some() || value.get("compile").is_some(),
        "判题服务响应格式无效"
    );
    Ok(value)
}

async fn execute(
    app: &App,
    source: Vec<Value>,
    args: Vec<String>,
    stdin: &str,
    time: i64,
    memory: i64,
) -> anyhow::Result<Value> {
    let config = crate::runtime_settings::load(app)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let base = config.text("PISTON_URL");
    anyhow::ensure!(!base.is_empty(), "尚未配置判题服务");
    let version = config.text("JAVA_RUNTIME_VERSION");
    let request = json!({"language":"java","version":version,"files":source,"args":args,"stdin":stdin,"compile_timeout":60000,"compile_cpu_time":30000,"compile_memory_limit":1024_i64*1024*1024,"run_timeout":time+2000,"run_cpu_time":time,"run_memory_limit":memory*1024*1024});
    let response = app
        .http
        .post(format!("{}/api/v2/execute", base.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(120))
        .json(&request)
        .send()
        .await?;
    anyhow::ensure!(
        response.status().is_success(),
        "判题服务响应错误：{}",
        response.status()
    );
    anyhow::ensure!(
        !response
            .content_length()
            .is_some_and(|size| size > MAX_JUDGE_RESPONSE_BYTES as u64),
        "判题服务输出超过限制"
    );
    let bytes = response.bytes().await?;
    decode_response(&bytes)
}

fn failure(result: &Value) -> Option<&'static str> {
    if let Some(compile) = result.get("compile") {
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
    let receipt = stdout
        .lines()
        .find_map(|line| line.strip_prefix("SMARTCOURSE_JUNIT_RESULT "))
        .ok_or_else(|| anyhow::anyhow!("JUnit 未返回有效结果"))?;
    let summary: Value = serde_json::from_str(receipt)?;
    let started = summary["started"].as_u64().unwrap_or(0);
    let passed = summary["passed"].as_u64().unwrap_or(0);
    anyhow::ensure!(
        started > 0 && passed <= started,
        "JUnit 没有执行可评分的测试"
    );
    Ok(summary)
}

pub async fn run(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let mut source = files(&payload["files"], "student")?;
    source.extend(optional_files(
        &payload["dependencies"],
        "student/__smartcourse_dependencies",
    )?);
    let entry = payload["entrypoint"].as_str().unwrap_or("Main");
    anyhow::ensure!(assessment::java_identifier(entry), "invalid entrypoint");
    let memory = payload["memory_limit_mb"].as_i64().unwrap_or(512);
    let time = payload["time_limit_ms"].as_i64().unwrap_or(3000);
    let value = execute(
        app,
        source,
        vec![
            "stdin".into(),
            (memory / 2).clamp(16, 1536).to_string(),
            entry.into(),
        ],
        payload["stdin"].as_str().unwrap_or(""),
        time,
        memory,
    )
    .await?;
    Ok(
        json!({"status":failure(&value).unwrap_or("completed"),"stdout":value["run"]["stdout"].as_str().unwrap_or("").chars().take(16000).collect::<String>(),"stderr":value["run"]["stderr"].as_str().unwrap_or(value["compile"]["stderr"].as_str().unwrap_or("")).chars().take(16000).collect::<String>()}),
    )
}

pub async fn judge(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let attempt = crate::domain::id(payload, "attempt_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let key = payload["question_id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing question"))?;
    let generation = payload["generation"].as_i64().unwrap_or(1) as i32;
    let row = sqlx::query("SELECT questions,answers,grading_revision FROM attempts WHERE id=$1")
        .bind(attempt)
        .fetch_one(&app.db)
        .await?;
    if row.get::<i32, _>("grading_revision") != generation {
        return Ok(json!({"superseded":true}));
    }
    let questions: Value = row.get("questions");
    let answers: Value = row.get("answers");
    let question = questions
        .as_array()
        .and_then(|values| values.iter().find(|q| q["id"] == key))
        .ok_or_else(|| anyhow::anyhow!("question not found"))?;
    let mut sources = files(&answers[key]["files"], "student")?;
    sources.extend(optional_files(
        &question["dependencies"],
        "student/__smartcourse_dependencies",
    )?);
    let time = question["time_limit_ms"].as_i64().unwrap_or(3000);
    let memory = question["memory_limit_mb"].as_i64().unwrap_or(512);
    let heap = (memory / 2).clamp(16, 1536).to_string();
    let max = question["points"].as_f64().unwrap_or(1.0);
    let (earned, status, details) = if question["judge_mode"].as_str() == Some("junit") {
        let mut junit_sources = sources;
        junit_sources.extend(files(&question["junit"], "tests")?);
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
                        junit_sources.clone(),
                        vec!["junit".into(), heap.clone(), (*name).into()],
                        "",
                        time,
                        memory,
                    )
                    .await?;
                    if let Some(status) = failure(&result) {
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
            let result = execute(app, junit_sources, args, "", time, memory).await?;
            if let Some(status) = failure(&result) {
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
        for (index, test) in tests.iter().enumerate() {
            let weight = test["weight"].as_f64().unwrap_or(1.0);
            total += weight;
            let result = execute(
                app,
                sources.clone(),
                vec![
                    "stdin".into(),
                    heap.clone(),
                    question["entrypoint"].as_str().unwrap_or("Main").into(),
                ],
                test["input"].as_str().unwrap_or(""),
                time,
                memory,
            )
            .await?;
            let state = if let Some(error) = failure(&result) {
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
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT grading,grading_revision FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(attempt)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<i32, _>("grading_revision") != generation {
        return Ok(json!({"superseded":true}));
    }
    let mut grading: Value = row.get("grading");
    if grading[key]["manual_override"].as_bool().unwrap_or(false) {
        return Ok(json!({"manual_override":true}));
    }
    let job = crate::domain::id(payload, "_job_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let lease = crate::domain::id(payload, "_lease_id").map_err(|e| anyhow::anyhow!(e.1))?;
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
    grading[key] = json!({"status":"graded","score":earned,"max_score":max,"verdict":status,"details":details,"job_id":job});
    assessment::update_grade(&mut tx, attempt, &grading)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    let summary = json!({"attempt_id":attempt,"question_id":key,"score":earned,"verdict":status});
    sqlx::query("UPDATE jobs SET status='completed',progress=1,result=$3,updated_at=now() WHERE id=$1 AND lease_id=$2 AND status='running'").bind(job).bind(lease).bind(&summary).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(summary)
}

pub async fn mark_failed(app: &App, job: Uuid, lease: Uuid, payload: &Value) -> anyhow::Result<()> {
    let attempt = crate::domain::id(payload, "attempt_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let key = payload["question_id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing question"))?;
    let mut tx = app.db.begin().await?;
    let row = sqlx::query("SELECT grading,grading_revision FROM attempts WHERE id=$1 FOR UPDATE")
        .bind(attempt)
        .fetch_one(&mut *tx)
        .await?;
    if row.get::<i32, _>("grading_revision") != payload["generation"].as_i64().unwrap_or(1) as i32 {
        return Ok(());
    }
    let mut grading: Value = row.get("grading");
    if grading[key]["manual_override"].as_bool().unwrap_or(false) {
        return Ok(());
    }
    let failed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=$1 AND lease_id=$2 AND status='failed')",
    )
    .bind(job)
    .bind(lease)
    .fetch_one(&mut *tx)
    .await?;
    if failed {
        grading[key]["status"] = json!("error");
        grading[key]["comment"] = json!("自动判题暂未完成，请等待教师处理。");
        assessment::update_grade(&mut tx, attempt, &grading)
            .await
            .map_err(|e| anyhow::anyhow!(e.1))?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{MAX_JUDGE_RESPONSE_BYTES, decode_response, output_matches};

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

    #[test]
    fn judge_response_requires_compile_or_run_object() {
        let error = decode_response(br#"{"status":"ok"}"#)
            .expect_err("unexpected judge response shape must fail");
        assert!(error.to_string().contains("判题服务响应格式无效"));
    }
}
