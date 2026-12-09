use serde_json::{Value, json};
use std::collections::HashSet;

struct Measure {
    action: &'static str,
    follow_up: &'static str,
}

fn measures(kind: &str) -> [Measure; 2] {
    let (first, second, follow_up) = match kind {
        "inactivity" => (
            "联系学生，核实近期学习安排和资源访问情况，商定下一次学习任务。",
            "与学生约定一次短时辅导，协助其恢复课程学习。",
            "复查最近活动时间和下一次任务完成情况。",
        ),
        "completion" => (
            "核对未完成课程，按照课程顺序安排补学任务。",
            "与学生共同制定分阶段补学计划，提供对应课程资料。",
            "复查已完成课程数及课程完成率。",
        ),
        "activity" => (
            "与学生商定合理的学习时间，检查资源访问情况。",
            "安排短时专题学习任务，结合任务完成情况检查学习过程。",
            "复查统计周期内有效学习时长和任务完成情况。",
        ),
        "grade" => (
            "核对失分题目，讲解相关知识并安排针对性练习。",
            "安排个别辅导，和学生共同分析已评分作答中的错误。",
            "复查后续已评分任务的得分率。",
        ),
        "attendance" => (
            "核实缺勤记录及原因，帮助学生制定后续出勤计划。",
            "与学生讨论到课困难，约定可行的课堂参与安排。",
            "复查后续已结束考勤的出勤情况。",
        ),
        "missed" => (
            "核实缺交情况，确认可补交的任务和提交时间。",
            "与学生逐项梳理待完成的作业或实验，约定提交安排。",
            "复查缺交任务数量及后续提交情况。",
        ),
        "topic" => (
            "针对下列知识点提供复习资料与专项练习。",
            "针对下列知识点安排概念讲解与例题分析，再进行练习。",
            "复查相关知识点的已评分题数和得分率。",
        ),
        _ => unreachable!("diagnoses only returns known risk kinds"),
    };
    [
        Measure {
            action: first,
            follow_up,
        },
        Measure {
            action: second,
            follow_up,
        },
    ]
}

pub fn model_input(risks: &[Value], observation_days: u32) -> Value {
    let candidates: Vec<Value> = risks
        .iter()
        .map(|risk| {
            let kind = risk["kind"].as_str().unwrap();
            let options = measures(kind);
            json!({"kind":kind,"actual":risk["actual"],"threshold":risk["threshold"],"severity":risk["severity"],"choices":{"A":options[0].action,"B":options[1].action}})
        })
        .collect();
    json!({"observation_days":observation_days,"candidates":candidates})
}

// Model output can choose actions and ordering, but cannot supply facts or prose.
fn validated_plan(risks: &[Value], output: &Value) -> Option<Vec<(usize, usize)>> {
    if output.as_object()?.len() != 1 {
        return None;
    }
    let entries = output.get("plan")?.as_array()?;
    if entries.len() != risks.len() {
        return None;
    }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for entry in entries {
        if entry.as_object()?.len() != 2 {
            return None;
        }
        let kind = entry["kind"].as_str()?;
        let index = risks.iter().position(|r| r["kind"] == kind)?;
        if !seen.insert(index) {
            return None;
        }
        let choice = match entry["choice"].as_str()? {
            "A" => 0,
            "B" => 1,
            _ => return None,
        };
        result.push((index, choice));
    }
    Some(result)
}

fn label(kind: &str) -> (&'static str, &'static str) {
    match kind {
        "inactivity" => ("近期未活动", "天"),
        "completion" => ("课程完成率", "%"),
        "activity" => ("有效学习时长", "分钟"),
        "grade" => ("已评分得分率", "%"),
        "attendance" => ("出勤率", "%"),
        "missed" => ("缺交任务数", "项"),
        "topic" => ("薄弱知识点最低得分率", "%"),
        _ => unreachable!("diagnoses only returns known risk kinds"),
    }
}

pub fn render(
    risks: &[Value],
    output: Option<&Value>,
    observation_days: u32,
    notes: &[&str],
) -> Value {
    let selected = output.and_then(|value| validated_plan(risks, value));
    let source = if risks.is_empty() {
        "observed"
    } else if selected.is_some() {
        "model"
    } else {
        "rules"
    };
    let mut plan = selected.unwrap_or_else(|| (0..risks.len()).map(|i| (i, 0)).collect());
    // Stable ordering keeps high-severity risks ahead of moderate ones.
    plan.sort_by_key(|(i, _)| risks[*i]["severity"] != "high");
    let items: Vec<Value> = plan
        .into_iter()
        .map(|(index, choice)| {
            let mut item = risks[index].clone();
            let kind = item["kind"].as_str().unwrap();
            let (name, unit) = label(kind);
            let options = measures(kind);
            item["label"] = json!(name);
            item["unit"] = json!(unit);
            item["choice"] = json!(if choice == 0 { "A" } else { "B" });
            item["suggestion"] = json!(options[choice].action);
            item["follow_up"] = json!(options[choice].follow_up);
            item
        })
        .collect();
    let summary = if items.is_empty() {
        "当前可评估的指标未达到已配置的预警条件，建议继续观察学习进度。"
    } else {
        "以下建议依据当前学情指标和预警条件生成，供教师核实并安排学习支持。"
    };
    let mut lines = vec![summary.to_owned()];
    for item in &items {
        let unit = item["unit"].as_str().unwrap();
        lines.push(format!(
            "{}：当前 {:.2}{}，预警阈值 {:.2}{}。建议：{} 复查：{}",
            item["label"].as_str().unwrap(),
            item["actual"].as_f64().unwrap(),
            unit,
            item["threshold"].as_f64().unwrap(),
            unit,
            item["suggestion"].as_str().unwrap(),
            item["follow_up"].as_str().unwrap()
        ));
        if let Some(topics) = item["topics"].as_array() {
            for topic in topics {
                lines.push(format!(
                    "{}：已评分 {} 题，得分率 {:.2}%。",
                    topic["topic"].as_str().unwrap_or("知识点"),
                    topic["samples"].as_u64().unwrap_or_default(),
                    topic["rate"].as_f64().unwrap_or_default()
                ));
            }
        }
    }
    lines.extend(notes.iter().map(|note| (*note).to_owned()));
    json!({"advice":lines.join("\n"),"summary":summary,"source":source,"items":items,"notes":notes,"observation_days":observation_days})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risks() -> Vec<Value> {
        vec![
            json!({"kind":"completion","actual":45.0,"threshold":60.0,"severity":"moderate"}),
            json!({"kind":"grade","actual":20.0,"threshold":60.0,"severity":"high"}),
        ]
    }

    #[test]
    fn accepts_only_known_choices_and_preserves_exact_facts() {
        let output =
            json!({"plan":[{"kind":"completion","choice":"B"},{"kind":"grade","choice":"B"}]});
        let result = render(&risks(), Some(&output), 30, &[]);
        assert_eq!(result["source"], "model");
        assert_eq!(result["items"][0]["kind"], "grade");
        assert_eq!(result["items"][0]["actual"], 20.0);
        assert_eq!(result["items"][0]["threshold"], 60.0);
        assert_eq!(result["items"][0]["choice"], "B");
        assert_eq!(result["items"][1]["actual"], 45.0);
        assert!(result["advice"].as_str().unwrap().contains("20.00%"));
    }

    #[test]
    fn rejects_duplicate_unknown_missing_and_fabricated_content() {
        for output in [
            json!({"plan":[{"kind":"grade","choice":"A"},{"kind":"grade","choice":"B"}]}),
            json!({"plan":[{"kind":"grade","choice":"A"},{"kind":"missed","choice":"A"}]}),
            json!({"plan":[{"kind":"grade","choice":"A"}]}),
            json!({"plan":[{"kind":"grade","choice":"C"},{"kind":"completion","choice":"A"}]}),
            json!({"plan":[{"kind":"grade","choice":"A","actual":99},{"kind":"completion","choice":"A"}]}),
            json!({"plan":[{"kind":"grade","choice":"A"},{"kind":"completion","choice":"A"}],"summary":"虚构事实"}),
        ] {
            let result = render(&risks(), Some(&output), 30, &[]);
            assert_eq!(result["source"], "rules");
            assert_eq!(result["items"].as_array().unwrap().len(), 2);
            assert_eq!(result["items"][0]["actual"], 20.0);
            assert!(!result["advice"].as_str().unwrap().contains("虚构事实"));
        }
    }

    #[test]
    fn missing_data_is_not_converted_to_a_risk() {
        let result = render(&[], None, 30, &["暂无已评分成绩。"]);
        assert_eq!(result["source"], "observed");
        assert!(result["items"].as_array().unwrap().is_empty());
        assert!(
            result["advice"]
                .as_str()
                .unwrap()
                .contains("暂无已评分成绩")
        );
    }
}
