use crate::{
    App, auth,
    domain::{Result, bad, forbidden, missing},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::HeaderMap,
    response::Response,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/me/profile", get(get_own).patch(update_own))
        .route(
            "/me/profile/avatar",
            post(upload_own_avatar)
                .delete(remove_own_avatar)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route(
            "/admin/users/{user}/profile/avatar",
            post(upload_admin_avatar)
                .delete(remove_admin_avatar)
                .layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route("/avatars/{id}", get(get_avatar))
        .route(
            "/admin/users/{user}/profile",
            get(get_admin).patch(update_admin),
        )
}

const SELECT_PROFILE: &str = "SELECT jsonb_build_object('id',id,'username',username,'display_name',display_name,'email',email,'email_verified',email_verified_at IS NOT NULL,'student_no',student_no,'department',department,'phone',phone,'bio',bio,'platform_role',platform_role,'identity_source',identity_source,'avatar_asset_id',avatar_asset_id) FROM users WHERE id=$1";

async fn profile(app: &App, user: Uuid) -> Result<Json<Value>> {
    let mut value: Value = sqlx::query_scalar(SELECT_PROFILE)
        .bind(user)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(missing)?;
    let status = crate::profile_completion::status(app, user).await?;
    value["email_verification_required"] = json!(status.verification_required);
    Ok(Json(value))
}

async fn get_own(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    profile(&app, user.id).await
}

async fn administrator(app: &App, headers: &HeaderMap) -> Result<auth::User> {
    let user = auth::current(app, headers).await?;
    if user.platform_role != "admin" {
        return Err(forbidden());
    }
    Ok(user)
}

async fn get_admin(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
) -> Result<Json<Value>> {
    administrator(&app, &headers).await?;
    profile(&app, target).await
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProfileUpdate {
    display_name: Option<String>,
    email: Option<String>,
    student_no: Option<String>,
    department: Option<String>,
    phone: Option<String>,
    bio: Option<String>,
}

fn checked(
    value: Option<String>,
    limit: usize,
    label: &str,
    required: bool,
) -> Result<Option<String>> {
    value
        .map(|value| {
            let value = value.trim().to_string();
            if value.chars().count() > limit
                || (required && value.is_empty())
                || value
                    .chars()
                    .any(|c| c.is_control() && c != '\n' && c != '\t')
            {
                return Err(bad(&format!("{label} 无效或过长")));
            }
            if label != "个人简介" && value.chars().any(char::is_control) {
                return Err(bad(&format!("{label} 不得包含控制字符")));
            }
            Ok(value)
        })
        .transpose()
}

async fn update(
    app: &App,
    actor: Uuid,
    target: Uuid,
    body: ProfileUpdate,
    admin: bool,
) -> Result<Json<Value>> {
    if !admin && (body.student_no.is_some() || body.department.is_some()) {
        return Err(forbidden());
    }
    let name = checked(body.display_name, 200, "姓名", true)?;
    let email = checked(body.email, 254, "电子邮箱", false)?;
    if let Some(value) = &email {
        if !value.is_empty()
            && (!value.split_once('@').is_some_and(|(local, domain)| {
                !local.is_empty() && !domain.is_empty() && !domain.contains('@')
            }) || value.chars().any(char::is_whitespace))
        {
            return Err(bad("电子邮箱格式无效"));
        }
    }
    let student_no = checked(body.student_no, 100, "学号或工号", false)?;
    let department = checked(body.department, 200, "院系或部门", false)?;
    let phone = checked(body.phone, 80, "联系电话", false)?;
    let bio = checked(body.bio, 2000, "个人简介", false)?;
    let fields: Vec<String> = [
        ("display_name", &name),
        ("email", &email),
        ("student_no", &student_no),
        ("department", &department),
        ("phone", &phone),
        ("bio", &bio),
    ]
    .into_iter()
    .filter_map(|(key, value)| value.as_ref().map(|_| key.to_string()))
    .collect();
    if fields.is_empty() {
        return profile(app, target).await;
    }
    let completion = if !admin && email.is_some() {
        Some(crate::profile_completion::status(app, target).await?)
    } else {
        None
    };
    let mut tx = app.db.begin().await?;
    let before: Value = sqlx::query_scalar(&format!("{SELECT_PROFILE} FOR UPDATE"))
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    if let Some(completion) = completion {
        if email.as_deref() != before["email"].as_str() {
            if completion.verification_required {
                return Err(bad("请通过邮箱验证功能修改电子邮箱"));
            }
            if let Some(value) = &email {
                if (completion.mode == "required" || !value.is_empty())
                    && completion.eligible
                    && !crate::mail::address(value)
                {
                    return Err(bad("请输入有效的电子邮箱"));
                }
            }
        }
    }
    let updated = sqlx::query("UPDATE users SET display_name=COALESCE($2,display_name),email=COALESCE($3,email),student_no=COALESCE($4,student_no),department=COALESCE($5,department),phone=COALESCE($6,phone),bio=COALESCE($7,bio),profile_overrides=ARRAY(SELECT DISTINCT unnest(profile_overrides || $8::text[])) WHERE id=$1")
        .bind(target)
        .bind(name)
        .bind(email)
        .bind(student_no)
        .bind(department)
        .bind(phone)
        .bind(bio)
        .bind(&fields)
        .execute(&mut *tx)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(missing());
    }
    let after: Value = sqlx::query_scalar(SELECT_PROFILE)
        .bind(target)
        .fetch_one(&mut *tx)
        .await?;
    let action = if admin {
        "admin_profile_updated"
    } else {
        "profile_updated"
    };
    sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
        .bind(Uuid::new_v4())
        .bind(actor)
        .bind(action)
        .bind(json!({"user_id":target,"fields":fields,"before":before,"after":after}))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    profile(app, target).await
}

async fn update_own(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<ProfileUpdate>,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    update(&app, user.id, user.id, body, false).await
}

async fn update_admin(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
    Json(body): Json<ProfileUpdate>,
) -> Result<Json<Value>> {
    let user = administrator(&app, &headers).await?;
    update(&app, user.id, target, body, true).await
}

const AVATAR_SIZE: u32 = 512;
const AVATAR_UPLOAD_LIMIT: usize = 2 * 1024 * 1024;

fn encode_avatar(bytes: &[u8], format: image::ImageFormat) -> anyhow::Result<(Vec<u8>, Value)> {
    anyhow::ensure!(
        matches!(format, image::ImageFormat::Png | image::ImageFormat::WebP),
        "头像必须是 PNG 或 WebP 图片"
    );
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?;
    anyhow::ensure!(reader.format() == Some(format), "头像实际格式与扩展名不符");
    anyhow::ensure!(
        reader.into_dimensions()? == (AVATAR_SIZE, AVATAR_SIZE),
        "请先将头像裁剪为 512×512 像素"
    );
    let (data, mut metadata) = crate::assets::encode_image(bytes, true)?;
    metadata["purpose"] = json!("user_avatar");
    Ok((data, metadata))
}

async fn read_avatar(
    app: &App,
    actor: &auth::User,
    mut multipart: Multipart,
) -> Result<(Vec<u8>, Value)> {
    let policy = crate::security::load(app).await?;
    let mut file = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|_| bad("头像上传格式无效"))?
    {
        if field.name() != Some("file") || file.is_some() {
            return Err(bad("每次只上传一张头像"));
        }
        let filename = field.file_name().unwrap_or("").to_ascii_lowercase();
        let format = if filename.ends_with(".png") {
            image::ImageFormat::Png
        } else if filename.ends_with(".webp") {
            image::ImageFormat::WebP
        } else {
            return Err(bad("头像必须是 PNG 或 WebP 图片"));
        };
        if filename.len() > 255 {
            return Err(bad("文件名过长"));
        }
        policy.asset_upload(&actor.platform_role, &filename, 1)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(|_| bad("读取头像失败"))? {
            let size = bytes.len() + chunk.len();
            if size > AVATAR_UPLOAD_LIMIT {
                return Err(bad("裁剪后的头像不能超过 2 MiB"));
            }
            policy.asset_upload(&actor.platform_role, &filename, size as u64)?;
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err(bad("头像不能为空"));
        }
        file = Some((bytes, format));
    }
    let (bytes, format) = file.ok_or_else(|| bad("请选择头像"))?;
    let runtime = crate::runtime_settings::load(app).await?;
    let permit = crate::assets::image_permit(runtime.number("IMAGE_CONCURRENCY") as usize).await;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        encode_avatar(&bytes, format)
    })
    .await
    .map_err(anyhow::Error::from)?
    .map_err(|error| bad(&error.to_string()))
}

async fn replace_avatar(
    app: &App,
    actor: &auth::User,
    target: Uuid,
    image: Option<(Vec<u8>, Value)>,
) -> Result<Json<Value>> {
    let prepared = if let Some((data, metadata)) = image {
        let id = Uuid::new_v4();
        let path = app.storage.allocate(&format!("{id}.webp")).await?;
        Some((id, path, data, metadata))
    } else {
        None
    };
    let mut tx = app.db.begin().await?;
    // Match the asset retention lock order so expiry cannot race a reference change.
    sqlx::query("LOCK TABLE assets IN ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let before: Value = sqlx::query_scalar(&format!("{SELECT_PROFILE} FOR UPDATE"))
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    let mut stored_path = None;
    let result: Result<Value> = async {
        let avatar = if let Some((id, path, data, metadata)) = prepared {
            let remote = app.storage.provider_using(&path, &mut *tx).await?;
            stored_path = Some(path.clone());
            app.storage
                .write_typed_resolved(&path, &data, "image/webp", remote)
                .await?;
            sqlx::query("INSERT INTO assets(id,owner_id,name,path,media_type,size,state,metadata) VALUES($1,$2,'avatar.webp',$3,'image/webp',$4,'ready',$5)")
                .bind(id)
                .bind(target)
                .bind(path)
                .bind(data.len() as i64)
                .bind(metadata)
                .execute(&mut *tx)
                .await?;
            Some(id)
        } else {
            None
        };
        sqlx::query("UPDATE users SET avatar_asset_id=$2 WHERE id=$1")
            .bind(target)
            .bind(avatar)
            .execute(&mut *tx)
            .await?;
        let after: Value = sqlx::query_scalar(SELECT_PROFILE)
            .bind(target)
            .fetch_one(&mut *tx)
            .await?;
        let action = if actor.id == target {
            "profile_updated"
        } else {
            "admin_profile_updated"
        };
        sqlx::query("INSERT INTO audit_log(id,actor_id,action,details) VALUES($1,$2,$3,$4)")
            .bind(Uuid::new_v4())
            .bind(actor.id)
            .bind(action)
            .bind(json!({"user_id":target,"fields":["avatar_asset_id"],"before":before,"after":after}))
            .execute(&mut *tx)
            .await?;
        Ok(after)
    }
    .await;
    match result {
        Ok(after) => {
            tx.commit().await?;
            Ok(Json(after))
        }
        Err(error) => {
            let _ = tx.rollback().await;
            if let Some(path) = stored_path {
                if let Err(cleanup) = app.storage.remove_file(&path).await {
                    tracing::warn!(error=?cleanup, "failed to remove uncommitted avatar");
                }
            }
            Err(error)
        }
    }
}

async fn upload_own_avatar(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    multipart: Multipart,
) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    let image = read_avatar(&app, &user, multipart).await?;
    replace_avatar(&app, &user, user.id, Some(image)).await
}

async fn upload_admin_avatar(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
    multipart: Multipart,
) -> Result<Json<Value>> {
    let actor = administrator(&app, &headers).await?;
    let image = read_avatar(&app, &actor, multipart).await?;
    replace_avatar(&app, &actor, target, Some(image)).await
}

async fn remove_own_avatar(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = auth::current(&app, &headers).await?;
    replace_avatar(&app, &user, user.id, None).await
}

async fn remove_admin_avatar(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(target): Path<Uuid>,
) -> Result<Json<Value>> {
    let actor = administrator(&app, &headers).await?;
    replace_avatar(&app, &actor, target, None).await
}

async fn get_avatar(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let user = auth::current(&app, &headers).await?;
    if auth::restricted_exam(&app, user.id).await?.is_some() {
        return Err(forbidden());
    }
    let visible: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users u JOIN assets a ON a.id=u.avatar_asset_id WHERE a.id=$1 AND a.owner_id=u.id AND a.recycle_at IS NULL AND a.state='ready' AND a.media_type='image/webp' AND a.metadata->>'purpose'='user_avatar')")
        .bind(id)
        .fetch_one(&app.db)
        .await?;
    if !visible {
        return Err(missing());
    }
    crate::assets::authorized_response(app, headers, id, false).await
}

#[cfg(test)]
mod avatar_tests {
    use super::*;

    #[test]
    fn validates_crop_and_encodes_lossless_webp() {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(AVATAR_SIZE, AVATAR_SIZE)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let (encoded, metadata) = encode_avatar(bytes.get_ref(), image::ImageFormat::Png).unwrap();
        assert_eq!(
            image::guess_format(&encoded).unwrap(),
            image::ImageFormat::WebP
        );
        assert_eq!(metadata["width"], AVATAR_SIZE);
        assert_eq!(metadata["height"], AVATAR_SIZE);
        assert_eq!(metadata["lossless"], true);
        assert!(encode_avatar(bytes.get_ref(), image::ImageFormat::WebP).is_err());
        let mut small = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(64, 64)
            .write_to(&mut small, image::ImageFormat::Png)
            .unwrap();
        assert!(encode_avatar(small.get_ref(), image::ImageFormat::Png).is_err());
        assert!(encode_avatar(b"invalid", image::ImageFormat::Png).is_err());
    }
}
