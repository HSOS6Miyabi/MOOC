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
use image::{ImageFormat, ImageReader, Limits};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io::Cursor, sync::Arc};

const PREFIX: &str = "data:image/webp;base64,";
const MAX_BYTES: usize = 512 * 1024;

pub fn normalize_image(value: &str, favicon: bool) -> Result<String> {
    if value.is_empty() {
        return Ok(String::new());
    }
    let invalid = || bad("图片无效。请选择不超过 512 KiB 的 PNG、JPEG 或 WebP 图片");
    let (mime, encoded) = value.split_once(',').ok_or_else(invalid)?;
    if !matches!(
        mime,
        "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
    ) || encoded.len() > MAX_BYTES.div_ceil(3) * 4
    {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if bytes.len() > MAX_BYTES {
        return Err(invalid());
    }
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| invalid())?;
    let expected = match mime {
        "data:image/png;base64" => ImageFormat::Png,
        "data:image/jpeg;base64" => ImageFormat::Jpeg,
        _ => ImageFormat::WebP,
    };
    if reader.format() != Some(expected) {
        return Err(invalid());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| invalid())?;
    let size = if favicon { 128 } else { 512 };
    let image = image.thumbnail(size, size);
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, ImageFormat::WebP)
        .map_err(|_| invalid())?;
    let output = output.into_inner();
    if output.len() > MAX_BYTES {
        return Err(bad("图片转换后超过 512 KiB，请减小图片尺寸"));
    }
    Ok(format!("{PREFIX}{}", STANDARD.encode(output)))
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
    let config = runtime_settings::load(app).await?;
    let name = config.text("SITE_NAME");
    let description = config.text("SITE_DESCRIPTION");
    Ok(json!({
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
        "mcp_description": fallback(config.text("SITE_MCP_DESCRIPTION"), &description),
        "landing": {
            "slide_1_label": config.text("SITE_LANDING_SLIDE_1_LABEL"),
            "slide_1_short": config.text("SITE_LANDING_SLIDE_1_SHORT"),
            "slide_1_title": config.text("SITE_LANDING_SLIDE_1_TITLE"),
            "slide_1_description": config.text("SITE_LANDING_SLIDE_1_DESCRIPTION"),
            "slide_2_label": config.text("SITE_LANDING_SLIDE_2_LABEL"),
            "slide_2_short": config.text("SITE_LANDING_SLIDE_2_SHORT"),
            "slide_2_title": config.text("SITE_LANDING_SLIDE_2_TITLE"),
            "slide_2_description": config.text("SITE_LANDING_SLIDE_2_DESCRIPTION"),
            "slide_3_label": config.text("SITE_LANDING_SLIDE_3_LABEL"),
            "slide_3_short": config.text("SITE_LANDING_SLIDE_3_SHORT"),
            "slide_3_title": config.text("SITE_LANDING_SLIDE_3_TITLE"),
            "slide_3_description": config.text("SITE_LANDING_SLIDE_3_DESCRIPTION"),
            "hero_caption": config.text("SITE_LANDING_HERO_CAPTION"),
            "hero_tagline": config.text("SITE_LANDING_HERO_TAGLINE"),
            "features_eyebrow": config.text("SITE_LANDING_FEATURES_EYEBROW"),
            "features_title": config.text("SITE_LANDING_FEATURES_TITLE"),
            "features_description": config.text("SITE_LANDING_FEATURES_DESCRIPTION"),
            "feature_1_title": config.text("SITE_LANDING_FEATURE_1_TITLE"),
            "feature_1_description": config.text("SITE_LANDING_FEATURE_1_DESCRIPTION"),
            "feature_2_title": config.text("SITE_LANDING_FEATURE_2_TITLE"),
            "feature_2_description": config.text("SITE_LANDING_FEATURE_2_DESCRIPTION"),
            "feature_3_title": config.text("SITE_LANDING_FEATURE_3_TITLE"),
            "feature_3_description": config.text("SITE_LANDING_FEATURE_3_DESCRIPTION"),
            "feature_4_title": config.text("SITE_LANDING_FEATURE_4_TITLE"),
            "feature_4_description": config.text("SITE_LANDING_FEATURE_4_DESCRIPTION"),
            "feature_5_title": config.text("SITE_LANDING_FEATURE_5_TITLE"),
            "feature_5_description": config.text("SITE_LANDING_FEATURE_5_DESCRIPTION"),
            "feature_6_title": config.text("SITE_LANDING_FEATURE_6_TITLE"),
            "feature_6_description": config.text("SITE_LANDING_FEATURE_6_DESCRIPTION"),
            "experience_eyebrow": config.text("SITE_LANDING_EXPERIENCE_EYEBROW"),
            "experience_title": config.text("SITE_LANDING_EXPERIENCE_TITLE"),
            "experience_description": config.text("SITE_LANDING_EXPERIENCE_DESCRIPTION"),
            "experience_chip": config.text("SITE_LANDING_EXPERIENCE_CHIP"),
            "student_title": config.text("SITE_LANDING_STUDENT_TITLE"),
            "student_description": config.text("SITE_LANDING_STUDENT_DESCRIPTION"),
            "teacher_title": config.text("SITE_LANDING_TEACHER_TITLE"),
            "teacher_description": config.text("SITE_LANDING_TEACHER_DESCRIPTION"),
            "login_note": config.text("SITE_LANDING_LOGIN_NOTE"),
            "invite_description": config.text("SITE_LANDING_INVITE_DESCRIPTION"),
            "footer_tagline": config.text("SITE_LANDING_FOOTER_TAGLINE")
        }
    }))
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
    let config = runtime_settings::load(&app).await?;
    let value = config.text(key);
    let bytes = STANDARD
        .decode(value.strip_prefix(PREFIX).ok_or_else(missing)?)
        .map_err(|_| missing())?;
    let mut headers = HeaderMap::new();
    headers.insert("content-type", HeaderValue::from_static("image/webp"));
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
        let image = image::DynamicImage::new_rgba8(1024, 256);
        let mut bytes = Cursor::new(Vec::new());
        image.write_to(&mut bytes, ImageFormat::Png).unwrap();
        let value = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(bytes.into_inner())
        );
        let normalized = normalize_image(&value, true).unwrap();
        let bytes = STANDARD
            .decode(normalized.strip_prefix(PREFIX).unwrap())
            .unwrap();
        assert_eq!(image::guess_format(&bytes).unwrap(), ImageFormat::WebP);
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (128, 32));
        assert_eq!(decoded.to_rgba8().get_pixel(0, 0).0, [0, 0, 0, 0]);
    }
}
