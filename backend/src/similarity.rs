use crate::{
    App, auth,
    domain::{Result, bad, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use serde_json::{Value, json};
use sqlx::Row;
use std::{collections::BTreeSet, sync::Arc};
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
async fn status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    access(&app, &user, id).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'status',status,'error',error,'result',result,'created_at',created_at) FROM jobs WHERE kind='similarity' AND payload->>'assessment_id'=$1 ORDER BY created_at DESC LIMIT 10").bind(id.to_string()).fetch_all(&app.db).await?;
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
    let threshold = body["threshold"].as_f64().unwrap_or(0.75);
    if !threshold.is_finite() || !(0.3..=1.).contains(&threshold) {
        return Err(bad("相似度阈值应在 0.3 至 1 之间"));
    }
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
    let mut hits = Vec::new();
    for (index, line) in source.lines().enumerate() {
        let line_shingles = shingles(&tokens(line));
        if line_shingles
            .iter()
            .any(|sequence| shared.contains(sequence))
        {
            hits.push(index + 1);
        }
    }
    let mut ranges: Vec<[usize; 2]> = Vec::new();
    for line in hits {
        if let Some(last) = ranges.last_mut() {
            if last[1] + 1 == line {
                last[1] = line;
                continue;
            }
        }
        ranges.push([line, line]);
        if ranges.len() >= 12 {
            break;
        }
    }
    ranges
        .into_iter()
        .map(|range| json!({"start_line":range[0],"end_line":range[1]}))
        .collect()
}
pub async fn execute(app: &App, payload: &Value) -> anyhow::Result<Value> {
    let id = crate::domain::id(payload, "assessment_id").map_err(|e| anyhow::anyhow!(e.1))?;
    let rows=sqlx::query("SELECT t.id,t.user_id,t.questions,t.answers,u.display_name,u.student_no FROM (SELECT DISTINCT ON(user_id) * FROM attempts WHERE assessment_id=$1 AND status<>'working' ORDER BY user_id,submitted_at DESC) t JOIN users u ON u.id=t.user_id").bind(id).fetch_all(&app.db).await?;
    let mut input = vec![];
    for row in rows {
        let questions: Value = row.get("questions");
        let answers: Value = row.get("answers");
        for q in questions.as_array().unwrap() {
            if q["type"] != "java" {
                continue;
            }
            let key = q["id"].as_str().unwrap();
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
    let threshold = payload["threshold"].as_f64().unwrap_or(0.75);
    tokio::task::spawn_blocking(move || {
        let mut prepared = vec![];
        for mut entry in input {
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
        let mut pairs = vec![];
        for i in 0..prepared.len() {
            for j in i + 1..prepared.len() {
                let (a, left, left_source) = &prepared[i];
                let (b, right, right_source) = &prepared[j];
                if a["question_id"] != b["question_id"] || a["user_id"] == b["user_id"] {
                    continue;
                }
                let shared = left.intersection(right).cloned().collect::<BTreeSet<_>>();
                let intersection = shared.len();
                let union = left.len() + right.len() - intersection;
                let similarity = intersection as f64 / union.max(1) as f64;
                if similarity >= threshold {
                    pairs.push(json!({
                        "left":a,
                        "right":b,
                        "similarity":similarity,
                        "shared_sequences":intersection,
                        "left_locations":locations(left_source,&shared),
                        "right_locations":locations(right_source,&shared)
                    }));
                }
            }
        }
        pairs.sort_by(|a, b| {
            b["similarity"]
                .as_f64()
                .unwrap()
                .total_cmp(&a["similarity"].as_f64().unwrap())
        });
        let total = pairs.len();
        pairs.truncate(1000);
        json!({
            "pairs":pairs,
            "total_pairs":total,
            "submissions":prepared.len(),
            "threshold":threshold,
            "method":"Java token 7-gram Jaccard, excluding starter sequences",
            "interpretation":"相似度和相似代码行位置供教师结合题目与代码独立审阅"
        })
    })
    .await
    .map_err(Into::into)
}
