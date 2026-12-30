use super::*;
use crate::image_gateway::search::{Domains, Mode, Provider, Search};
use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use std::sync::atomic::{AtomicUsize, Ordering};

fn service(endpoint: &str, provider: Provider, mode: Mode) -> Search {
    Search {
        key: "fixture-search".into(),
        provider,
        mode,
        limit: 5,
        endpoint: Some(endpoint.to_owned()),
    }
}

#[test]
fn independent_features_and_crash_recovery() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let path = dir.join("config.toml");
    let original = "model_provider = \"custom\"\n[model_providers.custom]\nwire_api = \"responses\"\nbase_url = \"https://example.org/v1\"\nsupports_websockets = true # preserve\n";
    for (image, search) in [(true, false), (true, true), (false, true)] {
        let before = if image {
            original.to_string()
        } else {
            format!("{original}[features]\nimage_generation = false\n")
        };
        fs::write(&path, &before)?;
        let (route, _) = Route::bind_services(dir, &path, false, image, search)?;
        assert!(route.matches());
        let changed = fs::read_to_string(&path)?;
        assert_eq!(changed.contains("supports_websockets = false"), search);
        assert_eq!(changed.contains("image_generation = true"), image);
        assert_eq!(changed.contains("image_generation_animation = true"), image);
        assert_eq!(changed.matches("/codex-skin/").count(), 1);
        drop(route);
        Route::recover(dir, &path)?;
        assert_eq!(fs::read_to_string(&path)?, before);
    }
    let chat = original.replace("responses", "chat");
    fs::write(&path, &chat)?;
    assert!(Route::bind_services(dir, &path, false, false, true).is_err());
    assert_eq!(fs::read_to_string(&path)?, chat);
    Ok(())
}

#[tokio::test]
async fn adapters_limit_domains_and_isolate_credentials() -> Result<()> {
    let server=serve(Router::new().route("/",post(|h:HeaderMap,Json(body):Json<Value>|async move{
        assert_eq!(body["query"],"rust");
        if h.contains_key("x-api-key"){
            assert_eq!(h["x-api-key"],"fixture-search");
            assert!(!h.contains_key("authorization"));
            assert_eq!(body["includeDomains"][0],"example.com");
            assert_eq!(body["numResults"],5);
        }else{
            assert_eq!(h["authorization"],"Bearer fixture-search");
            assert_eq!(body["include_domains"][0],"example.com");
            assert_eq!(body["max_results"],5);
        }
        Json(json!({"results":[{"url":"https://otherexample.com/"},{"url":"https://docs.example.com","title":"Rust","content":"snippet","highlights":["snippet"]}]}))
    }))).await?;
    let domains = Domains::parse(&json!({"filters":{"allowed_domains":["example.com"]}}))?;
    assert!(
        Domains::parse(&json!({"filters":{"allowed_domains":["https://example.org/docs"]}}))
            .is_err()
    );
    for provider in [Provider::Tavily, Provider::Exa] {
        let results = service(&server, provider, Mode::Direct)
            .query(&proxy::client()?, "rust", &domains)
            .await?;
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["snippet"], "snippet");
    }
    Ok(())
}

#[tokio::test]
async fn provider_errors_never_echo_keys_or_queries() -> Result<()> {
    let http = proxy::client()?;
    for (code, message) in [(401, "密钥"), (402, "额度"), (429, "受限"), (432, "额度")] {
        let server = serve(Router::new().route(
            "/",
            post(move || async move {
                (
                    StatusCode::from_u16(code).unwrap(),
                    "fixture-search private query",
                )
            }),
        ))
        .await?;
        for provider in [Provider::Tavily, Provider::Exa] {
            let err = service(&server, provider, Mode::Direct)
                .query(&http, "private query", &Domains::default())
                .await
                .unwrap_err()
                .to_string();
            assert!(err.contains(message) && !err.contains("fixture") && !err.contains("private"));
        }
    }
    Ok(())
}

fn call(id: &str) -> Value {
    json!({"type":"function_call","name":"codex_skin_web_search","arguments":"{\"query\":\"rust\"}","call_id":id})
}

fn sse(events: Vec<Value>) -> Response {
    let body = events
        .into_iter()
        .map(|event| format!("data: {event}\r\n\r\n"))
        .collect::<String>();
    ([(header::CONTENT_TYPE, "text/event-stream")], body).into_response()
}

async fn run(relay: &str, search: &str, mode: Mode, stream: bool) -> Result<Response> {
    let req=axum::extract::Request::builder().method("POST").uri("/responses")
        .header("authorization","Bearer chat-only")
        .body(axum::body::Body::from(json!({"model":"test","stream":stream,"input":"private conversation","tools":[{"type":"web_search_preview"},{"type":"function","name":"external"}],"tool_choice":"auto"}).to_string()))?;
    responses::handle(
        proxy::client()?,
        relay,
        "responses",
        req,
        Arc::new(service(search, Provider::Tavily, mode)),
        proxy::Monitor::default(),
    )
    .await
}
async fn collect(res: Response) -> Result<String> {
    Ok(String::from_utf8(
        axum::body::to_bytes(res.into_body(), 1024 * 1024)
            .await?
            .to_vec(),
    )?)
}
async fn provider_server() -> Result<String> {
    serve(Router::new().route("/",post(|h:HeaderMap,Json(v):Json<Value>|async move{
        assert_eq!(h["authorization"],"Bearer fixture-search");
        assert!(!v.to_string().contains("private"));
        Json(json!({"results":[{"title":"Rust","url":"https://example.com","content":"snippet"}]}))
    }))).await
}

#[tokio::test]
async fn consecutive_searches_preserve_reasoning_and_return_one_answer() -> Result<()> {
    let server = provider_server().await?;
    for streaming in [false, true] {
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let relay=serve(Router::new().route("/responses",post(move|h:HeaderMap,Json(body):Json<Value>|{
            let i=n.fetch_add(1,Ordering::SeqCst);
            async move{
                assert_eq!(h["authorization"],"Bearer chat-only");
                assert_eq!(body["tools"][0]["name"],"codex_skin_web_search");
                assert_eq!(body["tools"][1]["name"],"external");
                if i>0{
                    let history=body["input"].as_array().unwrap();
                    assert_eq!(history[1]["encrypted_content"],"state");
                    assert_eq!(history.last().unwrap()["call_id"],format!("call{i}"));
                    assert!(history.last().unwrap()["output"].as_str().unwrap().contains("snippet"));
                }
                let output=match i {
                    0=>vec![json!({"type":"reasoning","encrypted_content":"state"}),call("call1")],
                    1=>vec![call("call2")],
                    2=>vec![json!({"type":"message","content":[{"text":"answer"}]})],
                    _=>panic!("unexpected replay"),
                };
                let response=json!({"output":output,"status":"completed"});
                if streaming{
                    let mut events=vec![json!({"type":"response.created"})];
                    for (index,item) in output.iter().enumerate(){
                        events.push(json!({"type":"response.output_item.added","item":item,"output_index":index}));
                        events.push(json!({"type":"response.output_item.done","item":item,"output_index":index}));
                    }
                    events.push(json!({"type":"response.completed","response":response}));
                    sse(events)
                }else{Json(response).into_response()}
            }
        }))).await?;
        let result = collect(run(&relay, &server, Mode::Direct, streaming).await?).await?;
        assert!(
            result.contains("answer") && !result.contains("codex_skin_web_search"),
            "{result}"
        );
        assert_eq!(count.load(Ordering::SeqCst), 3);
        if streaming {
            assert_eq!(result.matches("event: response.completed").count(), 1);
            assert_eq!(result.matches("event: response.created").count(), 1)
        }
    }
    Ok(())
}

#[tokio::test]
async fn fallback_once_only_on_explicit_early_rejections() -> Result<()> {
    for (code, msg, retry) in [
        (400, "web_search unsupported", true),
        (401, "web_search unsupported", false),
        (429, "web_search unsupported", false),
        (400, "invalid request", false),
        (200, "ok", false),
    ] {
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let relay = serve(Router::new().route(
            "/responses",
            post(move |Json(body): Json<Value>| {
                let i = n.fetch_add(1, Ordering::SeqCst);
                async move {
                    assert_eq!(
                        body["tools"][0]["type"],
                        if i == 0 {
                            "web_search_preview"
                        } else {
                            "function"
                        }
                    );
                    (
                        StatusCode::from_u16(code).unwrap(),
                        Json(if code == 200 {
                            json!({"output":[]})
                        } else {
                            json!({"error":{"message":msg}})
                        }),
                    )
                }
            }),
        ))
        .await?;
        let res = run(&relay, &relay, Mode::NativeFirst, false).await?;
        assert_eq!(res.status().as_u16(), code);
        assert_eq!(count.load(Ordering::SeqCst), if retry { 2 } else { 1 });
    }
    Ok(())
}

#[tokio::test]
async fn stream_does_not_replay_after_content_or_tools() -> Result<()> {
    for first in [
        "response.created",
        "response.output_text.delta",
        "response.output_item.added",
    ] {
        let count = Arc::new(AtomicUsize::new(0));
        let n = count.clone();
        let relay=serve(Router::new().route("/responses",post(move||{
            let i=n.fetch_add(1,Ordering::SeqCst);
            async move{
                if i==0{sse(vec![json!({"type":first}),json!({"type":"response.failed","response":{"error":{"message":"web_search is not supported"}}})])}
                else{sse(vec![json!({"type":"response.completed","response":{"output":[]}})])}
            }
        }))).await?;
        let result = collect(run(&relay, &relay, Mode::NativeFirst, true).await?).await?;
        let early = first == "response.created";
        assert_eq!(result.contains("response.completed"), early);
        assert_eq!(count.load(Ordering::SeqCst), if early { 2 } else { 1 });
    }
    Ok(())
}

#[tokio::test]
async fn unrelated_tool_is_returned_once_without_replaying_the_turn() -> Result<()> {
    let server = provider_server().await?;
    let relay=serve(Router::new().route("/responses",post(||async{
        Json(json!({"output":[call("web"),{"type":"function_call","name":"external","call_id":"other","arguments":"{}"}]}))
    }))).await?;
    let result = collect(run(&relay, &server, Mode::Direct, false).await?).await?;
    assert!(result.contains("snippet") && !result.contains("codex_skin_web_search"));
    assert_eq!(result.matches("external").count(), 1);
    Ok(())
}

#[tokio::test]
async fn empty_results_and_timeout_are_distinct() -> Result<()> {
    let empty =
        serve(Router::new().route("/", post(|| async { Json(json!({"results":[]})) }))).await?;
    let slow = serve(Router::new().route(
        "/",
        post(|| async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            Json(json!({"results":[]}))
        }),
    ))
    .await?;
    let http = proxy::client()?;
    for provider in [Provider::Tavily, Provider::Exa] {
        assert!(
            service(&empty, provider, Mode::Direct)
                .query(&http, "rust", &Domains::default())
                .await?
                .is_empty()
        );
        let result = service(&slow, provider, Mode::Direct)
            .query_with_timeout(
                &http,
                "rust",
                &Domains::default(),
                Duration::from_millis(50),
            )
            .await;
        assert!(result.unwrap_err().to_string().contains("超时"));
    }
    Ok(())
}

#[tokio::test]
async fn dropping_stream_cancels_pending_search_and_continuation() -> Result<()> {
    let started = Arc::new(tokio::sync::Notify::new());
    let notify = started.clone();
    let server = serve(Router::new().route(
        "/",
        post(move || {
            let notify = notify.clone();
            async move {
                notify.notify_one();
                tokio::time::sleep(Duration::from_millis(100)).await;
                Json(json!({"results":[]}))
            }
        }),
    ))
    .await?;
    let count = Arc::new(AtomicUsize::new(0));
    let n = count.clone();
    let relay = serve(Router::new().route(
        "/responses",
        post(move || {
            n.fetch_add(1, Ordering::SeqCst);
            async {
                sse(vec![
                    json!({"type":"response.completed","response":{"output":[call("first")]}}),
                ])
            }
        }),
    ))
    .await?;
    let response = run(&relay, &server, Mode::Direct, true).await?;
    tokio::time::timeout(Duration::from_secs(3), started.notified()).await?;
    drop(response);
    tokio::time::sleep(Duration::from_millis(225)).await;
    assert_eq!(count.load(Ordering::SeqCst), 1);
    Ok(())
}

#[tokio::test]
async fn stalled_search_continuation_closes_stream_without_replaying_search() -> Result<()> {
    let server = provider_server().await?;
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let relay = serve(Router::new().route(
        "/responses",
        post(move || {
            let round = calls.fetch_add(1, Ordering::SeqCst);
            async move {
                if round > 0 {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
                sse(vec![json!({"type":"response.completed","response":{"output":[call("search")]}})])
            }
        }),
    ))
    .await?;
    let monitor = proxy::Monitor::default();
    monitor.lock().unwrap().policy.headers = Duration::from_millis(250);
    let req = axum::extract::Request::builder()
        .method("POST")
        .uri("/responses")
        .body(axum::body::Body::from(
            json!({"stream":true,"input":"test","tools":[{"type":"web_search"}]}).to_string(),
        ))?;
    let response = responses::handle(
        proxy::client()?, &relay, "responses", req,
        Arc::new(service(&server, Provider::Tavily, Mode::Direct)), monitor.clone(),
    ).await?;
    let body = tokio::time::timeout(Duration::from_secs(2), collect(response)).await??;
    assert!(body.is_empty());
    assert_eq!(count.load(Ordering::SeqCst), 2);
    let activity = monitor.lock().unwrap();
    assert_eq!(activity.searches, 1);
    assert!(activity.search_status.contains("响应头超时"));
    Ok(())
}
