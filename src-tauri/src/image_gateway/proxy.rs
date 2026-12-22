use super::*;
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::Client;

const LIMIT: usize = 64 * 1024 * 1024;
type Target = Arc<Mutex<Option<Arc<Service>>>>;

#[derive(Default)]
pub(super) struct Activity {
    pub chat: bool,
    pub count: u64,
    pub last: String,
}
pub(super) type Monitor = Arc<Mutex<Activity>>;

pub(super) fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .build()?)
}

async fn read(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        response.status().is_success(),
        "图片服务返回 HTTP {}",
        response.status().as_u16()
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.context("读取图片响应失败")? {
        ensure!(bytes.len() + chunk.len() <= limit, "图片服务响应过大");
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) async fn models(s: &Service) -> Result<Value> {
    let res = client()?
        .get(format!("{}/models", s.config.base_url))
        .bearer_auth(&s.key)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("连接失败，请检查地址和网络"))?;
    let body: Value = serde_json::from_slice(&read(res, 4 * 1024 * 1024).await?)?;
    let items = body["data"]
        .as_array()
        .context("接口没有返回模型列表，可直接手填模型")?;
    Ok(Value::Array(
        items
            .iter()
            .filter_map(|m| m["id"].as_str().map(Value::from))
            .collect(),
    ))
}

pub(super) async fn images(
    http: &Client,
    s: &Service,
    path: &str,
    mut payload: Value,
) -> Result<Value> {
    let cfg = &s.config;
    ensure!(payload["prompt"].is_string(), "缺少生图提示词");
    payload["model"] = json!(cfg.model);
    for (name, value) in [("quality", &cfg.quality), ("size", &cfg.size)] {
        if !value.is_empty() && (payload[name].is_null() || payload[name] == "auto") {
            payload[name] = json!(value);
        }
    }
    let res = http
        .post(format!("{}/{path}", cfg.base_url))
        .bearer_auth(&s.key)
        .timeout(Duration::from_secs(300))
        .json(&payload)
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("生图请求失败，请检查地址和网络"))?;
    let mut result: Value =
        serde_json::from_slice(&read(res, LIMIT).await?).context("无法解析生图结果")?;
    let data = result["data"]
        .as_array_mut()
        .context("生图服务未返回 data 数组")?;
    ensure!(!data.is_empty(), "生图服务未返回图片");
    let mut remaining = LIMIT;
    for item in data {
        if !item["b64_json"].is_string() {
            let url = checked_url(
                item["url"]
                    .as_str()
                    .context("缺少图片数据")?
                    .split('?')
                    .next()
                    .unwrap(),
            )?;
            ensure!(
                url.origin() == checked_url(&cfg.base_url)?.origin(),
                "仅支持同源图片链接，请让服务返回 b64_json"
            );
            let res = http
                .get(item["url"].as_str().unwrap())
                .timeout(Duration::from_secs(60))
                .send()
                .await
                .map_err(|_| anyhow::anyhow!("图片下载失败"))?;
            item["b64_json"] = json!(STANDARD.encode(read(res, remaining * 3 / 4).await?));
            item.as_object_mut().unwrap().remove("url");
        }
        let encoded = item["b64_json"].as_str().context("图片数据格式错误")?;
        remaining = remaining
            .checked_sub(encoded.len())
            .context("图片数据过大")?;
        let bytes = STANDARD
            .decode(encoded)
            .context("图片数据不是有效 Base64")?;
        image::guess_format(&bytes).context("不支持的图片格式")?;
    }
    Ok(result)
}

pub(super) fn router(route: &Route, http: Client, target: Target, monitor: Monitor) -> Router {
    let token = route.local_token().map(str::to_owned);
    let prefix = format!("{}/", Url::parse(&route.local).unwrap().path());
    let host = route
        .local
        .strip_prefix("http://")
        .unwrap()
        .split('/')
        .next()
        .unwrap()
        .to_owned();
    let original = route.original.clone();
    Router::new().fallback(move |mut req: Request| {
        let monitor = monitor.clone();
        let authorized = token.as_ref().is_none_or(|expected| {
            let supplied = req.headers_mut().remove(route::ACTOR);
            supplied.is_some_and(|v| v == expected.as_str())
        });
        let (http, target, original) = (http.clone(), target.clone(), original.clone());
        let path = req.uri().path().strip_prefix(&prefix).map(str::to_owned);
        let valid = req
            .headers()
            .get(header::HOST)
            .is_some_and(|h| h == host.as_str())
            && !req.headers().contains_key(header::ORIGIN);
        async move {
            let Some(path) = path.filter(|_| valid) else {
                return StatusCode::NOT_FOUND.into_response();
            };
            if !authorized {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            let service = target.lock().unwrap().clone();
            let Some(service) = service else {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            };
            let result = if matches!(path.as_str(), "images/generations" | "images/edits") {
                if req.method() != Method::POST {
                    return StatusCode::METHOD_NOT_ALLOWED.into_response();
                }
                let kind = if path == "images/edits" {
                    "改图"
                } else {
                    "生图"
                };
                let seq = {
                    let mut status = monitor.lock().unwrap();
                    status.count += 1;
                    status.last = format!("正在{kind}");
                    status.count
                };
                let result = generate(&http, &service, &path, req).await;
                let mut status = monitor.lock().unwrap();
                if status.count == seq {
                    status.last = match &result {
                        Ok(_) => format!("{kind}已返回图片"),
                        Err(e) => format!("{kind}失败，{e}"),
                    };
                }
                result
            } else {
                if path.trim_end_matches('/') == "responses" {
                    monitor.lock().unwrap().chat = true;
                }
                let upstream = original.as_deref().unwrap_or(if service.config.api_login {
                    "https://api.openai.com/v1"
                } else {
                    "https://chatgpt.com/backend-api/codex"
                });
                forward(&http, upstream, &path, req).await
            };
            result.unwrap_or_else(|e| {
                (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({"error":{"message":e.to_string()}})),
                )
                    .into_response()
            })
        }
    })
}

async fn generate(http: &Client, service: &Service, path: &str, req: Request) -> Result<Response> {
    let bytes = to_bytes(req.into_body(), LIMIT)
        .await
        .context("生图请求过大")?;
    let payload = serde_json::from_slice(&bytes).context("原生生图请求应为 JSON")?;
    Ok(Json(images(http, service, path, payload).await?).into_response())
}

fn strip(headers: &mut HeaderMap, upgrade: bool) {
    for k in [
        "host",
        "transfer-encoding",
        "proxy-authorization",
        "proxy-authenticate",
        "keep-alive",
        "te",
        "trailer",
    ] {
        headers.remove(k);
    }
    if !upgrade {
        headers.remove(header::CONNECTION);
        headers.remove(header::UPGRADE);
    }
}

// Preserve SSE and WebSocket streaming for the original chat provider.
async fn forward(http: &Client, upstream: &str, path: &str, mut req: Request) -> Result<Response> {
    let mut url = format!("{}/{path}", upstream.trim_end_matches('/'));
    if let Some(query) = req.uri().query() {
        url.push('?');
        url.push_str(query);
    }
    let ws = req
        .headers()
        .get(header::UPGRADE)
        .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"));
    let upgrade = ws.then(|| hyper::upgrade::on(&mut req));
    let (mut parts, body) = req.into_parts();
    strip(&mut parts.headers, ws);
    let mut request = http.request(parts.method, url).headers(parts.headers);
    if ws {
        request = request.version(reqwest::Version::HTTP_11);
    }
    if !body.is_end_stream() {
        request = request.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    }
    let mut res = request
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("无法连接原对话服务"))?;
    let mut out = Response::builder().status(res.status());
    let switching = res.status() == StatusCode::SWITCHING_PROTOCOLS;
    strip(res.headers_mut(), switching);
    *out.headers_mut().unwrap() = std::mem::take(res.headers_mut());
    if switching {
        let upgrade = upgrade.context("原服务返回意外的升级响应")?;
        tokio::spawn(async move {
            if let (Ok(client), Ok(mut server)) = tokio::join!(upgrade, res.upgrade()) {
                let _ = tokio::io::copy_bidirectional(
                    &mut hyper_util::rt::TokioIo::new(client),
                    &mut server,
                )
                .await;
            }
        });
        Ok(out.body(Body::empty())?)
    } else {
        Ok(out.body(Body::from_stream(res.bytes_stream()))?)
    }
}
use axum::body::HttpBody;
