use super::AllowedOrigins;
use axum::http::{HeaderMap, HeaderValue, header};

fn headers(origin: Option<&str>, host: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Some(origin) = origin {
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_bytes(origin.as_bytes()).expect("valid test Origin header"),
        );
    }
    if let Some(host) = host {
        headers.insert(
            header::HOST,
            HeaderValue::from_bytes(host.as_bytes()).expect("valid test Host header"),
        );
    }
    headers
}

#[test]
fn parse_includes_primary_and_trims_and_deduplicates_additional_origins() {
    let origins = AllowedOrigins::parse(
        "https://primary.example:443",
        " https://alias.example:443 , , http://portal.example:80, https://alias.example ",
    )
    .expect("valid origins");

    assert!(origins.contains("https://primary.example"));
    assert!(origins.contains("https://alias.example"));
    assert!(origins.contains("http://portal.example"));
    assert_eq!(origins.values.len(), 3);
}

#[test]
fn parse_normalizes_default_ports() {
    let origins = AllowedOrigins::parse(
        "http://primary.example:80",
        "https://secure.example:443, http://plain.example:80",
    )
    .expect("valid origins with explicit default ports");

    assert!(origins.contains("http://primary.example"));
    assert!(origins.contains("https://secure.example"));
    assert!(origins.contains("http://plain.example"));
    assert!(!origins.contains("http://primary.example:80"));
    assert!(!origins.contains("https://secure.example:443"));
}

#[test]
fn parse_rejects_non_origin_urls() {
    for invalid in [
        "ftp://portal.example",
        "file:///etc/passwd",
        "https://user:pass@portal.example",
        "https://user@portal.example",
        "https://portal.example/app",
        "https://portal.example?next=/",
        "https://portal.example#section",
        "https://*.portal.example",
    ] {
        assert!(
            AllowedOrigins::parse("https://primary.example", invalid).is_err(),
            "expected {invalid:?} to be rejected"
        );
    }
}

#[test]
fn contains_requires_an_exact_browser_origin() {
    let origins = AllowedOrigins::parse("https://trusted.example", "http://plain.example:80")
        .expect("valid origins");

    assert!(origins.contains("https://trusted.example"));
    assert!(!origins.contains("null"));
    assert!(!origins.contains("https://trusted.example.attacker.test"));
    assert!(!origins.contains("https://trusted.example:444"));
    assert!(!origins.contains("https://trusted.example/"));
    assert!(!origins.contains("http://plain.example:80"));
}

#[test]
fn browser_origin_accepts_one_trusted_origin_and_rejects_duplicates_null_and_absence() {
    let origins = AllowedOrigins::parse("https://primary.example", "https://alias.example")
        .expect("valid origins");

    let trusted = headers(Some("https://alias.example"), None);
    assert_eq!(
        origins.browser_origin(&trusted),
        Some("https://alias.example")
    );

    let mut duplicate = headers(Some("https://alias.example"), None);
    duplicate.append(
        header::ORIGIN,
        HeaderValue::from_bytes(b"https://alias.example").expect("valid duplicate Origin"),
    );
    assert_eq!(origins.browser_origin(&duplicate), None);

    let null_origin = headers(Some("null"), None);
    assert_eq!(origins.browser_origin(&null_origin), None);
    assert_eq!(origins.browser_origin(&HeaderMap::new()), None);
}

#[test]
fn request_origin_prefers_origin_and_rejects_untrusted_origin_without_host_fallback() {
    let origins = AllowedOrigins::parse("https://primary.example", "https://alias.example")
        .expect("valid origins");

    let trusted_origin = headers(Some("https://alias.example"), Some("primary.example"));
    assert_eq!(
        origins.request_origin(&trusted_origin),
        Some("https://alias.example")
    );

    let untrusted_origin = headers(Some("https://attacker.example"), Some("primary.example"));
    assert_eq!(origins.request_origin(&untrusted_origin), None);
}

#[test]
fn request_origin_matches_trusted_hosts_case_insensitively_and_normalizes_default_ports() {
    let origins = AllowedOrigins::parse(
        "https://primary.example",
        "https://secure.example:443, http://plain.example:80",
    )
    .expect("valid origins");

    assert_eq!(
        origins.request_origin(&headers(None, Some("SECURE.EXAMPLE"))),
        Some("https://secure.example")
    );
    assert_eq!(
        origins.request_origin(&headers(None, Some("secure.example:443"))),
        Some("https://secure.example")
    );
    assert_eq!(
        origins.request_origin(&headers(None, Some("plain.example:80"))),
        Some("http://plain.example")
    );
}

#[test]
fn request_origin_rejects_unknown_and_malformed_hosts_and_falls_back_only_without_host() {
    let origins = AllowedOrigins::parse("https://primary.example", "https://alias.example")
        .expect("valid origins");

    assert_eq!(
        origins.request_origin(&headers(None, Some("unknown.example"))),
        None
    );
    for invalid_host in [
        "alias.example/path",
        "alias.example?query",
        "alias.example#fragment",
        "user@alias.example",
        "alias.example\\extra",
        " alias.example",
    ] {
        assert_eq!(
            origins.request_origin(&headers(None, Some(invalid_host))),
            None,
            "expected Host {invalid_host:?} to be rejected"
        );
    }
    let mut non_text_host = HeaderMap::new();
    non_text_host.insert(
        header::HOST,
        HeaderValue::from_bytes(b"alias.example\xff").expect("valid opaque Host header"),
    );
    assert_eq!(origins.request_origin(&non_text_host), None);
    assert_eq!(
        origins.request_origin(&headers(None, None)),
        Some("https://primary.example")
    );
}

#[test]
fn secure_request_is_true_only_for_a_trusted_https_origin() {
    let origins = AllowedOrigins::parse("http://primary.example", "https://secure.example")
        .expect("valid origins");

    assert!(!origins.secure_request(&headers(Some("http://primary.example"), None)));
    assert!(origins.secure_request(&headers(Some("https://secure.example"), None)));
    assert!(!origins.secure_request(&headers(Some("https://attacker.example"), None)));
    assert!(!origins.secure_request(&headers(None, None)));
}

#[test]
fn secure_request_uses_trusted_host_or_primary_when_browser_origin_is_untrusted() {
    let https_primary =
        AllowedOrigins::parse("https://primary.example", "http://http-alias.example")
            .expect("valid origins");

    assert!(https_primary.secure_request(&headers(
        Some("https://identity-provider.example"),
        Some("primary.example"),
    )));
    assert!(!https_primary.secure_request(&headers(
        Some("http://http-alias.example"),
        Some("primary.example"),
    )));
    assert!(https_primary.secure_request(&headers(
        Some("https://identity-provider.example"),
        Some("unknown.example"),
    )));

    let http_primary =
        AllowedOrigins::parse("http://primary.example", "https://secure-alias.example")
            .expect("valid origins");
    assert!(http_primary.secure_request(&headers(
        Some("https://identity-provider.example"),
        Some("secure-alias.example"),
    )));
}

#[test]
fn canonical_redirect_uses_primary_origin_and_preserves_path_and_query() {
    let origins = AllowedOrigins::parse("https://primary.example", "https://alias.example")
        .expect("valid origins");
    let path_and_query = "/courses/7?tab=overview&sort=name";

    assert_eq!(
        origins.canonical_redirect(
            &headers(Some("https://alias.example"), None),
            path_and_query,
        ),
        Some("https://primary.example/courses/7?tab=overview&sort=name".to_owned())
    );
    assert_eq!(
        origins.canonical_redirect(
            &headers(Some("https://primary.example"), None),
            path_and_query,
        ),
        None
    );
    assert_eq!(
        origins.canonical_redirect(
            &headers(Some("https://attacker.example"), None),
            path_and_query,
        ),
        None
    );
}
