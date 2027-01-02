#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod dream_skin;
mod dream_skin_community;
mod dream_skin_library;
mod dream_skin_market;
mod dream_skin_package;
mod settings;
mod storage;
mod theme_order;
mod window_size;
mod assets {
    pub fn dream_skin_default_image() -> (&'static str, &'static [u8]) {
        ("image/png", include_bytes!("../icons/icon.png"))
    }
}
fn builtin(id: &str) -> bool {
    matches!(id, "mist-day" | "mist-night")
}
fn check_image(b: &[u8]) -> anyhow::Result<()> {
    let (x, y) = image::ImageReader::new(std::io::Cursor::new(b))
        .with_guessed_format()?
        .into_dimensions()?;
    anyhow::ensure!(
        x > 0 && y > 0 && u64::from(x) * u64::from(y) <= 48000000,
        "图片尺寸不受支持"
    );
    image::load_from_memory(b)?;
    Ok(())
}
#[tokio::test]
#[ignore]
async fn catalogs() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    storage::initialize(p, true).unwrap();
    let (a, b) = tokio::join!(
        dream_skin_community::load_community_catalog(p),
        dream_skin_market::load_market(p)
    );
    let community = async {
        let c = a?;
        println!("community: {}", c.items.len());
        let t = c.items.iter().find(|t| t.apply_compatible).unwrap();
        dream_skin_community::install_community_theme(p, &t.id).await
    };
    let market = async {
        let m = b?;
        println!("market: {}", m.manifest.themes.len());
        dream_skin_market::install_market_theme(p, &m.manifest.themes[0]).await
    };
    let (a, b) = tokio::join!(community, market);
    println!("{a:?} {b:?}");
    assert!(a.is_ok() && b.is_ok());
}

mod codex_config;
mod connection;
mod session_log;
#[cfg(windows)]
mod windows_host;
mod image_gateway;
#[cfg(target_os = "macos")]
mod mac_host;
mod packages;
use anyhow::{Context, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use dream_skin_library as library;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, tray::TrayIconBuilder};
use tauri_plugin_autostart::ManagerExt;
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(default)]
struct Prefs {
    window_size: window_size::WindowSize,
    sidebar_auto: bool,
    sidebar_collapsed: bool,
    profile: LocalProfile,
    enabled: bool,
    session_delete: bool,
    session_log: bool,
    session_log_style: session_log::Style,
    chat_center: bool,
    chat_width: u16,
    follow: bool,
    day: String,
    night: String,
    selected: String,
    port: u16,
    takeover: bool,
    auto_restart: bool,
    launch_host: bool,
    silent: bool,
    executable: String,
    appearance: String,
    #[serde(rename = "autoUpdate")]
    auto_update: bool,
}
#[derive(Default, Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(default)]
struct LocalProfile {
    enabled: bool,
    name: String,
    username: String,
    email: String,
    avatar: String,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            window_size: Default::default(),
            sidebar_auto: true,
            sidebar_collapsed: false,
            enabled: false,
            session_delete: false,
            session_log: false,
            session_log_style: session_log::Style::Formal,
            profile: LocalProfile::default(),
            chat_center: false,
            chat_width: 1400,
            follow: true,
            day: "mist-day".into(),
            night: "mist-night".into(),
            selected: "mist-day".into(),
            port: 9229,
            takeover: true,
            auto_restart: false,
            launch_host: false,
            silent: true,
            executable: String::new(),
            appearance: "auto".into(),
            auto_update: true,
        }
    }
}
#[test]
fn session_delete_ignores_legacy_shortcut() {
    let prefs: Prefs = serde_json::from_str(
        r#"{"session_delete":true,"session_delete_shortcut":"Ctrl+Shift+D"}"#,
    ).unwrap();
    assert!(prefs.session_delete);
    assert!(serde_json::to_value(prefs).unwrap().get("session_delete_shortcut").is_none());
    assert!(!Prefs::default().session_delete);
}

impl Prefs {
    fn current(&self, dark: bool) -> &str {
        if !self.follow {
            &self.selected
        } else if dark {
            &self.night
        } else {
            &self.day
        }
    }
}
mod tray;
struct Store {
    gateway: image_gateway::Client,
    dir: PathBuf,
    prefs: Mutex<Prefs>,
    http: reqwest::Client,
    instance: String,
    revision: AtomicU64,
    monitor: tokio::sync::Mutex<connection::Monitor>,
    wake: tokio::sync::Notify,
    mutate: tokio::sync::Mutex<()>,
    isolated: bool,
}
fn fresh() -> String {
    format!("skin-{}", uuid::Uuid::new_v4().simple())
}
fn system_dark(app: &AppHandle) -> bool {
    #[cfg(windows)]
    if let Some(v) = dream_skin::windows_apps_dark() {
        return v;
    }
    app.get_webview_window("main").and_then(|w| w.theme().ok()) == Some(tauri::Theme::Dark)
}
fn media(path: &str) -> anyhow::Result<String> {
    let file = Path::new(path);
    ensure!(
        file.symlink_metadata()?.is_file() && file.metadata()?.len() <= 16 * 1024 * 1024,
        "媒体无效或超过 16 MiB"
    );
    let bytes = fs::read(file)?;
    let ext = file.extension().and_then(|v| v.to_str()).unwrap_or("");
    let mime = if let Some(m) = dream_skin::video_mime(ext) {
        dream_skin::validate_skin_video(&bytes, ext)?;
        m
    } else {
        image::guess_format(&bytes)?.to_mime_type()
    };
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
fn seed(dir: &Path) -> anyhow::Result<()> {
    for (id, name, mode, data, colors) in [
        (
            "mist-day",
            "雾色青山",
            "light",
            include_bytes!("../../public/day.jpg").as_slice(),
            [
                "#edf4f0", "#f8fcfa", "#dcece5", "#22725f", "#408b71", "#93b7ab", "#226f68",
                "#173e36", "#50786b", "#aec9be",
            ],
        ),
        (
            "mist-night",
            "月落深海",
            "dark",
            include_bytes!("../../public/night.jpg").as_slice(),
            [
                "#101b2d", "#1b2c42", "#263956", "#94d7ec", "#a0c4f3", "#89a4c7", "#acc5fa",
                "#eaf4ff", "#abc1d6", "#39516c",
            ],
        ),
    ] {
        let dst = dir.join("dream-skin/themes").join(id);
        if !dst.join("theme.json").exists() {
            let palette: serde_json::Map<_, _> = [
                "background",
                "panel",
                "panelAlt",
                "accent",
                "accentAlt",
                "secondary",
                "highlight",
                "text",
                "muted",
                "line",
            ]
            .iter()
            .zip(colors)
            .map(|(k, v)| (k.to_string(), json!(v)))
            .collect();
            settings::atomic_write(&dst.join("image.jpg"), data)?;
            settings::atomic_write(
                &dst.join("theme.json"),
                &serde_json::to_vec(
                    &json!({"id":id,"name":name,"appearance":mode,"colors":palette,"art":{"taskMode":"full"},"userTransparency":44}),
                )?,
            )?;
        }
    }
    Ok(())
}
fn import_plus(dir: &Path, folder: &Path) -> anyhow::Result<usize> {
    let themes = if folder.ends_with("dream-skin/themes") {
        folder.to_owned()
    } else if folder.ends_with("dream-skin") {
        folder.join("themes")
    } else {
        folder.join("dream-skin/themes")
    };
    let base = themes
        .parent()
        .and_then(|p| p.parent())
        .context("请选择 dream-skin/themes 目录")?;
    ensure!(
        themes.canonicalize()? != dir.join("dream-skin/themes").canonicalize()?,
        "不能导入自身主题库"
    );
    let mut count = 0;
    for entry in fs::read_dir(&themes)?.flatten() {
        let id = entry.file_name().to_string_lossy().into_owned();
        if let Ok(mut d) = library::load_stored_dream_skin_theme(base, &id) {
            d.config.id = fresh();
            packages::mark_independent(&mut d.config);
            let item = library::save_dream_skin_theme(dir, &d)?;
            theme_order::record(dir, &item.id, &[])?;
            count += 1;
        }
    }
    ensure!(count > 0, "未发现兼容的主题");
    Ok(count)
}
#[cfg(windows)]
async fn detect_codex() -> Option<PathBuf> {
    // Recent OpenAI.Codex packages also ship a Codex.exe stub beside the desktop entry.
    let output = tokio::process::Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(["[Console]::OutputEncoding = [Text.Encoding]::UTF8\n", windows_host::DESKTOP_PATH, "$exe"].concat())
        .output()
        .await
        .ok()?;
    let exe = PathBuf::from(std::str::from_utf8(&output.stdout).ok()?.trim());
    (output.status.success() && exe.is_absolute() && exe.is_file()).then_some(exe)
}

#[cfg(not(target_os = "macos"))]
async fn has_codex_window(http: &reqwest::Client, port: u16) -> bool {
    connection::targets(http, port)
        .await
        .is_ok_and(|pages| pages.iter().any(connection::eligible))
}

#[cfg(not(target_os = "macos"))]
async fn launch(pref: &Prefs, http: &reqwest::Client) -> anyhow::Result<()> {
    let port = pref.port;
    if has_codex_window(http, port).await {
        return Ok(());
    }
    let exe = PathBuf::from(pref.executable.trim());
    #[cfg(windows)]
    let exe = if exe.as_os_str().is_empty() {
        detect_codex().await.context("请填写原生 Codex 桌面程序路径")?
    } else {
        exe
    };
    ensure!(
        exe.is_absolute()
            && exe.is_file()
            && exe.file_name().is_some_and(|n| matches!(
                n.to_string_lossy().to_lowercase().as_str(),
                "codex.exe" | "codex" | "chatgpt.exe"
            )),
        "请选择原生 Codex 桌面程序"
    );
    let mut child = std::process::Command::new(&exe)
        .arg("--remote-debugging-address=127.0.0.1")
        .arg(format!("--remote-debugging-port={port}"))
        .spawn()
        .with_context(|| format!("无法启动 {}", exe.display()))?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        tokio::time::sleep(Duration::from_millis(350)).await;
        if has_codex_window(http, port).await {
            return Ok(());
        }
        if let Some(status) = child.try_wait()? {
            ensure!(
                status.success(),
                "{} 已退出（{status}），请检查原生 Codex 路径",
                exe.display()
            );
        }
        ensure!(
            tokio::time::Instant::now() < deadline,
            "未检测到 Codex 窗口，请完全退出 Codex 后重试。"
        );
    }
}
async fn finish_import(
    app: &AppHandle,
    state: &Store,
    pref: &Prefs,
    imported: packages::ImportedTheme,
) -> anyhow::Result<Value> {
    // Serialize the settings migration and live refresh with the monitor, so
    // an older in-flight sync cannot undo the replacement after import returns.
    let mut monitor = state.monitor.lock().await;
    let next = imported.remap_prefs(pref);
    if let Some(next) = &next {
        storage::save_prefs(&state.dir, next)?;
        *state.prefs.lock().unwrap() = next.clone();
        let _ = app.emit("prefs-changed", next);
    }
    let merged = imported.remove_aliases(&state.dir)?;
    theme_order::record(&state.dir, &imported.id, &imported.aliases)?;
    let current = next.as_ref().unwrap_or(pref);
    let refresh = imported.affects_current(pref, system_dark(app));
    if [&current.day, &current.night, &current.selected].contains(&&imported.id) {
        state.revision.fetch_add(1, Ordering::Relaxed);
        state.wake.notify_one();
    }
    let live = if refresh {
        let report = monitor.sync(app, state, false, false).await;
        let _ = app.emit("status", &report);
        Some(report)
    } else {
        None
    };
    Ok(json!({"id": imported.id, "updated": imported.updated, "merged": merged, "live": live}))
}

async fn handle(app: &AppHandle, state: &Store, action: &str, v: Value) -> anyhow::Result<Value> {
    let dir = &state.dir;
    let id = v["id"].as_str().unwrap_or_default();
    let path = Path::new(v["path"].as_str().unwrap_or_default());
    let load = || library::load_stored_dream_skin_theme(dir, id);
    let _lock = if matches!(
        action,
        "save" | "import" | "install" | "delete" | "plus" | "prefs" | "thumbnail"
            | "reorder_themes" | "overview"
    ) {
        Some(state.mutate.lock().await)
    } else {
        None
    };
    let pref = state.prefs.lock().unwrap().clone();
    let result = match action {
        "gateway_restart" | "gateway_overview" | "search_status" | "search_save" | "search_disable" | "search_clear" | "search_test" |
        "image_status" | "image_save" | "image_disable" | "image_clear" | "image_models" | "image_test" =>
        {
            let result = image_gateway::action(state, action, v).await;
            if matches!(action, "gateway_restart" | "image_save" | "image_disable" | "image_clear" | "search_save" | "search_disable" | "search_clear") {
                let _ = app.emit_to("main", "usage-gateway-changed", ());
            }
            return result;
        },
        "environment_time" => {
            ensure!(!state.isolated, "隔离模式下无法访问 Codex 配置");
            let omit = v.get("omit")
                .map(|value| value.as_bool().context("无效的时间设置"))
                .transpose()?;
            let _guard = state.mutate.lock().await;
            let path = codex_config::config_path()?;
            return Ok(json!(codex_config::omit_environment_time(&path, omit)?));
        }
        "popup" => {
            let popup = app.state::<tray::Popup>();
            return Ok(
                json!({"menu":popup.menu.load(Ordering::Relaxed),"smoke":state.isolated&&std::env::var_os("CODEX_SKIN_SMOKE").is_some()}),
            );
        }
        #[cfg(any(windows, target_os = "macos"))]
        "tray_target" | "tray_launch" if !state.isolated => {
            #[cfg(target_os = "macos")]
            use mac_host as host;
            #[cfg(windows)]
            use windows_host as host;
            if action == "tray_target" {
                return Ok(json!(host::tray_target(&pref).await?));
            }
            // A launch must never turn into a restart if Codex opened in the meantime.
            let target = v.get("target").context("缺少 Codex 运行状态")?;
            let target: Option<String> = serde_json::from_value(target.clone())?;
            let mut monitor = state.monitor.lock().await;
            ensure!(!monitor.host.stopping, "接管已暂停");
            let current = state.prefs.lock().unwrap().clone();
            host::tray_launch(state, &current, target.as_deref(), &mut monitor.host).await?;
            let report = monitor.sync(app, state, true, false).await;
            let _ = app.emit("status", &report);
            return Ok(report);
        }
        "tray_action" => {
            tray::hide(app);
            tray_action(app, v["key"].as_str().unwrap_or_default());
            return Ok(Value::Null);
        }
        "tray_rendered" if state.isolated => {
            settings::atomic_write(
                &dir.join(if v["menu"] == true {
                    "menu.json"
                } else {
                    "quick.json"
                }),
                &serde_json::to_vec(&v)?,
            )?;
            return Ok(Value::Null);
        }
        "overview" => {
            return Ok(
                json!({"themes":theme_order::ordered_list(dir)?,"prefs":pref,"dark":system_dark(app),"macHost":cfg!(target_os="macos"),"auto":!state.isolated&&app.autolaunch().is_enabled().unwrap_or(false),"dir":dir,"gallery":dream_skin_community::COMMUNITY_GALLERY_URL,"studio":dream_skin_community::COMMUNITY_STUDIO_URL,"market":dream_skin_market::DEFAULT_MARKET_REPOSITORY_URL,"smoke":state.isolated&&std::env::var_os("CODEX_SKIN_SMOKE").is_some(),"isolated":state.isolated}),
            );
        }
        "reorder_themes" => {
            theme_order::reorder(dir, serde_json::from_value(v["ids"].clone())?)?;
            return Ok(json!(true));
        }
        "check" | "apply" => {
            return Ok(state
                .monitor
                .lock()
                .await
                .sync(app, state, action == "apply", false)
                .await);
        }
        "prefs" => {
            let mut patch = serde_json::to_value(&pref)?;
            let changes = v.as_object().context("设置应为对象")?;
            for (key, value) in changes {
                patch[key] = value.clone()
            }
            let p: Prefs = serde_json::from_value(patch)?;
            let profile = &p.profile;
            ensure!(profile.name.chars().count() <= 64 && profile.username.chars().count() <= 64 && profile.email.len() <= 1024, "账号资料过长");
            if !profile.avatar.is_empty() {
                ensure!(profile.avatar.len() <= 200000, "头像过大");
                let png = profile.avatar.strip_prefix(concat!("data:", "image/png;base64,")).context("头像格式错误")?;
                let bytes = STANDARD.decode(png)?;
                ensure!(image::guess_format(&bytes)? == image::ImageFormat::Png && image::ImageReader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png).into_dimensions()? == (160,160), "头像格式错误");
            }
            ensure!((320..=7680).contains(&p.chat_width), "对话宽度范围 320–7680 px");
            ensure!(p.port >= 1024, "连接设置无效");
            for key in [&p.day, &p.night, &p.selected] {
                library::load_stored_dream_skin_theme(dir, key)?;
            }
            let resized = p.window_size != pref.window_size;
            if resized {
                p.window_size.validate()?;
                if let Err(error) = p.window_size.apply(app, false) {
                    let _ = pref.window_size.apply(app, false);
                    return Err(error);
                }
            }
            if let Err(error) = storage::save_prefs(dir, &p) {
                if resized {
                    let _ = pref.window_size.apply(app, false);
                }
                return Err(error);
            }
            *state.prefs.lock().unwrap() = p.clone();
            let _ = app.emit("prefs-changed", &p);
            // Local navigation changes don't require a new desktop skin revision.
            if changes.keys().all(|k| matches!(k.as_str(), "sidebar_auto" | "sidebar_collapsed")) {
                return Ok(json!(true));
            }
            json!(true)
        }
        "load" => return Ok(serde_json::to_value(load()?.config)?),
        "editor_defaults" => return Ok(serde_json::to_value(library::editor_defaults(&load()?)?)?),
        "choose" => {
            let tmp = tempfile::tempdir_in(dir)?;
            let file =
                dream_skin::prepare_dream_skin_image_for_directory(path, tmp.path(), "preview")?;
            return Ok(json!(media(file.to_str().unwrap_or_default())?));
        }
        "media" => return Ok(json!(media(&load()?.image_path)?)),
        "thumbnail" => {
            let draft = load()?;
            let file = Path::new(&draft.image_path);
            if dream_skin::video_mime(file.extension().and_then(|s| s.to_str()).unwrap_or(""))
                .is_some()
            {
                return Ok(json!("video"));
            }
            let thumb = dir.join("thumbs").join(format!("{id}.jpg"));
            if !thumb.exists() || thumb.metadata()?.modified()? < file.metadata()?.modified()? {
                let mut b = std::io::Cursor::new(vec![]);
                image::open(file)?
                    .thumbnail(540, 320)
                    .write_to(&mut b, image::ImageFormat::Jpeg)?;
                settings::atomic_write(&thumb, &b.into_inner())?;
            }
            return Ok(json!(media(thumb.to_str().unwrap_or_default())?));
        }
        "save" => {
            let mut config: settings::DreamSkinThemeConfig =
                serde_json::from_value(v["config"].clone())?;
            let source = if id.is_empty() { None } else { Some(load()?) };
            let defaults = match &source {
                Some(_) if v["copy"] == true => config.clone(),
                Some(theme) => library::editor_defaults(theme)?,
                None => config.clone(),
            };
            config.id = if id.is_empty() || builtin(id) || v["copy"] == true {
                fresh()
            } else {
                id.to_string()
            };
            if let Some(original) = &source {
                if config.id == original.config.id {
                    packages::preserve_source(&mut config, original)?;
                } else {
                    packages::mark_independent(&mut config);
                }
            }
            let image_path = if !path.as_os_str().is_empty() {
                path.to_string_lossy().into_owned()
            } else {
                source.context("请选择壁纸")?.image_path
            };
            let item = library::save_with_defaults(
                dir,
                &library::DreamSkinThemeDraft {
                    config,
                    image_path,
                    builtin: false,
                },
                Some(&defaults),
            )?;
            theme_order::record(dir, &item.id, &[])?;
            json!(item.id)
        }
        "plus" => json!(import_plus(dir, path)?),
        "import" => {
            let imported = packages::import(dir, path)?;
            return finish_import(app, state, &pref, imported).await;
        }
        "export" => {
            packages::export(dir, id, path, v["full"] == true)?;
            return Ok(json!(true));
        }
        "delete" => {
            ensure!(
                ![pref.day.as_str(), &pref.night, &pref.selected].contains(&id),
                "请先替换日间、夜间或手动选中的主题"
            );
            library::delete_dream_skin_theme(dir, id, None)?;
            theme_order::remove(dir, id)?;
            json!(true)
        }
        "market" => {
            let m = dream_skin_market::load_market(dir).await?;
            return Ok(json!({"items":m.manifest.themes,"warning":m.warning,"cached":m.cached}));
        }
        "community" => {
            return Ok(serde_json::to_value(
                dream_skin_community::load_community_catalog(dir).await?,
            )?);
        }
        "install" => {
            let imported = if v["source"] == "community" {
                dream_skin_community::install_community_theme(dir, id).await?
            } else {
                let m = dream_skin_market::load_market(dir).await?;
                let t = m
                    .manifest
                    .themes
                    .iter()
                    .find(|t| t.id == id)
                    .context("市场条目不存在")?;
                let item = dream_skin_market::install_market_theme(dir, t).await?;
                packages::ImportedTheme::installed(item.id, t.installed)
            };
            return finish_import(app, state, &pref, imported).await;
        }
        "release" => {
            let url = "https://github.com/PubbleUp/CodexSkin/releases/latest";
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(url)
                .spawn()?;
            #[cfg(target_os = "macos")]
            std::process::Command::new("/usr/bin/open")
                .arg(url)
                .spawn()?;
            return Ok(Value::Null);
        }
        "startup" if !state.isolated => {
            if v["on"] == true {
                app.autolaunch().enable()?
            } else {
                app.autolaunch().disable()?
            }
            return Ok(json!(true));
        }
        #[cfg(windows)]
        "detect_codex" => return Ok(json!(detect_codex().await)),
        #[cfg(target_os = "macos")]
        "detect_codex" => return Ok(json!(mac_host::detect_codex())),
        "launch" if !state.isolated => {
            #[cfg(target_os = "macos")]
            {
                return mac_host::start(app, state, v["restartPid"].as_i64()).await;
            }
            #[cfg(windows)]
            {
                return windows_host::start(app, state).await;
            }
            #[cfg(not(any(windows, target_os = "macos")))]
            {
                launch(&pref, &state.http).await?;
                return Ok(state.monitor.lock().await.sync(app, state, true, false).await);
            }
        }
        "smoke" if state.isolated => {
            ensure!(std::env::var_os("CODEX_SKIN_SMOKE").is_some(), "未启用自测");
            let window = app.get_webview_window("main").context("主窗口缺失")?;
            let width = v["width"].as_u64().context("缺少内容区宽度")?;
            let nav_width = v["navWidth"].as_u64().context("缺少侧栏宽度")?;
            let title = window.title()?;
            let scale = window.scale_factor()?;
            let inner = window.inner_size()?.to_logical::<u32>(scale);
            ensure!(
                title == format!("Codex Skin · {} × {} px", inner.width, inner.height),
                "标题栏 {title} 与窗口尺寸 {inner:?} 不一致"
            );
            let compact = pref.sidebar_collapsed || (pref.sidebar_auto && width < 1080);
            ensure!(
                (nav_width == 68) == compact && v["navLabelVisible"] == !compact,
                "窗口宽 {width} px 时侧栏状态不符，侧栏宽 {nav_width} px"
            );
            let launched_silently = std::env::args().any(|a| a == "--background") && pref.silent;
            ensure!(
                window.is_visible()? != launched_silently,
                "静默启动状态不符"
            );
            if launched_silently {
                show(app);
            }
            tokio::time::sleep(Duration::from_millis(140)).await;
            verify_resident_window(app).await?;
            tray::verify(app, dir).await?;
            let mut saved = pref.clone();
            saved.silent = false;
            let previous = saved.selected.starts_with("skin-");
            if previous {
                let theme = library::load_stored_dream_skin_theme(dir, &saved.selected)?;
                ensure!(
                    theme.config.name == "隔离测试主题" && saved.enabled && !saved.follow,
                    "重启状态错误"
                );
                saved.enabled = false;
            } else {
                let mut d = library::load_stored_dream_skin_theme(dir, "mist-day")?;
                d.config.name = "隔离测试主题".into();
                d.config.id = fresh();
                let t = library::save_dream_skin_theme(dir, &d)?;
                saved.selected = t.id;
                saved.enabled = true;
                saved.follow = false;
            }
            storage::save_prefs(dir, &saved)?;
            *state.prefs.lock().unwrap() = saved;
            return Ok(json!(previous));
        }
        "ready" => {
            if state.isolated {
                settings::atomic_write(&dir.join("ready.json"), &serde_json::to_vec(&v)?)?;
            }
            return Ok(Value::Null);
        }
        "smoke_exit" if state.isolated && std::env::var_os("CODEX_SKIN_SMOKE").is_some() => {
            tray_action(app, if v["direct"] == true { "exit_direct" } else { "exit" });
            return Ok(Value::Null);
        }
        _ => bail!("不可用的操作"),
    };
    state.revision.fetch_add(1, Ordering::Relaxed);
    state.wake.notify_one();
    Ok(result)
}
#[tauri::command]
async fn api(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: tauri::State<'_, Store>,
    action: String,
    data: Value,
) -> Result<Value, String> {
    if action.starts_with("usage_") {
        if state.isolated || window.label() != "main" {
            return Err("当前窗口无法访问使用分析".into());
        }
        let dir = state.dir.clone();
        if action == "usage_watch" {
            return image_gateway::analytics::notifications(&app, &dir, data).map_err(|e| e.to_string());
        }
        return tokio::task::spawn_blocking(move || image_gateway::analytics::action(&dir, &action, data))
            .await.map_err(|_| "使用分析任务中断".to_string())?
            .map_err(|e| e.to_string());
    }
    if action == "api_key_display" {
        if state.isolated || window.label() != "main" {
            return Err("当前窗口无法查看密钥".into());
        }
        let _guard = state.mutate.lock().await;
        return image_gateway::key_display(&state.dir, &data)
            .map(Value::String)
            .map_err(|_| "无法读取已保存的密钥，请重新填写".to_owned());
    }
    let result = handle(&app, &state, &action, data).await;
    if state.isolated
        && let Err(e) = &result
    {
        let _ = fs::write(state.dir.join("failure.txt"), format!("{action}: {e:#}"));
    }
    result.map_err(|e| format!("{e:#}"))
}
fn show(app: &AppHandle) {
    tray::hide(app);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
fn quit(app: &AppHandle) {
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        let s = a.state::<Store>();
        #[cfg(any(windows, target_os = "macos"))]
        {
            s.monitor.lock().await.host.stopping = true;
        }
        let _ = tokio::time::timeout(Duration::from_secs(4), async {
            s.monitor.lock().await.sync(&a, &s, false, true).await
        })
        .await;
        a.exit(0);
    });
}
const TRAY_ID: &str = "codex-skin-workbench";

fn tray_action(app: &AppHandle, action: &str) {
    match action {
        "open" => show(app),
        "exit" => quit(app),
        // Leave Codex and its current appearance alone. Skip the restore pass.
        "exit_direct" => app.exit(0),
        _ => {}
    }
}

async fn verify_resident_window(app: &AppHandle) -> anyhow::Result<()> {
    let window = app.get_webview_window("main").context("窗口未创建")?;
    #[cfg(target_os = "windows")]
    {
        window.minimize()?;
        for _ in 0..50 {
            if window.is_minimized()? {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        // Allow the native resize event to finish before checking for a hidden window.
        tokio::time::sleep(Duration::from_millis(200)).await;
        ensure!(
            window.is_minimized()? && window.is_visible()?,
            "最小化时主窗口被隐藏"
        );
        window.unminimize()?;
        for _ in 0..50 {
            if !window.is_minimized()? {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        ensure!(
            window.is_visible()? && !window.is_minimized()?,
            "主窗口无法从最小化恢复"
        );
    }
    window.close()?;
    for _ in 0..50 {
        if !window.is_visible()? {
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    ensure!(
        !window.is_visible()? && app.tray_by_id(TRAY_ID).is_some(),
        "关闭后未保留托盘"
    );
    tray_action(app, "open");
    for _ in 0..50 {
        if window.is_visible()? && !window.is_minimized()? {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    bail!("从托盘重新打开失败")
}

mod updater;
fn main() {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--gateway-worker") {
        if let Err(error) = image_gateway::worker() {
            eprintln!("本地网关启动失败，{error:#}");
            std::process::exit(1);
        }
        return;
    }
    let isolated = std::env::var_os("CODEX_SKIN_TEST_DIR").map(PathBuf::from);
    let mut builder = tauri::Builder::default();
    let context = tauri::generate_context!();
    #[cfg(windows)]
    let context = {
        let mut context = context;
        // Windows adds a native frame around the tray's transparent CSS corners.
        let windows = &mut context.config_mut().app.windows;
        if let Some(tray) = windows.iter_mut().find(|window| window.label == "tray") {
            tray.shadow = false;
        }
        context
    };
    if isolated.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|a, args, _| {
            if !args.iter().any(|arg| arg == "--background") {
                show(a)
            }
        }));
    }
    builder.plugin(tauri_plugin_updater::Builder::new().build()).manage(updater::Pending::default()).plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_autostart::Builder::new().args(["--background"]).build()).invoke_handler(tauri::generate_handler![api,updater::check_update,updater::install_update]).setup(move|app|{
 let dir=isolated.clone().unwrap_or(app.path().app_data_dir()?);seed(&dir)?;
 storage::initialize(&dir, isolated.is_some())?;
 let mut prefs = storage::prefs(&dir)?;
 if let Err(error) = prefs.window_size.apply(app.handle(), true) {
     eprintln!("无法应用主窗口尺寸，使用初始窗口设置。{error}");
 }
 let _ = window_size::update_title(app.handle());
 if isolated.is_some(){prefs.port=std::env::var("CODEX_SKIN_TEST_PORT").ok().and_then(|x|x.parse().ok()).unwrap_or(48763);}
 app.manage(Store{gateway:Default::default(),dir,prefs:Mutex::new(prefs),isolated:isolated.is_some(),http:reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_millis(900)).build()?,instance:fresh(),revision:AtomicU64::new(1),monitor:Default::default(),wake:tokio::sync::Notify::new(),mutate:Default::default()});
 tray::install(app)?;
 app.manage(image_gateway::analytics::Notifications::default());
 image_gateway::init(app.handle());
 let a=app.handle().clone();if !std::env::args().any(|arg|arg=="--background") || !a.state::<Store>().prefs.lock().unwrap().silent {show(&a)}
 tauri::async_runtime::spawn(async move {
     let state = a.state::<Store>();
     #[cfg(target_os = "macos")]
     let mut startup = true;
     loop {
         let mut monitor = state.monitor.lock().await;
         #[cfg(target_os = "macos")]
         let report = mac_host::poll(&a, &state, &mut monitor, std::mem::take(&mut startup)).await;
         #[cfg(windows)]
         let report = windows_host::poll(&a, &state, &mut monitor).await;
         #[cfg(not(any(windows, target_os = "macos")))]
         let report = monitor.sync(&a, &state, false, false).await;
         drop(monitor);
         let _ = a.emit("status", report);
         tokio::select! {
             _ = tokio::time::sleep(Duration::from_secs(5)) => {},
             _ = state.wake.notified() => {}
         }
     }
 });Ok(())
 })
 .on_window_event(|w,event|{
    match event {
        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
            if w.label() == "main" => {
            let _ = window_size::update_title(w.app_handle());
        }
        #[cfg(not(target_os = "macos"))]
        tauri::WindowEvent::Focused(false) if w.label()=="tray"=>{
            if std::env::var_os("CODEX_SKIN_SMOKE").is_some() && w.state::<Store>().isolated {
                return;
            }
            let _=w.hide();
        }
        tauri::WindowEvent::CloseRequested {api,..}=>{
            api.prevent_close();
            let _=w.hide();
        }
        tauri::WindowEvent::ThemeChanged(_)=>{
            if let Some(state)=w.try_state::<Store>(){state.wake.notify_one();}
        }
        _=>{}
    }
 })
 .build(context).expect("无法启动 Codex Skin")
 .run(|app,event|match event{
    tauri::RunEvent::ExitRequested { code:None, api, .. }=>{
        api.prevent_exit();
        if let Some(w)=app.get_webview_window("main"){let _=w.hide();}
    }
    #[cfg(target_os="macos")]
    tauri::RunEvent::Reopen{..}=>show(app),
    _=>{}
 });
}
#[test]
fn roundtrip() -> anyhow::Result<()> {
    let a = tempfile::tempdir()?;
    let b = tempfile::tempdir()?;
    seed(a.path())?;
    let mut draft = library::load_stored_dream_skin_theme(a.path(), "mist-day")?;
    draft.config.id = fresh();
    draft
        .config
        .extra_fields
        .insert("wall".into(), json!({"scale":128}));
    let t = library::save_dream_skin_theme(a.path(), &draft)?;
    for full in [false, true] {
        let file = a.path().join(if full { "test.cskin" } else { "test.zip" });
        packages::export(a.path(), &t.id, &file, full)?;
        let imported = packages::import(b.path(), &file)?;
        assert_eq!(imported.id, t.id);
        let copy = library::load_stored_dream_skin_theme(b.path(), &imported.id)?;
        assert_eq!(copy.config.name, t.name);
        if full {
            assert_eq!(copy.config.extra_fields["wall"]["scale"], 128)
        }
    }
    Ok(())
}

#[test]
fn gif_wallpapers_survive_import_and_resave() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let skins = Path::new(env!("CARGO_MANIFEST_DIR")).join("../custom-skins");
    for name in ["Midnight-Lab", "White-Lab"] {
        let base = skins.join(name).join(name);
        let gif = base.with_extension("gif");
        let original = std::fs::read(&gif)?;
        let preview =
            dream_skin::prepare_dream_skin_image_for_directory(&gif, dir.path(), "preview")?;
        assert!(
            std::fs::read(&preview)? == original,
            "{name}: preview changed"
        );

        let imported = packages::import(dir.path(), &base.with_extension("cskin"))?;
        let load = |id: &str| -> anyhow::Result<_> {
            let draft = library::load_stored_dream_skin_theme(dir.path(), id)?;
            assert!(draft.image_path.ends_with("image.gif"));
            assert!(
                std::fs::read(&draft.image_path)? == original,
                "{name}: GIF changed"
            );
            assert!(media(&draft.image_path)?.starts_with(concat!("data:", "image/gif;base64,")));
            Ok(draft)
        };
        let mut draft = load(&imported.id)?;
        draft.config.name.push_str(" edited");
        library::save_dream_skin_theme(dir.path(), &draft)?;
        let mut copy = load(&imported.id)?;
        copy.config.id = fresh();
        library::save_dream_skin_theme(dir.path(), &copy)?;
        load(&copy.config.id)?;
    }
    Ok(())
}

#[test]
fn gif_import_rejects_invalid_and_oversized_files() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("source.GIF");
    let prepare =
        || dream_skin::prepare_dream_skin_image_for_directory(&source, dir.path(), "preview");
    std::fs::write(&source, b"GIF89a")?;
    assert!(prepare().is_err());
    std::fs::File::create(&source)?.set_len(dream_skin::DREAM_SKIN_PREPARED_LIMIT + 1)?;
    assert!(prepare().unwrap_err().to_string().contains("16 MiB"));
    assert!(!dir.path().join("preview.gif").exists());
    Ok(())
}
