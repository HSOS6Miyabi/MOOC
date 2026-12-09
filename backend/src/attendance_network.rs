use crate::{
    App, auth,
    domain::{Error, Result, bad, forbidden},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Sha256;
use std::{net::IpAddr, sync::Arc};
use uuid::Uuid;

pub struct NetworkConfig {
    pub url: String,
    key: String,
}

impl NetworkConfig {
    pub fn from_runtime(
        settings: &crate::runtime_settings::RuntimeSettings,
        public_url: &str,
    ) -> Result<Self> {
        let url = settings.text("ATTENDANCE_NETWORK_URL");
        let key = settings.text("ATTENDANCE_NETWORK_PROXY_SECRET");
        if url.trim().is_empty() {
            return Err(bad("管理员尚未配置校内考勤接口地址"));
        }
        if !valid_key(&key) {
            return Err(bad("管理员尚未正确配置校内考勤代理密钥"));
        }
        let parsed = url::Url::parse(&url).map_err(|_| bad("校内考勤接口地址格式无效"))?;
        if !matches!(parsed.scheme(), "http" | "https")
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(bad("校内考勤接口地址格式无效"));
        }
        if public_url.starts_with("https://") && parsed.scheme() != "https" {
            return Err(bad("校内考勤接口必须使用 HTTPS"));
        }
        Ok(Self {
            url: parsed.to_string(),
            key,
        })
    }

    fn mac(&self, message: &str) -> Hmac<Sha256> {
        keyed_mac(self.key.as_bytes(), message)
    }

    fn teacher_ticket(&self, now: i64) -> String {
        let message = format!("teacher|{}|{}", Uuid::new_v4().simple(), now + 90);
        let signature = URL_SAFE_NO_PAD.encode(self.mac(&message).finalize().into_bytes());
        format!("{message}.{signature}")
    }

    fn valid_teacher_ticket(&self, ticket: &str, now: i64) -> bool {
        let Some((message, signature)) = ticket.rsplit_once('.') else {
            return false;
        };
        let mut fields = message.split('|');
        if fields.next() != Some("teacher") || fields.next().is_none_or(|nonce| nonce.len() != 32) {
            return false;
        }
        let expiry = fields.next().and_then(|value| value.parse::<i64>().ok());
        if fields.next().is_some()
            || !expiry.is_some_and(|expiry| expiry >= now && expiry <= now + 90)
        {
            return false;
        }
        URL_SAFE_NO_PAD
            .decode(signature)
            .is_ok_and(|signature| self.mac(message).verify_slice(&signature).is_ok())
    }

    fn accepts_proxy(&self, supplied: &str) -> bool {
        self.mac("campus-proxy")
            .verify_slice(
                &keyed_mac(supplied.as_bytes(), "campus-proxy")
                    .finalize()
                    .into_bytes(),
            )
            .is_ok()
    }
}

pub fn valid_key(value: &str) -> bool {
    (32..=256).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn keyed_mac(key: &[u8], message: &str) -> Hmac<Sha256> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key");
    mac.update(message.as_bytes());
    mac
}

pub(crate) fn ip_claim(key: Uuid, ip: IpAddr) -> String {
    URL_SAFE_NO_PAD.encode(
        keyed_mac(key.as_bytes(), &canonical_ip(ip).to_string())
            .finalize()
            .into_bytes(),
    )
}

pub fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(ip)),
        other => other,
    }
}

#[derive(Clone, Copy)]
pub struct NetworkRange {
    ip: IpAddr,
    prefix: u8,
}

impl NetworkRange {
    pub fn parse(raw: &str) -> Option<Self> {
        let (address, prefix) = raw.trim().split_once('/')?;
        let original: IpAddr = address.trim().parse().ok()?;
        let ip = canonical_ip(original);
        let mut prefix: u8 = prefix.trim().parse().ok()?;
        if original.is_ipv6() && ip.is_ipv4() {
            prefix = prefix.checked_sub(96)?;
        }
        let width = if ip.is_ipv4() { 32 } else { 128 };
        if prefix > width {
            return None;
        }
        let ip = match ip {
            IpAddr::V4(v) => IpAddr::V4((u32::from(v) & mask32(prefix)).into()),
            IpAddr::V6(v) => IpAddr::V6((u128::from(v) & mask128(prefix)).into()),
        };
        Some(Self { ip, prefix })
    }

    pub fn contains(self, address: IpAddr) -> bool {
        match (self.ip, canonical_ip(address)) {
            (IpAddr::V4(a), IpAddr::V4(b)) => u32::from(a) == (u32::from(b) & mask32(self.prefix)),
            (IpAddr::V6(a), IpAddr::V6(b)) => {
                u128::from(a) == (u128::from(b) & mask128(self.prefix))
            }
            _ => false,
        }
    }

    pub fn normalized(self) -> String {
        format!("{}/{}", self.ip, self.prefix)
    }
}

fn mask32(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - prefix)
    }
}

fn mask128(prefix: u8) -> u128 {
    if prefix == 0 {
        0
    } else {
        u128::MAX << (128 - prefix)
    }
}

fn cors(app: &App, headers: &HeaderMap) -> Result<HeaderMap> {
    let origin = app.public_url.trim_end_matches('/');
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(origin) {
        return Err(forbidden());
    }
    let mut response = HeaderMap::new();
    response.insert(
        "access-control-allow-origin",
        HeaderValue::from_str(origin).map_err(|_| forbidden())?,
    );
    response.insert("vary", HeaderValue::from_static("Origin"));
    response.insert(
        "cache-control",
        HeaderValue::from_static("private, no-store"),
    );
    response.insert(
        "access-control-allow-methods",
        HeaderValue::from_static("POST, OPTIONS"),
    );
    response.insert(
        "access-control-allow-headers",
        HeaderValue::from_static("Content-Type"),
    );
    response.insert(
        "access-control-allow-private-network",
        HeaderValue::from_static("true"),
    );
    Ok(response)
}

pub async fn preflight(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<(StatusCode, HeaderMap)> {
    Ok((StatusCode::NO_CONTENT, cors(&app, &headers)?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    ticket: String,
    code: Option<String>,
    position: Option<crate::attendance::Position>,
}

pub async fn network_proof(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    body: std::result::Result<Json<Probe>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let cors_headers = match cors(&app, &headers) {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    let result = match body {
        Ok(Json(body)) => accept_campus(&app, &headers, body).await,
        Err(_) => Err(crate::attendance::student_failure()),
    };
    let mut response = match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => Error(error.0, "考勤未通过，请重试或联系教师".into()).into_response(),
    };
    response.headers_mut().extend(cors_headers);
    response
}

async fn accept_campus(app: &App, headers: &HeaderMap, body: Probe) -> Result<Value> {
    let failure = crate::attendance::student_failure;
    let config = NetworkConfig::from_runtime(
        &crate::runtime_settings::load(app).await?,
        &app.public_url,
    )
    .map_err(|_| failure())?;
    let supplied = headers
        .get("x-smartcourse-attendance-proxy")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !config.accepts_proxy(supplied) {
        return Err(forbidden());
    }
    let ip = headers
        .get("x-smartcourse-attendance-ip")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<IpAddr>().ok())
        .map(canonical_ip)
        .filter(|ip| !ip.is_unspecified() && !ip.is_multicast() && !ip.is_loopback())
        .ok_or_else(failure)?;
    let now = Utc::now().timestamp();
    if body.ticket.len() <= 256 && config.valid_teacher_ticket(&body.ticket, now) {
        let cidr = format!("{ip}/{}", if ip.is_ipv4() { 16 } else { 64 });
        return Ok(json!({"ip":ip.to_string(),"cidr":cidr}));
    }
    crate::attendance::campus_submit(
        app,
        ip,
        crate::attendance::Submission {
            challenge: body.ticket,
            code: body.code,
            position: body.position,
        },
    )
    .await
}

pub async fn teacher_probe(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Path(class): Path<Uuid>,
) -> Result<Json<Value>> {
    if headers.contains_key("authorization") {
        return Err(forbidden());
    }
    let user = auth::current(&app, &headers).await?;
    auth::class_access(&app, &user, class, true).await?;
    let config = NetworkConfig::from_runtime(
        &crate::runtime_settings::load(&app).await?,
        &app.public_url,
    )?;
    Ok(Json(json!({
        "url":config.url,
        "ticket":config.teacher_ticket(Utc::now().timestamp())
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cidr_normalizes_host_bits_and_mapped_ipv4() {
        let range = NetworkRange::parse("172.20.52.66/16").unwrap();
        assert_eq!(range.normalized(), "172.20.0.0/16");
        assert!(range.contains("172.20.255.254".parse().unwrap()));
        assert!(range.contains("::ffff:172.20.52.66".parse().unwrap()));
        assert!(!range.contains("172.21.0.1".parse().unwrap()));
        assert_eq!(
            NetworkRange::parse("2001:db8::1234/64")
                .unwrap()
                .normalized(),
            "2001:db8::/64"
        );
        assert!(NetworkRange::parse("172.20.1.2/33").is_none());
        assert!(
            NetworkRange::parse("::ffff:172.20.1.2/112")
                .unwrap()
                .contains("172.20.0.1".parse().unwrap())
        );
        assert!(
            NetworkRange::parse("0.0.0.0/0")
                .unwrap()
                .contains("172.20.0.1".parse().unwrap())
        );
    }

    #[test]
    fn teacher_tickets_expire_and_claims_are_canonical() {
        let config = NetworkConfig {
            url: String::new(),
            key: "a".repeat(48),
        };
        let ticket = config.teacher_ticket(100);
        assert!(config.valid_teacher_ticket(&ticket, 190));
        assert!(!config.valid_teacher_ticket(&ticket, 191));
        assert!(!config.valid_teacher_ticket(&(ticket + "x"), 101));
        let key = Uuid::new_v4();
        assert_eq!(
            ip_claim(key, "172.20.52.66".parse().unwrap()),
            ip_claim(key, "::ffff:172.20.52.66".parse().unwrap())
        );
        assert_ne!(
            ip_claim(key, "172.20.52.66".parse().unwrap()),
            ip_claim(Uuid::new_v4(), "172.20.52.66".parse().unwrap())
        );
    }
}
