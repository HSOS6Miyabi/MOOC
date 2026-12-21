use crate::{
    App,
    domain::{Result, bad, missing},
    runtime_settings,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue},
    routing::get,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;

const PREFIX: &str = "data:image/avif;base64,";
const WEBP_PREFIX: &str = "data:image/webp;base64,";
const MAX_BYTES: usize = 512 * 1024;

pub fn normalize_image(value: &str, favicon: bool) -> Result<String> {
    if value.is_empty() {
        return Ok(String::new());
    }
    let invalid = || bad("请选择不超过 512 KiB 的 AVIF 图片");
    let encoded = value.strip_prefix(PREFIX).ok_or_else(invalid)?;
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    let metadata = crate::assets::validate_avif(&bytes).map_err(|_| invalid())?;
    let maximum = if favicon { 128 } else { 512 };
    if metadata["width"].as_u64().unwrap_or(0) > maximum
        || metadata["height"].as_u64().unwrap_or(0) > maximum
    {
        return Err(bad("站点图片尺寸超出限制"));
    }
    Ok(format!("{PREFIX}{}", STANDARD.encode(bytes)))
}

fn fallback(value: String, default: &str) -> String {
    if value.is_empty() {
        default.to_owned()
    } else {
        value
    }
}

fn stored_image(value: &str) -> Option<(&'static str, &str)> {
    if let Some(encoded) = value.strip_prefix(PREFIX) {
        Some(("image/avif", encoded))
    } else {
        value
            .strip_prefix(WEBP_PREFIX)
            .map(|encoded| ("image/webp", encoded))
    }
}

fn image_details(value: &str, kind: &str) -> (String, &'static str) {
    let Some((mime, _)) = stored_image(value) else {
        return (String::new(), "");
    };
    let digest = format!("{:x}", Sha256::digest(value.as_bytes()));
    (format!("/api/v1/auth/branding/{kind}?v={digest}"), mime)
}

pub fn normalize_config_image(value: &str, favicon: bool) -> Result<String> {
    if value.is_empty() || value.starts_with(PREFIX) {
        return normalize_image(value, favicon);
    }
    use image::{ImageFormat, ImageReader, Limits};
    use std::io::Cursor;

    let invalid = || bad("站点图片格式或尺寸无效");
    let (prefix, encoded) = value.split_once(',').ok_or_else(invalid)?;
    let expected = match prefix {
        "data:image/webp;base64" => ImageFormat::WebP,
        "data:image/png;base64" => ImageFormat::Png,
        "data:image/jpeg;base64" => ImageFormat::Jpeg,
        _ => return Err(invalid()),
    };
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| invalid())?;
    if reader.format() != Some(expected) {
        return Err(invalid());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| invalid())?;
    let maximum = if favicon { 128 } else { 512 };
    let mut output = Cursor::new(Vec::new());
    image
        .thumbnail(maximum, maximum)
        .write_to(&mut output, ImageFormat::WebP)
        .map_err(|_| invalid())?;
    let bytes = output.into_inner();
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    Ok(format!("{WEBP_PREFIX}{}", STANDARD.encode(bytes)))
}

pub(crate) const SSO_APPEARANCES_KEY: &str = "SITE_SSO_APPEARANCES_JSON";
const SSO_BACKGROUND: &str = "#164844";
const SSO_FOREGROUND: &str = "#e5faf5";

fn luminance(color: &str) -> Option<f64> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let rgb = u32::from_str_radix(hex, 16).ok()?;
    let linear = |byte: u32| {
        let value = f64::from(byte) / 255.0;
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(
        0.2126 * linear((rgb >> 16) & 255)
            + 0.7152 * linear((rgb >> 8) & 255)
            + 0.0722 * linear(rgb & 255),
    )
}

fn contrast(first: &str, second: &str) -> Option<f64> {
    let first = luminance(first)?;
    let second = luminance(second)?;
    Some((first.max(second) + 0.05) / (first.min(second) + 0.05))
}

pub(crate) fn normalize_login_color(value: &str, dark_background: bool) -> Result<String> {
    let color = value.trim().to_ascii_lowercase();
    if color.is_empty() {
        return Ok(color);
    }
    if luminance(&color).is_none() {
        return Err(bad("请使用 #RRGGBB 格式的颜色"));
    }
    if dark_background && contrast(&color, "#a8bfd4").is_none_or(|ratio| ratio < 4.5) {
        return Err(bad("登录背景须使用与浅色文字对比度至少为 4.5:1 的深色"));
    }
    Ok(color)
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
struct SsoAppearance {
    #[serde(skip_serializing_if = "String::is_empty")]
    label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    logo: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    background: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    foreground: String,
}

fn valid_appearance_key(key: &str) -> bool {
    if let Some(id) = key.strip_prefix("cas:") {
        return !id.is_empty()
            && id.len() <= 40
            && id
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    }
    key.strip_prefix("federation:")
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id))
}

pub(crate) fn normalize_sso_appearances(raw: &str) -> Result<String> {
    let invalid = || bad("单点登录按钮外观配置无效或超出大小限制");
    if raw.len() > 1024 * 1024 {
        return Err(invalid());
    }
    if raw.trim().is_empty() {
        return Ok("{}".into());
    }
    let entries: std::collections::BTreeMap<String, SsoAppearance> =
        serde_json::from_str(raw).map_err(|_| invalid())?;
    if entries.len() > 64 {
        return Err(invalid());
    }
    let mut normalized = serde_json::Map::new();
    for (key, mut appearance) in entries {
        if !valid_appearance_key(&key) {
            return Err(invalid());
        }
        appearance.label = appearance.label.trim().to_owned();
        if appearance.label.chars().count() > 100 || appearance.label.chars().any(char::is_control)
        {
            return Err(invalid());
        }
        appearance.background = normalize_login_color(&appearance.background, false)?;
        appearance.foreground = normalize_login_color(&appearance.foreground, false)?;
        let background = if appearance.background.is_empty() {
            SSO_BACKGROUND
        } else {
            &appearance.background
        };
        let foreground = if appearance.foreground.is_empty() {
            SSO_FOREGROUND
        } else {
            &appearance.foreground
        };
        if contrast(background, foreground).is_none_or(|ratio| ratio < 4.5) {
            return Err(bad("单点登录按钮文字与背景的对比度须至少为 4.5:1"));
        }
        if appearance.logo.len() > PREFIX.len() + (64 * 1024_usize).div_ceil(3) * 4 {
            return Err(invalid());
        }
        appearance.logo = normalize_image(&appearance.logo, false)?;
        let value = serde_json::to_value(appearance).map_err(|_| invalid())?;
        if value.as_object().is_some_and(|fields| !fields.is_empty()) {
            normalized.insert(key, value);
        }
    }
    serde_json::to_string(&normalized).map_err(|_| invalid())
}

pub(crate) async fn sso_appearances(app: &App) -> Result<serde_json::Map<String, Value>> {
    let raw = runtime_settings::load_brand_image(app, SSO_APPEARANCES_KEY).await?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub async fn load(app: &App) -> Result<Value> {
    let config = runtime_settings::load_with_images(app).await?;
    let name = config.text("SITE_NAME");
    let description = config.text("SITE_DESCRIPTION");
    let (logo_url, logo_mime_type) = image_details(&config.text("SITE_LOGO"), "logo");
    let (favicon_url, favicon_mime_type) = image_details(&config.text("SITE_FAVICON"), "favicon");
    let mut landing = serde_json::Map::new();
    for key in [
        "slide_1_label",
        "slide_1_short",
        "slide_1_title",
        "slide_1_description",
        "slide_2_label",
        "slide_2_short",
        "slide_2_title",
        "slide_2_description",
        "slide_3_label",
        "slide_3_short",
        "slide_3_title",
        "slide_3_description",
        "hero_caption",
        "hero_tagline",
        "features_eyebrow",
        "features_title",
        "features_description",
        "feature_1_title",
        "feature_1_description",
        "feature_2_title",
        "feature_2_description",
        "feature_3_title",
        "feature_3_description",
        "feature_4_title",
        "feature_4_description",
        "feature_5_title",
        "feature_5_description",
        "feature_6_title",
        "feature_6_description",
        "experience_eyebrow",
        "experience_title",
        "experience_description",
        "experience_chip",
        "student_title",
        "student_description",
        "teacher_title",
        "teacher_description",
        "login_note",
        "invite_description",
        "footer_tagline",
    ] {
        let setting = format!("SITE_LANDING_{}", key.to_ascii_uppercase());
        landing.insert(key.to_owned(), json!(config.text(&setting)));
    }
    let mut branding = json!({
        "avatar_policy": config.text("SITE_AVATAR_POLICY"),
        "name": name,
        "short_name": fallback(config.text("SITE_SHORT_NAME"), &name),
        "browser_title": fallback(config.text("SITE_BROWSER_TITLE"), &name),
        "description": description,
        "logo_url": logo_url,
        "logo_mime_type": logo_mime_type,
        "favicon_url": fallback(favicon_url, "/favicon.svg"),
        "favicon_mime_type": if favicon_mime_type.is_empty() { "image/svg+xml" } else { favicon_mime_type },
        "login_title": config.text("SITE_LOGIN_TITLE"),
        "login_description": config.text("SITE_LOGIN_DESCRIPTION"),
        "login_badge": config.text("SITE_LOGIN_BADGE"),
        "login_form_title": config.text("SITE_LOGIN_FORM_TITLE"),
        "login_form_description": config.text("SITE_LOGIN_FORM_DESCRIPTION"),
        "login_button": config.text("SITE_LOGIN_BUTTON"),
        "login_accent_color": config.text("SITE_LOGIN_ACCENT_COLOR"),
        "login_background_color": config.text("SITE_LOGIN_BACKGROUND_COLOR"),
        "home_title": config.text("SITE_HOME_TITLE"),
        "home_eyebrow": config.text("SITE_HOME_EYEBROW"),
        "home_description": config.text("SITE_HOME_DESCRIPTION"),
        "workspace_label": config.text("SITE_WORKSPACE_LABEL"),
        "workspace_tagline": config.text("SITE_WORKSPACE_TAGLINE"),
        "footer": config.text("SITE_FOOTER"),
        "api_title": fallback(config.text("SITE_API_TITLE"), &format!("{name} API")),
        "api_description": fallback(config.text("SITE_API_DESCRIPTION"), &description),
        "mcp_name": fallback(config.text("SITE_MCP_NAME"), &name),
        "mcp_description": fallback(config.text("SITE_MCP_DESCRIPTION"), &description)
    });
    branding["landing"] = Value::Object(landing);
    Ok(branding)
}

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/auth/branding", get(document))
        .route("/auth/branding/{kind}", get(asset))
}

async fn document(State(app): State<Arc<App>>) -> Result<Json<Value>> {
    Ok(Json(load(&app).await?))
}

async fn asset(
    State(app): State<Arc<App>>,
    Path(kind): Path<String>,
) -> Result<(HeaderMap, Vec<u8>)> {
    let key = match kind.as_str() {
        "logo" => "SITE_LOGO",
        "favicon" => "SITE_FAVICON",
        _ => return Err(missing()),
    };
    let value = runtime_settings::load_brand_image(&app, key).await?;
    let (mime, encoded) = stored_image(&value).ok_or_else(missing)?;
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(missing());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| missing())?;
    if bytes.len() > MAX_BYTES {
        return Err(missing());
    }
    let mut headers = HeaderMap::new();
    headers.insert("content-type", HeaderValue::from_static(mime));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    Ok((headers, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sso_appearance_validation() {
        let key = "cas:school";
        let values = json!({"cas:school":{"label":"校园认证","background":"#005539","foreground":"#FFFFFF"}});
        let result: Value =
            serde_json::from_str(&normalize_sso_appearances(&values.to_string()).unwrap()).unwrap();
        assert_eq!(result[key]["foreground"], "#ffffff");
        assert_eq!(
            normalize_sso_appearances(r#"{"cas:default":{}}"#).unwrap(),
            "{}"
        );
        for raw in [
            r#"{"cas:school":{"background":"red"}}"#,
            r##"{"cas:school":{"foreground":"#164844"}}"##,
            r#"{"cas:school":{"logo":"https://example.org/logo.png"}}"#,
            r#"{"cas:school":{"logo":"data:image/svg+xml;base64,PHN2Zz4="}}"#,
            r#"{"cas:school":{"logo":"data:image/avif;base64,AAAA"}}"#,
            r#"{"ldap:school":{"label":"校园认证"}}"#,
            r#"{"cas:school":{"unknown":"value"}}"#,
        ] {
            assert!(normalize_sso_appearances(raw).is_err(), "{raw}");
        }
        assert!(normalize_login_color("#ffffff", true).is_err());
        assert_eq!(normalize_login_color("#102030", true).unwrap(), "#102030");
        assert!(normalize_login_color("#AABBCC", false).is_ok());
        assert!(normalize_login_color("url(example.org)", false).is_err());
        let logo = format!("{PREFIX}{}", STANDARD.encode(crate::assets::avif_fixture()));
        let values = json!({"cas:school":{"logo":logo}});
        assert!(normalize_sso_appearances(&values.to_string()).is_ok());
    }

    #[test]
    fn stored_brand_images_keep_their_media_type() {
        let webp = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvH8AHAAdQpl40r/+BiOh/AAA=";
        let (url, mime) = image_details(webp, "logo");
        assert!(url.starts_with("/api/v1/auth/branding/logo?v="));
        assert_eq!(mime, "image/webp");
        assert_eq!(stored_image(webp).unwrap().0, "image/webp");
        assert!(
            normalize_config_image(webp, true)
                .unwrap()
                .starts_with(WEBP_PREFIX)
        );
        assert!(normalize_image(webp, true).is_err());
        assert!(stored_image("data:image/svg+xml;base64,AAAA").is_none());
        assert_eq!(image_details("", "favicon"), (String::new(), ""));
    }

    #[test]
    fn only_bounded_raster_images_are_accepted() {
        assert_eq!(normalize_image("", false).unwrap(), "");
        assert!(normalize_image("https://example.org/logo.png", false).is_err());
        assert!(normalize_image("data:image/svg+xml;base64,PHN2Zy8+", false).is_err());
        assert!(normalize_image("data:image/png;base64,AAAA", false).is_err());
        let bytes = crate::assets::avif_fixture();
        let value = format!("{PREFIX}{}", STANDARD.encode(&bytes));
        assert_eq!(normalize_image(&value, false).unwrap(), value);
        assert!(normalize_image(&value, true).is_err());
    }
}
