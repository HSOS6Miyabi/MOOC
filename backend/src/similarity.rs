use crate::{
    App, auth,
    domain::{Result, bad, missing},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::get,
};
use futures_util::TryStreamExt;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet, BinaryHeap},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering as AtomicOrdering},
    },
};
use uuid::Uuid;
pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/assessments/{id}/similarity", get(status).post(enqueue))
}
async fn access(app: &App, user: &auth::User, id: Uuid) -> Result<Uuid> {
    let class: Uuid =
        sqlx::query_scalar("SELECT class_id FROM assessments WHERE id=$1 AND NOT deleted")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or(missing())?;
    auth::class_access(app, user, class, true).await?;
    Ok(class)
}
#[derive(Deserialize)]
struct StatusOptions {
    #[serde(default)]
    summary: bool,
}

async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(options): Query<StatusOptions>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    access(&app, &user, id).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'status',status,'error',error,'result',CASE WHEN $2 THEN NULL ELSE result END,'created_at',created_at,'updated_at',updated_at) FROM jobs WHERE kind='similarity' AND payload->>'assessment_id'=$1 ORDER BY created_at DESC,id DESC LIMIT 10").bind(id.to_string()).bind(options.summary).fetch_all(&app.db).await?;
    Ok(Json(json!({"items":rows})))
}
async fn enqueue(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let class = access(&app, &user, id).await?;
    let threshold = similarity_threshold(&body)?;
    let job = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO jobs(id,kind,payload,owner_id,class_id) VALUES($1,'similarity',$2,$3,$4)",
    )
    .bind(job)
    .bind(json!({"assessment_id":id,"threshold":threshold}))
    .bind(user.id)
    .bind(class)
    .execute(&app.db)
    .await?;
    Ok(Json(json!({"job_id":job})))
}
fn similarity_threshold(body: &Value) -> Result<f64> {
    if !body.is_object() {
        return Err(bad("相似度请求必须为 JSON 对象"));
    }
    let threshold = match body.get("threshold") {
        Some(value) => value.as_f64().ok_or_else(|| bad("相似度阈值必须为数值"))?,
        None => 0.75,
    };
    if !threshold.is_finite() || !(0.3..=1.).contains(&threshold) {
        return Err(bad("相似度阈值应在 0.3 至 1 之间"));
    }
    Ok(threshold)
}

fn java_questions(snapshot: &Value) -> anyhow::Result<Vec<(&str, &Value)>> {
    let questions = snapshot
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("作答试题快照格式无效"))?;
    questions
        .iter()
        .filter(|q| q["type"] == "java")
        .map(|q| {
            let key = q["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or_else(|| anyhow::anyhow!("Java 试题编号无效"))?;
            Ok((key, q))
        })
        .collect()
}

fn tokens(source: &str) -> Vec<String> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    let keywords = "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public record return sealed short static strictfp super switch synchronized this throw throws transient try var void volatile while yield true false null";
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        if c == '"' || c == '\'' {
            let quote = c;
            i += 1;
            while i < chars.len() {
                if chars[i] == '\\' {
                    i = (i + 2).min(chars.len());
                } else if chars[i] == quote {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            out.push("LITERAL".into());
            continue;
        }
        if c.is_alphabetic() || c == '_' || c == '$' {
            let start = i;
            i += 1;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || chars[i] == '_' || chars[i] == '$')
            {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            out.push(if keywords.split_whitespace().any(|k| k == word) {
                word
            } else {
                "IDENTIFIER".into()
            });
            continue;
        }
        if c.is_ascii_digit() {
            i += 1;
            while i < chars.len()
                && (chars[i].is_ascii_alphanumeric() || chars[i] == '.' || chars[i] == '_')
            {
                i += 1;
            }
            out.push("NUMBER".into());
            continue;
        }
        out.push(c.to_string());
        i += 1;
    }
    out
}
fn shingles(tokens: &[String]) -> BTreeSet<String> {
    tokens.windows(7).map(|w| w.join(" ")).collect()
}
fn locations(source: &str, shared: &BTreeSet<String>) -> Vec<Value> {
    let mut ranges: Vec<[usize; 2]> = Vec::new();
    for (index, text) in source.lines().enumerate() {
        let line = index + 1;
        if !shingles(&tokens(text))
            .iter()
            .any(|sequence| shared.contains(sequence))
        {
            continue;
        }
        if let Some(last) = ranges.last_mut() {
            if last[1] + 1 == line {
                last[1] = line;
                continue;
            }
        }
        if ranges.len() == 12 {
            break;
        }
        ranges.push([line, line]);
    }
    ranges
        .into_iter()
        .map(|range| json!({"start_line":range[0],"end_line":range[1]}))
        .collect()
}

type Submission = (Value, BTreeSet<String>, String);

#[derive(Clone, Copy, Debug)]
struct RankedPair {
    left: usize,
    right: usize,
    intersection: usize,
    score: f64,
}

impl Ord for RankedPair {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .score
            .total_cmp(&self.score)
            .then_with(|| self.left.cmp(&other.left))
            .then_with(|| self.right.cmp(&other.right))
    }
}

impl PartialOrd for RankedPair {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for RankedPair {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for RankedPair {}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, AtomicOrdering::Relaxed);
    }
}

fn check_cancelled(cancelled: &AtomicBool) -> anyhow::Result<()> {
    anyhow::ensure!(!cancelled.load(AtomicOrdering::Relaxed), "任务已取消");
    Ok(())
}

fn rank_pairs(
    prepared: &[Submission],
    threshold: f64,
    limit: usize,
    cancelled: &AtomicBool,
) -> anyhow::Result<(usize, Vec<RankedPair>)> {
    let mut groups: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (index, (entry, _, _)) in prepared.iter().enumerate() {
        groups
            .entry(entry["question_id"].as_str().unwrap_or_default())
            .or_default()
            .push(index);
    }
    let mut best = BinaryHeap::with_capacity(limit);
    let mut total = 0;
    for group in groups.values_mut() {
        group.sort_unstable_by_key(|&index| (prepared[index].1.len(), index));
        for (offset, &left_index) in group.iter().enumerate() {
            check_cancelled(cancelled)?;
            let (a, left, _) = &prepared[left_index];
            for &right_index in &group[offset + 1..] {
                check_cancelled(cancelled)?;
                let (b, right, _) = &prepared[right_index];
                // Jaccard similarity cannot exceed the ratio of the smaller
                // set's size to the larger one's size. Subsequent sets are larger.
                if (left.len() as f64 / right.len() as f64) < threshold {
                    break;
                }
                if a["user_id"] == b["user_id"] {
                    continue;
                }
                let (i, j) = (left_index.min(right_index), left_index.max(right_index));
                let intersection = left.intersection(right).count();
                let union = left.len() + right.len() - intersection;
                let score = intersection as f64 / union.max(1) as f64;
                if score < threshold {
                    continue;
                }
                total += 1;
                let pair = RankedPair {
                    left: i,
                    right: j,
                    intersection,
                    score,
                };
                if best.len() < limit {
                    best.push(pair);
                } else if best.peek().is_some_and(|worst| pair < *worst) {
                    best.pop();
                    best.push(pair);
                }
            }
        }
    }
    Ok((total, best.into_sorted_vec()))
}

pub async fn execute(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let id = crate::domain::id(payload, "assessment_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let threshold = similarity_threshold(payload).map_err(|e| anyhow::anyhow!(e.1))?;
    let mut rows=sqlx::query("SELECT t.id,t.user_id,t.questions,t.answers,u.display_name,u.student_no FROM (SELECT DISTINCT ON(user_id) id,user_id,questions,answers FROM attempts WHERE assessment_id=$1 AND status<>'working' ORDER BY user_id,submitted_at DESC NULLS LAST,id DESC) t JOIN users u ON u.id=t.user_id ORDER BY t.user_id").bind(id).fetch(&app.db);
    let mut input = vec![];
    while let Some(row) = rows.try_next().await? {
        let questions: Value = row.get("questions");
        let answers: Value = row.get("answers");
        for (key, q) in java_questions(&questions)? {
            let Some(files) = answers[key]["files"].as_array() else {
                continue;
            };
            let source = files
                .iter()
                .filter_map(|f| f["content"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            if source.len() > 256 * 1024 {
                continue;
            }
            let starter = q["starter_files"]
                .as_array()
                .map(|files| {
                    files
                        .iter()
                        .filter_map(|f| f["content"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            input.push(json!({"attempt_id":row.get::<Uuid,_>("id"),"user_id":row.get::<Uuid,_>("user_id"),"name":row.get::<String,_>("display_name"),"student_no":row.get::<String,_>("student_no"),"question_id":key,"prompt":q["prompt"],"source":source,"starter":starter}));
        }
    }
    drop(rows);
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(cancelled.clone());
    tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let mut prepared = vec![];
        for mut entry in input {
            check_cancelled(&cancelled)?;
            let source_text = entry["source"].as_str().unwrap().to_owned();
            let source_tokens = tokens(&source_text);
            let boilerplate = shingles(&tokens(entry["starter"].as_str().unwrap()));
            let set = shingles(&source_tokens)
                .difference(&boilerplate)
                .cloned()
                .collect::<BTreeSet<_>>();
            entry.as_object_mut().unwrap().remove("source");
            entry.as_object_mut().unwrap().remove("starter");
            if source_tokens.len() >= 50 && set.len() >= 12 {
                prepared.push((entry, set, source_text));
            }
        }
        let (total, ranked) = rank_pairs(&prepared, threshold, 1000, &cancelled)?;
        let mut pairs = Vec::with_capacity(ranked.len());
        for pair in ranked {
            check_cancelled(&cancelled)?;
            let (a, left, left_source) = &prepared[pair.left];
            let (b, right, right_source) = &prepared[pair.right];
            let shared = left.intersection(right).cloned().collect::<BTreeSet<_>>();
            pairs.push(json!({
                "left":a,
                "right":b,
                "similarity":pair.score,
                "shared_sequences":pair.intersection,
                "left_locations":locations(left_source,&shared),
                "right_locations":locations(right_source,&shared)
            }));
        }
        Ok(json!({
            "pairs":pairs,
            "total_pairs":total,
            "submissions":prepared.len(),
            "threshold":threshold,
            "method":"Java token 7-gram Jaccard, excluding starter sequences",
            "interpretation":"相似度和相似代码行位置供教师结合题目与代码独立审阅"
        }))
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn similarity_input_validation() {
        assert_eq!(similarity_threshold(&json!({})).unwrap(), 0.75);
        assert_eq!(
            similarity_threshold(&json!({"threshold": 0.3})).unwrap(),
            0.3
        );
        for value in [
            json!("0.8"),
            json!(null),
            json!(true),
            json!(0.2),
            json!(1.1),
        ] {
            assert!(similarity_threshold(&json!({"threshold": value})).is_err());
        }
        assert!(similarity_threshold(&json!([])).is_err());
        assert!(java_questions(&json!({})).is_err());
        assert!(java_questions(&json!([{"type":"java"}])).is_err());
        assert!(java_questions(&json!([{"type":"java","id":12}])).is_err());
        let snapshot = json!([{"type":"fill","id":"f"},{"type":"java","id":"j"}]);
        let questions = java_questions(&snapshot).unwrap();
        assert_eq!(questions.len(), 1);
        assert_eq!(questions[0].0, "j");
    }

    #[test]
    fn bounded_ranking_counts_all_pairs_and_preserves_exact_order() {
        let set: BTreeSet<String> = (0..20).map(|n| n.to_string()).collect();
        let prepared: Vec<Submission> = (0..60)
            .map(|n| {
                (
                    json!({"user_id":n,"question_id":"q1"}),
                    set.clone(),
                    String::new(),
                )
            })
            .collect();
        let cancelled = AtomicBool::new(false);
        let (total, pairs) = rank_pairs(&prepared, 1.0, 1000, &cancelled).unwrap();
        assert_eq!(total, 1770);
        assert_eq!(pairs.len(), 1000);
        assert_eq!((pairs[0].left, pairs[0].right), (0, 1));
        let expected: Vec<(usize, usize)> = (0..60)
            .flat_map(|i| (i + 1..60).map(move |j| (i, j)))
            .take(1000)
            .collect();
        assert_eq!(
            pairs.iter().map(|p| (p.left, p.right)).collect::<Vec<_>>(),
            expected
        );
        assert!(pairs.iter().all(|p| p.score == 1.0 && p.intersection == 20));
        cancelled.store(true, AtomicOrdering::Relaxed);
        assert!(rank_pairs(&prepared, 1.0, 1000, &cancelled).is_err());
    }

    #[test]
    fn size_ordered_candidates_match_exhaustive_ranking() {
        let prepared: Vec<Submission> = [60, 12, 45, 20, 15, 100, 60, 12, 35, 23]
            .into_iter()
            .enumerate()
            .map(|(i, size)| {
                (
                    json!({"user_id":i % 7,"question_id":format!("q{}", i % 2)}),
                    (i..i + size).map(|n| n.to_string()).collect(),
                    String::new(),
                )
            })
            .collect();
        for threshold in [0.3, 0.5, 0.75, 1.0] {
            let mut expected = Vec::new();
            for (i, (a, left, _)) in prepared.iter().enumerate() {
                for (j, (b, right, _)) in prepared.iter().enumerate().skip(i + 1) {
                    if a["question_id"] != b["question_id"] || a["user_id"] == b["user_id"] {
                        continue;
                    }
                    let intersection = left.intersection(right).count();
                    let score =
                        intersection as f64 / (left.len() + right.len() - intersection) as f64;
                    if score >= threshold {
                        expected.push(RankedPair {
                            left: i,
                            right: j,
                            intersection,
                            score,
                        });
                    }
                }
            }
            expected.sort();
            let (total, ranked) =
                rank_pairs(&prepared, threshold, 3, &AtomicBool::new(false)).unwrap();
            assert_eq!(total, expected.len());
            expected.truncate(3);
            assert!(ranked == expected);
        }
    }

    #[test]
    fn bounded_ranking_prefers_higher_similarity_and_excludes_other_questions() {
        let make = |n, question, count| -> Submission {
            (
                json!({"user_id":n,"question_id":question}),
                (0..count).map(|v: usize| v.to_string()).collect(),
                String::new(),
            )
        };
        let prepared = vec![
            make(0, "q1", 10),
            make(1, "q1", 12),
            make(2, "q1", 12),
            make(3, "q2", 12),
        ];
        let (total, pairs) = rank_pairs(&prepared, 0.5, 1, &AtomicBool::new(false)).unwrap();
        assert_eq!(total, 3);
        assert_eq!((pairs[0].left, pairs[0].right), (1, 2));
        assert_eq!(pairs[0].score, 1.0);
    }
}
