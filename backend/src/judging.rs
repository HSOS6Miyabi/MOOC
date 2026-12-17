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
        if let Ok(runtimes) = read_response(response).await {
            return runtimes.as_array().is_some_and(|values| {
                values.iter().any(|v| {
                    v["language"] == "java" && v["version"].as_str() == Some(version.as_str())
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

async fn read_response(mut response: reqwest::Response) -> anyhow::Result<Value> {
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
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url())? {
        anyhow::ensure!(
            chunk.len() <= MAX_JUDGE_RESPONSE_BYTES.saturating_sub(bytes.len()),
            "判题服务输出超过限制"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&bytes)?)
}

#[cfg(test)]
fn decode_response(bytes: &[u8]) -> anyhow::Result<Value> {
    anyhow::ensure!(
        bytes.len() <= MAX_JUDGE_RESPONSE_BYTES,
        "判题服务输出超过限制"
    );
    validate_response(serde_json::from_slice(bytes)?)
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
    validate_response(read_response(response).await?)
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

fn current_judge_entry(grading: &Value, key: &str, job: Uuid) -> bool {
    grading[key]["job_id"].as_str() == Some(job.to_string().as_str())
        && !grading[key]["manual_override"].as_bool().unwrap_or(false)
        && matches!(grading[key]["status"].as_str(), Some("queued" | "error"))
}

pub async fn grade_java(app: &App, question: &Value, answer: &Value) -> anyhow::Result<Value> {
    let mut sources = files(&answer["files"], "student")?;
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
    let grade = json!({"status":"graded","score":earned,"max_score":max,"verdict":status,"details":details});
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
    let mut grade = grade_java(app, question, &answers[key]).await?;
    let earned = grade["score"].clone();
    let status = grade["verdict"].clone();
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
    use super::{
        MAX_JUDGE_RESPONSE_BYTES, decode_response, junit_summary, output_matches, read_response,
    };
    use serde_json::json;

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
