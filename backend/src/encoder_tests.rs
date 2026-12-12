use super::{Encoder, Job, JobView, Parameters, Remote, authorize, upload};
use crate::media::video_arguments;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize},
    },
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify, RwLock, Semaphore};
use uuid::Uuid;

const TEST_TOKEN: &str = "unit-test-remote-encoder-token-0123456789";

fn test_encoder(token: &str) -> Encoder {
    Encoder {
        token: token.to_owned(),
        root: PathBuf::new(),
        jobs: RwLock::new(HashMap::new()),
        admission: Arc::new(Semaphore::new(1)),
        execution: Arc::new(Semaphore::new(1)),
        gpu_count: 0,
        next_gpu: AtomicUsize::new(0),
        maximum_bytes: 1024,
        ttl: Duration::from_secs(60),
        idle_timeout: Duration::from_secs(30),
    }
}

fn authorization(value: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Some(value) = value {
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_bytes(value.as_bytes()).expect("valid test header"),
        );
    }
    headers
}

fn output_job(encoding: Value) -> Job {
    let permit = Arc::new(Semaphore::new(1))
        .try_acquire_owned()
        .expect("test permit is available");
    Job {
        view: Mutex::new(JobView {
            id: Uuid::nil(),
            status: "queued".into(),
            progress: 0.0,
            error: None,
            size: None,
            encoding,
        }),
        directory: PathBuf::new(),
        created: Instant::now(),
        last_seen: std::sync::Mutex::new(Instant::now()),
        cancelled: AtomicBool::new(false),
        notify: Notify::new(),
        _admission: permit,
    }
}

fn contains_pair(arguments: &[String], flag: &str, value: &str) -> bool {
    arguments
        .windows(2)
        .any(|pair| pair[0] == flag && pair[1] == value)
}

#[test]
fn video_arguments_provide_expected_defaults_for_each_format() {
    let vp9 = video_arguments(&json!({})).expect("VP9 defaults are valid");
    assert!(contains_pair(&vp9, "-c:v", "libvpx-vp9"));
    assert!(contains_pair(&vp9, "-crf", "24"));
    assert!(contains_pair(&vp9, "-cpu-used", "2"));
    assert!(contains_pair(&vp9, "-c:a", "libopus"));
    assert!(!vp9.iter().any(|argument| argument == "-r"));

    let x264 = video_arguments(&json!({"encoder":"libx264"})).expect("x264 defaults are valid");
    assert!(contains_pair(&x264, "-c:v", "libx264"));
    assert!(contains_pair(&x264, "-crf", "23"));
    assert!(contains_pair(&x264, "-preset", "medium"));
    assert!(contains_pair(&x264, "-c:a", "aac"));
    assert!(contains_pair(&x264, "-movflags", "+faststart"));

    let x265 = video_arguments(&json!({"encoder":"libx265"})).expect("x265 defaults are valid");
    assert!(contains_pair(&x265, "-c:v", "libx265"));
    assert!(contains_pair(&x265, "-crf", "23"));
    assert!(contains_pair(&x265, "-preset", "medium"));
    assert!(contains_pair(&x265, "-pix_fmt", "yuv420p"));
    assert!(contains_pair(&x265, "-tag:v", "hvc1"));
    assert!(contains_pair(&x265, "-c:a", "aac"));

    let hevc_nvenc =
        video_arguments(&json!({"encoder":"hevc_nvenc"})).expect("HEVC NVENC defaults are valid");
    assert!(contains_pair(&hevc_nvenc, "-c:v", "hevc_nvenc"));
    assert!(contains_pair(&hevc_nvenc, "-tag:v", "hvc1"));
    assert!(contains_pair(&hevc_nvenc, "-pix_fmt", "yuv420p"));

    let nvenc =
        video_arguments(&json!({"encoder":"h264_nvenc"})).expect("NVENC defaults are valid");
    assert!(contains_pair(&nvenc, "-c:v", "h264_nvenc"));
    assert!(contains_pair(&nvenc, "-cq", "20"));
    assert!(contains_pair(&nvenc, "-preset", "p6"));
    assert!(contains_pair(&nvenc, "-c:a", "aac"));

    let webm_job = output_job(json!({}));
    assert_eq!(webm_job.output(&json!({})), PathBuf::from("output.webm"));
    let explicit_webm = output_job(json!({"encoder":"libvpx-vp9"}));
    assert_eq!(
        explicit_webm.output(&json!({"encoder":"libvpx-vp9"})),
        PathBuf::from("output.webm")
    );
    let mp4_job = output_job(json!({"encoder":"libx264"}));
    assert_eq!(
        mp4_job.output(&json!({"encoder":"libx264"})),
        PathBuf::from("output.mp4")
    );
}

#[test]
fn video_arguments_accept_encoder_boundaries_and_reject_out_of_range_values() {
    for (crf, cpu_used) in [(0, 0), (63, 5)] {
        assert!(
            video_arguments(&json!({"encoder":"libvpx-vp9","crf":crf,"cpu_used":cpu_used})).is_ok()
        );
    }
    assert!(video_arguments(&json!({"encoder":"libvpx-vp9","crf":64})).is_err());
    assert!(video_arguments(&json!({"encoder":"libvpx-vp9","cpu_used":6})).is_err());

    for crf in [0, 51] {
        assert!(video_arguments(&json!({"encoder":"libx264","crf":crf,"preset":"medium"})).is_ok());
    }
    for preset in ["ultrafast", "veryslow"] {
        assert!(video_arguments(&json!({"encoder":"libx264","preset":preset})).is_ok());
    }
    assert!(video_arguments(&json!({"encoder":"libx264","crf":52})).is_err());
    assert!(video_arguments(&json!({"encoder":"libx264","preset":"p6"})).is_err());
    assert!(video_arguments(&json!({"encoder":"libx265","crf":51})).is_ok());
    assert!(video_arguments(&json!({"encoder":"libx265","crf":52})).is_err());
    assert!(video_arguments(&json!({"encoder":"libx265","preset":"p6"})).is_err());

    for (cq, preset) in [(0, "p1"), (51, "p7")] {
        assert!(video_arguments(&json!({"encoder":"hevc_nvenc","cq":cq,"preset":preset})).is_ok());
    }
    assert!(video_arguments(&json!({"encoder":"h264_nvenc","cq":52})).is_err());
    assert!(video_arguments(&json!({"encoder":"hevc_nvenc","preset":"p8"})).is_err());

    for sample_seconds in [1, 60] {
        let arguments = video_arguments(&json!({"sample_seconds":sample_seconds}))
            .expect("sample boundary is valid");
        assert!(contains_pair(&arguments, "-t", &sample_seconds.to_string()));
    }
    assert!(video_arguments(&json!({"sample_seconds":0})).is_err());
    assert!(video_arguments(&json!({"sample_seconds":61})).is_err());
    assert!(video_arguments(&json!({"encoder":"unsupported"})).is_err());
}

#[test]
fn video_parameters_reject_invalid_types_and_unknown_fields() {
    for value in [
        json!({"encoder": 3}),
        json!({"crf": "24"}),
        json!({"crf": 256}),
        json!({"cpu_used": 2.5}),
        json!({"sample_seconds": "10"}),
        json!({"unknown_parameter": "value"}),
    ] {
        assert!(serde_json::from_value::<Parameters>(value).is_err());
    }
}

#[tokio::test]
async fn upload_rejects_invalid_encoder_parameters_as_bad_request() {
    let state = Arc::new(test_encoder(TEST_TOKEN));
    let parameters = Parameters {
        encoder: Some("unsupported".into()),
        crf: None,
        cpu_used: None,
        cq: None,
        preset: None,
        sample_seconds: None,
    };

    let response = upload(
        State(state),
        Path(Uuid::nil()),
        Query(parameters),
        authorization(Some(&format!("Bearer {TEST_TOKEN}"))),
        Body::empty(),
    )
    .await;

    assert!(matches!(response, Err((status, _)) if status == StatusCode::BAD_REQUEST));
}

#[tokio::test]
async fn upload_rejects_non_binary_content_type() {
    let state = Arc::new(test_encoder(TEST_TOKEN));
    let parameters = Parameters {
        encoder: None,
        crf: None,
        cpu_used: None,
        cq: None,
        preset: None,
        sample_seconds: None,
    };
    let mut headers = authorization(Some(&format!("Bearer {TEST_TOKEN}")));
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));

    let response = upload(
        State(state),
        Path(Uuid::nil()),
        Query(parameters),
        headers,
        Body::empty(),
    )
    .await;

    assert!(matches!(response, Err((status, _)) if status == StatusCode::UNSUPPORTED_MEDIA_TYPE));
}

#[test]
fn authorization_accepts_only_the_exact_bearer_token() {
    let state = test_encoder(TEST_TOKEN);
    assert!(
        authorize(
            &state,
            &authorization(Some(&format!("Bearer {TEST_TOKEN}")))
        )
        .is_ok()
    );

    for value in [
        None,
        Some("Basic unit-test-remote-encoder-token-0123456789"),
        Some("bearer unit-test-remote-encoder-token-0123456789"),
        Some("Bearer wrong-length"),
    ] {
        let (status, _) =
            authorize(&state, &authorization(value)).expect_err("invalid bearer token is rejected");
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
}

#[test]
fn remote_configuration_accepts_valid_http_urls_and_visible_ascii_tokens() {
    let token = "a".repeat(32);
    let remote =
        Remote::parse(" https://encoder.example:18330/ ", &token).expect("valid remote config");
    assert_eq!(remote.base, "https://encoder.example:18330");
    assert_eq!(remote.token, token);

    let http = Remote::parse("http://encoder.internal:18330", &token)
        .expect("HTTP remote config is valid");
    assert_eq!(http.base, "http://encoder.internal:18330");
}

#[test]
fn remote_configuration_rejects_unsafe_urls_and_invalid_tokens() {
    let token = "a".repeat(32);
    for base in [
        "ftp://encoder.example",
        "http://user@encoder.example",
        "http://user:pass@encoder.example",
        "http://encoder.example/path?token=value",
        "http://encoder.example/path#fragment",
        "http://",
    ] {
        assert!(Remote::parse(base, &token).is_err());
    }

    assert!(Remote::parse("https://encoder.example", "short").is_err());
    assert!(Remote::parse("https://encoder.example", &format!("{} ", "a".repeat(31))).is_err());
    assert!(Remote::parse("https://encoder.example", &"é".repeat(16)).is_err());
}
