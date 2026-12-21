use crate::{
    App, auth,
    domain::{Result, bad, forbidden, id, missing, required},
    local_accounts::audit,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/course-templates", get(list).post(create))
        .route(
            "/course-templates/{id}",
            axum::routing::patch(update).delete(remove),
        )
        .route("/course-templates/{id}/instantiate", post(instantiate))
}

async fn staff(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if !matches!(user.platform_role.as_str(), "admin" | "teacher") {
        return Err(forbidden());
    }
    Ok(user)
}

fn optional_bool(body: &Value, key: &str) -> Result<Option<bool>> {
    if !body.is_object() {
        return Err(bad("模板参数必须为 JSON 对象"));
    }
    body.get(key)
        .map(|value| value.as_bool().ok_or_else(|| bad("模板开关必须为布尔值")))
        .transpose()
}

fn optional_text<'a>(body: &'a Value, key: &str) -> Result<Option<&'a str>> {
    if !body.is_object() {
        return Err(bad("模板参数必须为 JSON 对象"));
    }
    body.get(key)
        .map(|value| {
            value
                .as_str()
                .filter(|s| !s.contains('\0'))
                .ok_or_else(|| bad("模板名称及说明必须为字符串"))
        })
        .transpose()
}

const SUMMARY: &str = "jsonb_build_object('id',t.id,'name',t.name,'description',t.description,'owner_id',t.owner_id,'owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'shared',t.shared,'archived',t.archived,'created_at',t.created_at,'updated_at',t.updated_at,'collections',jsonb_array_length(t.snapshot->'collections'),'items',COALESCE((SELECT sum(jsonb_array_length(c->'items')) FROM jsonb_array_elements(t.snapshot->'collections') c),0),'questions',jsonb_array_length(t.snapshot->'questions'),'assessments',jsonb_array_length(t.snapshot->'assessments'),'faq',jsonb_array_length(t.snapshot->'faq'))";

async fn list(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = staff(&app, &headers).await?;
    let query = format!(
        "SELECT {SUMMARY} FROM course_templates t JOIN users u ON u.id=t.owner_id WHERE $2 OR t.owner_id=$1 OR (t.shared AND NOT t.archived) ORDER BY t.updated_at DESC,t.id"
    );
    let items: Vec<Value> = sqlx::query_scalar(&query)
        .bind(user.id)
        .bind(user.platform_role == "admin")
        .fetch_all(&app.db)
        .await?;
    Ok(Json(json!({"items":items})))
}

async fn create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = staff(&app, &headers).await?;
    let class = id(&body, "class_id")?;
    auth::class_access(&app, &user, class, true).await?;
    let name = required(&body, "name")?;
    let description = optional_text(&body, "description")?.unwrap_or("");
    let shared = optional_bool(&body, "shared")?.unwrap_or(false);
    if name.contains('\0') || name.chars().count() > 200 || description.chars().count() > 4000 {
        return Err(bad("模板名称或说明过长"));
    }
    if shared && user.platform_role != "admin" {
        return Err(forbidden());
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let allowed: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM classes WHERE id=$1 AND deleted_at IS NULL) AND ($3 OR EXISTS(SELECT 1 FROM members WHERE class_id=$1 AND user_id=$2 AND role='teacher' AND status='active')) AND NOT EXISTS(SELECT 1 FROM class_collections cc JOIN collections c ON c.id=cc.collection_id WHERE cc.class_id=$1 AND NOT c.deleted AND NOT ($3 OR c.owner_id=$2 OR EXISTS(SELECT 1 FROM collaborators x WHERE x.collection_id=c.id AND x.user_id=$2)))")
        .bind(class).bind(user.id).bind(user.platform_role=="admin").fetch_one(&mut *tx).await?;
    if !allowed {
        return Err(bad("制作模板需要教学班及全部所含课程集、资料集的管理权限"));
    }
    let snapshot: Value = sqlx::query_scalar(include_str!("course_template_snapshot.sql"))
        .bind(class)
        .fetch_one(&mut *tx)
        .await?;
    if shared
        && snapshot["collections"]
            .as_array()
            .is_some_and(|items| items.iter().any(|c| c["exclusive"] == true))
    {
        return Err(bad("包含课程专属集合的模板只能私有使用"));
    }
    if snapshot.to_string().len() > 32 * 1024 * 1024 {
        return Err(bad("模板内容过大，请减少课程或题目数量"));
    }
    let template = Uuid::new_v4();
    sqlx::query("INSERT INTO course_templates(id,owner_id,name,description,shared,snapshot) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(template).bind(user.id).bind(name).bind(description).bind(shared).bind(&snapshot).execute(&mut *tx).await?;
    // Keep every attachment referenced by the immutable template until the template is removed.
    let references: Vec<Uuid> = sqlx::query_scalar("WITH snapshot AS (SELECT $1::jsonb AS v), items AS (SELECT i FROM snapshot s CROSS JOIN LATERAL jsonb_array_elements(s.v->'collections') c CROSS JOIN LATERAL jsonb_array_elements(c->'items') i), refs AS (SELECT retention_uuid(i->>'asset_id') AS id FROM items UNION SELECT retention_uuid(i->>'subtitle_asset_id') FROM items UNION SELECT a.id FROM items CROSS JOIN LATERAL learning_block_asset_ids(i->'blocks') a(id) UNION SELECT retention_uuid(x) FROM items CROSS JOIN LATERAL jsonb_array_elements_text(i->'images') x UNION SELECT r.id FROM snapshot s CROSS JOIN LATERAL retention_question_assets(s.v->'questions') r(id) UNION SELECT r.id FROM snapshot s CROSS JOIN LATERAL jsonb_array_elements(s.v->'assessments') a CROSS JOIN LATERAL retention_question_assets(a->'questions') r(id) UNION SELECT r.id FROM snapshot s CROSS JOIN LATERAL retention_link_assets(s.v::text) r(id)) SELECT DISTINCT id FROM refs WHERE id IS NOT NULL")
        .bind(&snapshot).fetch_all(&mut *tx).await?;
    if !references.is_empty() {
        let available: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM assets WHERE id=ANY($1) AND recycle_at IS NULL ORDER BY id FOR SHARE",
        )
        .bind(&references)
        .fetch_all(&mut *tx)
        .await?;
        if available.len() != references.len() {
            return Err(bad("模板包含已删除或不可用的附件"));
        }
        sqlx::query("INSERT INTO course_template_assets(template_id,asset_id) SELECT $1,id FROM unnest($2::uuid[]) AS a(id)")
            .bind(template)
            .bind(&available)
            .execute(&mut *tx)
            .await?;
    }
    audit(
        &mut tx,
        user.id,
        "course_template_created",
        json!({"template_id":template,"class_id":class}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":template})))
}

async fn update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(template): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = staff(&app, &headers).await?;
    let name = optional_text(&body, "name")?;
    let description = optional_text(&body, "description")?;
    let shared = optional_bool(&body, "shared")?;
    let archived = optional_bool(&body, "archived")?;
    if name.is_none() && description.is_none() && shared.is_none() && archived.is_none() {
        return Err(bad("请指定需要修改的模板字段"));
    }
    let mut tx = app.db.begin().await?;
    if name.is_some_and(|n| n.trim().is_empty() || n.chars().count() > 200)
        || description.is_some_and(|d| d.chars().count() > 4000)
    {
        return Err(bad("模板名称或说明无效"));
    }
    if shared == Some(true) && user.platform_role != "admin" {
        return Err(forbidden());
    }
    if shared == Some(true) {
        let exclusive: bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM course_templates WHERE id=$1 AND (owner_id=$2 OR $3) AND jsonb_path_exists(snapshot,'$.collections[*] ? (@.exclusive == true)'))")
            .bind(template).bind(user.id).bind(user.platform_role=="admin").fetch_one(&mut *tx).await?;
        if exclusive {
            return Err(bad("包含课程专属集合的模板只能私有使用"));
        }
    }
    let changed = sqlx::query("UPDATE course_templates SET name=COALESCE($3,name),description=COALESCE($4,description),shared=COALESCE($5,shared),archived=COALESCE($6,archived),updated_at=now() WHERE id=$1 AND (owner_id=$2 OR $7)")
        .bind(template).bind(user.id).bind(name.map(str::trim)).bind(description).bind(shared).bind(archived).bind(user.platform_role=="admin").execute(&mut *tx).await?;
    if changed.rows_affected() != 1 {
        return Err(missing());
    }
    audit(
        &mut tx,
        user.id,
        "course_template_updated",
        json!({"template_id":template}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

async fn remove(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(template): Path<Uuid>,
) -> Result<Json<Value>> {
    let user = staff(&app, &headers).await?;
    let mut tx = app.db.begin().await?;
    let archived: bool = sqlx::query_scalar(
        "SELECT archived FROM course_templates WHERE id=$1 AND (owner_id=$2 OR $3) FOR UPDATE",
    )
    .bind(template)
    .bind(user.id)
    .bind(user.platform_role == "admin")
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    if !archived {
        return Err(bad("请先归档课程模板"));
    }
    sqlx::query("DELETE FROM course_templates WHERE id=$1")
        .bind(template)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        user.id,
        "course_template_deleted",
        json!({"template_id":template}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}

fn entries<'a>(value: &'a Value, key: &str) -> Result<&'a Vec<Value>> {
    value[key].as_array().ok_or_else(|| bad("模板内容格式无效"))
}

fn clear_dates(config: &Value) -> Value {
    let mut config = config.clone();
    if let Some(fields) = config.as_object_mut() {
        for field in ["opens_at", "closes_at", "late_until", "answer_release_at"] {
            fields.remove(field);
        }
        fields.insert("allow_late".into(), json!(false));
    }
    config
}

async fn instantiate(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(template): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = staff(&app, &headers).await?;
    let name = required(&body, "name")?;
    if name.contains('\0') || name.chars().count() > 200 {
        return Err(bad("教学班名称过长"));
    }
    let include_collections = optional_bool(&body, "include_collections")?.unwrap_or(true);
    let include_questions = optional_bool(&body, "include_questions")?.unwrap_or(true);
    let include_assessments = optional_bool(&body, "include_assessments")?.unwrap_or(true);
    let include_faq = optional_bool(&body, "include_faq")?.unwrap_or(true);
    let mut tx = app.db.begin().await?;
    let snapshot: Value = sqlx::query_scalar("SELECT snapshot FROM course_templates WHERE id=$1 AND NOT archived AND (owner_id=$2 OR shared OR $3) FOR SHARE")
        .bind(template).bind(user.id).bind(user.platform_role=="admin").fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
    let class = Uuid::new_v4();
    sqlx::query("INSERT INTO classes(id,owner_id,name,description) VALUES($1,$2,$3,$4)")
        .bind(class)
        .bind(user.id)
        .bind(name)
        .bind(snapshot["description"].as_str().unwrap_or(""))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO members(class_id,user_id,role) VALUES($1,$2,'teacher')")
        .bind(class)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let mut question_ids: HashMap<String, Uuid> = HashMap::new();
    if include_collections {
        for collection in entries(&snapshot, "collections")? {
            let collection_id = Uuid::new_v4();
            sqlx::query("INSERT INTO collections(id,owner_id,kind,name,description,published,exclusive_class_id) SELECT $1,$2,x.kind,x.name,x.description,x.published,CASE WHEN x.exclusive THEN $4 ELSE NULL END FROM jsonb_to_record($3) AS x(kind text,name text,description text,published boolean,exclusive boolean)")
                .bind(collection_id).bind(user.id).bind(collection).bind(class).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO class_collections(class_id,collection_id,position,allow_download) SELECT $1,$2,x.position,x.allow_download FROM jsonb_to_record($3) AS x(position integer,allow_download boolean)")
                .bind(class).bind(collection_id).bind(collection).execute(&mut *tx).await?;
            let items: Vec<Value> = entries(collection, "items")?
                .iter()
                .map(|item| json!({"id":Uuid::new_v4(),"item":item}))
                .collect();
            if items.is_empty() {
                continue;
            }
            let items = json!(items);
            sqlx::query("INSERT INTO items(id,collection_id,title,description,kind,asset_id,subtitle_asset_id,body_markdown,chapter,position,reading_seconds,completion_ratio,blocks) SELECT r.id,$1,x.title,x.description,x.kind,x.asset_id,x.subtitle_asset_id,x.body_markdown,x.chapter,x.position,x.reading_seconds,x.completion_ratio,NULLIF(x.blocks,'null'::jsonb) FROM jsonb_to_recordset($2) AS r(id uuid,item jsonb) CROSS JOIN LATERAL jsonb_to_record(r.item) AS x(title text,description text,kind text,asset_id uuid,subtitle_asset_id uuid,body_markdown text,chapter text,position integer,reading_seconds integer,completion_ratio real,blocks jsonb)")
                .bind(collection_id).bind(&items).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot) SELECT id,content_revision,asset_id,body_markdown,to_jsonb(items) FROM items WHERE collection_id=$1")
                .bind(collection_id).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO item_images(item_id,asset_id) SELECT r.id,image.asset_id::uuid FROM jsonb_to_recordset($1) AS r(id uuid,item jsonb) CROSS JOIN LATERAL jsonb_array_elements_text(r.item->'images') AS image(asset_id)")
                .bind(&items).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO item_revision_images(item_id,revision,asset_id) SELECT im.item_id,i.content_revision,im.asset_id FROM item_images im JOIN items i ON i.id=im.item_id WHERE i.collection_id=$1")
                .bind(collection_id).execute(&mut *tx).await?;
        }
    }
    if include_questions {
        let questions = entries(&snapshot, "questions")?;
        crate::assessment::enforce_offered_runtimes(&mut *tx, questions, &[], false).await?;
        for question in questions {
            let new_id = Uuid::new_v4();
            let mut question = question.clone();
            if let Some(old) = question["id"].as_str() {
                question_ids.insert(old.to_owned(), new_id);
            }
            question["id"] = json!(new_id);
            sqlx::query("INSERT INTO question_bank(id,class_id,spec) VALUES($1,$2,$3)")
                .bind(new_id)
                .bind(class)
                .bind(question)
                .execute(&mut *tx)
                .await?;
        }
    }
    if include_assessments {
        for assessment in entries(&snapshot, "assessments")? {
            let mut questions = entries(assessment, "questions")?.clone();
            crate::assessment::enforce_offered_runtimes(&mut *tx, &questions, &[], false).await?;
            for question in &mut questions {
                let new_id = question["id"]
                    .as_str()
                    .and_then(|old| question_ids.get(old))
                    .copied()
                    .unwrap_or_else(Uuid::new_v4);
                question["id"] = json!(new_id);
            }
            sqlx::query("INSERT INTO assessments(id,class_id,title,mode,config,questions,published) VALUES($1,$2,$3,$4,$5,$6,false)")
                .bind(Uuid::new_v4()).bind(class).bind(required(assessment,"title")?).bind(required(assessment,"mode")?)
                .bind(clear_dates(&assessment["config"])).bind(json!(questions)).execute(&mut *tx).await?;
        }
    }
    if include_faq {
        for faq in entries(&snapshot, "faq")? {
            sqlx::query("INSERT INTO class_faq(id,class_id,question,answer,keywords,published) SELECT $1,$2,x.question,x.answer,x.keywords,x.published FROM jsonb_to_record($3) AS x(question text,answer text,keywords text,published boolean)")
                .bind(Uuid::new_v4()).bind(class).bind(faq).execute(&mut *tx).await?;
        }
    }
    if include_assessments && snapshot["grade_rules"].is_object() {
        sqlx::query("INSERT INTO class_grade_rules(class_id,rules,updated_by) VALUES($1,$2,$3)")
            .bind(class)
            .bind(&snapshot["grade_rules"])
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    if snapshot["assistant"].is_object() {
        sqlx::query("INSERT INTO class_assistant_settings(class_id,enabled,name,welcome,instructions) SELECT $1,x.enabled,x.name,x.welcome,x.instructions FROM jsonb_to_record($2) AS x(enabled boolean,name text,welcome text,instructions text)")
            .bind(class).bind(&snapshot["assistant"]).execute(&mut *tx).await?;
    }
    audit(
        &mut tx,
        user.id,
        "course_template_instantiated",
        json!({"template_id":template,"class_id":class}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":class})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_fields_require_correct_types() {
        assert_eq!(optional_bool(&json!({}), "shared").unwrap(), None);
        assert_eq!(
            optional_bool(&json!({"shared":false}), "shared").unwrap(),
            Some(false)
        );
        assert!(optional_bool(&json!({"shared":"false"}), "shared").is_err());
        assert!(optional_bool(&json!({"shared":null}), "shared").is_err());
        assert!(optional_text(&json!({"name":42}), "name").is_err());
    }

    #[test]
    fn assessment_templates_remove_old_dates() {
        let config = clear_dates(
            &json!({"opens_at":"2025-01-01T00:00:00Z","closes_at":"2025-01-02T00:00:00Z","late_until":"2025-01-03T00:00:00Z","answer_release_at":"2025-01-03T00:00:00Z","allow_late":true,"duration_minutes":90}),
        );
        assert!(config.get("opens_at").is_none());
        assert!(config.get("closes_at").is_none());
        assert!(config.get("late_until").is_none());
        assert!(config.get("answer_release_at").is_none());
        assert_eq!(config["allow_late"], false);
        assert_eq!(config["duration_minutes"], 90);
    }
}
