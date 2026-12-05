use crate::{
    App,
    domain::{Error, Result, bad},
    teaching,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use uuid::Uuid;

const KINDS: &[&str] = &[
    "knowledge",
    "problem",
    "ability",
    "learning_task",
    "ai_practice",
    "faq",
    "scene",
    "simulation",
    "digital_video",
    "training",
    "resource_task",
    "research",
    "case",
    "application_case",
    "syllabus",
    "teaching_plan",
    "report",
    "teaching_phase",
    "warning_policy",
];

fn normalize_records(value: &Value) -> Result<Vec<Value>> {
    let records = value.as_array().ok_or(bad("建设记录格式无效"))?;
    if records.len() > 2500 {
        return Err(bad("建设记录最多 2500 项"));
    }
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for record in records {
        let kind = record["kind"].as_str().unwrap_or("");
        let title = record["title"].as_str().unwrap_or("").trim();
        let reference = record["reference"].as_str().unwrap_or("").trim();
        let notes = record["notes"].as_str().unwrap_or("").trim();
        if !KINDS.contains(&kind)
            || title.is_empty()
            || title.chars().count() > 200
            || reference.chars().count() > 2000
            || notes.chars().count() > 4000
            || !seen.insert((kind.to_owned(), title.to_lowercase()))
        {
            return Err(bad("建设记录类型、长度或重复名称无效"));
        }
        let level = record["level"].as_str().unwrap_or("understand");
        if kind == "knowledge" && !["know", "understand", "master", "apply"].contains(&level) {
            return Err(bad("知识点掌握层级无效"));
        }
        let mut resources = BTreeSet::new();
        if let Some(ids) = record.get("resource_ids") {
            let ids = ids.as_array().ok_or(bad("关联资源格式无效"))?;
            if ids.len() > 100 {
                return Err(bad("每项最多关联 100 项资源"));
            }
            for value in ids {
                let resource: Uuid = value
                    .as_str()
                    .and_then(|s| s.parse().ok())
                    .ok_or(bad("关联资源编号无效"))?;
                resources.insert(resource);
            }
        }
        let member_id = record["member_id"]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(|v| v.parse::<Uuid>().map_err(|_| bad("教师编号无效")))
            .transpose()?;
        let hours = record["hours"].as_f64().unwrap_or(0.0);
        let characters = record["characters"].as_u64().unwrap_or(0);
        let video_minutes = record["video_minutes"].as_f64().unwrap_or(0.0);
        let threshold = record["threshold"].as_str().unwrap_or("").trim();
        let response_hours = record["response_hours"].as_f64().unwrap_or(0.0);
        let outcome = record["outcome"].as_str().unwrap_or("").trim();
        let phase = record["phase"].as_str().unwrap_or("").trim();
        if !(0.0..=10000.0).contains(&hours)
            || !(0.0..=100000.0).contains(&video_minutes)
            || !(0.0..=8760.0).contains(&response_hours)
            || characters > 10000000
            || outcome.chars().count() > 500
            || threshold.chars().count() > 500
            || (kind == "teaching_phase"
                && !["teach", "learn", "practice", "evaluate"].contains(&phase))
        {
            return Err(bad("建设记录的数值或分类无效"));
        }
        result.push(json!({"kind":kind,"title":title,"reference":reference,"notes":notes,"level":level,"resource_ids":resources,"member_id":member_id,"hours":hours,"outcome":outcome,"characters":characters,"video_minutes":video_minutes,"threshold":threshold,"response_hours":response_hours,"phase":phase}));
    }
    Ok(result)
}

fn metric(
    key: &str,
    label: &str,
    actual: f64,
    target: f64,
    source: &str,
    description: &str,
) -> Value {
    json!({"key":key,"label":label,"actual":actual,"target":target,"source":source,"description":description,"met":target>0.0 && actual>=target})
}

async fn snapshot(app: &App, class: Uuid) -> Result<Value> {
    let profile: Value =
        sqlx::query_scalar("SELECT to_jsonb(p) FROM construction_profiles p WHERE class_id=$1")
            .bind(class)
            .fetch_optional(&app.db)
            .await?
            .unwrap_or(json!({"credits":null,"strict":false,"version":0,"records":[]}));
    let resources: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',i.id,'title',i.title,'kind',i.kind,'collection',c.name,'asset_id',i.asset_id,'duration',CASE WHEN a.state='ready' AND a.recycle_at IS NULL AND jsonb_typeof(a.metadata->'duration')='number' THEN a.metadata->'duration' ELSE NULL END) FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id LEFT JOIN assets a ON a.id=i.asset_id WHERE cc.class_id=$1 AND NOT c.deleted AND NOT i.deleted ORDER BY cc.position,i.position,i.id")
        .bind(class).fetch_all(&app.db).await?;
    let tags: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('topic',topic,'count',count(DISTINCT b.id)) FROM question_bank b CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(b.spec->'topics','[]'::jsonb)) topic WHERE b.class_id=$1 AND b.deleted_at IS NULL GROUP BY topic ORDER BY topic")
        .bind(class).fetch_all(&app.db).await?;
    let counts: BTreeMap<String, u64> = tags
        .iter()
        .filter_map(|t| Some((t["topic"].as_str()?.to_owned(), t["count"].as_u64()?)))
        .collect();
    let resource_ids: BTreeSet<&str> = resources.iter().filter_map(|r| r["id"].as_str()).collect();
    let records = profile["records"].as_array().cloned().unwrap_or_default();
    let count = |kind: &str| {
        records
            .iter()
            .filter(|r| {
                r["kind"] == kind
                    && (kind == "knowledge"
                        || r["reference"].as_str().is_some_and(|s| !s.is_empty()))
            })
            .count() as f64
    };
    let knowledge: Vec<Value> = records.iter().filter(|r|r["kind"]=="knowledge").map(|r| {
        let question_count = counts.get(r["title"].as_str().unwrap_or("")).copied().unwrap_or(0);
        let linked = r["resource_ids"].as_array().into_iter().flatten().filter(|v|v.as_str().is_some_and(|s|resource_ids.contains(s))).count();
        json!({"title":r["title"],"question_count":question_count,"resource_count":linked,"learning_path_registered":r["reference"].as_str().is_some_and(|s|!s.is_empty())})
    }).collect();
    let total = knowledge.len() as f64;
    let questions_met = knowledge
        .iter()
        .filter(|k| k["question_count"].as_u64().unwrap_or(0) >= 3)
        .count() as f64;
    let resources_met = knowledge
        .iter()
        .filter(|k| k["resource_count"].as_u64().unwrap_or(0) > 0)
        .count() as f64;
    let paths_met = knowledge
        .iter()
        .filter(|k| k["learning_path_registered"] == true)
        .count() as f64;
    let mut assets = BTreeSet::new();
    let mut seconds = 0.0;
    let mut unknown = 0;
    for r in resources.iter().filter(|r| r["kind"] == "video") {
        if let Some(asset) = r["asset_id"].as_str() {
            if !assets.insert(asset) {
                continue;
            }
        }
        if let Some(duration) = r["duration"].as_f64().filter(|d| d.is_finite() && *d > 0.0) {
            seconds += duration;
        } else {
            unknown += 1;
        }
    }
    let credits = profile["credits"].as_f64().unwrap_or(0.0);
    let strict = profile["strict"].as_bool().unwrap_or(false);
    let layers = ["knowledge", "problem", "ability"]
        .iter()
        .filter(|k| count(k) > 0.0)
        .count() as f64;
    let mut metrics = vec![
        metric(
            "knowledge",
            "知识点（每学分）",
            total,
            (credits * if strict { 80.0 } else { 50.0 }).ceil(),
            "registry",
            "独立登记的知识点；学分未设置时待配置",
        ),
        metric(
            "course_knowledge",
            "每门课程知识点",
            total,
            100.0,
            "registry",
            "建议 100–200 个；超过 200 个时复核课程规模",
        ),
        metric(
            "question_coverage",
            "至少 3 道题的知识点",
            questions_met,
            total,
            "automatic",
            "按题库中精确匹配的知识点标签统计不同试题",
        ),
        metric(
            "resource_coverage",
            "已关联有效资源的知识点",
            resources_met,
            total,
            "automatic",
            "仅统计本教学班关联且未删除的资源",
        ),
        metric(
            "path_coverage",
            "已登记学习路径的知识点",
            paths_met,
            total,
            "registry",
            "教师登记路径位置；需人工核查路径及解锁规则",
        ),
        metric(
            "layers",
            "已登记的知识、问题、能力类别",
            layers,
            3.0,
            "registry",
            "类别登记情况；图谱关系和可视化需另行核查",
        ),
        metric(
            "problems",
            "基本问题",
            count("problem"),
            5.0,
            "registry",
            "需填写实际问题或图谱位置",
        ),
        metric(
            "tasks",
            "阶梯学习任务",
            count("learning_task"),
            5.0,
            "registry",
            "需填写任务位置；自动解锁需另行核查",
        ),
        metric(
            "practice",
            "AI 实践任务",
            count("ai_practice"),
            5.0,
            "registry",
            "需填写实际任务位置",
        ),
        metric(
            "faq",
            "高频问题及参考答案",
            count("faq"),
            20.0,
            "registry",
            "填写参考答案或问答库位置",
        ),
        metric(
            "video",
            "授课视频（分钟）",
            seconds / 60.0,
            credits * 180.0,
            "automatic",
            "按已就绪视频文件编号去重；未获取时长的视频不计入",
        ),
        metric(
            "scenes",
            "智慧教学场景",
            count("scene") + count("simulation"),
            3.0,
            "registry",
            "需填写实际场景位置",
        ),
        metric(
            "simulation",
            "虚拟仿真实践项目",
            count("simulation"),
            1.0,
            "registry",
            "需填写实际项目位置",
        ),
        metric(
            "cases",
            "典型教学案例",
            count("case"),
            3.0,
            "registry",
            "建议 3–5 个，需填写案例位置",
        ),
        metric(
            "application",
            "典型应用场景案例",
            count("application_case"),
            1.0,
            "registry",
            "需人工核查案例字数及视频时长",
        ),
    ];
    let teachers: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',u.id,'name',u.display_name,'username',u.username) FROM members m JOIN users u ON u.id=m.user_id WHERE m.class_id=$1 AND m.role='teacher' AND m.status='active' ORDER BY u.display_name,u.id")
        .bind(class).fetch_all(&app.db).await?;
    let teacher_ids: BTreeSet<&str> = teachers.iter().filter_map(|v| v["id"].as_str()).collect();
    let team = teachers.len() as f64;
    let training: BTreeSet<&str> = records
        .iter()
        .filter(|r| {
            r["kind"] == "training"
                && r["hours"].as_f64().unwrap_or(0.0) > 0.0
                && r["outcome"].as_str().is_some_and(|s| !s.is_empty())
                && r["reference"].as_str().is_some_and(|s| !s.is_empty())
        })
        .filter_map(|r| r["member_id"].as_str())
        .filter(|id| teacher_ids.contains(id))
        .collect();
    let tasks: BTreeSet<&str> = records
        .iter()
        .filter(|r| {
            r["kind"] == "resource_task" && r["reference"].as_str().is_some_and(|s| !s.is_empty())
        })
        .filter_map(|r| r["member_id"].as_str())
        .filter(|id| teacher_ids.contains(id))
        .collect();
    let phases: BTreeSet<&str> = records
        .iter()
        .filter(|r| {
            r["kind"] == "teaching_phase" && r["reference"].as_str().is_some_and(|s| !s.is_empty())
        })
        .filter_map(|r| r["phase"].as_str())
        .collect();
    let case_met = records
        .iter()
        .filter(|r| {
            r["kind"] == "application_case"
                && r["reference"].as_str().is_some_and(|s| !s.is_empty())
                && r["characters"].as_u64().unwrap_or(0) >= 2000
                && r["video_minutes"].as_f64().unwrap_or(0.0) >= 3.0
        })
        .count() as f64;
    let warning_met = records
        .iter()
        .filter(|r| {
            r["kind"] == "warning_policy"
                && r["reference"].as_str().is_some_and(|s| !s.is_empty())
                && r["threshold"].as_str().is_some_and(|s| !s.is_empty())
                && r["response_hours"].as_f64().unwrap_or(0.0) > 0.0
        })
        .count() as f64;
    let assessment: Value = sqlx::query_scalar("SELECT jsonb_build_object('students',count(*),'evaluated',count(*) FILTER(WHERE EXISTS(SELECT 1 FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE t.user_id=m.user_id AND a.class_id=m.class_id AND a.mode IN ('homework','lab') AND a.published AND NOT a.deleted AND t.status<>'working' AND t.score IS NOT NULL))) FROM members m WHERE m.class_id=$1 AND m.role='student' AND m.status='active'")
        .bind(class).fetch_one(&app.db).await?;
    let ai: Value = sqlx::query_scalar("SELECT jsonb_build_object('conversations',(SELECT count(*) FROM ai_conversations WHERE class_id=$1),'messages',(SELECT count(*) FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id WHERE c.class_id=$1),'users',(SELECT count(DISTINCT user_id) FROM ai_conversations WHERE class_id=$1))")
        .bind(class).fetch_one(&app.db).await?;
    let digital_video_ids: BTreeSet<&str> = records
        .iter()
        .filter(|r| {
            r["kind"] == "digital_video" && r["reference"].as_str().is_some_and(|s| !s.is_empty())
        })
        .flat_map(|r| r["resource_ids"].as_array().into_iter().flatten())
        .filter_map(|v| v.as_str())
        .collect();
    let digital_videos = resources
        .iter()
        .filter(|r| {
            r["kind"] == "video"
                && r["id"]
                    .as_str()
                    .is_some_and(|id| digital_video_ids.contains(id))
        })
        .count();
    metrics.extend([
        metric(
            "teaching_phases",
            "AI 教学环节覆盖",
            phases.len() as f64,
            4.0,
            "registry",
            "按教、学、练、评四类登记应用实例，每类只计一次",
        ),
        metric(
            "application_standard",
            "达到字数与视频时长的典型案例",
            case_met,
            1.0,
            "registry",
            "同一案例须登记至少 2000 字、至少 3 分钟视频及成果位置",
        ),
        metric(
            "warning_policy",
            "已登记预警阈值与响应时限",
            warning_met,
            1.0,
            "registry",
            "须填写实际预警阈值、干预响应小时数与规则位置",
        ),
        metric(
            "assessment_coverage",
            "作业或实验成绩覆盖学生数",
            assessment["evaluated"].as_f64().unwrap_or(0.0),
            assessment["students"].as_f64().unwrap_or(0.0),
            "automatic",
            "当前有效学生中，至少有一项已发布作业或实验的有效成绩",
        ),
        metric(
            "training",
            "已登记培训结果的教师",
            training.len() as f64,
            team,
            "registry",
            "按当前有效教师去重；须填写培训学时、考核结果及材料位置",
        ),
        metric(
            "resource_tasks",
            "已分配资源建设任务的教师",
            tasks.len() as f64,
            team,
            "registry",
            "按当前有效教师去重；须填写具体任务位置",
        ),
        metric(
            "research",
            "教研活动",
            count("research"),
            1.0,
            "registry",
            "登记本次建设周期内的活动",
        ),
        metric(
            "syllabus",
            "教学大纲",
            count("syllabus"),
            1.0,
            "registry",
            "登记实际文档位置",
        ),
        metric(
            "plan",
            "教案",
            count("teaching_plan"),
            1.0,
            "registry",
            "登记实际教案位置",
        ),
        metric(
            "report",
            "学情分析报告",
            count("report"),
            1.0,
            "registry",
            "登记本学期已审核的报告位置",
        ),
    ]);
    Ok(
        json!({"profile":profile,"resources":resources,"tags":tags,"knowledge":knowledge,"metrics":metrics,"unknown_video_count":unknown,"teachers":teachers,"ai":ai,"digital_video_count":digital_videos}),
    )
}

pub async fn read(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    teaching::manager(&app, &headers, class).await?;
    Ok(Json(snapshot(&app, class).await?))
}

pub async fn save(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = teaching::manager(&app, &headers, class).await?;
    let credits = body["credits"]
        .as_f64()
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= 30.0)
        .ok_or(bad("学分必须大于 0 且不超过 30"))?;
    let strict = body["strict"].as_bool().ok_or(bad("建设标准无效"))?;
    let version = body["version"]
        .as_i64()
        .and_then(|v| i32::try_from(v).ok())
        .filter(|v| *v >= 0)
        .ok_or(bad("版本无效"))?;
    let records = normalize_records(&body["records"])?;
    let mut tx = app.db.begin().await?;
    let current: Option<i32> = sqlx::query_scalar(
        "SELECT version FROM construction_profiles WHERE class_id=$1 FOR UPDATE",
    )
    .bind(class)
    .fetch_optional(&mut *tx)
    .await?;
    if current.unwrap_or(0) != version {
        return Err(Error(
            StatusCode::CONFLICT,
            "建设记录已更新，请重新加载".into(),
        ));
    }
    let allowed: BTreeSet<Uuid> = sqlx::query_scalar::<_, Uuid>("SELECT i.id FROM items i JOIN class_collections cc ON cc.collection_id=i.collection_id WHERE cc.class_id=$1 UNION SELECT v.value::uuid FROM construction_profiles p CROSS JOIN LATERAL jsonb_array_elements(p.records) r CROSS JOIN LATERAL jsonb_array_elements_text(r->'resource_ids') v(value) WHERE p.class_id=$1")
        .bind(class).fetch_all(&mut *tx).await?.into_iter().collect();
    let teacher_ids: BTreeSet<Uuid> = sqlx::query_scalar::<_, Uuid>(
        "SELECT user_id FROM members WHERE class_id=$1 AND role='teacher' UNION SELECT (r->>'member_id')::uuid FROM construction_profiles p CROSS JOIN LATERAL jsonb_array_elements(p.records) r WHERE p.class_id=$1 AND r->>'member_id' IS NOT NULL",
    )
    .bind(class)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    for r in &records {
        if r["resource_ids"].as_array().into_iter().flatten().any(|v| {
            v.as_str()
                .and_then(|s| s.parse::<Uuid>().ok())
                .is_none_or(|id| !allowed.contains(&id))
        }) {
            return Err(bad("关联资源不属于本教学班"));
        }
        if r["member_id"]
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .is_some_and(|id| !teacher_ids.contains(&id))
        {
            return Err(bad("关联教师不属于本教学班"));
        }
    }
    let result = if version == 0 {
        sqlx::query("INSERT INTO construction_profiles(class_id,credits,strict,records,updated_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
            .bind(class).bind(credits).bind(strict).bind(json!(records)).bind(user.id).execute(&mut *tx).await?
    } else {
        sqlx::query("UPDATE construction_profiles SET credits=$2,strict=$3,records=$4,updated_by=$5,version=version+1,updated_at=now() WHERE class_id=$1 AND version=$6")
            .bind(class).bind(credits).bind(strict).bind(json!(records)).bind(user.id).bind(version).execute(&mut *tx).await?
    };
    if result.rows_affected() != 1 {
        return Err(Error(
            StatusCode::CONFLICT,
            "建设记录已更新，请重新加载".into(),
        ));
    }
    tx.commit().await?;
    Ok(Json(snapshot(&app, class).await?))
}

#[cfg(test)]
mod tests {
    use super::normalize_records;
    use serde_json::json;

    #[test]
    fn validates_record_kind_and_unique_name() {
        assert!(
            normalize_records(&json!([{"kind":"knowledge","title":"Java","level":"master"}]))
                .is_ok()
        );
        assert!(
            normalize_records(
                &json!([{"kind":"knowledge","title":"Java"},{"kind":"knowledge","title":"java"}])
            )
            .is_err()
        );
        assert!(normalize_records(&json!([{"kind":"invalid","title":"x"}])).is_err());
    }
}
