use super::{
    Encoder, EventDecoder, Job, JobCancellation, JobInterest, JobView, Parameters, Remote,
    authorize, encoder_router, expire_job, upload,
};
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
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{Notify, RwLock, Semaphore, watch};
use uuid::Uuid;

const TEST_TOKEN: &str = "unit-test-remote-encoder-token-0123456789";

fn test_encoder(token: &str) -> Encoder {
    Encoder {
        token: token.to_owned(),
        root: PathBuf::new(),
        jobs: RwLock::new(HashMap::new()),
        admission: Arc::new(Semaphore::new(1)),
        event_admission: Arc::new(Semaphore::new(super::MAX_JOB_SUBSCRIBERS)),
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
        view: watch::Sender::new(JobView {
            id: Uuid::nil(),
            status: "queued".into(),
            progress: 0.0,
            error: None,
            size: None,
            encoding,
        }),
        directory: PathBuf::new(),
        created: Instant::now(),
        interest: std::sync::Mutex::new(JobInterest {
            last_seen: Instant::now(),
            subscribers: 0,
        }),
        expiry_changed: Notify::new(),
        cancelled: Arc::new(JobCancellation::default()),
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

#[test]
fn event_decoder_checks_fragmented_utf8_crlf_and_bounded_partial_lines() {
    let mut decoder = EventDecoder::default();
    let id = Uuid::new_v4();
    let text = format!(
        ": heartbeat\r\n\r\ndata: {{\"id\":\"{id}\",\"status\":\"failed\",\r\ndata: \"progress\":0.0,\"error\":\"编码失败\"}}\r\n\r\n"
    );
    let mut events = Vec::new();
    for byte in text.bytes() {
        events.extend(decoder.push(byte).unwrap());
    }
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].id, id);
    assert_eq!(events[0].error.as_deref(), Some("编码失败"));
    assert!(events[0].terminal());
    for _ in 0..super::MAX_EVENT_BYTES {
        assert!(decoder.push(b'x').unwrap().is_none());
    }
    assert!(decoder.push(b'x').is_err());
}

async fn loopback(app: axum::Router) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, task)
}

#[tokio::test]
async fn remote_reconnects_from_eof_without_polling_or_repeating_progress() {
    let id = Uuid::new_v4();
    let calls = Arc::new(AtomicUsize::new(0));
    let polls = Arc::new(AtomicUsize::new(0));
    let events = calls.clone();
    let status_gets = polls.clone();
    let app = axum::Router::new()
        .route("/v1/jobs/{id}", axum::routing::get(move || async move {
            status_gets.fetch_add(1, Ordering::SeqCst);
            StatusCode::OK
        }))
        .route("/v1/jobs/{id}/events", axum::routing::get(move |headers: HeaderMap| {
            let events = events.clone();
            async move {
                assert_eq!(headers[header::AUTHORIZATION], format!("Bearer {TEST_TOKEN}"));
                assert_eq!(headers[header::ACCEPT], "text/event-stream");
                let first = events.fetch_add(1, Ordering::SeqCst) == 0;
                let mut body = format!(": bootstrap\n\ndata: {{\"id\":\"{id}\",\"status\":\"running\",\"progress\":0.4}}\n\n");
                if !first {
                    body.push_str(&format!("data: {{\"id\":\"{id}\",\"status\":\"completed\",\"progress\":1}}\n\n"));
                }
                ([(header::CONTENT_TYPE, "text/event-stream")], body)
            }
        }));
    let (base, server) = loopback(app).await;
    let remote = Remote::parse(&base, TEST_TOKEN).unwrap();
    let progress = Arc::new(std::sync::Mutex::new(Vec::new()));
    tokio::time::timeout(
        Duration::from_secs(5),
        remote.wait_for_result(
            &reqwest::Client::new(),
            &format!("{base}/v1/jobs/{id}"),
            id,
            |n| {
                progress.lock().unwrap().push(n);
                std::future::ready(Ok(()))
            },
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(*progress.lock().unwrap(), vec![0.4]);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(polls.load(Ordering::SeqCst), 0);
    server.abort();
}

#[tokio::test]
async fn old_encoder_is_rejected_without_status_polling() {
    let polls = Arc::new(AtomicUsize::new(0));
    let probe = polls.clone();
    let app = axum::Router::new().route(
        "/v1/jobs/{id}",
        axum::routing::get(move || async move {
            probe.fetch_add(1, Ordering::SeqCst);
            axum::Json(json!({"status":"running"}))
        }),
    );
    let (base, server) = loopback(app).await;
    let remote = Remote::parse(&base, TEST_TOKEN).unwrap();
    let id = Uuid::new_v4();
    let error = remote
        .wait_for_result(
            &reqwest::Client::new(),
            &format!("{base}/v1/jobs/{id}"),
            id,
            |_| std::future::ready(Ok(())),
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("已升级"));
    assert_eq!(polls.load(Ordering::SeqCst), 0);
    server.abort();
}

async fn insert_fake_job(state: &Arc<Encoder>, id: Uuid) -> Arc<Job> {
    let job = Arc::new(output_job(json!({})));
    job.view.send_modify(|view| view.id = id);
    state.jobs.write().await.insert(id, job.clone());
    tokio::spawn(expire_job(Arc::downgrade(state), id, Arc::downgrade(&job)));
    job
}

#[tokio::test]
async fn subscribed_job_survives_idle_then_drops_after_disconnect() {
    let mut state = test_encoder(TEST_TOKEN);
    state.idle_timeout = Duration::from_secs(1);
    state.ttl = Duration::from_secs(10);
    let state = Arc::new(state);
    let (base, server) = loopback(encoder_router(state.clone())).await;
    let id = Uuid::new_v4();
    let job = insert_fake_job(&state, id).await;
    let route = format!("{base}/v1/jobs/{id}/events");
    let client = reqwest::Client::new();
    let mut response = client
        .get(&route)
        .bearer_auth(TEST_TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.chunk().await.unwrap().is_some());
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(state.jobs.read().await.contains_key(&id));
    assert_eq!(job.interest.lock().unwrap().subscribers, 1);
    drop(response);
    tokio::time::timeout(Duration::from_secs(5), job.cancellation())
        .await
        .unwrap();
    assert!(!state.jobs.read().await.contains_key(&id));
    assert_eq!(job.interest.lock().unwrap().subscribers, 0);
    server.abort();
}

#[tokio::test]
async fn active_stream_closes_at_hard_ttl_and_cancellation_closes_stream() {
    let mut state = test_encoder(TEST_TOKEN);
    state.ttl = Duration::from_secs(2);
    state.idle_timeout = Duration::from_secs(1);
    let state = Arc::new(state);
    let (base, server) = loopback(encoder_router(state.clone())).await;
    let client = reqwest::Client::new();
    for manual in [true, false] {
        let id = Uuid::new_v4();
        let job = insert_fake_job(&state, id).await;
        let endpoint = format!("{base}/v1/jobs/{id}");
        let path = format!("{endpoint}/events");
        assert_eq!(
            client.get(&path).send().await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        let mut response = client
            .get(&path)
            .bearer_auth(TEST_TOKEN)
            .send()
            .await
            .unwrap();
        assert!(response.chunk().await.unwrap().is_some());
        if manual {
            assert_eq!(
                client
                    .delete(endpoint)
                    .bearer_auth(TEST_TOKEN)
                    .send()
                    .await
                    .unwrap()
                    .status(),
                StatusCode::NO_CONTENT
            );
        }
        assert!(
            tokio::time::timeout(Duration::from_secs(5), response.text())
                .await
                .unwrap()
                .unwrap()
                .contains("\"cancelled\"")
        );
        assert!(!state.jobs.read().await.contains_key(&id));
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if job.interest.lock().unwrap().subscribers == 0 {
                    return;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }
    server.abort();
}

#[tokio::test]
#[ignore = "requires real ffmpeg and ffprobe with libvpx-vp9"]
async fn real_video_upload_stream_and_result() {
    struct FixtureDirectory(PathBuf);
    impl Drop for FixtureDirectory {
        fn drop(&mut self) {
            let temp = std::env::temp_dir();
            if self.0.parent() == Some(temp.as_path())
                && self
                    .0
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("sc-encoder-fixture-"))
            {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }
    let root = FixtureDirectory(
        std::env::temp_dir().join(format!("sc-encoder-fixture-{}", Uuid::new_v4())),
    );
    std::fs::create_dir(&root.0).unwrap();
    let input = root.0.join("fixture.webm");
    let media = tokio::process::Command::new(
        std::env::var("FFMPEG_PATH").unwrap_or_else(|_| "ffmpeg".into()),
    )
    .args([
        "-hide_banner",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=128x96:r=5",
        "-t",
        "2",
        "-c:v",
        "libvpx-vp9",
        "-threads",
        "1",
    ])
    .arg(&input)
    .output()
    .await
    .unwrap();
    assert!(
        media.status.success(),
        "{}",
        String::from_utf8_lossy(&media.stderr)
    );
    let mut state = test_encoder(TEST_TOKEN);
    state.root = root.0.clone();
    state.maximum_bytes = 2 * 1024 * 1024;
    let state = Arc::new(state);
    let waiting = state.execution.clone().acquire_owned().await.unwrap();
    let (base, server) = loopback(encoder_router(state.clone())).await;
    let client = reqwest::Client::new();
    let remote = Remote::parse(&base, TEST_TOKEN).unwrap();
    let id = Uuid::new_v4();
    let endpoint = format!("{base}/v1/jobs/{id}");
    let uploaded = client
        .post(&endpoint)
        .bearer_auth(TEST_TOKEN)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(tokio::fs::read(&input).await.unwrap())
        .send()
        .await
        .unwrap();
    assert_eq!(
        uploaded.status(),
        StatusCode::ACCEPTED,
        "{}",
        uploaded.text().await.unwrap()
    );
    let (started, first) = tokio::sync::oneshot::channel();
    let mut started = Some(started);
    let worker = {
        let endpoint = endpoint.clone();
        let client = client.clone();
        tokio::spawn(async move {
            remote
                .wait_for_result(&client, &endpoint, id, |n| {
                    if let Some(ready) = started.take() {
                        let _ = ready.send(n);
                    }
                    std::future::ready(Ok(()))
                })
                .await
        })
    };
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), first)
            .await
            .unwrap()
            .unwrap(),
        0.0
    );
    drop(waiting);
    tokio::time::timeout(Duration::from_secs(25), worker)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let view = client
        .get(&endpoint)
        .bearer_auth(TEST_TOKEN)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(view["status"], "completed");
    let response = client
        .get(format!("{endpoint}/result"))
        .bearer_auth(TEST_TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "video/webm");
    let content = response.bytes().await.unwrap();
    assert!(content.len() > 0 && content.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]));
    assert_eq!(
        client
            .delete(&endpoint)
            .bearer_auth(TEST_TOKEN)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NO_CONTENT
    );
    assert!(!state.jobs.read().await.contains_key(&id));
    server.abort();
}

#[tokio::test]
async fn unpolled_sse_body_does_not_keep_job_alive_after_hard_expiry() {
    let mut state = test_encoder(TEST_TOKEN);
    state.ttl = Duration::from_millis(250);
    let state = Arc::new(state);
    let id = Uuid::new_v4();
    let job = insert_fake_job(&state, id).await;
    let weak = Arc::downgrade(&job);
    let cancellation = job.cancelled.clone();
    drop(job);
    let headers = authorization(Some(&format!("Bearer {TEST_TOKEN}")));
    let mut bodies = Vec::new();
    for _ in 0..super::MAX_JOB_SUBSCRIBERS {
        bodies.push(
            super::events(State(state.clone()), Path(id), headers.clone())
                .await
                .unwrap(),
        );
    }
    let error = match super::events(State(state.clone()), Path(id), headers).await {
        Ok(_) => panic!("subscriber budget was not enforced"),
        Err(error) => error,
    };
    assert_eq!(error.0, StatusCode::TOO_MANY_REQUESTS);
    tokio::time::timeout(Duration::from_secs(3), cancellation.wait())
        .await
        .unwrap();
    assert!(!state.jobs.read().await.contains_key(&id));
    assert!(
        weak.upgrade().is_none(),
        "unpolled body retained the retired job"
    );
    assert_eq!(state.event_admission.available_permits(), 0);
    drop(bodies);
    assert_eq!(
        state.event_admission.available_permits(),
        super::MAX_JOB_SUBSCRIBERS
    );
}
