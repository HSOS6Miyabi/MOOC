use axum::body::Bytes;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use reqwest::{Client, Method, Response, header};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    io::{self, ErrorKind},
    path::Path,
    sync::OnceLock,
    time::Duration,
};
use tokio::io::AsyncReadExt;
use url::Url;
use uuid::Uuid;

pub const PART_SIZE: u64 = 16 * 1024 * 1024;

#[derive(Clone, sqlx::FromRow)]
pub struct Provider {
    pub id: Uuid,
    pub name: String,
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub key_prefix: String,
    pub path_style: bool,
    pub access_key: String,
    pub secret_key: String,
    pub session_token: String,
    pub direct_upload: bool,
    pub direct_download: bool,
    pub student_direct_download: bool,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, message)
}
fn remote_error(error: reqwest::Error) -> io::Error {
    io::Error::other(error.without_url())
}
fn encode(value: &str) -> String {
    let mut result = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            result.push(b as char);
        } else {
            result.push_str(&format!("%{b:02X}"));
        }
    }
    result
}
fn canonical_query(pairs: &[(String, String)]) -> String {
    let mut pairs: Vec<_> = pairs.iter().map(|(k, v)| (encode(k), encode(v))).collect();
    pairs.sort();
    pairs
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}
fn hmac(key: &[u8], data: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("valid HMAC key");
    mac.update(data.as_bytes());
    mac.finalize().into_bytes().to_vec()
}
fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
fn check_url(url: &Url) -> io::Result<()> {
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid("invalid S3 HTTP endpoint"));
    }
    Ok(())
}
fn safe_path(value: &str) -> bool {
    value.split('/').all(|part| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~'))
    })
}
fn operation_pairs(url: &Url) -> Vec<(String, String)> {
    url.query_pairs()
        .filter(|(k, _)| !k.to_ascii_lowercase().starts_with("x-amz-"))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}

impl Provider {
    pub fn validate(&self) -> io::Result<()> {
        let endpoint = Url::parse(&self.endpoint).map_err(|_| invalid("invalid S3 endpoint"))?;
        check_url(&endpoint)?;
        let path = endpoint.path().trim_matches('/');
        if endpoint.query().is_some()
            || (!path.is_empty() && !safe_path(path))
            || self.name.trim().is_empty()
            || self.name.chars().count() > 100
            || self.bucket.len() > 255
            || !safe_path(&self.bucket)
            || !self
                .bucket
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
            || self.region.is_empty()
            || !self
                .region
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || (!self.key_prefix.is_empty() && !safe_path(&self.key_prefix))
            || self.access_key.is_empty()
            || self.secret_key.is_empty()
        {
            return Err(invalid("invalid S3 provider settings"));
        }
        if !self.path_style && !matches!(endpoint.host(), Some(url::Host::Domain(_))) {
            return Err(invalid("virtual-host addressing requires a DNS endpoint"));
        }
        Ok(())
    }

    pub fn object_url(&self, key: &str) -> io::Result<Url> {
        if !safe_path(key) {
            return Err(invalid("invalid S3 key"));
        }
        let mut url = Url::parse(&self.endpoint).map_err(|_| invalid("invalid S3 endpoint"))?;
        if !self.path_style {
            let host = format!("{}.{}", self.bucket, url.host_str().unwrap_or_default());
            url.set_host(Some(&host))
                .map_err(|_| invalid("invalid bucket hostname"))?;
        }
        let mut path = url.path().trim_end_matches('/').to_string();
        if self.path_style {
            path.push('/');
            path.push_str(&self.bucket);
        }
        if !self.key_prefix.is_empty() {
            path.push('/');
            path.push_str(&self.key_prefix);
        }
        path.push('/');
        path.push_str(key);
        url.set_path(&path);
        check_url(&url)?;
        Ok(url)
    }

    fn sign(
        &self,
        method: &Method,
        mut url: Url,
        region: &str,
        expires: u64,
        length: Option<u64>,
        now: DateTime<Utc>,
    ) -> Url {
        let mut query = operation_pairs(&url);
        let date = now.format("%Y%m%d").to_string();
        let timestamp = now.format("%Y%m%dT%H%M%SZ").to_string();
        let scope = format!("{date}/{region}/s3/aws4_request");
        let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
        let (headers, signed) = match length {
            Some(n) => (
                format!("content-length:{n}\nhost:{host}\n"),
                "content-length;host",
            ),
            None => (format!("host:{host}\n"), "host"),
        };
        query.extend([
            ("X-Amz-Algorithm".into(), "AWS4-HMAC-SHA256".into()),
            (
                "X-Amz-Credential".into(),
                format!("{}/{scope}", self.access_key),
            ),
            ("X-Amz-Date".into(), timestamp.clone()),
            ("X-Amz-Expires".into(), expires.to_string()),
            ("X-Amz-SignedHeaders".into(), signed.into()),
        ]);
        if !self.session_token.is_empty() {
            query.push(("X-Amz-Security-Token".into(), self.session_token.clone()));
        }
        let query = canonical_query(&query);
        let canonical = format!(
            "{}\n{}\n{query}\n{headers}\n{signed}\nUNSIGNED-PAYLOAD",
            method.as_str(),
            url.path()
        );
        let to_sign = format!(
            "AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{}",
            hex(Sha256::digest(canonical.as_bytes()))
        );
        let date_key = hmac(format!("AWS4{}", self.secret_key).as_bytes(), &date);
        let region_key = hmac(&date_key, region);
        let service_key = hmac(&region_key, "s3");
        let key = hmac(&service_key, "aws4_request");
        let signature = hex(hmac(&key, &to_sign));
        url.set_query(Some(&format!("{query}&X-Amz-Signature={signature}")));
        url
    }

    pub fn presign(
        &self,
        method: &Method,
        mut url: Url,
        region: &str,
        pairs: &[(&str, &str)],
        expires: u64,
        length: Option<u64>,
    ) -> Url {
        let mut query = operation_pairs(&url);
        query.retain(|(key, _)| {
            !matches!(
                key.as_str(),
                "uploadId" | "partNumber" | "uploads" | "max-parts" | "part-number-marker"
            )
                && !pairs.iter().any(|(name, _)| *name == key)
        });
        query.extend(
            pairs
                .iter()
                .map(|(key, value)| (key.to_string(), value.to_string())),
        );
        url.set_query(Some(&canonical_query(&query)));
        self.sign(method, url, region, expires, length, Utc::now())
    }

    fn region_url(&self, url: &Url, region: &str) -> io::Result<Url> {
        let mut next = url.clone();
        let host = url.host_str().unwrap_or_default();
        let suffix = if host.ends_with(".amazonaws.com.cn") {
            Some("amazonaws.com.cn")
        } else if host.ends_with(".amazonaws.com") {
            Some("amazonaws.com")
        } else {
            None
        };
        if let Some(suffix) = suffix {
            let name = if self.path_style {
                format!("s3.{region}.{suffix}")
            } else {
                format!("{}.s3.{region}.{suffix}", self.bucket)
            };
            next.set_host(Some(&name))
                .map_err(|_| invalid("invalid regional endpoint"))?;
        }
        Ok(next)
    }

    fn redirect_endpoint(&self, url: &Url, endpoint: &str, key: &str) -> io::Result<Url> {
        let endpoint = endpoint.trim();
        let address = if endpoint.contains("://") {
            endpoint.to_owned()
        } else {
            format!("{}://{endpoint}", url.scheme())
        };
        let mut next = Url::parse(&address).map_err(|_| invalid("invalid S3 redirect endpoint"))?;
        check_url(&next)?;
        let bucket_host = format!("{}.", self.bucket);
        let mut path = next.path().trim_end_matches('/').to_owned();
        if !next
            .host_str()
            .is_some_and(|host| host.starts_with(&bucket_host))
        {
            path.push('/');
            path.push_str(&self.bucket);
        }
        if !self.key_prefix.is_empty() {
            path.push('/');
            path.push_str(&self.key_prefix);
        }
        path.push('/');
        path.push_str(key);
        next.set_path(&path);
        Ok(next)
    }

    async fn request(
        &self,
        method: Method,
        key: &str,
        query: &[(&str, &str)],
        headers: header::HeaderMap,
        body: Bytes,
    ) -> io::Result<Resolved> {
        static CLIENT: OnceLock<Client> = OnceLock::new();
        let client = CLIENT.get_or_init(|| {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(120))
                .build()
                .expect("S3 HTTP client")
        });
        let mut url = self.object_url(key)?;
        url.query_pairs_mut().extend_pairs(query.iter().copied());
        let mut region = self.region.clone();
        for _ in 0..=20 {
            let signed = self.sign(&method, url.clone(), &region, 900, None, Utc::now());
            let response = client
                .request(method.clone(), signed)
                .headers(headers.clone())
                .body(body.clone())
                .send()
                .await
                .map_err(remote_error)?;
            let status = response.status();
            if status.is_redirection() {
                let mut next_region = region.clone();
                if let Some(value) = response
                    .headers()
                    .get("x-amz-bucket-region")
                    .and_then(|v| v.to_str().ok())
                {
                    if !value.is_empty()
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    {
                        next_region = value.to_owned();
                    }
                }
                let mut next = if let Some(location) = response.headers().get(header::LOCATION) {
                    url.join(
                        location
                            .to_str()
                            .map_err(|_| invalid("invalid S3 redirect"))?,
                    )
                    .map_err(|_| invalid("invalid S3 redirect"))?
                } else {
                    #[derive(Default, Deserialize)]
                    #[serde(rename_all = "PascalCase")]
                    struct Redirect {
                        endpoint: Option<String>,
                        region: Option<String>,
                    }
                    let redirect = if method == Method::HEAD {
                        Redirect::default()
                    } else {
                        let xml = response.text().await.map_err(remote_error)?;
                        quick_xml::de::from_str::<Redirect>(&xml).unwrap_or_default()
                    };
                    if let Some(value) = redirect.region {
                        if !value.is_empty()
                            && value
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        {
                            next_region = value;
                        }
                    }
                    if let Some(endpoint) =
                        redirect.endpoint.filter(|value| !value.trim().is_empty())
                    {
                        self.redirect_endpoint(&url, &endpoint, key)?
                    } else if next_region != region {
                        self.region_url(&url, &next_region)?
                    } else {
                        return Err(io::Error::other("S3 redirect has no destination"));
                    }
                };
                check_url(&next)?;
                let mut pairs = operation_pairs(&next);
                for (k, v) in operation_pairs(&url) {
                    if !pairs.iter().any(|(name, _)| name == &k) {
                        pairs.push((k, v));
                    }
                }
                next.set_query(Some(&canonical_query(&pairs)));
                url = next;
                region = next_region;
                continue;
            }
            if !status.is_success() {
                let kind = if status.as_u16() == 404 {
                    ErrorKind::NotFound
                } else {
                    ErrorKind::Other
                };
                return Err(io::Error::new(
                    kind,
                    format!("S3 request failed (HTTP {status})"),
                ));
            }
            return Ok(Resolved {
                response,
                url,
                region,
            });
        }
        Err(io::Error::other("S3 redirect limit exceeded"))
    }

    pub async fn head(&self, key: &str) -> io::Result<(u64, Url, String)> {
        let result = self
            .request(
                Method::HEAD,
                key,
                &[],
                header::HeaderMap::new(),
                Bytes::new(),
            )
            .await?;
        let size = result
            .response
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok())
            .ok_or_else(|| io::Error::other("missing content length"))?;
        Ok((size, result.url, result.region))
    }
    pub async fn get(&self, key: &str, range: Option<&str>) -> io::Result<Response> {
        let mut headers = header::HeaderMap::new();
        if let Some(range) = range {
            headers.insert(
                header::RANGE,
                range.parse().map_err(|_| invalid("invalid range"))?,
            );
        }
        let response = self
            .request(Method::GET, key, &[], headers, Bytes::new())
            .await?
            .response;
        if range.is_some() && response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return Err(io::Error::other("S3 did not honor Range"));
        }
        Ok(response)
    }
    pub async fn put(&self, key: &str, data: Bytes, mime: &str) -> io::Result<()> {
        let mut headers = header::HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            mime.parse().map_err(|_| invalid("invalid content type"))?,
        );
        self.request(Method::PUT, key, &[], headers, data).await?;
        Ok(())
    }
    pub async fn delete(&self, key: &str) -> io::Result<()> {
        match self
            .request(
                Method::DELETE,
                key,
                &[],
                header::HeaderMap::new(),
                Bytes::new(),
            )
            .await
        {
            Ok(_) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }
    pub async fn initiate(&self, key: &str, mime: &str) -> io::Result<String> {
        let mut headers = header::HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            mime.parse().map_err(|_| invalid("invalid content type"))?,
        );
        let xml = self
            .request(Method::POST, key, &[("uploads", "")], headers, Bytes::new())
            .await?
            .response
            .text()
            .await
            .map_err(remote_error)?;
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct Initiated {
            upload_id: String,
        }
        let value: Initiated = quick_xml::de::from_str(&xml).map_err(io::Error::other)?;
        if value.upload_id.is_empty() {
            return Err(io::Error::other("empty S3 multipart ID"));
        }
        Ok(value.upload_id)
    }
    pub async fn multipart_endpoint(&self, key: &str, upload: &str) -> io::Result<(Url, String)> {
        let result = self
            .request(
                Method::GET,
                key,
                &[("uploadId", upload), ("max-parts", "1")],
                header::HeaderMap::new(),
                Bytes::new(),
            )
            .await?;
        // Consume the small response so the connection can be reused.
        result.response.bytes().await.map_err(remote_error)?;
        Ok((result.url, result.region))
    }

    pub async fn list_parts(
        &self,
        key: &str,
        upload: &str,
    ) -> io::Result<(Vec<Part>, Url, String)> {
        #[derive(Deserialize)]
        #[serde(rename_all = "PascalCase")]
        struct Listed {
            #[serde(default, rename = "Part")]
            parts: Vec<Part>,
            #[serde(default)]
            is_truncated: bool,
            next_part_number_marker: Option<u32>,
        }
        let mut parts = Vec::new();
        let mut marker = 0u32;
        loop {
            let marker_text = marker.to_string();
            let result = self
                .request(
                    Method::GET,
                    key,
                    &[
                        ("uploadId", upload),
                        ("max-parts", "1000"),
                        ("part-number-marker", &marker_text),
                    ],
                    header::HeaderMap::new(),
                    Bytes::new(),
                )
                .await?;
            let xml = result.response.text().await.map_err(remote_error)?;
            let page: Listed = quick_xml::de::from_str(&xml).map_err(io::Error::other)?;
            let mut previous = marker;
            for part in page.parts {
                if part.part_number <= previous || part.part_number > 10000 {
                    return Err(invalid("invalid S3 multipart listing"));
                }
                previous = part.part_number;
                parts.push(part);
            }
            if !page.is_truncated {
                return Ok((parts, result.url, result.region));
            }
            let next = page.next_part_number_marker.unwrap_or(previous);
            if next <= marker || next < previous || next >= 10000 {
                return Err(invalid("invalid S3 multipart listing marker"));
            }
            marker = next;
        }
    }
    pub async fn upload_part(
        &self,
        key: &str,
        upload: &str,
        number: u32,
        bytes: Bytes,
    ) -> io::Result<Part> {
        let size = bytes.len() as u64;
        let result = self
            .request(
                Method::PUT,
                key,
                &[("uploadId", upload), ("partNumber", &number.to_string())],
                header::HeaderMap::new(),
                bytes,
            )
            .await?;
        let etag = result
            .response
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| io::Error::other("missing S3 ETag"))?
            .to_owned();
        Ok(Part {
            part_number: number,
            etag,
            size,
        })
    }
    pub async fn complete(&self, key: &str, upload: &str, parts: &[Part]) -> io::Result<()> {
        let mut xml = String::from("<CompleteMultipartUpload>");
        for part in parts {
            xml.push_str(&format!(
                "<Part><PartNumber>{}</PartNumber><ETag>{}</ETag></Part>",
                part.part_number,
                quick_xml::escape::escape(&part.etag)
            ));
        }
        xml.push_str("</CompleteMultipartUpload>");
        let mut headers = header::HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/xml"),
        );
        let response = self
            .request(
                Method::POST,
                key,
                &[("uploadId", upload)],
                headers,
                Bytes::from(xml),
            )
            .await?
            .response
            .text()
            .await
            .map_err(remote_error)?;
        if !response.contains("CompleteMultipartUploadResult") || response.contains("<Error") {
            return Err(io::Error::other("S3 multipart completion failed"));
        }
        Ok(())
    }
    pub async fn abort(&self, key: &str, upload: &str) -> io::Result<()> {
        match self
            .request(
                Method::DELETE,
                key,
                &[("uploadId", upload)],
                header::HeaderMap::new(),
                Bytes::new(),
            )
            .await
        {
            Ok(_) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }
    pub async fn put_file(&self, key: &str, path: &Path, mime: &str) -> io::Result<()> {
        let mut file = tokio::fs::File::open(path).await?;
        let size = file.metadata().await?.len();
        if size <= PART_SIZE {
            let mut data = Vec::with_capacity(size as usize);
            file.read_to_end(&mut data).await?;
            return self.put(key, Bytes::from(data), mime).await;
        }
        let upload = self.initiate(key, mime).await?;
        let result: io::Result<()> = async {
            let mut parts = Vec::new();
            let mut remaining = size;
            while remaining > 0 {
                let mut data = vec![0; remaining.min(PART_SIZE) as usize];
                file.read_exact(&mut data).await?;
                remaining -= data.len() as u64;
                parts.push(
                    self.upload_part(key, &upload, parts.len() as u32 + 1, Bytes::from(data))
                        .await?,
                );
            }
            self.complete(key, &upload, &parts).await
        }
        .await;
        if result.is_err() {
            let _ = self.abort(key, &upload).await;
        }
        result
    }
}
struct Resolved {
    response: Response,
    url: Url,
    region: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct Part {
    pub part_number: u32,
    #[serde(rename = "ETag")]
    pub etag: String,
    pub size: u64,
}
pub fn verify_parts(parts: &mut [Part], size: u64) -> io::Result<()> {
    parts.sort_by_key(|p| p.part_number);
    if parts.len() as u64 != size.div_ceil(PART_SIZE) {
        return Err(invalid("上传分片不完整"));
    }
    for (index, part) in parts.iter().enumerate() {
        let expected = (size - index as u64 * PART_SIZE).min(PART_SIZE);
        if part.part_number != index as u32 + 1 || part.size != expected || part.etag.is_empty() {
            return Err(invalid("上传分片大小或编号不匹配"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn presign_reference() {
        let p = Provider {
            id: Uuid::nil(),
            name: "example".into(),
            endpoint: "https://s3.amazonaws.com".into(),
            bucket: "examplebucket".into(),
            region: "us-east-1".into(),
            key_prefix: String::new(),
            path_style: false,
            access_key: "test-access".into(),
            secret_key: "test-secret".into(),
            session_token: String::new(),
            direct_upload: true,
            direct_download: true,
            student_direct_download: false,
        };
        let now = DateTime::parse_from_rfc3339("2013-05-24T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let url = p.sign(
            &Method::GET,
            p.object_url("test.txt").unwrap(),
            &p.region,
            86400,
            None,
            now,
        );
        assert_eq!(
            url.query_pairs()
                .find(|(k, _)| k == "X-Amz-Signature")
                .unwrap()
                .1,
            "176e4c54aebd597d8013edd8c98ad3ad188c9c8bf2e292a361900262377bee94"
        );
        assert_eq!(
            canonical_query(&[("a b".into(), "/+".into())]),
            "a%20b=%2F%2B"
        );
        assert!(p.object_url("../bad").is_err());
    }
    #[test]
    fn multipart_checks_sizes() {
        let part = |part_number, size| Part {
            part_number,
            size,
            etag: "etag".into(),
        };
        assert!(verify_parts(&mut [part(2, 5), part(1, PART_SIZE)], PART_SIZE + 5).is_ok());
        assert!(verify_parts(&mut [part(1, PART_SIZE)], PART_SIZE + 5).is_err());
        assert!(verify_parts(&mut [part(1, PART_SIZE), part(2, 6)], PART_SIZE + 5).is_err());
    }
}
