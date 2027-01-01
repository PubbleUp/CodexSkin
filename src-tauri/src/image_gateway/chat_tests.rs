use super::*;
use axum::{
    body::Body,
    http::header,
    response::{IntoResponse, Response},
};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc,
};
use tokio::time::{sleep, timeout};

const PING: &str = ": alive\r\n\r\ndata: {\"type\":\"ping\"}\r\n\r\n";
const DELTA: &str = "data: {\"type\":\"response.reasoning_text.delta\",\"delta\":\"private\"}\n\n";
const END: &str = "data: {\"type\":\"response.completed\"}\n\n";
const FIRST: Duration = Duration::from_millis(160);

fn monitor() -> (proxy::Monitor, mpsc::Receiver<String>) {
    let (tx, rx) = mpsc::sync_channel(16);
    let monitor = proxy::Monitor::default();
    monitor.lock().unwrap().policy = chat::Policy {
        headers: FIRST,
        first: FIRST,
        idle: FIRST,
        log: Some(tx),
    };
    (monitor, rx)
}

fn events(parts: Vec<&'static str>, repeat: bool) -> Response {
    let chunks = futures_util::stream::unfold(parts.into_iter(), move |mut iter| async move {
        let data = iter.next().or_else(|| repeat.then_some(PING))?;
        sleep(Duration::from_millis(35)).await;
        Some((Ok::<_, std::convert::Infallible>(data.as_bytes()), iter))
    });
    (
        [(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")],
        Body::from_stream(chunks),
    )
        .into_response()
}

async fn gateway(relay: &str, monitor: proxy::Monitor) -> Result<reqwest::RequestBuilder> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("config.toml");
    fs::write(
        &file,
        format!("model_provider = 'test'\n[model_providers.test]\nbase_url = '{relay}'\n"),
    )?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let route = Route::install(dir.path(), &file, listener.local_addr()?.port(), true)?;
    let image = Config {
        base_url: relay.into(),
        ..Default::default()
    }
    .service("fixture")?;
    let target = Arc::new(Mutex::new(Services {
        image: Some(Arc::new(image)),
        search: None,
    }));
    let http = reqwest::Client::builder().no_proxy().build()?;
    let router = proxy::router(&route, http.clone(), target, monitor);
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Ok(http
        .post(format!("{}/responses?private=query", route.local))
        .header(route::ACTOR, route.local_token().unwrap())
        .bearer_auth("private-key")
        .body("private input")
        .timeout(Duration::from_secs(3)))
}

#[tokio::test]
async fn missing_headers_return_504_and_real_failures_pass_through() -> Result<()> {
    let (monitor, logs) = monitor();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let relay = serve(Router::new().route(
        "/responses",
        post(move || {
            let attempt = count.fetch_add(1, Ordering::SeqCst);
            async move {
                if attempt == 0 {
                    sleep(Duration::from_secs(5)).await;
                }
                (StatusCode::BAD_GATEWAY, "private upstream error")
            }
        }),
    ))
    .await?;
    let req = gateway(&relay, monitor.clone()).await?;
    let first = req.try_clone().unwrap().send().await?;
    assert_eq!(first.status(), StatusCode::GATEWAY_TIMEOUT);
    assert!(first.text().await?.contains("响应头超时"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let second = req.send().await?;
    assert_eq!(second.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(second.text().await?, "private upstream error");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    for reason in ["headers_timeout", "http_error"] {
        let line = logs.try_recv()?;
        assert!(!line.contains("private") && !line.contains("127.0.0.1"));
        let value = serde_json::from_str::<Value>(&line)?;
        assert_eq!(value["reason"], reason);
        assert!(value["first_ms"].is_null() && value["last_ms"].is_null());
    }
    let stats = monitor.lock().unwrap();
    assert_eq!(stats.in_flight, 0);
    assert_eq!(stats.failures, 2);
    Ok(())
}

#[tokio::test]
async fn heartbeats_cannot_extend_first_or_idle_deadlines() -> Result<()> {
    for (start, reason) in [
        ("data: {\"type\":\"response.created\"}\n\n", "first_timeout"),
        (DELTA, "idle_timeout"),
    ] {
        let (monitor, logs) = monitor();
        let relay = serve(Router::new().route(
            "/responses",
            post(move || async move { events(vec![start], true) }),
        ))
        .await?;
        let response = gateway(&relay, monitor).await?.send().await?;
        assert_eq!(response.status(), StatusCode::OK);
        let result = timeout(Duration::from_secs(2), response.bytes()).await?;
        assert!(result.is_err());
        let line = logs.try_recv()?;
        assert!(!line.contains("private"));
        let log: Value = serde_json::from_str(&line)?;
        assert_eq!(log["reason"], reason);
        assert_eq!(log["status"], 200);
        assert_eq!(log["first_ms"].is_null(), reason == "first_timeout");
        assert_eq!(log["last_ms"], log["first_ms"]);
    }
    Ok(())
}

#[tokio::test]
async fn fragmented_progress_extends_stream_without_changing_bytes() -> Result<()> {
    let (monitor, logs) = monitor();
    let parts = vec![
        "event: response.output_text.delta\r\nda",
        "ta: {\"type\":\r\n",
        "data: \"response.output_text.delta\"}\r\n\r\n",
        PING,
        DELTA,
        DELTA,
        PING,
        DELTA,
        END,
    ];
    let expected = parts.concat();
    let relay = serve(Router::new().route(
        "/responses",
        post(move || {
            let parts = parts.clone();
            async move { events(parts, false) }
        }),
    ))
    .await?;
    let res = gateway(&relay, monitor).await?.send().await?;
    assert_eq!(res.text().await?, expected);
    let log: Value = serde_json::from_str(&logs.try_recv()?)?;
    assert_eq!(log["reason"], "completed");
    assert!(log["last_ms"].as_u64().unwrap() > FIRST.as_millis() as u64);
    Ok(())
}

#[tokio::test]
async fn failed_event_is_delivered_once_even_if_upstream_keeps_pinging() -> Result<()> {
    let (monitor, logs) = monitor();
    let error = "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"private\"}}}\n\n";
    let relay = serve(Router::new().route(
        "/responses",
        post(move || async move { events(vec![error], true) }),
    ))
    .await?;
    assert_eq!(
        gateway(&relay, monitor).await?.send().await?.text().await?,
        error
    );
    let line = logs.try_recv()?;
    assert!(line.contains("event_error") && !line.contains("private"));
    Ok(())
}

#[tokio::test]
async fn fixed_length_stream_without_terminal_event_is_early_eof() -> Result<()> {
    let (monitor, logs) = monitor();
    let relay = serve(Router::new().route(
        "/responses",
        post(|| async { ([(header::CONTENT_TYPE, "text/event-stream")], DELTA) }),
    ))
    .await?;
    let response = gateway(&relay, monitor).await?.send().await?;
    assert_eq!(response.text().await?, DELTA);
    assert!(logs.try_recv()?.contains("early_eof"));
    Ok(())
}

#[tokio::test]
async fn diagnostics_rotate_without_saving_request_or_response_content() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("gateway-chat.log");
    fs::File::create(&path)?.set_len(1024 * 1024)?;
    let monitor = proxy::Monitor::default();
    monitor.lock().unwrap().policy = chat::Policy::logged(dir.path());
    let relay = serve(Router::new().route(
        "/responses",
        post(|| async {
            (
                [(header::CONTENT_TYPE, "text/event-stream")],
                format!("{DELTA}{END}"),
            )
        }),
    ))
    .await?;
    let output = gateway(&relay, monitor).await?.send().await?.text().await?;
    assert_eq!(output, format!("{DELTA}{END}"));
    let line = timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(s) = fs::read_to_string(&path)
                && s.ends_with('\n')
            {
                break s;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    assert_eq!(
        fs::metadata(path.with_extension("log.1"))?.len(),
        1024 * 1024
    );
    assert_eq!(serde_json::from_str::<Value>(&line)?["reason"], "completed");
    assert!(!line.contains("private") && !line.contains("127.0.0.1"));
    Ok(())
}

#[tokio::test]
async fn metering_preserves_stream_and_json_and_never_persists_text() -> Result<()> {
    for stream in [true, false] {
        let (monitor, _logs) = monitor();
        let (tx, rx) = mpsc::sync_channel(4);
        monitor.lock().unwrap().telemetry = Some(tx);
        let raw = r#"{"model":"meter-test","output":"private response","usage":{"input_tokens":17,"output_tokens":8,"input_tokens_details":{"cached_tokens":3}}}"#;
        let body = if stream {
            format!("data: {{\"type\":\"response.completed\",\"response\":{raw}}}\n\n")
        } else {
            raw.into()
        };
        let expected = body.clone();
        let relay = serve(Router::new().route(
            "/responses",
            post(move || {
                let body = body.clone();
                async move {
                    (
                        [(
                            header::CONTENT_TYPE,
                            if stream {
                                "text/event-stream"
                            } else {
                                "application/json"
                            },
                        )],
                        body,
                    )
                }
            }),
        ))
        .await?;
        let output = gateway(&relay, monitor).await?.send().await?.text().await?;
        assert_eq!(output, expected);
        let sample = json!(rx.try_recv()?);
        assert_eq!(sample["usage"]["cached"], 3);
        assert_eq!(sample["model"], "meter-test");
        assert!(!sample.to_string().contains("private"));
    }
    Ok(())
}
