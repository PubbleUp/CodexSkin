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
type Target = Arc<Mutex<Services>>;

#[derive(Default)]
pub(super) struct Activity {
    pub telemetry: Option<std::sync::mpsc::SyncSender<analytics::Sample>>,
    pub standby: Option<standby::Router>,
    pub chat: bool,
    pub requests: u64,
    pub in_flight: u64,
    pub failures: u64,
    pub last_chat: Option<Value>,
    pub policy: chat::Policy,
    pub searches: u64,
    pub search_status: String,
    pub count: u64,
    pub last: String,
}
pub(super) type Monitor = Arc<Mutex<Activity>>;

pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

pub(super) fn upstream(original: Option<&str>, api_login: bool) -> &str {
    original.unwrap_or(if api_login {
        "https://api.openai.com/v1"
    } else {
        "https://chatgpt.com/backend-api/codex"
    })
}

pub(super) fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .build()?)
}

#[derive(Debug)]
struct ImageError {
    status: StatusCode,
    detail: &'static str,
}

impl std::fmt::Display for ImageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "图片服务返回 HTTP {}{}",
            self.status.as_u16(),
            self.detail
        )
    }
}

impl std::error::Error for ImageError {}

// Providers can echo credentials and prompt text. Only expose known diagnostics.
fn image_detail(body: &[u8]) -> &'static str {
    let Ok(value) = serde_json::from_slice::<Value>(body) else {
        return "";
    };
    let error = &value["error"];
    match error["code"].as_str() {
        Some("content_policy_violation") => {
            return "，服务商返回 content_policy_violation（内容策略限制）";
        }
        Some("moderation_blocked") => return "，服务商返回 moderation_blocked（审核拦截）",
        Some("insufficient_quota") => return "，图片服务额度不足",
        Some("model_not_found") => return "，生图模型不可用",
        Some("invalid_api_key") => return "，图片服务密钥无效",
        _ => {}
    }
    match error["param"].as_str() {
        Some("size") => "，请检查图片尺寸",
        Some("quality") => "，请检查图片质量",
        Some("background") => "，请检查背景模式",
        Some("model") => "，请检查生图模型",
        Some("prompt") => "，请检查提示词",
        Some("n") => "，请检查图片数量",
        Some("output_format") => "，请检查输出格式",
        Some("frame_count" | "frame_duration_ms") => "，请检查服务是否支持 GIF 帧数和帧时长",
        _ => "",
    }
}

async fn read(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    let status = response.status();
    if !status.is_success() {
        let mut body = Vec::new();
        while let Ok(Some(chunk)) = response.chunk().await {
            if body.len() + chunk.len() > 8192 {
                break;
            }
            body.extend_from_slice(&chunk);
        }
        return Err(ImageError {
            status,
            detail: image_detail(&body),
        }
        .into());
    }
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

pub(super) async fn test_image(service: &Service, animated: bool) -> Result<String> {
    let mut payload = json!({
        "prompt": "A simple green square on a white background",
        "background": "opaque",
        "size": "auto",
        "quality": "auto"
    });
    if animated {
        payload["prompt"] = json!("A looping GIF of a green ball bouncing on a white background");
        payload["output_format"] = json!("gif");
    }
    let result = images(&client()?, service, "images/generations", payload).await?;
    result.animation.transpose()?;
    let encoded = result.body["data"][0]["b64_json"]
        .as_str()
        .context("缺少图片数据")?;
    Ok(format!("data:{};base64,{encoded}", result.mime))
}

struct ImageResult {
    body: Value,
    mime: &'static str,
    animation: Option<Result<()>>,
}

fn check_animation(bytes: &[u8], format: image::ImageFormat) -> Result<()> {
    ensure!(
        format == image::ImageFormat::Gif,
        "已请求 GIF，图片服务返回了 {}，请检查模型和接口是否支持动图",
        format.to_mime_type()
    );
    // Inspect frame metadata without expanding untrusted images into pixel buffers.
    let mut options = gif::DecodeOptions::new();
    options.skip_frame_decoding(true);
    let mut decoder = options.read_info(bytes).context("GIF 格式无效")?;
    ensure!(
        decoder.next_frame_info().context("GIF 格式无效")?.is_some(),
        "GIF 中没有图像帧"
    );
    ensure!(
        decoder.next_frame_info().context("GIF 格式无效")?.is_some(),
        "图片服务只返回了单帧 GIF"
    );
    Ok(())
}

async fn images(http: &Client, s: &Service, path: &str, mut payload: Value) -> Result<ImageResult> {
    let cfg = &s.config;
    ensure!(payload["prompt"].is_string(), "缺少生图提示词");
    payload["model"] = json!(cfg.model);
    let fields = payload.as_object_mut().context("生图请求应为对象")?;
    let generation = path == "images/generations";
    let model = cfg
        .model
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let native_options = model.starts_with("gpt-image")
        || model.starts_with("chatgpt-image")
        || model.starts_with("dall-e");
    if generation && !native_options {
        fields.entry("n").or_insert(json!(1));
        if fields
            .get("background")
            .is_some_and(|v| v == "opaque" || v == "auto")
        {
            fields.remove("background");
        }
    }
    for (name, value) in [("quality", &cfg.quality), ("size", &cfg.size)] {
        if fields.get(name).is_none_or(|v| v.is_null() || v == "auto") {
            if !value.is_empty() {
                fields.insert(name.into(), json!(value));
            } else if generation && !native_options {
                fields.remove(name);
            }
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
    let mut remaining = LIMIT;
    let mut mime = None;
    let mut animation = None;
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
        let format = image::guess_format(&bytes).context("不支持的图片格式")?;
        if mime.is_none() {
            mime = Some(format.to_mime_type());
            if payload["output_format"] == "gif" {
                animation = Some(check_animation(&bytes, format));
            }
        }
    }
    Ok(ImageResult {
        body: result,
        mime: mime.context("生图服务未返回图片")?,
        animation,
    })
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
            let services = target.lock().unwrap().clone();
            if services.image.is_none() && services.search.is_none() {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            };
            let result = if let Some(service) = &services.image
                && matches!(path.as_str(), "images/generations" | "images/edits")
            {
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
                let result = generate(&http, service, &path, req).await;
                let mut status = monitor.lock().unwrap();
                if status.count == seq {
                    status.last = match &result {
                        Ok(image) => match &image.animation {
                            Some(Ok(())) => format!("{kind}已返回多帧 GIF"),
                            Some(Err(e)) => format!("{kind}已返回图片，{e}"),
                            None => format!("{kind}已返回图片"),
                        },
                        Err(e) => format!("{kind}失败，{e}"),
                    };
                }
                drop(status);
                result.map(|image| Json(image.body).into_response())
            } else {
                if path.trim_end_matches('/') == "responses" {
                    monitor.lock().unwrap().chat = true;
                }
                let primary = upstream(original.as_deref(), services.flags().0);
                let router = monitor.lock().unwrap().standby.clone();
                let mut alternate = None;
                if path.trim_end_matches('/') == "responses" && req.method() == Method::POST
                    && !req.headers().contains_key(header::UPGRADE)
                    && let Some(router) = router {
                    match router.prepare(&mut req,primary).await {
                        Ok(url) => alternate=url,
                        Err(_) => return (StatusCode::BAD_GATEWAY, Json(json!({"error":{"message":"备用线路配置不可用，请检查使用分析中的线路设置"}}))).into_response(),
                    }
                }
                let upstream = alternate.as_deref().unwrap_or(primary);
                if path.trim_end_matches('/') == "responses"
                    && req.method() == Method::POST
                    && let Some(search) = services.search
                {
                    responses::handle(http, upstream, &path, req, search, monitor).await
                } else {
                    forward(&http, upstream, &path, req, &monitor).await
                }
            };
            result.unwrap_or_else(|e| {
                (
                    e.downcast_ref::<ImageError>()
                        .map(|error| error.status)
                        .filter(|status| status.is_client_error() || status.is_server_error())
                        .unwrap_or_else(|| {
                            if e.is::<chat::Deadline>() {
                                StatusCode::GATEWAY_TIMEOUT
                            } else {
                                StatusCode::BAD_GATEWAY
                            }
                        }),
                    Json(json!({"error":{"message":e.to_string()}})),
                )
                    .into_response()
            })
        }
    })
}

async fn generate(
    http: &Client,
    service: &Service,
    path: &str,
    req: Request,
) -> Result<ImageResult> {
    let bytes = to_bytes(req.into_body(), LIMIT)
        .await
        .context("生图请求过大")?;
    let payload = serde_json::from_slice(&bytes).context("原生生图请求应为 JSON")?;
    images(http, service, path, payload).await
}

pub(super) fn strip(headers: &mut HeaderMap, upgrade: bool) {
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
pub(super) async fn forward(
    http: &Client,
    upstream: &str,
    path: &str,
    mut req: Request,
    monitor: &Monitor,
) -> Result<Response> {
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
    let chat = !ws && parts.method == Method::POST && path.trim_end_matches('/') == "responses";
    if chat {
        parts.headers.remove(header::ACCEPT_ENCODING);
    }
    let mut request = http.request(parts.method, url).headers(parts.headers);
    if ws {
        request = request.version(reqwest::Version::HTTP_11);
    }
    if !body.is_end_stream() {
        request = request.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    }
    if chat {
        return Ok(chat::send(request, monitor).await?.forward());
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
