mod background;
pub(crate) use background::Client;
use background::Request;
pub use background::{init, worker};
mod chat;
pub(crate) mod analytics;
mod standby;
mod overview;
mod proxy;
mod responses;
mod route;
mod search;
mod vault;
use crate::storage;
use rusqlite::Connection;
#[cfg(test)]
mod tests;

use crate::{Store, codex_config::config_path, settings};
use anyhow::{Context, Result, ensure};
use route::Route;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Manager;
use url::Url;

const IMAGE: &str = "image";
const SEARCH: &str = "search";
const SERVICE: &str = "com.pubbleup.codexskin.images";

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    enabled: bool,
    base_url: String,
    model: String,
    size: String,
    quality: String,
    api_login: bool,
    credential: String,
}

struct Service {
    config: Config,
    key: String,
}

fn checked_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).context("请输入完整的 Base URL")?;
    ensure!(
        url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))),
        "地址仅支持 HTTPS 或本机 HTTP，不能包含账号、查询参数或片段"
    );
    Ok(url)
}

pub(crate) fn migrate(
    dir: &Path,
    db: &Connection,
    mut read: impl FnMut(&str, &str) -> Option<String>,
) -> Result<()> {
    let mut image: Config = storage::legacy(dir, "image-service.json")?.unwrap_or_else(|| Config {
        model: "gpt-image-2".into(),
        ..Default::default()
    });
    let mut search: search::Settings =
        storage::legacy(dir, "search-service.json")?.unwrap_or_default();
    let mut import = |service: &str, id: &str, scope: &str| -> Result<Option<String>> {
        if uuid::Uuid::parse_str(id).is_err() {
            return Ok(None);
        }
        let Some(key) = read(service, id) else {
            return Ok(None);
        };
        let new_id = uuid::Uuid::new_v4().to_string();
        let sealed = vault::seal(dir, &new_id, scope, &key)?;
        vault::insert(db, &new_id, &sealed)?;
        Ok(Some(new_id))
    };
    image.credential = import(SERVICE, &image.credential, &image.scope())?.unwrap_or_default();
    search.migrate(import)?;
    storage::save_service(db, IMAGE, &image)?;
    storage::save_service(db, SEARCH, &search)
}

impl Config {
    fn load(dir: &Path) -> Result<Self> {
        storage::service(&storage::open(dir)?, IMAGE)
    }
    fn scope(&self) -> String {
        format!("image/{}", self.base_url)
    }
    fn saved_service(&self, dir: &Path, db: &Connection) -> Result<Service> {
        ensure!(!self.credential.is_empty(), "请填写此地址的 API Key");
        self.service(&vault::read(dir, db, &self.credential, &self.scope())?)
    }
    fn service(&self, key: &str) -> Result<Service> {
        let base = self.base_url.trim().trim_end_matches('/');
        let (base, skip_version) = match base.strip_suffix('#') {
            Some(raw) => (raw.trim_end_matches('/'), true),
            None => (base, false),
        };
        let url = checked_url(base)?;
        ensure!(
            !url.path().contains("/codex-skin/"),
            "生图接口不能指向本地生图网关"
        );
        ensure!(
            matches!(self.quality.as_str(), "" | "low" | "medium" | "high"),
            "图片质量无效"
        );
        ensure!(
            self.size.is_empty()
                || self.size.split_once('x').is_some_and(|(w, h)| [w, h]
                    .iter()
                    .all(|v| v.parse::<u32>().is_ok_and(|n| (1..=8192).contains(&n)))),
            "尺寸格式应为 1024x1024"
        );
        ensure!(
            !key.is_empty() && key.bytes().all(|b| b.is_ascii_graphic()),
            "API Key 格式错误"
        );
        // Resolve the upstream path only at runtime. The saved URL identifies the credential.
        let mut config = self.clone();
        config.base_url = if url.path() == "/" && !skip_version {
            format!("{base}/v1")
        } else {
            base.strip_suffix("/images/generations")
                .or_else(|| base.strip_suffix("/images/edits"))
                .unwrap_or(base)
                .to_owned()
        };
        Ok(Service {
            config,
            key: key.to_owned(),
        })
    }
}

#[derive(Clone, Default)]
struct Services {
    image: Option<Arc<Service>>,
    search: Option<Arc<search::Search>>,
}
impl Services {
    fn flags(&self) -> (bool, bool, bool) {
        (
            self.image.as_ref().is_some_and(|s| s.config.api_login),
            self.image.is_some(),
            self.search.is_some(),
        )
    }
}

struct Running {
    route: Route,
    monitor: proxy::Monitor,
    target: Arc<Mutex<Services>>,
    task: tokio::task::JoinHandle<()>,
}

#[derive(Default)]
pub struct Gateway {
    restarting: bool,
    running: Option<Running>,
    error: String,
    search_error: String,
}

impl Gateway {
    fn stop(&mut self, dir: &Path) -> Result<()> {
        Route::recover(dir, &config_path()?)?;
        if let Some(running) = self.running.take() {
            *running.target.lock().unwrap() = Services::default();
            running.task.abort();
        }
        Ok(())
    }

    fn services(&self) -> Services {
        self.running
            .as_ref()
            .map(|r| r.target.lock().unwrap().clone())
            .unwrap_or_default()
    }

    fn update(&mut self, dir: &Path, next: Services) -> Result<()> {
        let previous = self.services();
        if previous.flags() == next.flags()
            && let Some(r) = &self.running
            && matches!(
                r.route.repair(dir)?,
                route::Repair::Current | route::Repair::Restored
            )
        {
            *r.target.lock().unwrap() = next;
            return Ok(());
        }
        self.stop(dir)?;
        if let Err(e) = self.bind(dir, next) {
            if let Err(rollback) = self.bind(dir, previous) {
                anyhow::bail!("{e}；恢复原网关失败，{rollback}");
            }
            return Err(e);
        }
        Ok(())
    }

    fn bind(&mut self, dir: &Path, next: Services) -> Result<()> {
        let (api, images, search) = next.flags();
        if !images && !search {
            return Route::forget(dir);
        }
        let http = proxy::client()?;
        let path = config_path()?;
        let (route, listener) = Route::bind_services(dir, &path, api, images, search)?;
        let target = Arc::new(Mutex::new(next));
        let monitor = proxy::Monitor::default();
        {
            let mut state = monitor.lock().unwrap();
            state.policy = chat::Policy::logged(dir);
            state.telemetry = Some(analytics::writer(dir));
            state.standby = Some(standby::Router::new(dir));
        }
        let router = proxy::router(&route, http, target.clone(), monitor.clone());
        let listener = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(e) => {
                Route::recover(dir, &path)?;
                return Err(e.into());
            }
        };
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        self.running = Some(Running {
            monitor,
            route,
            target,
            task,
        });
        Ok(())
    }

    fn status(&self, cfg: &Config) -> Value {
        let running = self.services().image.is_some()
            && self.running.as_ref().is_some_and(|r| r.route.matches());
        let activity = self.running.as_ref().map(|r| r.monitor.lock().unwrap());
        let error = if cfg.enabled && !running && self.error.is_empty() {
            "Codex 供应商或生图配置已变化。若未自动恢复，请检查当前供应商和生图设置。"
        } else {
            &self.error
        };
        json!({"enabled":cfg.enabled, "running":running, "baseUrl":cfg.base_url,
            "chatSeen":activity.as_ref().is_some_and(|a| a.chat),
            "imageCount":activity.as_ref().map_or(0, |a| a.count),
            "lastImage":activity.as_ref().map(|a| &a.last),
            "model":cfg.model,"size":cfg.size,"quality":cfg.quality,"apiLogin":cfg.api_login,
            "hasKey":!cfg.credential.is_empty(), "error":error})
    }
}

fn load_gateway(dir: &Path) -> Gateway {
    let mut gateway = Gateway::default();
    let result = (|| -> Result<()> {
        gateway.stop(dir)?;
        let mut active = Services::default();
        match Config::load(dir).and_then(|cfg| {
            cfg.enabled
                .then(|| cfg.saved_service(dir, &storage::open(dir)?))
                .transpose()
        }) {
            Ok(value) => active.image = value.map(Arc::new),
            Err(e) => gateway.error = e.to_string(),
        }
        match search::Settings::load(dir).and_then(|cfg| {
            cfg.enabled
                .then(|| cfg.saved_service(dir, &storage::open(dir)?))
                .transpose()
        }) {
            Ok(value) => active.search = value.map(Arc::new),
            Err(e) => gateway.search_error = e.to_string(),
        }
        if let Err(e) = gateway.bind(dir, active.clone()) {
            if active.image.is_none() || active.search.is_none() {
                return Err(e);
            }
            if gateway
                .bind(
                    dir,
                    Services {
                        image: active.image,
                        ..Default::default()
                    },
                )
                .is_ok()
            {
                gateway.search_error = e.to_string();
            } else {
                gateway.bind(
                    dir,
                    Services {
                        search: active.search,
                        ..Default::default()
                    },
                )?;
                gateway.error = e.to_string();
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        gateway.error = e.to_string();
        gateway.search_error = e.to_string();
    }
    gateway
}

// Only the settings window requests the key. Never attach it to worker status.
pub(super) fn key_display(dir: &Path, data: &Value) -> Result<String> {
    let db = storage::open(dir)?;
    let key = match data["service"].as_str() {
        Some("image") => {
            let cfg: Config = storage::service(&db, IMAGE)?;
            ensure!(data["target"] == cfg.base_url, "生图接口已更改");
            vault::read(dir, &db, &cfg.credential, &cfg.scope())?
        }
        Some("search") => {
            let provider: search::Provider = serde_json::from_value(data["target"].clone())?;
            let cfg: search::Settings = storage::service(&db, SEARCH)?;
            let id = cfg.credentials.get(&provider).context("未保存密钥")?;
            vault::read(dir, &db, id, provider.scope())?
        }
        _ => anyhow::bail!("未知服务"),
    };
    if data["reveal"] == true {
        return Ok(key);
    }
    let n = (key.len() / 4).min(4);
    Ok(if n == 0 || !key.is_ascii() {
        "…".into()
    } else {
        format!("{}…{}", &key[..n], &key[key.len()-n..])
    })
}

pub async fn action(state: &Store, op: &str, data: Value) -> Result<Value> {
    let dir = &state.dir;
    let gateway = &state.gateway;
    if op == "gateway_restart" {
        ensure!(!state.isolated, "隔离模式下无法重启网关");
        return gateway.restart(dir, data["pid"].as_u64().context("缺少网关进程号")?).await;
    }
    if op == "gateway_overview" {
        ensure!(!state.isolated, "隔离模式下无法读取网关配置");
        return gateway.overview(dir).await;
    }
    if op.starts_with("search_") {
        return search::action(state, gateway, op, data).await;
    }
    let _lock = state.mutate.lock().await;
    let old = Config::load(dir)?;
    if op == "image_status" {
        return gateway
            .status(dir, false, state.isolated, old.enabled)
            .await;
    }
    ensure!(!state.isolated, "隔离模式下不能更改生图服务");
    let key = data["key"].as_str().unwrap_or_default().trim();
    let mut cfg: Config = serde_json::from_value(data["config"].clone()).context("生图配置无效")?;
    cfg.base_url = cfg.base_url.trim().trim_end_matches('/').to_string();
    cfg.model = cfg.model.trim().to_string();
    cfg.credential = if cfg.base_url == old.base_url {
        old.credential.clone()
    } else {
        String::new()
    };
    let mut replacement = None;
    if op == "image_disable" || op == "image_clear" {
        cfg = old.clone();
        cfg.enabled = false;
        if op == "image_clear" {
            cfg.credential.clear();
        }
    } else {
        let service = if key.is_empty() {
            cfg.saved_service(dir, &storage::open(dir)?)?
        } else {
            cfg.service(key)?
        };
        if op == "image_models" {
            drop(_lock);
            return proxy::models(&service).await;
        }
        ensure!(
            !cfg.model.is_empty() && cfg.model.len() <= 256,
            "请填写生图模型"
        );
        if op == "image_test" {
            drop(_lock);
            let animated = data["animated"].as_bool().unwrap_or(false);
            return Ok(Value::String(proxy::test_image(&service, animated).await?));
        }
        ensure!(op == "image_save", "未知生图操作");
        if !key.is_empty() {
            cfg.credential = uuid::Uuid::new_v4().to_string();
            replacement = Some(vault::seal(dir, &cfg.credential, &cfg.scope(), key)?);
        }
    }
    gateway.apply(dir, Request::Image(cfg, replacement)).await
}
