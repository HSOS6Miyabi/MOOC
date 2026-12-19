use crate::{
    App, assistant, auth,
    domain::{Result, bad, forbidden, missing, required},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/classes/{class}/faq", get(faq_list).post(faq_create))
        .route("/classes/{class}/faq/import", post(faq_import))
        .route(
            "/classes/{class}/faq/{id}",
            axum::routing::patch(faq_update).delete(faq_delete),
        )
        .route("/classes/{class}/knowledge", get(inventory))
        .route("/classes/{class}/knowledge/search", post(search))
        .route(
            "/classes/{class}/knowledge/items/{item}",
            axum::routing::patch(set_inclusion),
        )
}

#[derive(Deserialize)]
struct ListOptions {
    #[serde(default)]
    q: String,
    #[serde(default)]
    offset: i64,
    limit: Option<i64>,
}

fn validate_list(options: &ListOptions) -> Result<(i64, i64)> {
    let limit = options.limit.unwrap_or(50);
    if options.q.chars().count() > 250
        || !(0..=100000).contains(&options.offset)
        || !(1..=100).contains(&limit)
    {
        return Err(bad("检索条件无效"));
    }
    Ok((options.offset, limit))
}

async fn authorize(
    app: &App,
    headers: &HeaderMap,
    class: Uuid,
    manage: bool,
) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    assistant::permitted(app, &user).await?;
    auth::class_access(app, &user, class, manage).await?;
    Ok(user)
}

async fn faq_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(options): Query<ListOptions>,
) -> Result<Json<Value>> {
    let user = authorize(&app, &headers, class, false).await?;
    let manager = auth::class_access(&app, &user, class, true).await.is_ok();
    let (offset, limit) = validate_list(&options)?;
    let q = options.q.trim();
    let items: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(f) - 'class_id' FROM class_faq f WHERE class_id=$1 AND deleted_at IS NULL AND ($2 OR published) AND ($3='' OR strpos(lower(question||' '||answer||' '||keywords),lower($3))>0) ORDER BY updated_at DESC,id DESC LIMIT $5 OFFSET $4")
        .bind(class).bind(manager).bind(q).bind(offset).bind(limit + 1).fetch_all(&app.db).await?;
    let published: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM class_faq WHERE class_id=$1 AND deleted_at IS NULL AND published",
    )
    .bind(class)
    .fetch_one(&app.db)
    .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM class_faq WHERE class_id=$1 AND deleted_at IS NULL AND ($2 OR published)",
    )
    .bind(class)
    .bind(manager)
    .fetch_one(&app.db)
    .await?;
    let has_more = items.len() > limit as usize;
    Ok(Json(
        json!({"items":items.into_iter().take(limit as usize).collect::<Vec<_>>(),"published_count":published,"total":total,"has_more":has_more}),
    ))
}

fn faq_fields(body: &Value) -> Result<(&str, &str, &str, bool)> {
    let question = required(body, "question")?;
    let answer = body["answer"].as_str().unwrap_or("").trim();
    let keywords = body["keywords"].as_str().unwrap_or("").trim();
    if question.chars().count() > 300
        || answer.is_empty()
        || answer.chars().count() > 12000
        || keywords.chars().count() > 500
    {
        return Err(bad(
            "问题最多 300 字，答案最多 12000 字，关键词最多 500 字；问题和答案不能为空",
        ));
    }
    let published = body["published"].as_bool().ok_or(bad("请选择发布状态"))?;
    Ok((question, answer, keywords, published))
}

async fn faq_create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    authorize(&app, &headers, class, true).await?;
    let (question, answer, keywords, published) = faq_fields(&body)?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO class_faq(id,class_id,question,answer,keywords,published) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(id).bind(class).bind(question).bind(answer).bind(keywords).bind(published).execute(&app.db).await?;
    Ok(Json(json!({"id":id})))
}

async fn faq_import(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    authorize(&app, &headers, class, true).await?;
    let items = body["items"]
        .as_array()
        .filter(|items| !items.is_empty() && items.len() <= 100)
        .ok_or(bad("一次可以导入 1 至 100 条问答"))?;
    let mut tx = app.db.begin().await?;
    for item in items {
        let mut item = item.clone();
        if !item.is_object() {
            return Err(bad("每条问答必须为 JSON 对象"));
        }
        item["published"] = json!(false);
        let (question, answer, keywords, published) = faq_fields(&item)?;
        sqlx::query("INSERT INTO class_faq(id,class_id,question,answer,keywords,published) VALUES($1,$2,$3,$4,$5,$6)")
            .bind(Uuid::new_v4()).bind(class).bind(question).bind(answer).bind(keywords).bind(published).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"count":items.len()})))
}

async fn faq_update(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    authorize(&app, &headers, class, true).await?;
    let (question, answer, keywords, published) = faq_fields(&body)?;
    let result = sqlx::query("UPDATE class_faq SET question=$3,answer=$4,keywords=$5,published=$6,updated_at=now() WHERE class_id=$1 AND id=$2 AND deleted_at IS NULL")
        .bind(class).bind(id).bind(question).bind(answer).bind(keywords).bind(published).execute(&app.db).await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"id":id})))
}

async fn faq_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    authorize(&app, &headers, class, true).await?;
    let result = sqlx::query(
        "UPDATE class_faq SET deleted_at=now() WHERE class_id=$1 AND id=$2 AND deleted_at IS NULL",
    )
    .bind(class)
    .bind(id)
    .execute(&app.db)
    .await?;
    if result.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"id":id})))
}

async fn inventory(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Query(options): Query<ListOptions>,
) -> Result<Json<Value>> {
    let user = authorize(&app, &headers, class, false).await?;
    let manager = auth::class_access(&app, &user, class, true).await.is_ok();
    let (offset, limit) = validate_list(&options)?;
    let items: Vec<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id',i.id,'collection_id',i.collection_id,'title',i.title,'chapter',i.chapter,'collection_name',c.name,'kind',i.kind,'included',x.item_id IS NULL,'has_text',i.body_markdown<>'' OR COALESCE(a.metadata->>'text','')<>'','has_subtitle',COALESCE(s.state='ready',false)) FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id LEFT JOIN class_knowledge_exclusions x ON x.class_id=cc.class_id AND x.item_id=i.id LEFT JOIN assets a ON a.id=i.asset_id AND a.state='ready' LEFT JOIN assets s ON s.id=i.subtitle_asset_id AND s.media_type='text/vtt' WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) AND ($2 OR x.item_id IS NULL) AND ($3='' OR strpos(lower(i.title||' '||i.chapter||' '||c.name),lower($3))>0) ORDER BY cc.position,i.position,i.id LIMIT $5 OFFSET $4")
        .bind(class).bind(manager).bind(options.q.trim()).bind(offset).bind(limit + 1).fetch_all(&app.db).await?;
    let has_more = items.len() > limit as usize;
    let dify = crate::dify::active(&app, class)
        .await?
        .map(|config| config.mode);
    Ok(Json(
        json!({"items":items.into_iter().take(limit as usize).collect::<Vec<_>>(),"has_more":has_more,"dify_mode":dify}),
    ))
}

async fn set_inclusion(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path((class, item)): Path<(Uuid, Uuid)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    authorize(&app, &headers, class, true).await?;
    let included = body["included"].as_bool().ok_or(bad("请选择检索状态"))?;
    let valid: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM items i JOIN class_collections cc ON cc.collection_id=i.collection_id WHERE cc.class_id=$1 AND i.id=$2 AND NOT i.deleted)")
        .bind(class).bind(item).fetch_one(&app.db).await?;
    if !valid {
        return Err(missing());
    }
    if included {
        sqlx::query("DELETE FROM class_knowledge_exclusions WHERE class_id=$1 AND item_id=$2")
            .bind(class)
            .bind(item)
            .execute(&app.db)
            .await?;
    } else {
        sqlx::query("INSERT INTO class_knowledge_exclusions(class_id,item_id) VALUES($1,$2) ON CONFLICT DO NOTHING")
            .bind(class).bind(item).execute(&app.db).await?;
    }
    Ok(Json(json!({"id":item,"included":included})))
}

struct SearchTerms {
    terms: Vec<(String, usize)>,
    pairs: Vec<(String, usize)>,
}

impl SearchTerms {
    fn new(query: &str) -> Self {
        let query = query.to_lowercase();
        let mut terms = std::collections::BTreeMap::new();
        for term in query.split(|c: char| !c.is_alphanumeric()) {
            let weight = term.chars().count();
            if weight >= 2 {
                *terms.entry(term.to_owned()).or_insert(0) += weight;
            }
        }
        let chars: Vec<char> = query.chars().filter(|c| !c.is_whitespace()).collect();
        let mut pairs = std::collections::BTreeMap::new();
        for pair in chars.windows(2) {
            *pairs.entry(pair.iter().collect::<String>()).or_insert(0) += 1;
        }
        Self {
            terms: terms.into_iter().collect(),
            pairs: pairs.into_iter().collect(),
        }
    }

    fn score(&self, text: &str) -> usize {
        let lower = text.to_lowercase();
        let words: usize = self
            .terms
            .iter()
            .map(|(term, weight)| lower.matches(term.as_str()).count() * weight)
            .sum();
        words
            + self
                .pairs
                .iter()
                .filter(|(term, _)| lower.contains(term.as_str()))
                .map(|(_, weight)| weight)
                .sum::<usize>()
    }
}

fn excerpt(query: &SearchTerms, text: &str) -> String {
    let line = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .max_by_key(|line| query.score(line))
        .unwrap_or(text);
    let lower = line.to_lowercase();
    let matched = query
        .terms
        .iter()
        .filter_map(|(term, _)| lower.find(term.as_str()))
        .min();
    let start = matched
        .and_then(|position| lower.get(..position))
        .map(|prefix| prefix.chars().count().saturating_sub(30))
        .unwrap_or(0);
    line.chars().skip(start).take(180).collect()
}

fn best_chunk(
    query: &SearchTerms,
    source: &Value,
    sections: &[(&str, &str)],
) -> Option<(usize, Value)> {
    let mut best: Option<(usize, &str, String)> = None;
    let title_score = query.score(source["title"].as_str().unwrap_or(""));
    for (section, text) in sections {
        let chars: Vec<char> = text.chars().collect();
        for start in (0..chars.len()).step_by(1040) {
            let chunk: String = chars[start..(start + 1200).min(chars.len())]
                .iter()
                .collect();
            if chunk.trim().is_empty() {
                continue;
            }
            let score = query.score(&chunk) + title_score;
            if score == 0 || best.as_ref().is_some_and(|(old, _, _)| score <= *old) {
                continue;
            }
            best = Some((score, section, chunk));
        }
    }
    if let Some((score, section, chunk)) = best {
        let mut result = source.clone();
        result["excerpt"] = json!(excerpt(query, &chunk));
        result["text"] = json!(chunk);
        let location = [
            source["collection_name"].as_str().unwrap_or(""),
            source["chapter"].as_str().unwrap_or(""),
            section,
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
        result["location"] = json!(location);
        Some((score, result))
    } else if title_score > 0 {
        let mut result = source.clone();
        result["text"] = json!("");
        result["excerpt"] = json!("");
        result["location"] = json!(source["collection_name"]);
        Some((title_score, result))
    } else {
        None
    }
}

fn retain_best(ranked: &mut Vec<(usize, Value)>, candidate: (usize, Value), limit: usize) {
    ranked.push(candidate);
    ranked.sort_by(|left, right| right.0.cmp(&left.0));
    ranked.truncate(limit);
}

pub async fn local_search(
    app: &App,
    user: &auth::User,
    class: Uuid,
    query: &str,
    limit: usize,
) -> Result<Vec<Value>> {
    auth::class_access(app, user, class, false).await?;
    if !crate::features::enabled(app, "knowledge", Some(class)).await? {
        return Ok(Vec::new());
    }
    let query: String = query.chars().take(500).collect();
    let terms = SearchTerms::new(&query);
    let mut ranked = Vec::new();
    let mut cursor: Option<Uuid> = None;
    loop {
        let rows = sqlx::query("SELECT i.id,i.collection_id,i.title,i.chapter,i.body_markdown,c.name AS collection_name,COALESCE(a.metadata->>'text','') AS document,s.id AS subtitle_id,s.path AS subtitle,CASE WHEN octet_length(st.content)<=262144 THEN st.content END AS subtitle_text,COALESCE(octet_length(st.content)>262144,false) AS subtitle_deferred FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id LEFT JOIN assets a ON a.id=i.asset_id AND a.state='ready' LEFT JOIN assets s ON s.id=i.subtitle_asset_id AND s.state='ready' AND s.media_type='text/vtt' LEFT JOIN asset_subtitle_text st ON st.asset_id=s.id WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) AND NOT EXISTS(SELECT 1 FROM class_knowledge_exclusions x WHERE x.class_id=$1 AND x.item_id=i.id) AND ($2::uuid IS NULL OR i.id>$2) ORDER BY i.id LIMIT 32")
            .bind(class).bind(cursor).fetch_all(&app.db).await?;
        if rows.is_empty() {
            break;
        }
        for row in rows {
            let id: Uuid = row.get("id");
            cursor = Some(id);
            let body: String = row.get("body_markdown");
            let document: String = row.get("document");
            let captions = crate::assets::subtitle_search_text(
                app,
                row.get("subtitle_id"),
                row.get("subtitle"),
                row.get("subtitle_text"),
                row.get("subtitle_deferred"),
            )
            .await?;
            let source = json!({"id":id,"item_id":id,"collection_id":row.get::<Uuid,_>("collection_id"),"source_id":id,"title":row.get::<String,_>("title"),"collection_name":row.get::<String,_>("collection_name"),"chapter":row.get::<String,_>("chapter")});
            if let Some(candidate) = best_chunk(
                &terms,
                &source,
                &[
                    ("课程正文", &body),
                    ("文档", &document),
                    ("字幕", &captions),
                ],
            ) {
                retain_best(&mut ranked, candidate, limit);
            }
        }
    }
    let mut cursor: Option<Uuid> = None;
    loop {
        let rows = sqlx::query("SELECT id,question,answer,keywords FROM class_faq WHERE class_id=$1 AND deleted_at IS NULL AND published AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 64")
            .bind(class).bind(cursor).fetch_all(&app.db).await?;
        if rows.is_empty() {
            break;
        }
        for row in rows {
            let id: Uuid = row.get("id");
            cursor = Some(id);
            let question: String = row.get("question");
            let answer: String = row.get("answer");
            let keywords: String = row.get("keywords");
            let source = json!({"id":format!("faq:{id}"),"faq_id":id,"source_id":format!("faq:{id}"),"title":question,"collection_name":"高频问答"});
            let keyword_score = terms.score(&keywords);
            let search_title = format!("{query} {keywords}");
            if let Some((score, mut result)) = best_chunk(&terms, &source, &[("", &answer)]) {
                result["text"] = json!(format!(
                    "{}\n{}",
                    question,
                    result["text"].as_str().unwrap_or("")
                ));
                retain_best(&mut ranked, (score + keyword_score, result), limit);
            } else if keyword_score > 0 {
                let mut result = source;
                result["text"] = json!(answer.chars().take(1200).collect::<String>());
                result["location"] = json!("高频问答");
                result["excerpt"] = json!(excerpt(&SearchTerms::new(&search_title), &answer));
                retain_best(&mut ranked, (keyword_score, result), limit);
            }
        }
    }
    Ok(ranked.into_iter().map(|(_, source)| source).collect())
}

pub async fn verify_sources(app: &App, class: Uuid, sources: &[Value]) -> Result<()> {
    if !sources.is_empty() {
        crate::features::require(app, "knowledge", Some(class)).await?;
    }
    for source in sources {
        let valid: bool = if let Some(id) = source["faq_id"].as_str() {
            let id: Uuid = id.parse().map_err(|_| bad("问答编号无效"))?;
            sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM class_faq WHERE id=$1 AND class_id=$2 AND deleted_at IS NULL AND published)",
            )
            .bind(id)
            .bind(class)
            .fetch_one(&app.db)
            .await?
        } else if let Some(id) = source["item_id"].as_str() {
            let id: Uuid = id.parse().map_err(|_| bad("资料编号无效"))?;
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM items i JOIN collections c ON c.id=i.collection_id JOIN class_collections cc ON cc.collection_id=c.id WHERE i.id=$1 AND cc.class_id=$2 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now()) AND NOT EXISTS(SELECT 1 FROM class_knowledge_exclusions x WHERE x.class_id=$2 AND x.item_id=i.id))")
                .bind(id).bind(class).fetch_one(&app.db).await?
        } else {
            true
        };
        if !valid {
            return Err(bad("相关课程资料已变更，请重新检索"));
        }
    }
    Ok(())
}

async fn search(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let user = authorize(&app, &headers, class, false).await?;
    let query = required(&body, "query")?;
    if query.chars().count() > 250 {
        return Err(bad("检索词最多 250 字"));
    }
    let local = local_search(&app, &user, class, query, 12).await?;
    let mut results: Vec<Value> = local
        .iter()
        .map(|source| assistant::source_citation(source, query))
        .collect();
    let mut dify_status = "disabled";
    if let Some(config) = crate::dify::active(&app, class).await? {
        if config.mode == "dataset" {
            match crate::dify::retrieve(&app, &config, query).await {
                Ok(sources) => {
                    dify_status = "ok";
                    results.extend(
                        sources
                            .iter()
                            .map(|source| assistant::source_citation(source, query)),
                    );
                }
                Err(_) => dify_status = "unavailable",
            }
        } else {
            dify_status = "chat";
        }
    }
    let identity = auth::current_with_exam(&app, &headers).await?;
    if identity.user.id != user.id {
        return Err(forbidden());
    }
    let path = format!("/classes/{class}/knowledge/search");
    let bearer = headers.contains_key("authorization");
    crate::api::session_policy(&app, &identity, &path, &Method::POST, bearer).await?;
    if identity.exam.is_some() {
        return Err(crate::domain::Error(
            StatusCode::LOCKED,
            "安全考试期间无法检索课程知识库".into(),
        ));
    }
    if bearer
        && (!crate::integration::allowed_request(&path, "POST", &identity.user.platform_role)
            || crate::integration::token_read_only(&app, &headers).await?)
    {
        return Err(forbidden());
    }
    crate::features::guard(&app, &path, bearer, identity.exam).await?;
    assistant::permitted(&app, &identity.user).await?;
    auth::class_access(&app, &identity.user, class, false).await?;
    verify_sources(&app, class, &local).await?;
    Ok(Json(json!({"items":results,"dify_status":dify_status})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_late_document_segments_and_preserves_citation() {
        let body = format!("{}独特知识检索标记", "前文内容。".repeat(10000));
        let source = json!({"title":"课程","collection_name":"资料集","chapter":"章节"});
        let terms = SearchTerms::new("独特知识检索标记");
        let (_, result) = best_chunk(&terms, &source, &[("文档", &body)]).unwrap();
        assert!(
            result["text"]
                .as_str()
                .unwrap()
                .contains("独特知识检索标记")
        );
        assert_eq!(result["location"], "资料集 · 章节 · 文档");
        assert!(
            result["excerpt"]
                .as_str()
                .unwrap()
                .contains("独特知识检索标记")
        );
    }

    #[test]
    fn preserves_relevance_for_repeated_terms_and_unicode() {
        assert_eq!(SearchTerms::new("AA aa").score("aa aa"), 11);
        assert_eq!(SearchTerms::new("课程 课程").score("课程"), 6);
        assert_eq!(SearchTerms::new("ab!").score("AB!"), 4);
        assert_eq!(SearchTerms::new("missing").score("unrelated"), 0);
        let repeated = SearchTerms::new(&"课程 ".repeat(100));
        assert_eq!(repeated.terms.len(), 1);
        assert_eq!(repeated.pairs.len(), 2);
        assert_eq!(repeated.score("课程"), 300);
    }

    #[test]
    fn rejects_invalid_faq() {
        assert!(faq_fields(&json!({"question":"问题","answer":"","published":true})).is_err());
        assert!(faq_fields(&json!({"question":"问题","answer":"答案","published":false})).is_ok());
    }
}
