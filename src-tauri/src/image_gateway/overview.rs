use super::*;

// Custom paths can contain API keys. Only retain well-known path components.
pub(super) fn endpoint(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return None;
    }
    let origin = url.origin().ascii_serialization();
    let path = match url.path().trim_end_matches('/') {
        "" => "",
        "/v1" => "/v1",
        "/backend-api/codex" => "/backend-api/codex",
        p if p.starts_with("/codex-skin/") => "/codex-skin/********/v1",
        p if p.ends_with("/v1") => "/********/v1",
        _ => "/********",
    };
    Some(format!("{origin}{path}"))
}

// Project only the fields reported by the legacy Status protocol. The
// recovery journal alone is not proof that a gateway is still forwarding.
pub(super) fn handoff(dir: &Path, view: &mut Value, image: Option<Value>, search: Option<Value>) {
    view["state"] = json!("handoff");
    let image = image.filter(|v| v["running"] == true);
    let search = search.filter(|v| v["running"] == true);
    if image.is_none() && search.is_none() {
        return;
    }
    let Some(route) = Route::current_journal(dir) else {
        return;
    };
    view["state"] = json!("legacy");
    view["route"] = route.summary(route.api_login);
    if let Some(v) = image {
        view["image"] = json!({
            "endpoint": v["baseUrl"].as_str().and_then(endpoint), "model": v["model"],
            "quality": v["quality"], "size": v["size"], "hasKey": v["hasKey"] == true,
        });
    }
    if let Some(v) = search
        && let Ok(provider) = serde_json::from_value::<search::Provider>(v["provider"].clone())
    {
        view["search"] = json!({
            "provider": provider, "mode": v["mode"], "limit": v["limit"],
            "endpoint": provider.endpoint(), "hasKey": v["keys"].as_array().is_some_and(|k| k.contains(&v["provider"])),
        });
    }
}

pub(super) fn snapshot(dir: &Path, worker: Option<&Gateway>) -> Result<Value> {
    let db = storage::open(dir)?;
    let image: Config = storage::service(&db, IMAGE)?;
    let search: search::Settings = storage::service(&db, SEARCH)?;
    let enabled = image.enabled || search.enabled;
    let running = worker
        .and_then(|g| g.running.as_ref())
        .filter(|r| !r.task.is_finished());
    let mut result = json!({"imageEnabled": image.enabled, "searchEnabled": search.enabled});
    let Some(running) = running else {
        let configured = config_path()
            .ok()
            .and_then(|path| route::configured(&path, None));
        result["state"] = json!(if !enabled
            && !configured.as_ref().is_some_and(|c| c["viaSkin"] == true)
        {
            "off"
        } else if worker.is_none() {
            "unavailable"
        } else {
            "failed"
        });
        result["configured"] = json!(configured);
        return Ok(result);
    };

    let services = running.target.lock().unwrap().clone();
    let mut route = running.route.summary(services.flags().0);
    result["configured"] = json!(running.route.configured());
    result["state"] = json!(if result["configured"]["matched"] == true {
        "active"
    } else {
        "drift"
    });
    route["pid"] = json!(std::process::id());
    result["route"] = route;

    let stats = running.monitor.lock().unwrap();
    let policy = &stats.policy;
    result["timeouts"] = json!({
        "connect": proxy::CONNECT_TIMEOUT.as_secs(), "headers": policy.headers.as_secs(),
        "first": policy.first.as_secs(), "idle": policy.idle.as_secs(),
    });
    result["activity"] = json!({
        "chatSeen":stats.chat, "requests": stats.requests, "last": stats.last_chat,
        "standby": stats.standby.as_ref().map(|r| r.status()), "inFlight":stats.in_flight, "failures":stats.failures,
        "images":stats.count, "searches":stats.searches,
    });
    if let Some(image) = &services.image {
        let cfg = &image.config;
        result["image"] = json!({
            "endpoint": endpoint(&cfg.base_url), "model": cfg.model,
            "quality": cfg.quality, "size": cfg.size, "hasKey": !image.key.is_empty(),
        });
    }
    if let Some(search) = &services.search {
        result["search"] = json!({
            "provider":search.provider, "mode":search.mode, "limit":search.limit,
            "endpoint": search.provider.endpoint(), "hasKey": !search.key.is_empty(),
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_never_returns_userinfo_query_fragments_or_unknown_paths() {
        assert_eq!(
            endpoint("https://user:password@relay.test:8443/token/private/v1?key=private#private")
                .as_deref(),
            Some("https://relay.test:8443/********/v1")
        );
        assert_eq!(
            endpoint("http://127.0.0.1:5011/codex-skin/secret/v1").as_deref(),
            Some("http://127.0.0.1:5011/codex-skin/********/v1")
        );
        assert!(endpoint("private").is_none());
    }

    #[tokio::test]
    async fn runtime_snapshot_masks_credentials_and_detects_drift_without_repair() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        storage::initialize(dir, true)?;
        let path = dir.join("config.toml");
        let original = r#"profile = "work"
[profiles.work]
model_provider = "relay"
model = "sample-model"
[model_providers.relay]
base_url = "http://127.0.0.1:5000/private-route/v1"
experimental_bearer_token = "private-bearer"
http_headers = { Authorization = "private-header" }
supports_websockets = true
"#;
        fs::write(&path, original)?;
        let (route, listener) = Route::bind_services(dir, &path, false, true, true)?;
        let local = route.local.clone();
        let token = route.local_token().unwrap().to_string();
        let services = Services {
            image: Some(Arc::new(
                Config {
                    base_url: "https://image.test/private-path/v1/images/generations".into(),
                    model: "picture".into(),
                    ..Default::default()
                }
                .service("private-image-key")?,
            )),
            search: Some(Arc::new(search::Search {
                provider: search::Provider::Exa,
                mode: search::Mode::Direct,
                limit: 4,
                key: "private-search-key".into(),
                endpoint: None,
            })),
        };
        let mut gateway = Gateway::default();
        gateway.running = Some(Running {
            route,
            monitor: proxy::Monitor::default(),
            target: Arc::new(Mutex::new(services)),
            task: tokio::spawn(async move {
                let _listener = listener;
                std::future::pending::<()>().await
            }),
        });
        let current = fs::read_to_string(&path)?;
        let view = snapshot(dir, Some(&gateway))?;
        assert_eq!(view["state"], "active");
        assert_eq!(view["configured"]["model"], "sample-model");
        assert_eq!(view["configured"]["websocket"], false);
        assert_eq!(view["configured"]["credential"], true);
        assert_eq!(
            view["route"]["upstream"],
            "http://127.0.0.1:5000/********/v1"
        );
        assert_eq!(view["image"]["endpoint"], "https://image.test/********/v1");
        assert_eq!(view["image"]["hasKey"], true);
        assert_eq!(view["search"]["provider"], "Exa");
        assert_eq!(view["search"]["limit"], 4);
        let public = view.to_string();
        for secret in ["private-", &local, &token] {
            assert!(!public.contains(secret));
        }
        assert_eq!(fs::read_to_string(&path)?, current);
        fs::write(&path, original)?;
        let view = snapshot(dir, Some(&gateway))?;
        assert_eq!(view["state"], "drift");
        assert_eq!(view["configured"]["websocket"], true);
        assert!(!view.to_string().contains("private-"));
        assert_eq!(fs::read_to_string(path)?, original);
        gateway.running.unwrap().task.abort();
        Ok(())
    }
}
