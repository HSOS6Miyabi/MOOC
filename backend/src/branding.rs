use crate::{
    App,
    domain::{Result, bad, missing},
    runtime_settings::{self, RuntimeSettings},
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

fn image_url(config: &RuntimeSettings, key: &str, kind: &str) -> String {
    let value = config.text(key);
    if !value.starts_with(PREFIX) {
        return String::new();
    }
    let digest = format!("{:x}", Sha256::digest(value.as_bytes()));
    format!("/api/v1/auth/branding/{kind}?v={digest}")
}

pub async fn load(app: &App) -> Result<Value> {
    let config = runtime_settings::load_with_images(app).await?;
    let name = config.text("SITE_NAME");
    let description = config.text("SITE_DESCRIPTION");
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
        "name": name,
        "short_name": fallback(config.text("SITE_SHORT_NAME"), &name),
        "browser_title": fallback(config.text("SITE_BROWSER_TITLE"), &name),
        "description": description,
        "logo_url": image_url(&config, "SITE_LOGO", "logo"),
        "favicon_url": fallback(image_url(&config, "SITE_FAVICON", "favicon"), "/favicon.svg"),
        "login_title": config.text("SITE_LOGIN_TITLE"),
        "login_description": config.text("SITE_LOGIN_DESCRIPTION"),
        "login_badge": config.text("SITE_LOGIN_BADGE"),
        "login_form_title": config.text("SITE_LOGIN_FORM_TITLE"),
        "login_form_description": config.text("SITE_LOGIN_FORM_DESCRIPTION"),
        "login_button": config.text("SITE_LOGIN_BUTTON"),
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
    let bytes = STANDARD
        .decode(value.strip_prefix(PREFIX).ok_or_else(missing)?)
        .map_err(|_| missing())?;
    let mut headers = HeaderMap::new();
    headers.insert("content-type", HeaderValue::from_static("image/avif"));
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
