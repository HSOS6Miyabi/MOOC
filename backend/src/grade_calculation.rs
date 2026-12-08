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
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

const MODES: [&str; 3] = ["homework", "lab", "exam"];

#[derive(Clone, Deserialize, Serialize)]
struct Level {
    minimum: f64,
    label: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct Rules {
    weights: [f64; 3],
    absence: String,
    levels: Vec<Level>,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            weights: [40.0, 20.0, 40.0],
            absence: "zero".into(),
            levels: [
                (90.0, "优秀"),
                (80.0, "良好"),
                (70.0, "中等"),
                (60.0, "及格"),
                (0.0, "不及格"),
            ]
            .into_iter()
            .map(|(minimum, label)| Level {
                minimum,
                label: label.into(),
            })
            .collect(),
        }
    }
}

impl Rules {
    fn validate(&self) -> Result<()> {
        if self
            .weights
            .iter()
            .any(|w| !w.is_finite() || *w < 0.0 || *w > 100.0)
            || (self.weights.iter().sum::<f64>() - 100.0).abs() > 0.000001
        {
            return Err(bad("作业、实验和考试权重之和必须为 100"));
        }
        if !["zero", "exclude"].contains(&self.absence.as_str()) {
            return Err(bad("缺考处理方式无效"));
        }
        if self.levels.is_empty()
            || self.levels.len() > 20
            || self.levels.last().is_none_or(|level| level.minimum != 0.0)
            || self.levels.iter().any(|level| {
                !level.minimum.is_finite()
                    || !(0.0..=100.0).contains(&level.minimum)
                    || level.label.trim().is_empty()
                    || level.label.chars().count() > 20
            })
            || self
                .levels
                .windows(2)
                .any(|pair| pair[0].minimum <= pair[1].minimum)
        {
            return Err(bad("等级下限应严格递减，最后一个等级的下限必须为 0"));
        }
        Ok(())
    }

    fn grade(&self, values: [Option<f64>; 3]) -> Option<f64> {
        let (score, weight) =
            values
                .into_iter()
                .zip(self.weights)
                .fold((0.0, 0.0), |(score, weight), (value, w)| match value {
                    Some(value) => (score + value * w, weight + w),
                    None => (score, weight),
                });
        (weight > 0.0).then(|| (score / weight * 100.0).round() / 100.0)
    }
}

pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/classes/{class}/grade-calculation", get(read).patch(save))
}

async fn rules(app: &App, class: Uuid) -> Result<Rules> {
    let value: Option<Value> =
        sqlx::query_scalar("SELECT rules FROM class_grade_rules WHERE class_id=$1")
            .bind(class)
            .fetch_optional(&app.db)
            .await?;
    value
        .map(|v| serde_json::from_value(v).map_err(|_| bad("成绩规则无效")))
        .transpose()
        .map(|v| v.unwrap_or_default())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum GradeView {
    #[default]
    Page,
    Export,
}

#[derive(Deserialize)]
pub(crate) struct GradeQuery {
    #[serde(default)]
    view: GradeView,
    search: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
}

impl GradeQuery {
    pub(crate) fn parameters(self) -> Result<(String, i64, Option<i64>)> {
        let offset = self.offset.unwrap_or(0);
        let limit = self.limit.unwrap_or(50);
        if offset < 0 || !(1..=200).contains(&limit) {
            return Err(bad("成绩分页参数无效"));
        }
        let search: String = self
            .search
            .unwrap_or_default()
            .trim()
            .chars()
            .take(200)
            .collect();
        let (offset, limit) = match self.view {
            GradeView::Page => (offset, Some(limit)),
            GradeView::Export => (0, None),
        };
        Ok((search, offset, limit))
    }
}

async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(query): Query<GradeQuery>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM classes WHERE id=$1)")
        .bind(class)
        .fetch_one(&app.db)
        .await?;
    if !exists {
        return Err(missing());
    }
    let rules = rules(&app, class).await?;
    let (search, offset, limit) = query.parameters()?;
    let mut data: Value = sqlx::query_scalar(include_str!("grade_calculation.sql"))
        .bind(class)
        .bind(search)
        .bind(offset)
        .bind(limit)
        .fetch_one(&app.db)
        .await?;
    let rows: Vec<Value> =
        serde_json::from_value(data["items"].take()).map_err(anyhow::Error::from)?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|mut row| {
            let mut averages = [None; 3];
            let mut provisional = false;
            let mut summaries = Vec::new();
            for (index, mode) in MODES.iter().enumerate() {
                let entry = row["activities"].as_array().into_iter().flatten().find(|v| v["mode"] == *mode);
                let sum = entry.and_then(|v| v["total"].as_f64()).unwrap_or(0.0);
                let graded = entry.and_then(|v| v["graded"].as_i64()).unwrap_or(0);
                let absent = entry.and_then(|v| v["absent"].as_i64()).unwrap_or(0);
                let pending = entry.and_then(|v| v["pending"].as_i64()).unwrap_or(0);
                let denominator = graded + if rules.absence == "zero" { absent } else { 0 };
                if denominator > 0 {
                    averages[index] = Some(sum / denominator as f64);
                }
                provisional |= rules.weights[index] > 0.0 && (pending > 0 || entry.is_some_and(|v| v["provisional"] == true));
                summaries.push(json!({"mode":mode,"average":averages[index],"graded":graded,"absent":absent,"pending":pending}));
            }
            let score = rules.grade(averages);
            let level = score.and_then(|score| rules.levels.iter().find(|v| score >= v.minimum).map(|v| v.label.clone()));
            row["categories"] = json!(summaries);
            row["score"] = json!(score);
            row["level"] = json!(level);
            row["provisional"] = json!(provisional);
            row.as_object_mut().unwrap().remove("activities");
            row
        })
        .collect();
    Ok(Json(
        json!({"rules":rules,"items":items,"total":data["total"]}),
    ))
}

async fn save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Rules>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    body.validate()?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM classes WHERE id=$1)")
        .bind(class)
        .fetch_one(&app.db)
        .await?;
    if !exists {
        return Err(missing());
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("INSERT INTO class_grade_rules(class_id,rules,updated_by) VALUES($1,$2,$3) ON CONFLICT(class_id) DO UPDATE SET rules=EXCLUDED.rules,updated_by=EXCLUDED.updated_by,updated_at=now()")
        .bind(class).bind(json!(body)).bind(user.id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO audit_log(id,actor_id,class_id,action,details) VALUES($1,$2,$3,'class_grade_rules_updated',$4)")
        .bind(Uuid::new_v4()).bind(user.id).bind(class).bind(json!(body)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"rules":body})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighted_grade_normalizes_available_categories() {
        let rules = Rules::default();
        assert!(rules.validate().is_ok());
        assert_eq!(
            rules.grade([Some(80.0), Some(90.0), Some(100.0)]),
            Some(90.0)
        );
        assert_eq!(rules.grade([Some(80.0), None, Some(100.0)]), Some(90.0));
        assert_eq!(rules.grade([None, None, None]), None);
        assert_eq!(rules.grade([Some(0.0), None, Some(100.0)]), Some(50.0));
    }

    #[test]
    fn rejects_invalid_rules() {
        let mut rules = Rules::default();
        rules.weights = [30.0, 30.0, 30.0];
        assert!(rules.validate().is_err());
        rules.weights = [40.0, 20.0, 40.0];
        rules.levels.reverse();
        assert!(rules.validate().is_err());
    }
}
