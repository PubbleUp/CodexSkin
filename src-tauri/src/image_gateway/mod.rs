mod proxy;
mod route;
#[cfg(test)]
mod tests;

use crate::{Store, settings};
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

struct Running {
    route: Route,
    monitor: proxy::Monitor,
    target: Arc<Mutex<Option<Arc<Service>>>>,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
pub struct Gateway {
    running: Option<Running>,
    error: String,
}

fn config_path() -> Result<PathBuf> {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(".codex")))
        .context("无法定位 Codex 配置目录")?;
    ensure!(home.is_absolute(), "CODEX_HOME 应为绝对路径");
    Ok(home.join("config.toml"))
}

impl Gateway {
    fn stop(&mut self, dir: &Path) -> Result<()> {
        Route::recover(dir, &config_path()?)?;
        if let Some(running) = self.running.take() {
            *running.target.lock().unwrap() = None;
            running.task.abort();
        }
        Ok(())
    }

    fn start(&mut self, dir: &Path, service: Service) -> Result<()> {
        if let Some(running) = &self.running
            && running.route.matches()
            && running.route.api_login == service.config.api_login
        {
            *running.target.lock().unwrap() = Some(Arc::new(service));
            return Ok(());
        }
        // A manual reconnect follows the currently selected provider, including external edits.
        self.stop(dir)?;
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let http = proxy::client()?;
        let route = Route::install(dir, &config_path()?, port, service.config.api_login)?;
        let target = Arc::new(Mutex::new(Some(Arc::new(service))));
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
        let running = self.running.as_ref().is_some_and(|r| r.route.matches());
        let activity = self.running.as_ref().map(|r| r.monitor.lock().unwrap());
        let error = if cfg.enabled && !running && self.error.is_empty() {
            "Codex 供应商或生图配置已变化，请重新连接并重启 Codex。"
        } else if running
            && self
                .running
                .as_ref()
                .is_some_and(|r| r.route.needs_api_provider())
        {
            "当前内置 API 连接没有匹配的自定义供应商，Codex 可能不提供原生生图工具。"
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
            let cfg = Config::load(dir)?;
            if cfg.enabled {
                gateway.start(dir, cfg.service("")?)?;
            }
            Ok(())
        })();
        if let Err(e) = result {
            gateway.error = e.to_string();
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
        let changed = match service {
            Some(s) => gateway.start(dir, s),
            None => gateway.stop(dir),
        };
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
