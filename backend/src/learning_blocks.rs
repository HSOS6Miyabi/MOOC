use crate::{
    auth::User,
    domain::{Result, bad},
};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

const MAX_BLOCKS: usize = 64;
const MAX_FILES_PER_BLOCK: usize = 32;
const MAX_FILES_PER_ITEM: usize = 128;
const MAX_FILE_BYTES: usize = 262_144;
const MAX_MARKDOWN_BYTES: usize = 1_000_000;
const MAX_TEXT_BYTES: usize = 1_500_000;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum AssetUse {
    Document,
    Attachment,
    Video,
    Subtitle,
}

impl AssetUse {
    fn permits(self, mime: &str, has_preview: bool) -> bool {
        match self {
            Self::Document => true,
            // Reuse only uploaded types whose original already requires the
            // course download gate and which have no preview/inline path here.
            Self::Attachment => !has_preview && matches!(mime, "text/plain" | "application/zip"),
            Self::Video => mime.starts_with("video/"),
            Self::Subtitle => mime == "text/vtt",
        }
    }
}

pub(crate) struct Blocks {
    pub value: Value,
    references: BTreeSet<(Uuid, AssetUse)>,
    markdown: String,
}

pub(crate) struct Bridge {
    pub kind: &'static str,
    pub asset: Option<Uuid>,
    pub subtitle: Option<Uuid>,
    pub markdown: String,
}

fn text(v: &Value, key: &str) -> Result<Option<String>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(s) => s
            .as_str()
            .filter(|s| !s.contains('\0'))
            .map(|s| Some(s.to_owned()))
            .ok_or_else(|| bad(&format!("{key} 必须为字符串且不能包含空字符"))),
    }
}

fn required_text(v: &Value, key: &str) -> Result<String> {
    text(v, key)?.ok_or_else(|| bad(&format!("缺少 {key} 文字")))
}

fn id(v: &Value, key: &str) -> Result<Option<Uuid>> {
    text(v, key)?
        .map(|value| {
            Uuid::parse_str(&value)
                .ok()
                .filter(|u| !u.is_nil())
                .ok_or_else(|| bad(&format!("{key} 文件或板块编号无效")))
        })
        .transpose()
}

fn hint(v: &Value) -> Result<Option<String>> {
    match text(v, "language")? {
        None => Ok(None),
        Some(s)
            if !s.is_empty()
                && s.len() <= 40
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_+.#".contains(&c)) =>
        {
            Ok(Some(s))
        }
        Some(_) => Err(bad("代码语言提示无效")),
    }
}

fn safe_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 240
        && s.trim() == s
        && !s.chars().any(|c| {
            c.is_control() || matches!(c, '\\' | ':' | '\0' | '<' | '>' | '|' | '?' | '*' | '"')
        })
        && s.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part.trim() == part
                && !part.ends_with('.')
        })
}

fn video_url(raw: &str) -> Result<()> {
    if raw.len() > 2048 || raw.trim() != raw || raw.chars().any(char::is_control) {
        return Err(bad("视频链接无效"));
    }
    let u = url::Url::parse(raw).map_err(|_| bad("视频链接必须是 HTTP 或 HTTPS 地址"))?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(bad("视频链接必须是无内嵌凭据的 HTTP 或 HTTPS 地址"));
    }
    Ok(())
}

pub(crate) fn input(body: &Value) -> Result<Option<Blocks>> {
    body.get("blocks").map(normalize).transpose()
}

pub(crate) fn normalize(raw: &Value) -> Result<Blocks> {
    let entries = raw
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= MAX_BLOCKS)
        .ok_or(bad("内容板块须是含 1 至 64 项的列表"))?;
    let mut ids = BTreeSet::new();
    let mut refs = BTreeSet::new();
    let mut out = Vec::with_capacity(entries.len());
    let mut all_markdown = Vec::new();
    let mut text_bytes = 0usize;
    let mut total_files = 0usize;
    for block in entries {
        let bid = id(block, "id")?.ok_or(bad("每个板块需要稳定编号"))?;
        if !ids.insert(bid) {
            return Err(bad("同一内容不能有重复板块编号"));
        }
        let kind = required_text(block, "kind")?;
        let mut b = json!({"id": bid, "kind": kind});
        if let Some(title) = text(block, "title")? {
            if title.chars().count() > 200 {
                return Err(bad("板块标题过长"));
            }
            b["title"] = json!(title);
        }
        match kind.as_str() {
            "markdown" => {
                let markdown = required_text(block, "markdown")?;
                if markdown.len() > MAX_MARKDOWN_BYTES {
                    return Err(bad("单个正文过长"));
                }
                all_markdown.push(markdown.clone());
                text_bytes += markdown.len();
                b["markdown"] = json!(markdown);
            }
            "document" => {
                let asset = id(block, "asset_id")?.ok_or(bad("文档板块缺少已上传文件"))?;
                refs.insert((asset, AssetUse::Document));
                b["asset_id"] = json!(asset);
            }
            "attachment" => {
                let keys = block.as_object().ok_or(bad("普通附件板块格式无效"))?;
                if keys
                    .keys()
                    .any(|key| !matches!(key.as_str(), "id" | "kind" | "title" | "asset_id"))
                {
                    return Err(bad("普通附件仅可引用已上传的文件"));
                }
                let asset = id(block, "asset_id")?.ok_or(bad("普通附件缺少已上传文件"))?;
                refs.insert((asset, AssetUse::Attachment));
                b["asset_id"] = json!(asset);
            }
            "video" => {
                let asset = id(block, "asset_id")?;
                let link = text(block, "url")?;
                match (asset, link) {
                    (Some(asset), None) => {
                        refs.insert((asset, AssetUse::Video));
                        b["asset_id"] = json!(asset);
                    }
                    (None, Some(link)) => {
                        video_url(&link)?;
                        b["url"] = json!(link);
                    }
                    _ => return Err(bad("视频必须且只能选择一个已上传文件或外部链接")),
                }
                if let Some(subtitle) = id(block, "subtitle_asset_id")? {
                    refs.insert((subtitle, AssetUse::Subtitle));
                    b["subtitle_asset_id"] = json!(subtitle);
                }
            }
            "code" => {
                if let Some(language) = hint(block)? {
                    b["language"] = json!(language);
                }
                let files = block["files"]
                    .as_array()
                    .filter(|a| !a.is_empty() && a.len() <= MAX_FILES_PER_BLOCK)
                    .ok_or(bad("每个代码板块需要 1 至 32 个文件"))?;
                total_files += files.len();
                if total_files > MAX_FILES_PER_ITEM {
                    return Err(bad("此内容的代码文件过多"));
                }
                let mut names = BTreeSet::new();
                let mut exact_names = BTreeSet::new();
                let mut keep = Vec::with_capacity(files.len());
                for file in files {
                    let name = required_text(file, "name")?;
                    if !safe_name(&name) || !names.insert(name.to_lowercase()) {
                        return Err(bad("代码文件名必须是唯一的安全相对路径"));
                    }
                    exact_names.insert(name.clone());
                    let content = required_text(file, "content")?;
                    if content.len() > MAX_FILE_BYTES {
                        return Err(bad("单个代码文件过大"));
                    }
                    text_bytes += content.len();
                    let mut f = json!({"name": name, "content": content});
                    if let Some(language) = hint(file)? {
                        f["language"] = json!(language);
                    }
                    keep.push(f);
                }
                if names.iter().any(|name| {
                    name.match_indices('/')
                        .any(|(i, _)| names.contains(&name[..i]))
                }) {
                    return Err(bad("代码文件名不能同时用作目录"));
                }
                if let Some(entry) = text(block, "entrypoint")? {
                    if !exact_names.contains(&entry) {
                        return Err(bad("入口文件必须在本板块内"));
                    }
                    b["entrypoint"] = json!(entry);
                }
                b["files"] = json!(keep);
            }
            _ => return Err(bad("不支持的内容板块类型")),
        }
        if text_bytes > MAX_TEXT_BYTES {
            return Err(bad("正文和代码的总长度过大"));
        }
        out.push(b);
    }
    Ok(Blocks {
        value: json!(out),
        references: refs,
        markdown: all_markdown.join("\n\n"),
    })
}

pub(crate) async fn validate_assets(
    conn: &mut PgConnection,
    user: &User,
    collection: Uuid,
    blocks: &Blocks,
) -> Result<BTreeMap<Uuid, String>> {
    if blocks.references.is_empty() {
        return Ok(BTreeMap::new());
    }
    let ids: Vec<_> = blocks.references.iter().map(|(id, _)| *id).collect();
    let records: Vec<(Uuid, String, bool)> = sqlx::query_as(
        "SELECT a.id,a.media_type,a.preview_path IS NOT NULL FROM assets a
         WHERE a.id=ANY($1) AND a.state='ready' AND a.recycle_at IS NULL
           AND (a.owner_id=$2 OR $3 OR EXISTS(
             SELECT 1 FROM items i WHERE i.collection_id=$4 AND i.purged_at IS NULL AND (
               i.asset_id=a.id OR i.subtitle_asset_id=a.id OR
               EXISTS(SELECT 1 FROM item_block_assets x WHERE x.item_id=i.id AND x.asset_id=a.id) OR
               EXISTS(SELECT 1 FROM item_revision_block_assets x WHERE x.item_id=i.id AND x.asset_id=a.id) OR
               EXISTS(SELECT 1 FROM item_revisions r WHERE r.item_id=i.id AND
                 (r.asset_id=a.id OR r.snapshot->>'subtitle_asset_id'=a.id::text))
             )))
         ORDER BY a.id FOR SHARE",
    ).bind(&ids).bind(user.id).bind(user.platform_role == "admin").bind(collection)
      .fetch_all(&mut *conn).await?;
    let mut with_preview = BTreeSet::new();
    let media: BTreeMap<_, _> = records
        .into_iter()
        .map(|(id, mime, has_preview)| {
            if has_preview {
                with_preview.insert(id);
            }
            (id, mime)
        })
        .collect();
    for (id, usage) in &blocks.references {
        let allowed = media
            .get(id)
            .is_some_and(|mime| usage.permits(mime, with_preview.contains(id)));
        if !allowed {
            return Err(bad("板块文件不可见、尚未就绪或类型不符"));
        }
    }
    Ok(media)
}

impl Blocks {
    pub(crate) fn bridge(&self, media: &BTreeMap<Uuid, String>) -> Bridge {
        let blocks = self.value.as_array().expect("blocks validated");
        let block_asset = |b: &Value| b["asset_id"].as_str().and_then(|s| s.parse::<Uuid>().ok());
        let first_asset = blocks.iter().find_map(block_asset);
        let mut kind = "content";
        let mut subtitle = None;
        if let [only] = blocks.as_slice() {
            if let Some(asset) = first_asset {
                match only["kind"].as_str() {
                    Some("video") => {
                        kind = "video";
                        subtitle = only["subtitle_asset_id"]
                            .as_str()
                            .and_then(|s| s.parse().ok());
                    }
                    Some("attachment") => kind = "file",
                    Some("document") => {
                        kind = if media.get(&asset).is_some_and(|mime| {
                            mime == "application/pdf"
                                || mime
                                    .starts_with("application/vnd.openxmlformats-officedocument.")
                        }) {
                            "document"
                        } else {
                            "file"
                        };
                    }
                    _ => {}
                }
            }
        }
        Bridge {
            kind,
            asset: first_asset,
            subtitle,
            markdown: self.markdown.clone(),
        }
    }
}

pub(crate) fn render_read(blocks: &mut Value, ordinary_course: bool) {
    if let Some(blocks) = blocks.as_array_mut() {
        for block in blocks {
            if block["kind"] == "markdown" {
                let html = crate::course_image_urls::render(
                    block["markdown"].as_str().unwrap_or(""),
                    ordinary_course,
                );
                block["html"] = json!(html);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(n: u128, kind: &str) -> Value {
        json!({"id": Uuid::from_u128(n), "kind": kind})
    }

    #[test]
    fn ordinary_attachment_preserves_only_its_uploaded_reference() {
        let asset = Uuid::from_u128(20);
        let attachment = json!({"id":Uuid::from_u128(1),"kind":"attachment",
                                "title":"合成课程资料","asset_id":asset});
        let blocks = normalize(&json!([attachment.clone()])).unwrap();
        assert_eq!(blocks.value, json!([attachment.clone()]));
        assert_eq!(
            blocks.references,
            BTreeSet::from([(asset, AssetUse::Attachment)])
        );
        let bridge = blocks.bridge(&BTreeMap::from([(asset, "text/plain".into())]));
        assert_eq!(bridge.kind, "file");
        assert_eq!(bridge.asset, Some(asset));
        assert_eq!(bridge.subtitle, None);
        let mut visible = blocks.value.clone();
        render_read(&mut visible, true);
        assert_eq!(visible, blocks.value);
        let body = json!({"id":Uuid::from_u128(2),"kind":"markdown","markdown":"Synthetic"});
        let mixed = normalize(&json!([body, attachment.clone()])).unwrap();
        assert_eq!(mixed.bridge(&BTreeMap::new()).kind, "content");
        assert_eq!(mixed.value[1]["asset_id"], json!(asset));

        for key in ["url", "path", "content", "preview_url"] {
            let mut extra = attachment.clone();
            extra[key] = json!("not part of the attachment model");
            assert!(normalize(&json!([extra])).is_err());
        }
        for bad_id in [Value::Null, json!("not a UUID"), json!(Uuid::nil())] {
            let mut invalid = attachment.clone();
            invalid["asset_id"] = bad_id;
            assert!(normalize(&json!([invalid])).is_err());
        }
    }

    #[test]
    fn ordinary_attachment_type_uses_only_existing_gated_non_preview_downloads() {
        for mime in ["text/plain", "application/zip"] {
            assert!(AssetUse::Attachment.permits(mime, false));
            assert!(!AssetUse::Attachment.permits(mime, true));
        }
        for mime in [
            "application/pdf",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "image/png",
            "video/mp4",
            "audio/wav",
            "text/vtt",
            "text/html",
            "application/octet-stream",
        ] {
            assert!(!AssetUse::Attachment.permits(mime, false));
        }
        assert!(AssetUse::Document.permits("application/pdf", true));
        assert!(AssetUse::Video.permits("video/mp4", true));
        assert!(AssetUse::Subtitle.permits("text/vtt", false));
    }

    #[test]
    fn mixed_and_repeated_blocks_keep_order_and_text() {
        let mut md = block(1, "markdown");
        md["markdown"] = json!("## Heading");
        md["html"] = json!("<script>untrusted</script>");
        let mut zip = block(2, "document");
        zip["asset_id"] = json!(Uuid::from_u128(10));
        let mut code = block(3, "code");
        code["files"] = json!([
            {"name":"src/Main.java","content":"unchanged #1","language":"java"},
            {"name":"README.md","content":"unchanged #2"}
        ]);
        code["entrypoint"] = json!("src/Main.java");
        let mut video = block(4, "video");
        video["url"] = json!("https://video.example.invalid/demo.mp4");
        let mut markdown2 = block(5, "markdown");
        markdown2["markdown"] = json!("Second section");
        let mut result = normalize(&json!([video, code, md, zip, markdown2])).unwrap();
        assert_eq!(result.value[0]["id"], Uuid::from_u128(4).to_string());
        assert_eq!(result.value[1]["files"][1]["content"], "unchanged #2");
        assert!(result.value[2].get("html").is_none());
        assert_eq!(result.value[4]["markdown"], "Second section");
        let bridge = result.bridge(&BTreeMap::new());
        assert_eq!(bridge.kind, "content");
        assert_eq!(bridge.asset, Some(Uuid::from_u128(10)));
        assert_eq!(bridge.markdown, "## Heading\n\nSecond section");
        render_read(&mut result.value, false);
        assert!(
            result.value[2]["html"]
                .as_str()
                .unwrap()
                .contains("<h2>Heading</h2>")
        );
    }

    #[test]
    fn absent_legacy_field_is_not_empty_or_null_structured_data() {
        assert!(input(&json!({})).unwrap().is_none());
        assert!(input(&json!({"blocks":null})).is_err());
        assert!(input(&json!({"blocks":[]})).is_err());
        let mut md = block(1, "markdown");
        md["markdown"] = json!("Alpha");
        assert!(normalize(&json!([md, md])).is_err());
    }

    #[test]
    fn rejects_ambiguous_video_and_invalid_file_names() {
        let mut vid = block(1, "video");
        for url in [
            "javascript:alert(1)",
            "https://user:pass@example.invalid/name",
            "//example.invalid/name",
            "data:video/mp4,abc",
        ] {
            vid["url"] = json!(url);
            assert!(normalize(&json!([vid])).is_err(), "{url}");
        }
        vid["url"] = json!("https://example.invalid/clip.mp4");
        vid["asset_id"] = json!(Uuid::from_u128(20));
        assert!(normalize(&json!([vid])).is_err());
        let mut code = block(2, "code");
        for name in [
            "../escape",
            "/absolute",
            "C:/path",
            "src//a",
            "nested\\name",
        ] {
            code["files"] = json!([{"name":name, "content":""}]);
            assert!(normalize(&json!([code])).is_err(), "{name}");
        }
        code["files"] = json!([{"name":"src", "content":""},{"name":"SRC/a", "content":""}]);
        assert!(normalize(&json!([code])).is_err());
        code["files"] = json!([{"name":"a", "content":""},{"name":"A", "content":""}]);
        assert!(normalize(&json!([code])).is_err());
        code["files"] = json!([{"name":"Main.java", "content":""}]);
        code["entrypoint"] = json!("main.java");
        assert!(normalize(&json!([code])).is_err());
    }

    #[test]
    fn single_uploaded_video_preserves_legacy_seek_bridge() {
        let mut video = block(1, "video");
        let (asset, sub) = (Uuid::from_u128(21), Uuid::from_u128(22));
        video["asset_id"] = json!(asset);
        video["subtitle_asset_id"] = json!(sub);
        let b = normalize(&json!([video])).unwrap();
        let bridge = b.bridge(&BTreeMap::new());
        assert_eq!(bridge.kind, "video");
        assert_eq!(bridge.asset, Some(asset));
        assert_eq!(bridge.subtitle, Some(sub));
        assert!(bridge.markdown.is_empty());

        let mut url = block(2, "video");
        url["url"] = json!("https://video.example.invalid/class.mp4");
        let projected = normalize(&json!([url])).unwrap().bridge(&BTreeMap::new());
        assert_eq!(projected.kind, "content");
        assert!(projected.asset.is_none());
    }

    #[test]
    fn payload_caps_measure_utf8_bytes() {
        let mut code = block(1, "code");
        code["files"] = json!([{"name":"demo.txt", "content":"甲".repeat(87_382)}]);
        assert!(normalize(&json!([code])).is_err());
        let mut markdown = block(2, "markdown");
        markdown["markdown"] = json!("x".repeat(1_000_001));
        assert!(normalize(&json!([markdown])).is_err());
    }
}
