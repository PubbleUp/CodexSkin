mod proxy;
mod responses;
mod route;
mod search;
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

const PREFS: &str = "image-service.json";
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

fn entry(id: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, id).context("无法访问系统凭据管理器")
}

impl Config {
    fn load(dir: &Path) -> Result<Self> {
        let file = dir.join(PREFS);
        if file.try_exists()? {
            Ok(serde_json::from_slice(&fs::read(file)?)?)
        } else {
            Ok(Self {
                model: "gpt-image-2".into(),
                ..Self::default()
            })
        }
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
        let key = if key.is_empty() {
            ensure!(!self.credential.is_empty(), "请填写此地址的 API Key");
            entry(&self.credential)?
                .get_password()
                .map_err(|_| anyhow::anyhow!("读取凭据失败，请重新填写 API Key"))?
        } else {
            key.to_owned()
        };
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
        Ok(Service { config, key })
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
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
pub struct Gateway {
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
            && r.route.matches()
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
        let (route, listener) = Route::bind_services(dir, &config_path()?, api, images, search)?;
        let target = Arc::new(Mutex::new(next));
        let monitor = proxy::Monitor::default();
        let router = proxy::router(&route, http, target.clone(), monitor.clone());
        let task = tauri::async_runtime::spawn(async move {
            if let Ok(listener) = tokio::net::TcpListener::from_std(listener) {
                let _ = axum::serve(listener, router).await;
            }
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
            "Codex 供应商或生图配置已变化，请重新连接并重启 Codex。"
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

pub fn init(app: &tauri::AppHandle) {
    let state = app.state::<Store>();
    let mut gateway = Gateway::default();
    if !state.isolated {
        let dir = &state.dir;
        let result = (|| -> Result<()> {
            gateway.stop(dir)?;
            let mut active = Services::default();
            match Config::load(dir).and_then(|cfg| cfg.enabled.then(|| cfg.service("")).transpose())
            {
                Ok(value) => active.image = value.map(Arc::new),
                Err(e) => gateway.error = e.to_string(),
            }
            match search::Settings::load(dir)
                .and_then(|cfg| cfg.enabled.then(|| cfg.service("")).transpose())
            {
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
    }
    app.manage(Mutex::new(gateway));
}

pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Store>()
        && !state.isolated
        && let Some(gateway) = app.try_state::<Mutex<Gateway>>()
    {
        let _ = gateway.lock().unwrap().stop(&state.dir);
    }
}

pub async fn action(app: &tauri::AppHandle, state: &Store, op: &str, data: Value) -> Result<Value> {
    let dir = &state.dir;
    let gateway = app.state::<Mutex<Gateway>>();
    if op.starts_with("search_") {
        return search::action(state, &gateway, op, data).await;
    }
    let _lock = state.mutate.lock().await;
    let old = Config::load(dir)?;
    if op == "image_status" {
        return Ok(gateway.lock().unwrap().status(&old));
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
    if op == "image_disable" || op == "image_clear" {
        cfg = old.clone();
        cfg.enabled = false;
        if op == "image_clear" {
            cfg.credential.clear();
        }
    } else {
        let service = cfg.service(key)?;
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
            let result = proxy::test_image(&service).await?;
            return Ok(result["data"][0]["b64_json"].clone());
        }
        ensure!(op == "image_save", "未知生图操作");
        if !key.is_empty() {
            cfg.credential = uuid::Uuid::new_v4().to_string();
            entry(&cfg.credential)?
                .set_password(key)
                .map_err(|_| anyhow::anyhow!("无法将 API Key 写入系统凭据管理器"))?;
        }
    }
    let mut gateway = gateway.lock().unwrap();
    let saved = (|| -> Result<()> {
        let service = if cfg.enabled {
            Some(cfg.service("")?)
        } else {
            None
        };
        settings::atomic_write(&dir.join(PREFS), &serde_json::to_vec(&cfg)?)?;
        let mut next = gateway.services();
        next.image = service.map(Arc::new);
        let changed = gateway.update(dir, next);
        if let Err(e) = changed {
            settings::atomic_write(&dir.join(PREFS), &serde_json::to_vec(&old)?)?;
            return Err(e);
        }
        Ok(())
    })();
    let obsolete = if saved.is_ok() {
        &old.credential
    } else {
        &cfg.credential
    };
    if cfg.credential != old.credential && !obsolete.is_empty() {
        if let Ok(item) = entry(obsolete) {
            let _ = item.delete_credential();
        }
    }
    saved?;
    gateway.error.clear();
    Ok(gateway.status(&cfg))
}
