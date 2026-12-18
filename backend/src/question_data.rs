//! Separate, byte-preserving channel for public classroom fixtures. Not a hidden-test store.
use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{collections::BTreeSet, sync::Arc};
use uuid::Uuid;
const FILE_MAX: usize = 2 * 1024 * 1024;
const ALL_MAX: usize = 4 * 1024 * 1024;
pub fn safe_name(name: &str) -> bool {
    if name.len() > 140
        || name.starts_with('.')
        || name.trim() != name
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || " ._-".contains(c))
    {
        return false;
    }
    let n = name.to_lowercase();
    let base = n.split('.').next().unwrap_or("").trim_end();
    let device = matches!(base, "con" | "prn" | "aux" | "nul")
        || ["com", "lpt"].iter().any(|prefix| {
            base.strip_prefix(prefix).is_some_and(|v| {
                ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&v)
            })
        });
    !device
        && n != "capture.png"
        && n.rsplit_once('.').is_some_and(|(b, e)| {
            !b.is_empty() && matches!(e, "txt" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp")
        })
}
fn mime(name: &str, b: &[u8]) -> Option<&'static str> {
    let e = name.rsplit_once('.')?.1.to_ascii_lowercase();
    match e.as_str() {
        "txt" => Some("text/plain"),
        "png" if b.starts_with(b"\x89PNG\r\n\x1a\n") => Some("image/png"),
        "jpg" | "jpeg" if b.starts_with(&[255, 216, 255]) => Some("image/jpeg"),
        "gif" if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") => Some("image/gif"),
        "bmp" if b.starts_with(b"BM") => Some("image/bmp"),
        "webp" if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") => Some("image/webp"),
        _ => None,
    }
}
fn manifest(r: &sqlx::postgres::PgRow) -> Value {
    json!({"id":r.get::<Uuid,_>("id"),"name":r.get::<String,_>("name"),"media_type":r.get::<String,_>("mime"),"size":r.get::<i32,_>("size_bytes"),"sha256":r.get::<String,_>("sha256"),"visibility":"public"})
}
pub async fn upload(
    State(a): State<Arc<App>>,
    h: HeaderMap,
    Path(class): Path<Uuid>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    let u = auth::current(&a, &h).await?;
    auth::class_access(&a, &u, class, true).await?;
    let name = v["name"]
        .as_str()
        .filter(|n| safe_name(n))
        .ok_or(bad("请输入有效的 TXT/图片文件名（仅单层文件名）"))?;
    let encoded = v["base64"]
        .as_str()
        .filter(|x| x.len() <= FILE_MAX.div_ceil(3) * 4)
        .ok_or(bad("单个运行资料不能超过 2 MiB"))?;
    let bytes = STANDARD.decode(encoded).map_err(|_| bad("资料编码无效"))?;
    if bytes.len() > FILE_MAX {
        return Err(bad("单个运行资料不能超过 2 MiB"));
    }
    let p = crate::security::load(&a).await?;
    let cl = crate::security::class_attachment_limit(&a, class).await?;
    crate::security::check_attachment_size(
        bytes.len() as u64,
        crate::security::effective_attachment_bytes(p.upload_max_mib, cl, None),
    )?;
    let mime = mime(name, &bytes).ok_or(bad("图片内容与扩展名不符"))?;
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let mut tx = a.db.begin().await?;
    sqlx::query("SELECT id FROM classes WHERE id=$1 FOR UPDATE")
        .bind(class)
        .fetch_one(&mut *tx)
        .await?;
    if let Some(r)=sqlx::query("SELECT id,name,mime,size_bytes,sha256 FROM question_runtime_data WHERE class_id=$1 AND name=$2 AND sha256=$3").bind(class).bind(name).bind(&hash).fetch_optional(&mut *tx).await?{return Ok(Json(manifest(&r)))}
    let row=sqlx::query("SELECT count(*) AS n,coalesce(sum(size_bytes),0)::bigint AS total FROM question_runtime_data WHERE class_id=$1").bind(class).fetch_one(&mut *tx).await?;
    if row.get::<i64, _>("n") >= 4096
        || row.get::<i64, _>("total") + bytes.len() as i64 > 512 * 1024 * 1024
    {
        return Err(bad("该班运行资料空间已满"));
    }
    let r=sqlx::query("INSERT INTO question_runtime_data(id,class_id,owner_id,name,mime,size_bytes,sha256,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,name,mime,size_bytes,sha256").bind(Uuid::new_v4()).bind(class).bind(u.id).bind(name).bind(mime).bind(bytes.len() as i32).bind(hash).bind(bytes).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(manifest(&r)))
}
pub async fn normalize(a: &App, class: Uuid, q: &mut Value) -> Result<()> {
    let Some(list) = q.get("runtime_files").filter(|v| !v.is_null()) else {
        return Ok(());
    };
    let xs = list
        .as_array()
        .filter(|xs| xs.len() <= 8)
        .ok_or(bad("最多 8 个运行资料"))?;
    if !xs.is_empty() && q["type"] != "java" {
        return Err(bad("仅编程题可设置运行资料"));
    }
    if xs.is_empty() {
        return Ok(());
    }
    let p = crate::security::load(a).await?;
    let cl = crate::security::class_attachment_limit(a, class).await?;
    let max = crate::security::effective_attachment_bytes(
        p.upload_max_mib,
        cl,
        crate::security::attachment_limit(&q["attachment_max_mib"])?,
    );
    let mut names = BTreeSet::new();
    let mut total = 0;
    let mut out = vec![];
    for x in xs {
        let id = crate::domain::id(x, "id")?;
        let r=sqlx::query("SELECT id,name,mime,size_bytes,sha256 FROM question_runtime_data WHERE class_id=$1 AND id=$2").bind(class).bind(id).fetch_optional(&a.db).await?.ok_or(missing())?;
        crate::security::check_attachment_size(r.get::<i32, _>("size_bytes") as u64, max)?;
        let m = manifest(&r);
        let name = m["name"].as_str().unwrap();
        total += r.get::<i32, _>("size_bytes") as usize;
        if !safe_name(name) || !names.insert(name.to_lowercase()) || total > ALL_MAX {
            return Err(bad("同题资料名重复、保留名或合计超过 4 MiB"));
        }
        out.push(m);
    }
    q["runtime_files"] = Value::Array(out);
    Ok(())
}
pub async fn materialize(a: &App, q: &Value) -> anyhow::Result<Vec<Value>> {
    let Some(xs) = q["runtime_files"].as_array() else {
        return Ok(vec![]);
    };
    anyhow::ensure!(xs.len() <= 8, "invalid runtime files");
    let mut names = BTreeSet::new();
    let mut total = 0;
    let mut out = vec![];
    for x in xs {
        let id: Uuid = x["id"].as_str().unwrap_or_default().parse()?;
        let name = x["name"].as_str().unwrap_or("");
        anyhow::ensure!(
            safe_name(name) && names.insert(name.to_lowercase()),
            "invalid runtime filename"
        );
        let r = sqlx::query("SELECT name,sha256,data FROM question_runtime_data WHERE id=$1")
            .bind(id)
            .fetch_one(&a.db)
            .await?;
        let bytes = r.get::<Vec<u8>, _>("data");
        let hash = format!("{:x}", Sha256::digest(&bytes));
        total += bytes.len();
        anyhow::ensure!(
            x["sha256"] == hash
                && r.get::<String, _>("sha256") == hash
                && r.get::<String, _>("name") == name
                && bytes.len() <= FILE_MAX
                && total <= ALL_MAX,
            "runtime file snapshot changed"
        );
        out.push(json!({"name":name,"sha256":hash,"base64":STANDARD.encode(bytes)}))
    }
    Ok(out)
}
pub async fn for_attempt(
    State(a): State<Arc<App>>,
    h: HeaderMap,
    Path((attempt, qid, file)): Path<(Uuid, String, Uuid)>,
) -> Result<Response> {
    let u = auth::current(&a, &h).await?;
    let row = crate::assessment::attempt_access(&a, &u, attempt, &h, false).await?;
    crate::assessment::question_data_access(&a, &u, &row).await?;
    let qs: Value = row.get("questions");
    let q = qs
        .as_array()
        .and_then(|xs| xs.iter().find(|q| q["id"] == qid))
        .ok_or(missing())?;
    if !q["runtime_files"]
        .as_array()
        .is_some_and(|xs| xs.iter().any(|x| x["id"] == file.to_string()))
    {
        return Err(missing());
    }
    send(&a, row.get("class_id"), file).await
}
pub async fn for_teacher(
    State(a): State<Arc<App>>,
    h: HeaderMap,
    Path((class, file)): Path<(Uuid, Uuid)>,
) -> Result<Response> {
    let u = auth::current(&a, &h).await?;
    auth::class_access(&a, &u, class, true).await?;
    send(&a, class, file).await
}
async fn send(a: &App, class: Uuid, id: Uuid) -> Result<Response> {
    let r =
        sqlx::query("SELECT name,mime,data FROM question_runtime_data WHERE class_id=$1 AND id=$2")
            .bind(class)
            .bind(id)
            .fetch_optional(&a.db)
            .await?
            .ok_or(missing())?;
    let name: String = r.get("name");
    if !safe_name(&name) {
        return Err(forbidden());
    }
    let pct = name
        .as_bytes()
        .iter()
        .map(|b| format!("%{b:02X}"))
        .collect::<String>();
    Ok((
        [
            (
                axum::http::header::CONTENT_DISPOSITION,
                format!("attachment; filename*=UTF-8''{pct}"),
            ),
            (
                axum::http::header::CONTENT_TYPE,
                "application/octet-stream".to_owned(),
            ),
            (
                axum::http::header::X_CONTENT_TYPE_OPTIONS,
                "nosniff".to_owned(),
            ),
            (
                axum::http::header::CACHE_CONTROL,
                "private, no-store".to_owned(),
            ),
        ],
        r.get::<Vec<u8>, _>("data"),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_and_byte_types_are_scoped() {
        for n in ["课程 数据.txt", "样本.png", "实验-01.JPG"] {
            assert!(safe_name(n));
        }
        for n in [
            "capture.png",
            "dir/demo.txt",
            "空白.txt ",
            "CON.txt",
            "Name.java",
            "尾点.",
            "photo.svg",
            "LPT1.jpg",
        ] {
            assert!(!safe_name(n), "{n}")
        }
        assert_eq!(mime("i.png", b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(mime("i.png", b"not a png"), None);
    }
    #[test]
    fn public_preview_preserves_runtime_contract_and_hides_test_code() {
        let q = json!([{"id":"a","type":"java","language":"kotlin","jdk_target":25,"runtime_files":[{"name":"样本.png","sha256":"a"}],"tests":[{"expected":"private"}],"junit":[{"content":"private"}]}]);
        let v = crate::domain::public_questions(&q, false);
        assert_eq!(v[0]["language"], "kotlin");
        assert_eq!(v[0]["jdk_target"], 25);
        assert_eq!(v[0]["runtime_files"][0]["name"], "样本.png");
        assert!(v[0].get("tests").is_none() && v[0].get("junit").is_none());
    }
}
