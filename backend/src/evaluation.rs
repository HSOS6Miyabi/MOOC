use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::{collections::HashSet, sync::Arc};
use uuid::Uuid;

const SOURCES: [&str; 4] = ["teacher", "self", "peer", "automatic"];
const PARTICIPANT_BATCH_SIZE: usize = 64;

fn peer_assignment_batch(
    participants: &[(Uuid, Uuid)],
    start: usize,
    len: usize,
    peer_count: usize,
) -> (Vec<Uuid>, Vec<Uuid>) {
    let mut reviewers = Vec::with_capacity(len * peer_count);
    let mut targets = Vec::with_capacity(len * peer_count);
    for index in start..start + len {
        for shift in 1..=peer_count {
            reviewers.push(participants[index].0);
            targets.push(participants[(index + shift) % participants.len()].1);
        }
    }
    (reviewers, targets)
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/assessments/{id}/evaluation",
            get(read).patch(save).post(action),
        )
        .route("/assessments/{id}/evaluation/{target}", get(detail))
        .route("/assessments/{id}/evaluation/reviews", post(review))
}

fn defaults() -> Value {
    json!({"state":"draft","version":0,"weights":{"teacher":40,"self":10,"peer":20,"automatic":30},"rubric":["知识与方法","分析与表达","完成质量"],"peer_count":1})
}

fn validate(body: &Value) -> Result<()> {
    let weights = body["weights"].as_object().ok_or(bad("请设置评价权重"))?;
    let mut total = 0u64;
    if weights.len() != SOURCES.len() {
        return Err(bad("必须设置四类评价主体的权重"));
    }
    for key in SOURCES {
        total += weights
            .get(key)
            .and_then(Value::as_u64)
            .filter(|v| *v <= 100)
            .ok_or(bad("权重必须为 0 至 100 的整数"))?;
    }
    if total != 100 {
        return Err(bad("评价权重之和必须为 100%"));
    }
    let rubric = body["rubric"].as_array().ok_or(bad("请设置评价标准"))?;
    let mut names = HashSet::new();
    if rubric.is_empty() || rubric.len() > 10 {
        return Err(bad("请设置 1 至 10 项评价标准"));
    }
    for criterion in rubric {
        let name = criterion.as_str().ok_or(bad("评价标准格式无效"))?;
        if name.trim().is_empty() || name.chars().count() > 100 || !names.insert(name.trim()) {
            return Err(bad("评价标准必须非空、互不重复且不超过 100 个字符"));
        }
    }
    if !body["peer_count"]
        .as_i64()
        .is_some_and(|v| (1..=5).contains(&v))
    {
        return Err(bad("每人互评份数必须为 1 至 5"));
    }
    Ok(())
}

async fn access(
    app: &App,
    user: &auth::User,
    id: Uuid,
    manage: bool,
) -> Result<sqlx::postgres::PgRow> {
    let row = sqlx::query(
        "SELECT * FROM assessments WHERE id=$1 AND NOT deleted AND mode IN ('homework','lab')",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?
    .ok_or(missing())?;
    auth::class_access(app, user, row.get("class_id"), manage).await?;
    if !row.get::<bool, _>("published")
        && auth::class_access(app, user, row.get("class_id"), true)
            .await
            .is_err()
    {
        return Err(missing());
    }
    Ok(row)
}

async fn policy(connection: &mut PgConnection, id: Uuid, lock: bool) -> Result<Option<Value>> {
    let statement = if lock {
        "SELECT to_jsonb(p) FROM evaluation_policies p WHERE assessment_id=$1 FOR UPDATE"
    } else {
        "SELECT to_jsonb(p) FROM evaluation_policies p WHERE assessment_id=$1"
    };
    Ok(sqlx::query_scalar(statement)
        .bind(id)
        .fetch_optional(connection)
        .await?)
}

async fn summaries(connection: &mut PgConnection, id: Uuid) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar(include_str!("evaluation_summaries.sql"))
        .bind(id)
        .fetch_all(connection)
        .await?)
}

fn rounded(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn calculated(weights: &Value, row: &Value, missing_zero: bool) -> Value {
    let mut scores = json!({});
    let mut missing = Vec::new();
    let mut total = 0.0;
    let expected = row["peer_expected"].as_u64().unwrap_or(0);
    let received = row["peer_received"].as_u64().unwrap_or(0);
    for kind in SOURCES {
        let weight = weights[kind].as_f64().unwrap_or(0.0);
        let mut score = row[kind].as_f64();
        if kind == "peer" && expected > received {
            if missing_zero && expected > 0 {
                score = Some(score.unwrap_or(0.0) * received as f64 / expected as f64);
            } else {
                score = None;
            }
            if weight > 0.0 {
                missing.push(kind);
            }
        } else if weight > 0.0 && score.is_none() {
            missing.push(kind);
        }
        if missing_zero && weight > 0.0 && score.is_none() {
            score = Some(0.0);
        }
        if let Some(value) = score {
            scores[kind] = json!(rounded(value));
        } else {
            scores[kind] = Value::Null;
        }
        total += weight * score.unwrap_or(0.0) / 100.0;
    }
    json!({"scores":scores,"missing":missing,"peer_received":received,"peer_expected":expected,"final_score":if missing.is_empty()||missing_zero{Some(rounded(total))}else{None},"missing_as_zero":missing_zero&&!missing.is_empty()})
}

fn automatic_score(questions: &Value, answers: &Value, grading: &Value) -> Option<f64> {
    let mut maximum = 0.0;
    let mut score = 0.0;
    for question in questions.as_array()? {
        let key = question["id"].as_str()?;
        let points = question["points"].as_f64().unwrap_or(1.0);
        let answer = &answers[key];
        if let Some(value) = crate::domain::objective_grade(question, answer) {
            maximum += points;
            score += value;
        } else if question["type"] == "java" {
            maximum += points;
            if grading[key]["status"] != "graded" || grading[key]["manual_override"] == true {
                return None;
            }
            score += grading[key]["score"].as_f64()?;
        }
    }
    (maximum > 0.0).then(|| rounded((score / maximum * 100.0).clamp(0.0, 100.0)))
}

async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let assessment = access(&app, &user, id, false).await?;
    let class: Uuid = assessment.get("class_id");
    let manager = auth::class_access(&app, &user, class, true).await.is_ok();
    let mut connection = app.db.acquire().await?;
    let value = policy(&mut connection, id, false)
        .await?
        .unwrap_or_else(defaults);
    if manager {
        let rows = summaries(&mut connection, id).await?;
        let items: Vec<Value> = rows
            .into_iter()
            .map(|mut row| {
                if row["result"].is_null() {
                    row["result"] = calculated(&value["weights"], &row, false);
                }
                row
            })
            .collect();
        let eligible: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM members WHERE class_id=$1 AND role='student' AND status='active'",
        )
        .bind(class)
        .fetch_one(&mut *connection)
        .await?;
        return Ok(Json(
            json!({"policy":value,"can_manage":true,"eligible":eligible,"items":items}),
        ));
    }
    if value["state"] == "draft" {
        return Ok(Json(
            json!({"policy":{"state":"unavailable"},"can_manage":false,"items":[]}),
        ));
    }
    let items:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('target_id',p.attempt_id,'kind','self','completed',EXISTS(SELECT 1 FROM evaluation_reviews r WHERE r.assessment_id=$1 AND r.target_id=p.attempt_id AND r.kind='self' AND r.reviewer_id=$2),'result',CASE WHEN ep.state='published' THEN p.result ELSE NULL END) FROM evaluation_participants p JOIN evaluation_policies ep ON ep.assessment_id=p.assessment_id WHERE p.assessment_id=$1 AND p.user_id=$2 UNION ALL SELECT jsonb_build_object('target_id',a.target_id,'kind','peer','completed',EXISTS(SELECT 1 FROM evaluation_reviews r WHERE r.assessment_id=$1 AND r.target_id=a.target_id AND r.kind='peer' AND r.reviewer_id=$2)) FROM evaluation_assignments a WHERE a.assessment_id=$1 AND a.reviewer_id=$2").bind(id).bind(user.id).fetch_all(&mut *connection).await?;
    let feedback: Vec<Value> = if value["state"] == "published" {
        sqlx::query_scalar("SELECT jsonb_build_object('kind',r.kind,'comment',r.comment) FROM evaluation_reviews r JOIN evaluation_participants p ON p.assessment_id=r.assessment_id AND p.attempt_id=r.target_id WHERE p.assessment_id=$1 AND p.user_id=$2 AND r.comment<>'' ORDER BY r.kind,r.updated_at").bind(id).bind(user.id).fetch_all(&mut *connection).await?
    } else {
        vec![]
    };
    Ok(Json(
        json!({"policy":value,"can_manage":false,"items":items,"feedback":feedback}),
    ))
}

async fn save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    access(&app, &user, id, true).await?;
    validate(&body)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT id FROM assessments WHERE id=$1 FOR UPDATE")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let existing = policy(&mut tx, id, true).await?.unwrap_or_else(defaults);
    if existing["state"] != "draft" || existing["version"] != body["version"] {
        return Err(Error(
            StatusCode::CONFLICT,
            "评价设置已变化或已经开放，请刷新后查看".into(),
        ));
    }
    let rubric: Vec<&str> = body["rubric"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().trim())
        .collect();
    sqlx::query("INSERT INTO evaluation_policies(assessment_id,weights,rubric,peer_count) VALUES($1,$2,$3,$4) ON CONFLICT(assessment_id) DO UPDATE SET weights=$2,rubric=$3,peer_count=$4,version=evaluation_policies.version+1").bind(id).bind(&body["weights"]).bind(json!(rubric)).bind(body["peer_count"].as_i64().unwrap() as i32).execute(&mut *tx).await?;
    tx.commit().await?;
    read(State(app), headers, Path(id)).await
}

async fn action(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let assessment = access(&app, &user, id, true).await?;
    let class: Uuid = assessment.get("class_id");
    let mut tx = app.db.begin().await?;
    let assessment = sqlx::query("SELECT * FROM assessments WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let value = policy(&mut tx, id, true)
        .await?
        .ok_or(bad("请先保存评价设置"))?;
    if body["version"] != value["version"] {
        return Err(Error(
            StatusCode::CONFLICT,
            "评价状态已变化，请刷新后重试".into(),
        ));
    }
    let action = body["action"].as_str().unwrap_or("");
    match action {
        "open" if value["state"] == "draft" => {
            if !assessment.get::<bool, _>("published")
                || assessment.get::<bool, _>("deleted")
                || assessment.get::<String, _>("mode") == "exam"
            {
                return Err(bad("仅支持已发布的作业或实验"));
            }
            let config: Value = assessment.get("config");
            let deadline = if config["allow_late"] == true {
                crate::assessment::timestamp(&config, "late_until")?
            } else {
                crate::assessment::timestamp(&config, "closes_at")?
            };
            if deadline.is_none_or(|deadline| deadline > Utc::now()) {
                return Err(bad("请在作业截止（含迟交截止）后开放评价"));
            }
            let active: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM attempts WHERE assessment_id=$1 AND status='working')",
            )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            if active {
                return Err(bad("仍有未提交的作答，请等待系统提交后重试"));
            }
            let rows=sqlx::query("SELECT DISTINCT ON(t.user_id) t.* FROM attempts t JOIN members m ON m.class_id=$2 AND m.user_id=t.user_id AND m.role='student' AND m.status='active' WHERE t.assessment_id=$1 AND t.submitted_at IS NOT NULL AND t.status<>'working' ORDER BY t.user_id,t.submitted_at DESC,t.id DESC").bind(id).bind(class).fetch_all(&mut *tx).await?;
            if rows.is_empty() {
                return Err(bad("没有可评价的学生提交记录"));
            }
            let peer_count = if value["weights"]["peer"].as_u64().unwrap_or(0) > 0 {
                value["peer_count"].as_u64().unwrap_or(1) as usize
            } else {
                0
            };
            if rows.len() <= peer_count {
                return Err(bad("提交人数不足，请减少每人互评份数或关闭互评"));
            }
            let mut participants = Vec::with_capacity(rows.len());
            let mut rows = rows.into_iter();
            loop {
                let batch: Vec<_> = rows.by_ref().take(PARTICIPANT_BATCH_SIZE).collect();
                if batch.is_empty() {
                    break;
                }
                let mut records = Vec::with_capacity(batch.len());
                for row in batch {
                    let attempt: Uuid = row.get("id");
                    let student: Uuid = row.get("user_id");
                    let questions: Value = row.get("questions");
                    let answers: Value = row.get("answers");
                    let grading: Value = row.get("grading");
                    let automatic = automatic_score(&questions, &answers, &grading);
                    if value["weights"]["automatic"].as_u64().unwrap_or(0) > 0
                        && automatic.is_none()
                    {
                        return Err(bad(
                            "存在未完成或不适用的智能评分，请等待自动评分完成，或调整自动评价权重",
                        ));
                    }
                    let submission = json!({"questions":crate::domain::public_questions(&questions,false),"answers":answers});
                    records.push(json!({"attempt_id":attempt,"user_id":student,"submission":submission,"automatic_score":automatic}));
                    participants.push((student, attempt));
                }
                sqlx::query("INSERT INTO evaluation_participants(assessment_id,attempt_id,user_id,submission,automatic_score) SELECT $1,p.attempt_id,p.user_id,p.submission,p.automatic_score FROM jsonb_to_recordset($2::jsonb) AS p(attempt_id uuid,user_id uuid,submission jsonb,automatic_score double precision)")
                    .bind(id).bind(Value::Array(records)).execute(&mut *tx).await?;
            }
            if peer_count > 0 {
                for (batch_index, batch) in participants.chunks(PARTICIPANT_BATCH_SIZE).enumerate()
                {
                    let (reviewers, targets) = peer_assignment_batch(
                        &participants,
                        batch_index * PARTICIPANT_BATCH_SIZE,
                        batch.len(),
                        peer_count,
                    );
                    sqlx::query("INSERT INTO evaluation_assignments(assessment_id,reviewer_id,target_id) SELECT $1,p.reviewer_id,p.target_id FROM unnest($2::uuid[],$3::uuid[]) AS p(reviewer_id,target_id)")
                        .bind(id).bind(&reviewers).bind(&targets).execute(&mut *tx).await?;
                }
            }
            sqlx::query("UPDATE evaluation_policies SET state='open',version=version+1,opened_at=now() WHERE assessment_id=$1").bind(id).execute(&mut *tx).await?;
        }
        "reset" if value["state"] == "open" && body["confirmed"] == true => {
            sqlx::query("DELETE FROM evaluation_participants WHERE assessment_id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE evaluation_policies SET state='draft',version=version+1,opened_at=NULL WHERE assessment_id=$1").bind(id).execute(&mut *tx).await?;
        }
        "publish" if value["state"] == "open" => {
            let zero = body["missing_as_zero"] == true;
            let rows = summaries(&mut tx, id).await?;
            for batch in rows.chunks(PARTICIPANT_BATCH_SIZE) {
                let mut records = Vec::with_capacity(batch.len());
                for row in batch {
                    let result = calculated(&value["weights"], row, zero);
                    if result["final_score"].is_null() {
                        return Err(bad(
                            "仍有未完成的评价，请完成评价后发布，或明确选择缺失评价按零分处理",
                        ));
                    }
                    records.push(
                        json!({"attempt_id":crate::domain::id(row,"target_id")?,"result":result}),
                    );
                }
                sqlx::query("UPDATE evaluation_participants p SET result=x.result FROM jsonb_to_recordset($2::jsonb) AS x(attempt_id uuid,result jsonb) WHERE p.assessment_id=$1 AND p.attempt_id=x.attempt_id")
                    .bind(id).bind(Value::Array(records)).execute(&mut *tx).await?;
            }
            sqlx::query("UPDATE evaluation_policies SET state='published',version=version+1,published_at=now() WHERE assessment_id=$1").bind(id).execute(&mut *tx).await?;
        }
        _ => return Err(bad("当前评价状态不支持此操作")),
    }
    sqlx::query(
        "INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(class)
    .bind(format!("evaluation_{action}"))
    .bind(json!({"assessment_id":id,"missing_as_zero":body["missing_as_zero"]==true}))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    read(State(app), headers, Path(id)).await
}

async fn role(
    connection: &mut PgConnection,
    id: Uuid,
    target: Uuid,
    user: Uuid,
    manager: bool,
) -> Result<&'static str> {
    let owner: Uuid = sqlx::query_scalar(
        "SELECT user_id FROM evaluation_participants WHERE assessment_id=$1 AND attempt_id=$2",
    )
    .bind(id)
    .bind(target)
    .fetch_optional(&mut *connection)
    .await?
    .ok_or(missing())?;
    if manager {
        return Ok("teacher");
    }
    if owner == user {
        return Ok("self");
    }
    let assigned:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM evaluation_assignments WHERE assessment_id=$1 AND reviewer_id=$2 AND target_id=$3)").bind(id).bind(user).bind(target).fetch_one(&mut *connection).await?;
    if assigned {
        Ok("peer")
    } else {
        Err(forbidden())
    }
}

async fn detail(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((id, target)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let assessment = access(&app, &user, id, false).await?;
    let manager = auth::class_access(&app, &user, assessment.get("class_id"), true)
        .await
        .is_ok();
    let mut connection = app.db.acquire().await?;
    let value = policy(&mut connection, id, false).await?.ok_or(missing())?;
    let kind = role(&mut connection, id, target, user.id, manager).await?;
    if value["state"] == "draft" {
        return Err(missing());
    }
    let submission: Value = sqlx::query_scalar(
        "SELECT submission FROM evaluation_participants WHERE assessment_id=$1 AND attempt_id=$2",
    )
    .bind(id)
    .bind(target)
    .fetch_one(&mut *connection)
    .await?;
    let previous:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('scores',scores,'comment',comment,'score',score) FROM evaluation_reviews WHERE assessment_id=$1 AND target_id=$2 AND kind=$3 AND ($3='teacher' OR reviewer_id=$4)").bind(id).bind(target).bind(kind).bind(user.id).fetch_optional(&mut *connection).await?;
    let editable = !manager
        || crate::rbac::legacy_manager(&app, user.id, assessment.get("class_id")).await?
        || (crate::rbac::browser()
            && sqlx::query_scalar::<_, bool>(
                "SELECT authorization_class($1,'class.evaluation.write',$2)",
            )
            .bind(user.id)
            .bind(assessment.get::<Uuid, _>("class_id"))
            .fetch_one(&app.db)
            .await?);
    Ok(Json(
        json!({"submission":submission,"kind":kind,"previous":previous,"rubric":value["rubric"],"editable":editable&&value["state"]=="open"&&value["weights"][kind].as_u64().unwrap_or(0)>0}),
    ))
}

async fn review(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let assessment = access(&app, &user, id, false).await?;
    let manager = auth::class_access(&app, &user, assessment.get("class_id"), true)
        .await
        .is_ok();
    let target = crate::domain::id(&body, "target_id")?;
    let mut tx = app.db.begin().await?;
    let value = policy(&mut tx, id, true).await?.ok_or(missing())?;
    let kind = role(&mut tx, id, target, user.id, manager).await?;
    if value["state"] != "open" || value["weights"][kind].as_u64().unwrap_or(0) == 0 {
        return Err(bad("当前评价不可提交"));
    }
    let scores = body["scores"].as_array().ok_or(bad("请填写各项评分"))?;
    let rubric = value["rubric"].as_array().ok_or(bad("评价标准无效"))?;
    if scores.len() != rubric.len() || scores.is_empty() {
        return Err(bad("请完成所有评价标准的评分"));
    }
    let mut total = 0.0;
    for score in scores {
        total += score
            .as_f64()
            .filter(|s| s.is_finite() && (0.0..=100.0).contains(s))
            .ok_or(bad("每项评分必须在 0 至 100 分之间"))?;
    }
    let score = rounded(total / scores.len() as f64);
    let comment = body["comment"].as_str().unwrap_or("").trim();
    if comment.chars().count() > 2000 {
        return Err(bad("评价意见最多 2000 个字符"));
    }
    if kind == "teacher" {
        sqlx::query("DELETE FROM evaluation_reviews WHERE assessment_id=$1 AND target_id=$2 AND kind='teacher'").bind(id).bind(target).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO evaluation_reviews(assessment_id,target_id,reviewer_id,kind,scores,score,comment) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(assessment_id,target_id,kind,reviewer_id) DO UPDATE SET scores=$5,score=$6,comment=$7,updated_at=now()").bind(id).bind(target).bind(user.id).bind(kind).bind(&body["scores"]).bind(score).bind(comment).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"score":score,"kind":kind})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_assignments_preserve_order_across_batches() {
        for size in [6, 64, 65, 129, 1000] {
            let participants: Vec<_> = (0..size)
                .map(|i| {
                    (
                        Uuid::from_u128(i as u128 + 1),
                        Uuid::from_u128(i as u128 + 2000),
                    )
                })
                .collect();
            for peer_count in [0, 1, 5] {
                let mut actual = Vec::new();
                for (index, batch) in participants.chunks(PARTICIPANT_BATCH_SIZE).enumerate() {
                    let (reviewers, targets) = peer_assignment_batch(
                        &participants,
                        index * PARTICIPANT_BATCH_SIZE,
                        batch.len(),
                        peer_count,
                    );
                    assert_eq!(reviewers.len(), targets.len());
                    actual.extend(reviewers.into_iter().zip(targets));
                }
                let mut expected = Vec::new();
                for (index, (reviewer, _)) in participants.iter().enumerate() {
                    for shift in 1..=peer_count {
                        expected.push((*reviewer, participants[(index + shift) % size].1));
                    }
                }
                assert_eq!(actual, expected);
            }
        }
    }

    #[test]
    fn calculation_preserves_weights_and_missing_reviews() {
        let weights = json!({"teacher":40,"self":10,"peer":20,"automatic":30});
        let row = json!({"teacher":90,"self":80,"peer":70,"automatic":100,"peer_expected":2,"peer_received":2});
        assert_eq!(calculated(&weights, &row, false)["final_score"], 88.0);
        let mut partial = row;
        partial["peer_received"] = json!(1);
        assert!(calculated(&weights, &partial, false)["final_score"].is_null());
        assert_eq!(calculated(&weights, &partial, true)["final_score"], 81.0);
        assert!(validate(&defaults()).is_ok());
    }
}
