use crate::*;
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::time::timeout;
use tokio_tungstenite::{connect_async, tungstenite::Message};

pub(crate) fn eligible(target: &Value) -> bool {
    if target["type"] != "page" {
        return false;
    }
    let Ok(url) = url::Url::parse(target["url"].as_str().unwrap_or_default()) else {
        return false;
    };
    url.scheme() == "app"
        && url.host_str() == Some("-")
        && url.path() == "/index.html"
        && !url
            .query_pairs()
            .any(|(k, v)| k == "initialRoute" && v.starts_with("/avatar-overlay"))
}
pub(crate) async fn targets(http: &reqwest::Client, port: u16) -> anyhow::Result<Vec<Value>> {
    Ok(http
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?)
}
pub(crate) async fn eval(endpoint: &str, script: &str) -> anyhow::Result<Value> {
    let (mut socket, _) = connect_async(endpoint).await?;
    socket.send(Message::Text(json!({"id":1,"method":"Runtime.evaluate","params":{"expression":script,"returnByValue":true,"silent":true}}).to_string().into())).await?;
    while let Some(frame) = socket.next().await {
        let f = frame?;
        if !f.is_text() {
            continue;
        }
        let msg: Value = serde_json::from_str(f.to_text()?)?;
        if msg["id"] == 1 {
            anyhow::ensure!(
                msg["result"]["exceptionDetails"].is_null() && msg["error"].is_null(),
                "窗口拒绝加载样式"
            );
            return Ok(msg["result"]["result"]["value"].clone());
        }
    }
    anyhow::bail!("连接已关闭")
}
fn payload(dir: &Path, id: &str, dark: bool, rev: &str) -> anyhow::Result<String> {
    let draft = library::load_stored_dream_skin_theme(dir, id)?;
    let mut theme = serde_json::to_value(&draft.config)?;
    if !matches!(theme["appearance"].as_str(), Some("dark" | "light")) {
        theme["appearance"] = json!(if dark { "dark" } else { "light" });
    }
    let css = Path::new(&draft.image_path).with_file_name("theme.css");
    let mut extra = String::new();
    if css.exists() {
        anyhow::ensure!(
            css.symlink_metadata()?.is_file() && css.metadata()?.len() <= 262144,
            "主题样式超限"
        );
        extra = dream_skin_package::compile_safe_css(&fs::read_to_string(css)?)?;
        extra.push_str(include_str!("../../runtime/community.css"));
        extra = extra
            .replace("data-dream-", "data-cskin-")
            .replace("data-ds-", "data-cskin-ds-")
            .replace("--ds-", "--cskin-ds-")
            .replace("--dream-", "--cskin-");
    }
    let install = include_str!("../../runtime/install.js")
        .replace("/*AREAS*/", include_str!("../../runtime/areas.js"))
        .replace("/*ENGINE*/", include_str!("../../runtime/engine.js"))
        .replace("/*VIDEO*/", include_str!("../../runtime/video.js"));
    let args = json!([
        theme,
        media(&draft.image_path)?,
        include_str!("../../runtime/base.css"),
        extra,
        rev
    ]);
    Ok(format!(
        "location.protocol==='app:' && location.host==='-' && location.pathname==='/index.html' && {install}(...JSON.parse({}))",
        serde_json::to_string(&args.to_string())?
    ))
}
#[derive(Default)]
pub struct Monitor {
    #[cfg(target_os = "macos")]
    pub host: mac_host::Watcher,
    #[cfg(windows)]
    pub host: windows_host::Watcher,
    seen: std::collections::HashSet<String>,
    last_port: u16,
    touched: bool,
}
impl Monitor {
    pub async fn sync(
        &mut self,
        app: &AppHandle,
        state: &Store,
        manual: bool,
        quit: bool,
    ) -> Value {
        let pref = state.prefs.lock().unwrap().clone();
        let port = if quit && self.last_port != 0 { self.last_port } else { pref.port };
        let dark = system_dark(app);
        let id = pref.current(dark);
        let revision = format!(
            "{}-{dark}-{}",
            state.instance,
            state.revision.load(Ordering::Relaxed)
        );
        let profile = &pref.profile;
        let sync_status = profile_sync::update(app, state, profile, quit)
            .map(str::to_owned)
            .unwrap_or_else(|e| format!("资料同步未完成：{e}"));
        let mut profile_windows = 0;
        let mut delete_windows = 0;
        let mut delete_rows = 0;
        let show_profile = profile.enabled
            && [
                &profile.name,
                &profile.username,
                &profile.email,
                &profile.avatar,
            ]
            .iter()
            .any(|v| !v.is_empty());
        // Sidebar button suppression stays active independently of all feature toggles.
        let binding = pref.session_delete.then_some(&pref.session_delete_shortcut);
        let session_delete = format!(
            "{}({})(undefined,{},{},{})",
            if pref.session_log { "" } else { "window.__cskinSessionLog?.stop();" },
            include_str!("../../runtime/session-delete.js"),
            json!(&state.instance),
            json!(binding),
            include_str!("../../runtime/shortcut.js").replace("export default ", "")
        );
        let chat = if pref.chat_center {
            format!(
                "({})({})",
                include_str!("../../runtime/chat.js"),
                pref.chat_width
            )
        } else {
            "(window.__cskinChat?.stop(), true)".into()
        };
        let mut applied = 0;
        let mut total = 0;
        let mut script = None;
        let pages = targets(&state.http, port).await;
        #[cfg(target_os = "macos")]
        let (port, pages) = if pages.is_err() && !state.isolated && !quit {
            match self.host.discover(&state.http, &pref).await {
                Ok((actual, pages)) => (actual, Ok(pages)),
                Err(e) => (port, Err(e)),
            }
        } else {
            self.host.restart_pid = None;
            (port, pages)
        };
        if self.last_port != port {
            self.seen.clear();
            self.last_port = port;
        }
        let mut present = std::collections::HashSet::new();
        let mut error = match &pages {
            #[cfg(target_os = "macos")]
            Err(e) if !state.isolated => e.to_string(),
            Err(_) => "请打开 Codex，等待自动连接".into(),
            Ok(list) if !list.iter().any(eligible) => "正在等待 Codex 窗口".into(),
            Ok(_) => String::new(),
        };
        let Ok(targets) = pages else {
            self.seen.clear();
            #[cfg(target_os = "macos")]
            let restart_pid = self.host.restart_pid;
            #[cfg(not(target_os = "macos"))]
            let restart_pid = None::<i32>;
            return json!({"dark":dark,"current":id,"profileSync":sync_status,"profileWindows":profile_windows,"deleteWindows":0,"deleteRows":0,"total":0,"applied":0,"error":error,"restartPid":restart_pid});
        };
        for page in targets.iter().filter(|v| eligible(v)) {
            let Some(key) = page["id"].as_str().filter(|v| {
                !v.is_empty() && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            }) else {
                continue;
            };
            total += 1;
            present.insert(key.to_owned());
            let endpoint = format!("ws://127.0.0.1:{port}/devtools/page/{key}");
            if quit {
                if self.touched || manual {
                    let _ = timeout(
                        Duration::from_secs(2),
                        eval(&endpoint, "window.__cskinSessionLog?.stop();window.__cskinSessionDelete?.stop();window.__cskinProfile?.stop();window.__cskinChat?.stop();window.__skinLease?.stop()"),
                    )
                    .await;
                }
                continue;
            }
            if !manual && !pref.takeover && !self.seen.contains(key) {
                continue;
            }
            self.seen.insert(key.to_owned());
            self.touched = true;
            if pref.session_log && !matches!(
                timeout(Duration::from_secs(3), session_log::sync(&endpoint, &pref, &state.instance, state.isolated)).await,
                Ok(Ok(()))
            ) {
                error = "无法加载会话日志".into();
            }
            if let Ok(Ok(status)) = timeout(Duration::from_secs(2), eval(&endpoint, &session_delete)).await
                && status["ready"] == true
            {
                delete_windows += 1;
                delete_rows += status["rows"].as_u64().unwrap_or_default();
            }
            if !matches!(
                timeout(Duration::from_secs(2), eval(&endpoint, &chat)).await,
                Ok(Ok(Value::Bool(true)))
            ) {
                error = "无法应用聊天布局".into();
            }
            if show_profile {
                let check = format!(
                    "window.__cskinProfile?.revision==='{revision}' && window.__cskinProfile.beat()"
                );
                if !matches!(
                    timeout(Duration::from_secs(2), eval(&endpoint, &check)).await,
                    Ok(Ok(Value::Bool(true)))
                ) {
                    let apply = format!(
                        "({})({},'{revision}')",
                        include_str!("../../runtime/profile.js")
                            .trim()
                            .trim_end_matches(';'),
                        json!(profile)
                    );
                    if !matches!(
                        timeout(Duration::from_secs(3), eval(&endpoint, &apply)).await,
                        Ok(Ok(Value::Bool(true)))
                    ) {
                        error = "无法显示虚拟账号".into();
                    }
                }
                if matches!(
                    timeout(
                        Duration::from_secs(2),
                        eval(
                            &endpoint,
                            "!!document.querySelector('[data-cskin-profile-card=sidebar]')"
                        )
                    )
                    .await,
                    Ok(Ok(Value::Bool(true)))
                ) {
                    profile_windows += 1;
                }
            } else {
                let _ = timeout(
                    Duration::from_secs(2),
                    eval(&endpoint, "window.__cskinProfile?.stop()"),
                )
                .await;
            }
            if !pref.enabled {
                let _ = timeout(
                    Duration::from_secs(2),
                    eval(&endpoint, "window.__skinLease?.stop()"),
                )
                .await;
                continue;
            }
            let check =
                format!("window.__skinLease?.revision==='{revision}' && window.__skinLease.beat()");
            if matches!(
                timeout(Duration::from_secs(2), eval(&endpoint, &check)).await,
                Ok(Ok(Value::Bool(true)))
            ) {
                applied += 1;
                continue;
            }
            if script.is_none() {
                match payload(&state.dir, id, dark, &revision) {
                    Ok(s) => script = Some(s),
                    Err(e) => {
                        error = e.to_string();
                        continue;
                    }
                }
            }
            match timeout(
                Duration::from_secs(8),
                eval(&endpoint, script.as_ref().unwrap()),
            )
            .await
            {
                Ok(Ok(result)) if result == "applied" => applied += 1,
                Ok(Err(e)) => error = e.to_string(),
                _ => error = "未能确认页面样式，等待重试".into(),
            }
        }
        self.seen.retain(|k| present.contains(k));
        if quit {
            self.touched = false;
            self.seen.clear()
        }
        json!({"dark":dark,"current":id,"profileSync":sync_status,"profileWindows":profile_windows,"deleteWindows":delete_windows,"deleteRows":delete_rows,"total":total,"applied":applied,"error":error,"connectedPort":port})
    }
}
