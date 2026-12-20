use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, Error>;

/// Calendar-day query bounds matching the existing security-log UI: UTC start,
/// inclusive first day, exclusive midnight immediately after the final day.
/// This does not alter retention or interpret a report's coverage period.
#[derive(serde::Deserialize)]
pub(crate) struct UtcLogDays {
    date_from: Option<chrono::NaiveDate>,
    date_to: Option<chrono::NaiveDate>,
}

pub(crate) struct UtcLogBounds {
    pub(crate) from: Option<chrono::DateTime<chrono::Utc>>,
    pub(crate) until: Option<chrono::DateTime<chrono::Utc>>,
}

impl UtcLogDays {
    pub(crate) fn bounds(self) -> Result<UtcLogBounds> {
        if self
            .date_from
            .zip(self.date_to)
            .is_some_and(|(from, to)| from > to)
        {
            return Err(bad("开始日期不能晚于结束日期"));
        }
        let midnight = |day: chrono::NaiveDate| day.and_time(chrono::NaiveTime::MIN).and_utc();
        let next = self
            .date_to
            .map(|day| day.succ_opt().ok_or_else(|| bad("结束日期超出范围")))
            .transpose()?;
        Ok(UtcLogBounds {
            from: self.date_from.map(midnight),
            until: next.map(midnight),
        })
    }
}

impl UtcLogBounds {
    // Field names are selected by each Rust endpoint and must never come from
    // input. Inactive bound slots keep their bound SQL types without repeating
    // an optional OR against a hot timestamp column in prepared generic plans.
    pub(crate) fn sql(&self, fixed_column: &str, first_param: usize) -> String {
        let last_param = first_param + 1;
        let start = if self.from.is_some() {
            format!("{fixed_column} >= ${first_param}::timestamptz")
        } else {
            format!("${first_param}::timestamptz IS NULL")
        };
        let end = if self.until.is_some() {
            format!("{fixed_column} < ${last_param}::timestamptz")
        } else {
            format!("${last_param}::timestamptz IS NULL")
        };
        format!("{start} AND {end}")
    }
}
#[derive(Debug)]
pub struct Error(pub StatusCode, pub String);
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::Database(error) = &e {
            match error.code().as_deref() {
                Some("MO001") => return missing(),
                Some("MO002") => return bad("附件已进入回收站或不可用"),
                Some("MO003") => return bad(error.message()),
                Some("MO004") => return forbidden(),
                _ => {}
            }
        }
        tracing::error!(error=%e, "database request failed");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "数据库操作失败".into())
    }
}
impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!(error=%e, "request failed");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "操作失败，请查看服务日志".into(),
        )
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self::from(anyhow::Error::from(e))
    }
}
pub fn bad(message: &str) -> Error {
    Error(StatusCode::BAD_REQUEST, message.into())
}
pub fn invalid_login() -> Error {
    Error(StatusCode::FORBIDDEN, "账号或密码错误".into())
}

pub fn forbidden() -> Error {
    Error(StatusCode::FORBIDDEN, "没有访问权限".into())
}
pub fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "记录不存在".into())
}
pub fn id(v: &Value, key: &str) -> Result<Uuid> {
    v[key]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| bad(&format!("缺少有效的 {key}")))
}
pub fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
pub fn required<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    let s = text(v, key).trim();
    if s.is_empty() || s.len() > 20000 {
        Err(bad(&format!("{key} 不能为空或过长")))
    } else {
        Ok(s)
    }
}

#[derive(serde::Deserialize)]
pub struct DirectoryQuery {
    pub page_size: Option<i64>,
    pub offset: Option<i64>,
}

pub fn directory_page(page_size: Option<i64>, offset: Option<i64>) -> Result<(Option<i64>, i64)> {
    let offset = offset.unwrap_or(0);
    if page_size.is_some_and(|size| !(1..=500).contains(&size))
        || !(0..=i64::MAX - 500).contains(&offset)
    {
        return Err(bad("分页参数无效，每页须为 1 至 500 条，偏移量不得为负数"));
    }
    Ok((page_size.map(|size| size + 1), offset))
}

pub fn directory_result<T: serde::Serialize>(
    mut rows: Vec<T>,
    limit: Option<i64>,
    offset: i64,
) -> Value {
    let next_offset = limit.and_then(|limit| {
        if rows.len() as i64 >= limit {
            rows.truncate((limit - 1) as usize);
            Some(offset + (limit - 1))
        } else {
            None
        }
    });
    json!({"items":rows,"next_offset":next_offset})
}

pub fn merge_intervals(
    mut values: Vec<[f64; 2]>,
    ranges: impl IntoIterator<Item = [f64; 2]>,
) -> Vec<[f64; 2]> {
    for next in ranges {
        if next[0].is_finite() && next[1].is_finite() && next[0] >= 0.0 && next[1] > next[0] {
            values.push(next);
        }
    }
    values.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut result: Vec<[f64; 2]> = Vec::new();
    for pair in values {
        if let Some(last) = result.last_mut() {
            if pair[0] <= last[1] {
                last[1] = last[1].max(pair[1]);
                continue;
            }
        }
        result.push(pair);
    }
    result
}

pub fn objective_grade(question: &Value, answer: &Value) -> Option<f64> {
    let points = question["points"].as_f64().unwrap_or(1.0);
    let correct = &question["answer"];
    let matched = match text(question, "type") {
        "single" => answer.is_string() && answer == correct,
        "multiple" => {
            let mut a: Vec<String> = answer
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            let mut b: Vec<String> = correct
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            a.sort();
            a.dedup();
            b.sort();
            b.dedup();
            !a.is_empty() && a == b
        }
        "fill" => {
            let normalize = |s: &str| {
                let mut s = if question["trim"].as_bool().unwrap_or(true) {
                    s.trim().to_owned()
                } else {
                    s.into()
                };
                if question["ignore_case"].as_bool().unwrap_or(false) {
                    s = s.to_lowercase();
                }
                s
            };
            answer.as_str().is_some_and(|s| {
                let answer = normalize(s);
                !answer.is_empty()
                    && correct
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|x| x.as_str().is_some_and(|x| normalize(x) == answer))
            })
        }
        _ => return None,
    };
    Some(if matched { points } else { 0.0 })
}

pub fn public_questions(questions: &Value, reveal: bool) -> Value {
    if reveal {
        return questions.clone();
    }
    Value::Array(
        questions
            .as_array()
            .into_iter()
            .flatten()
            .map(|q| {
                let mut q = q.clone();
                if let Some(o) = q.as_object_mut() {
                    o.retain(|key, _| {
                        [
                            "id",
                            "type",
                            "prompt",
                            "description",
                            "points",
                            "options",
                            "samples",
                            "starter_files",
                            "language",
                            "jdk_target",
                            "runtime_files",
                            "entrypoint",
                            "judge_mode",
                            "exact_output",
                            "time_limit_ms",
                            "memory_limit_mb",
                            "topics",
                            "difficulty",
                            "trim",
                            "ignore_case",
                            "public_junit",
                            "public_junit_classes",
                            "attachments",
                        ]
                        .contains(&key.as_str())
                    });
                    if let Some(options) = o.get_mut("options").and_then(Value::as_array_mut) {
                        for option in options {
                            if let Some(fields) = option.as_object_mut() {
                                fields.retain(|key, _| ["id", "text"].contains(&key.as_str()));
                            }
                        }
                    }
                }
                q
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::{
        directory_page, directory_result, merge_intervals, objective_grade, public_questions,
    };
    use serde_json::json;

    #[test]
    fn directory_pagination_preserves_complete_lists_and_reports_next_offset() {
        assert_eq!(directory_page(None, None).unwrap(), (None, 0));
        assert_eq!(directory_page(Some(2), Some(4)).unwrap(), (Some(3), 4));
        assert_eq!(directory_page(Some(500), None).unwrap(), (Some(501), 0));
        assert!(directory_page(Some(0), None).is_err());
        assert!(directory_page(Some(501), None).is_err());
        assert!(directory_page(None, Some(-1)).is_err());
        assert!(directory_page(Some(500), Some(i64::MAX)).is_err());

        let rows = vec![json!(1), json!(2), json!(3)];
        assert_eq!(
            directory_result(rows.clone(), None, 0),
            json!({"items":[1,2,3],"next_offset":null})
        );
        assert_eq!(
            directory_result(rows.clone(), Some(3), 4),
            json!({"items":[1,2],"next_offset":6})
        );
        assert_eq!(
            directory_result(rows, Some(4), 4),
            json!({"items":[1,2,3],"next_offset":null})
        );
        assert_eq!(
            directory_result(Vec::<serde_json::Value>::new(), Some(3), 10),
            json!({"items":[],"next_offset":null})
        );
    }

    #[test]
    fn merge_intervals_combines_overlapping_and_duplicate_ranges() {
        let merged = merge_intervals(
            vec![[0.0, 2.0], [1.0, 3.0], [4.0, 5.0], [0.0, 2.0]],
            [[3.0, 4.0]],
        );

        assert_eq!(merged, vec![[0.0, 5.0]]);
    }

    #[test]
    fn merge_intervals_ignores_invalid_new_ranges() {
        let initial = vec![[1.0, 2.0]];
        let invalid = [
            [-1.0, 1.0],
            [2.0, 2.0],
            [3.0, 2.0],
            [f64::NAN, 4.0],
            [4.0, f64::INFINITY],
        ];

        for range in invalid {
            assert_eq!(merge_intervals(initial.clone(), [range]), initial);
        }
        assert_eq!(merge_intervals(initial.clone(), invalid), initial);
    }

    #[test]
    fn merge_intervals_combines_a_batch_of_unsorted_ranges() {
        let initial = vec![[1.0, 3.0], [5.0, 6.0], [10.0, 12.0]];
        let additions = [[11.0, 14.0], [3.0, 5.0], [0.0, 2.0], [7.0, 8.0]];
        let expected = vec![[0.0, 6.0], [7.0, 8.0], [10.0, 14.0]];
        assert_eq!(merge_intervals(initial, additions), expected);
    }

    #[test]
    fn objective_grade_scores_single_and_multiple_choice_answers() {
        let single = json!({"type":"single", "answer":"B", "points":2.5});
        assert_eq!(objective_grade(&single, &json!("B")), Some(2.5));
        assert_eq!(objective_grade(&single, &json!("A")), Some(0.0));

        let multiple = json!({"type":"multiple", "answer":["A", "C"], "points":3});
        assert_eq!(
            objective_grade(&multiple, &json!(["C", "A", "A"])),
            Some(3.0)
        );
        assert_eq!(objective_grade(&multiple, &json!(["A"])), Some(0.0));
    }

    #[test]
    fn objective_grade_scores_fill_answers_with_configured_normalization() {
        let question = json!({
            "type":"fill",
            "answer":["Rust", "Cargo"],
            "points":4,
            "trim":true,
            "ignore_case":true
        });

        assert_eq!(objective_grade(&question, &json!(" rust ")), Some(4.0));
        assert_eq!(objective_grade(&question, &json!("Python")), Some(0.0));

        let blank_key = json!({"type":"fill","answer":["  ", "Rust"]});
        assert_eq!(objective_grade(&blank_key, &json!("")), Some(0.0));
        assert_eq!(objective_grade(&blank_key, &json!("  ")), Some(0.0));
        assert_eq!(objective_grade(&blank_key, &json!("Rust")), Some(1.0));
        let exact = json!({"type":"fill","trim":false,"answer":[" "]});
        assert_eq!(objective_grade(&exact, &json!(" ")), Some(1.0));
    }

    #[test]
    fn public_questions_removes_answer_and_test_data_when_hidden() {
        let questions = json!([{
            "id":"q1",
            "answer":"secret",
            "explanation":"private explanation",
            "tests":[{"input":"private"}],
            "junit":"private junit",
            "junit_classes":["HiddenTest"],
            "junit_weights":{"HiddenTest":3},
            "dependencies":["private dependency"],
            "exact_output":true,
            "prompt":"public prompt",
            "attachments":[{"id":"00000000-0000-0000-0000-000000000001","name":"figure.avif","media_type":"image/avif","preview_ready":false}]
        }]);

        let public = public_questions(&questions, false);
        let item = &public[0];
        assert_eq!(item["prompt"], "public prompt");
        assert_eq!(item["exact_output"], true);
        assert_eq!(item["attachments"][0]["name"], "figure.avif");
        for key in [
            "answer",
            "explanation",
            "tests",
            "junit",
            "junit_classes",
            "junit_weights",
            "dependencies",
        ] {
            assert!(item.get(key).is_none(), "{key} should be removed");
        }
        assert_eq!(public_questions(&questions, true), questions);
    }
}

#[cfg(test)]
mod utc_log_day_tests {
    use super::*;

    #[test]
    fn leap_day_uses_utc_half_open_bounds() {
        let dates: UtcLogDays = serde_json::from_value(json!({
            "date_from": "2004-02-29",
            "date_to": "2004-02-29"
        }))
        .unwrap();
        let bounds = dates.bounds().unwrap();
        assert_eq!(
            bounds.from.unwrap().to_rfc3339(),
            "2004-02-29T00:00:00+00:00"
        );
        assert_eq!(
            bounds.until.unwrap().to_rfc3339(),
            "2004-03-01T00:00:00+00:00"
        );
        assert_eq!(
            bounds.sql("r.created_at", 3),
            "r.created_at >= $3::timestamptz AND r.created_at < $4::timestamptz"
        );
    }

    #[test]
    fn only_supplied_bounds_need_a_timestamp_comparison() {
        let dates: UtcLogDays =
            serde_json::from_value(json!({"date_to":"2004-02-29"})).unwrap();
        let bounds = dates.bounds().unwrap();
        assert_eq!(
            bounds.sql("r.created_at", 2),
            "$2::timestamptz IS NULL AND r.created_at < $3::timestamptz"
        );
        let reversed: UtcLogDays = serde_json::from_value(json!({
            "date_from":"2004-03-01",
            "date_to":"2004-02-29"
        }))
        .unwrap();
        assert!(reversed.bounds().is_err());
        assert!(
            serde_json::from_value::<UtcLogDays>(json!({"date_from":"2003-02-29"})).is_err()
        );
    }
}
