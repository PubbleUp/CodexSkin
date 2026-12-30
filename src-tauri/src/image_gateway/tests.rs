use super::*;
use axum::{
    Json, Router,
    body::Bytes,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};

#[tokio::test]
async fn cached_chat_client_reconnects_after_skin_restart() -> Result<()> {
    let upstream = serve(Router::new().route("/v1/responses", post(|| async { "ok" }))).await?;
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let original = format!("model_provider = \"relay\"\n[model_providers.relay]\nbase_url = \"{upstream}/v1\"\n");
    fs::write(&file, &original)?;
    let http = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(3)).build()?;
    let mut cached = None;
    for _ in 0..2 {
        let (route, socket) = Route::bind(dir, &file, true)?;
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let service = Config { base_url: upstream.clone(), ..Default::default() }.service("fixture")?;
        let target = Arc::new(Mutex::new(Services{image:Some(Arc::new(service)),search:None}));
        let router = proxy::router(&route, http.clone(), target, proxy::Monitor::default());
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let (url, token) = cached.get_or_insert_with(|| (
            format!("{}/responses", route.local), route.local_token().unwrap().to_owned()
        ));
        let response = http.post(url.as_str()).header(route::ACTOR, token.as_str())
            .header("connection","close").send().await?.error_for_status()?;
        assert_eq!(response.text().await?, "ok");
        Route::recover(dir, &file)?;
        assert_eq!(fs::read_to_string(&file)?, original);
        task.abort();
        let _ = task.await;
    }
    Route::forget(dir)?;
    let (fresh, _) = Route::bind(dir, &file, true)?;
    assert_ne!(fresh.local_token(), Some(cached.unwrap().1.as_str()));
    Ok(())
}

#[test]
fn restart_respects_port_conflicts_and_provider_changes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let config = "model_provider = \"relay\"\n[model_providers.relay]\nbase_url = \"https://one.test/v1\"\n";
    fs::write(&file, config)?;
    let (first, occupied) = Route::bind(dir, &file, true)?;
    Route::recover(dir, &file)?;
    let (second, listener) = Route::bind(dir, &file, true)?;
    assert_ne!(occupied.local_addr()?, listener.local_addr()?);
    assert_ne!(first.local_token(), second.local_token());
    drop(listener);
    Route::recover(dir, &file)?;
    fs::write(&file, config.replace("one.test", "two.test"))?;
    let (third, _) = Route::bind(dir, &file, true)?;
    assert_ne!(second.local_token(), third.local_token());
    assert_eq!(third.original.as_deref(), Some("https://two.test/v1"));
    Ok(())
}

#[test]
fn api_relay_selection_roundtrip() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let base = r#"openai_base_url = "http://127.0.0.1:9900/v1"
[model_providers.relay]
name = "Local test"
base_url = "http://127.0.0.1:9900/v1"
wire_api = "responses"
experimental_bearer_token = "test-chat-only"
"#;
    for prefix in [
        "",
        "model_provider = \"openai\"\n",
        "profile = \"default\"\n",
    ] {
        let mut original = format!("{prefix}{base}");
        if prefix.starts_with("profile") {
            original.push_str("[profiles.default]\nmodel_provider = \"openai\"\n");
        }
        fs::write(&file, &original)?;
        let route = Route::install(dir, &file, 9012, true)?;
        assert!(route.matches());
        assert!(route.local_token().is_some());
        let doc = fs::read_to_string(&file)?.parse::<toml_edit::DocumentMut>()?;
        assert_eq!(
            doc["model_providers"]["relay"]["base_url"].as_str(),
            Some(route.local.as_str())
        );
        assert!(!fs::read_to_string(dir.join("image-route.json"))?.contains("test-chat-only"));
        Route::recover(dir, &file)?;
        assert_eq!(fs::read_to_string(&file)?, original);
    }
    fs::write(&file, base)?;
    let route = Route::install(dir, &file, 9012, false)?;
    assert!(route.local_token().is_none());
    Route::recover(dir, &file)?;
    assert_eq!(fs::read_to_string(&file)?, base);
    Ok(())
}

// Two one-pixel frames with different colors.
const GIF: &[u8] = b"GIF89a\x01\0\x01\0\x80\0\0\xff\0\0\0\0\xff\
    \x21\xf9\x04\0\x14\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0\
    \x21\xf9\x04\0\x14\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02\x4c\x01\0;";

#[tokio::test]
#[ignore = "requires a local Codex CLI; uses loopback fixtures only"]
async fn native_image_tool_roundtrip() -> Result<()> {
    native_image_roundtrip(false).await?;
    native_image_roundtrip(true).await
}

async fn native_image_roundtrip(animated: bool) -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let images = serve(Router::new().route("/v1/images/generations",post(move |headers: HeaderMap, Json(req):Json<Value>| async move {
        assert_eq!(headers["authorization"], "Bearer fixture-image");
        assert!(!headers.contains_key(route::ACTOR));
        let mut expected = json!({
            "model":"gpt-image-2.6-sunburst","prompt":"red star",
            "size":"auto","quality":"auto","background":"opaque"
        });
        if animated {
            expected["output_format"] = json!("gif");
            expected["frame_count"] = json!(2);
            expected["frame_duration_ms"] = json!(200);
        }
        assert_eq!(req, expected);
        let bytes = if animated { GIF } else { include_bytes!("../../icons/icon.png") };
        Json(json!({"created":1,"data":[{"b64_json":STANDARD.encode(bytes)}]}))
    }))).await?;
    let complete = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let received = complete.clone();
    let chat = serve(Router::new().route("/v1/responses",post(move |headers:HeaderMap,Json(body):Json<Value>| {
        let received = received.clone();
        async move {
            assert_eq!(headers["authorization"],"Bearer fixture-chat");
            assert!(!headers.contains_key(route::ACTOR));
            let tools = body["tools"].as_array().unwrap();
            let tool = &tools.iter().find(|t| t["name"]=="image_gen").unwrap()["tools"][0];
            assert_eq!(tool["name"], "imagegen");
            assert!(tool["parameters"]["properties"].get("gif").is_some());
            let second = body["input"].as_array().unwrap().iter().any(|i| i["type"]=="function_call_output");
            let item = if second {
                let has_image = body["input"].as_array().unwrap().iter().any(|i|
                    i["type"]=="function_call_output" && i["output"].as_array().is_some_and(|a|a.iter().any(|v| v["type"]=="input_image")));
                received.store(has_image,std::sync::atomic::Ordering::SeqCst);
                json!({"type":"message","role":"assistant","content":[{"type":"output_text","text":"done"}]})
            } else {
                let mut args = json!({"prompt":"red star","transparent_background":false});
                if animated {
                    args["gif"] = json!({"frame_count":2,"frame_duration_ms":200});
                }
                json!({"type":"function_call","namespace":"image_gen","name":"imagegen","call_id":"test1","arguments":args.to_string()})
            };
            let id=if second {"r2"} else {"r1"};
            let events=[
                json!({"type":"response.created","response":{"id":id}}),
                json!({"type":"response.output_item.done","item":item}),
                json!({"type":"response.completed","response":{"id":id,"status":"completed"}})
            ];
            let stream=events.iter().map(|e|format!("event: {}\ndata: {e}\n\n",e["type"].as_str().unwrap())).collect::<String>();
            ([("content-type","text/event-stream")],stream)
        }
    }))).await?;
    fs::write(
        &file,
        format!(
            r#"openai_base_url = "{chat}/v1"
[model_providers.relay]
name = "Local fixture"
base_url = "{chat}/v1"
wire_api = "responses"
experimental_bearer_token = "fixture-chat"
"#
        ),
    )?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let route = Route::install(dir, &file, listener.local_addr()?.port(), true)?;
    let config = Config {
        base_url: images,
        model: "gpt-image-2.6-sunburst".into(),
        ..Default::default()
    };
    let target = Arc::new(Mutex::new(Services{image:Some(Arc::new(config.service("fixture-image")?)),search:None}));
    let monitor = proxy::Monitor::default();
    let router = proxy::router(&route, proxy::client()?, target, monitor.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let doc = fs::read_to_string(&file)?.parse::<toml_edit::DocumentMut>()?;
    let mut cmd = tokio::process::Command::new(
        std::env::var_os("SKIN_TEST_CLI").unwrap_or_else(|| "codex".into()),
    );
    cmd.current_dir(dir)
        .env_clear()
        .env("CODEX_HOME", dir)
        .env("HOME", dir)
        .env(
            "SystemRoot",
            std::env::var_os("SystemRoot").unwrap_or_default(),
        )
        .env("TEMP", dir)
        .env("TMP", dir)
        .env("USERPROFILE", dir)
        .env("LOCALAPPDATA", dir)
        .env("APPDATA", dir)
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HTTPS_PROXY", "http://127.0.0.1:1")
        .env("NO_PROXY", "127.0.0.1,localhost")
        .env("CODEX_API_KEY", "fixture-unused")
        .args([
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--sandbox",
            "read-only",
            "--model",
            "gpt-5.4",
            "-c",
            "analytics.enabled=false",
        ]);
    for (name, item) in doc.iter() {
        let val = if let Some(t) = item.as_table() {
            t.clone().into_inline_table().to_string()
        } else {
            item.to_string()
        };
        cmd.arg("-c").arg(format!("{name}={val}"));
    }
    cmd.arg("generate a red star")
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null());
    let output = tokio::time::timeout(Duration::from_secs(20), cmd.output()).await??;
    assert!(
        output.status.success(),
        "fixture CLI failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(monitor.lock().unwrap().count, 1);
    assert_eq!(monitor.lock().unwrap().last.contains("多帧 GIF"), animated);
    assert!(complete.load(std::sync::atomic::Ordering::SeqCst));
    Route::recover(dir, &file)?;
    Ok(())
}

#[test]
fn animation_setting_survives_gateway_recovery() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    for setting in ["true", "false"] {
        let initial = format!("[features]\nimage_generation_animation = {setting} # user\n");
        fs::write(&file, &initial)?;
        Route::install(dir, &file, 9012, false)?;
        assert!(fs::read_to_string(&file)?.contains(&initial));
        Route::recover(dir, &file)?;
        assert_eq!(fs::read_to_string(&file)?, initial);
    }
    let initial = "[features]\nimage_generation = true\n";
    fs::write(&file, initial)?;
    Route::install(dir, &file, 9012, false)?;
    let changed = fs::read_to_string(&file)?;
    assert!(changed.contains("image_generation_animation = true"));
    fs::write(&file, changed.replace("animation = true", "animation = false"))?;
    Route::recover(dir, &file)?;
    assert_eq!(fs::read_to_string(&file)?, format!("{initial}image_generation_animation = false\n"));
    Ok(())
}

#[test]
fn recover_preserves_user_edits() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let initial = r#"profile = "coding"
[profiles.coding]
model_provider = "custom"
[model_providers.custom]
base_url = "https://example.com/api/v1" # keep
env_key = "CUSTOM_KEY"
[features]
other = true
"#;
    fs::write(&file, initial)?;
    let route = Route::install(dir, &file, 9012, false)?;
    assert_eq!(
        route.original.as_deref(),
        Some("https://example.com/api/v1")
    );
    assert!(route.matches());
    fs::write(
        &file,
        fs::read_to_string(&file)?.replace("other = true", "other = false"),
    )?;
    Route::recover(dir, &file)?;
    assert_eq!(
        fs::read_to_string(&file)?,
        initial.replace("other = true", "other = false")
    );
    let route = Route::install(dir, &file, 9012, false)?;
    fs::write(
        &file,
        fs::read_to_string(&file)?.replace(&route.local, "https://new.example/v1"),
    )?;
    assert!(!route.matches());
    Route::recover(dir, &file)?;
    assert!(fs::read_to_string(&file)?.contains("https://new.example/v1"));
    Ok(())
}

#[test]
fn built_in_route_and_disabled_feature() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let file = dir.join("config.toml");
    let initial = "model = \"test\"\n[features]\nimage_generation = true\n";
    fs::write(&file, initial)?;
    let route = Route::install(dir, &file, 9012, false)?;
    assert!(route.matches());
    Route::recover(dir, &file)?;
    assert_eq!(fs::read_to_string(&file)?, initial);
    let disabled = initial.replace("true", "false");
    fs::write(&file, &disabled)?;
    assert!(Route::install(dir, &file, 9012, false).is_err());
    assert_eq!(fs::read_to_string(&file)?, disabled);
    Ok(())
}

async fn serve(router: Router) -> Result<String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Ok(url)
}

#[test]
fn image_service_resolves_bare_hosts_and_explicit_paths() -> Result<()> {
    for (suffix, expected) in [
        ("", "/v1"),
        ("/", "/v1"),
        ("/v1/", "/v1"),
        ("/proxy/api", "/proxy/api"),
        ("/v1/images/generations", "/v1"),
        ("/images/edits", ""),
        ("/#", ""),
    ] {
        let config = Config {
            base_url: format!("https://example.test{suffix}"),
            ..Default::default()
        };
        let service = config.service("fixture-image")?;
        assert_eq!(
            service.config.base_url,
            format!("https://example.test{expected}")
        );
    }
    Ok(())
}

#[tokio::test]
async fn gif_test_preserves_frames_and_rejects_static_results() -> Result<()> {
    let mut still = GIF[..42].to_vec();
    still.push(b';');
    for (bytes, expected) in [
        (GIF, ""),
        (&still[..], "单帧 GIF"),
        (&include_bytes!("../../icons/icon.png")[..], "image/png"),
    ] {
        let encoded = STANDARD.encode(bytes);
        let response = json!({"data":[{"b64_json":encoded}]});
        let images = serve(Router::new().route(
            "/v1/images/generations",
            post(move |Json(body): Json<Value>| async move {
                assert_eq!(body["output_format"], "gif");
                Json(response)
            }),
        )).await?;
        let service = Config {
            base_url: images,
            model: "gpt-image-2.6-sunburst".into(),
            ..Default::default()
        }.service("fixture-image")?;
        let result = proxy::test_image(&service, true).await;
        if expected.is_empty() {
            assert_eq!(result?, format!("data:image/gif;base64,{encoded}"));
        } else {
            let message = result.unwrap_err().to_string();
            assert!(message.contains(expected), "{message}");
        }
    }
    Ok(())
}

#[tokio::test]
async fn native_defaults_match_direct_test_and_preserve_errors() -> Result<()> {
    let images = serve(Router::new().route(
        "/v1/images/generations",
        post(|Json(body): Json<Value>| async move {
            if body
                == json!({
                    "prompt":"A simple green square on a white background",
                    "model":"gpt-image-2.6-sunburst",
                    "size":"auto","quality":"auto","background":"opaque"
                })
            {
                return (
                    StatusCode::OK,
                    Json(json!({"data":[{
                        "b64_json": STANDARD.encode(include_bytes!("../../icons/icon.png"))
                    }]})),
                );
            }
            if body["prompt"] == "policy" {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error":{
                        "code":"moderation_blocked","message":"private provider details"
                    }})),
                );
            }
            assert_eq!(body["background"], "transparent");
            assert_eq!(body["size"], "123x456");
            assert_eq!(body["quality"], "high");
            assert_eq!(body["n"], 2);
            (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":{
                    "param":"size","message":"private provider details"
                }})),
            )
        }),
    ))
    .await?;
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("config.toml");
    fs::write(
        &file,
        "model_provider = \"sample\"\n[model_providers.sample]\nbase_url = \"https://example.com/v1\"\n",
    )?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let route = Route::install(temp.path(), &file, listener.local_addr()?.port(), true)?;
    let config = Config {
        base_url: images,
        model: "gpt-image-2.6-sunburst".into(),
        ..Default::default()
    };
    let service = Arc::new(config.service("fixture-image")?);
    let http = proxy::client()?;
    let direct = proxy::test_image(&service, false).await?;
    let target = Arc::new(Mutex::new(Services{image:Some(service),search:None}));
    let monitor = proxy::Monitor::default();
    let router = proxy::router(&route, http.clone(), target, monitor.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let send = || {
        http.post(format!("{}/images/generations", route.local))
            .header(route::ACTOR, route.local_token().unwrap())
    };
    let native = send()
        .json(&json!({
            "prompt":"A simple green square on a white background",
            "size":"auto","quality":"auto","background":"opaque"
        }))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    assert_eq!(direct, format!("data:image/png;base64,{}", native["data"][0]["b64_json"].as_str().unwrap()));
    let blocked = send().json(&json!({"prompt":"policy"})).send().await?;
    assert_eq!(blocked.status(), StatusCode::BAD_REQUEST);
    let message = blocked.text().await?;
    assert!(message.contains("moderation_blocked") && !message.contains("private"));
    let rejected = send()
        .json(&json!({
            "prompt":"test","size":"123x456","quality":"high","background":"transparent","n":2
        }))
        .send()
        .await?;
    assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
    let message = rejected.text().await?;
    assert!(message.contains("尺寸") && !message.contains("private"));
    let status = monitor.lock().unwrap();
    assert!(status.last.contains("400") && status.last.contains("尺寸"));
    assert_eq!(status.count, 3);
    Ok(())
}

#[tokio::test]
async fn separates_image_and_chat_traffic() -> Result<()> {
    let picture = |headers: HeaderMap, Json(body): Json<Value>| async move {
        assert_eq!(headers["authorization"], "Bearer test-image");
        assert!(!headers.contains_key("chatgpt-account-id"));
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["quality"], "high");
        assert_eq!(body["size"], "1024x1024");
        if body["prompt"] == "animate" {
            assert_eq!(body["output_format"], "gif");
            assert_eq!(body["frame_count"], 4);
            assert_eq!(body["frame_duration_ms"], 250);
        }
        Json(
            json!({"data":[{"b64_json": STANDARD.encode(include_bytes!("../../icons/icon.png"))}]}),
        )
    };
    let images = serve(
        Router::new()
            .route("/v1/images/generations", post(picture))
            .route("/v1/images/edits", post(picture)),
    )
    .await?;
    let chat = serve(Router::new().route(
        "/v1/responses",
        post(|h: HeaderMap, b: Bytes| async move {
            assert_eq!(h["authorization"], "Bearer test-chat");
            assert!(!h.contains_key(route::ACTOR));
            assert_eq!(h["chatgpt-account-id"], "only-chat");
            assert_eq!(b, "chat-body");
            ([("content-type", "text/event-stream")], "data: done\n\n")
        }),
    ))
    .await?;
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("config.toml");
    fs::write(
        &file,
        format!(
            "model_provider = \"sample\"\n[model_providers.sample]\nbase_url = \"{chat}/v1\"\n"
        ),
    )?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let route = Route::install(temp.path(), &file, listener.local_addr()?.port(), true)?;
    let config = Config {
        base_url: format!("{images}/v1"),
        model: "test-model".into(),
        size: "1024x1024".into(),
        quality: "high".into(),
        ..Default::default()
    };
    let target = Arc::new(Mutex::new(Services{image:Some(Arc::new(config.service("test-image")?)),search:None}));
    let monitor = proxy::Monitor::default();
    let router = proxy::router(&route, proxy::client()?, target.clone(), monitor.clone());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()?;
    assert_eq!(
        http.post(format!("{}/responses", route.local))
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let send = |path: &str| {
        http.post(format!("{}/{path}", route.local))
            .header(route::ACTOR, route.local_token().unwrap())
            .bearer_auth("test-chat")
            .header("chatgpt-account-id", "only-chat")
    };
    for path in ["images/generations", "images/edits"] {
        let res: Value = send(path)
            .json(&json!({"prompt":"test","model":"original","size":"auto"}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        assert!(res["data"][0]["b64_json"].is_string());
    }
    let chat = send("responses")
        .body("chat-body")
        .send()
        .await?
        .error_for_status()?;
    assert_eq!(chat.headers()["content-type"], "text/event-stream");
    assert_eq!(chat.text().await?, "data: done\n\n");
    assert_eq!(
        send("images/generations")
            .header("origin", "https://example.org")
            .send()
            .await?
            .status(),
        StatusCode::NOT_FOUND
    );
    assert!(monitor.lock().unwrap().chat);
    assert_eq!(monitor.lock().unwrap().count, 2);
    let fallback: Value = send("images/edits")
        .json(&json!({
            "prompt":"animate", "output_format":"gif","frame_count":4,"frame_duration_ms":250
        }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(fallback["data"][0]["b64_json"], STANDARD.encode(include_bytes!("../../icons/icon.png")));
    assert!(monitor.lock().unwrap().last.contains("image/png"));
    *target.lock().unwrap() = Services::default();
    assert_eq!(
        send("responses").send().await?.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    Route::recover(temp.path(), &file)?;
    assert!(!fs::read_to_string(file)?.contains("codex-skin"));
    Ok(())
}

#[path = "chat_tests.rs"]
mod chat_tests;

#[path="search_tests.rs"]
mod search_tests;
