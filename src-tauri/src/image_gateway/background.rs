use super::*;
use std::{
    fs::{File, TryLockError},
    process::{Command, Stdio},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{sleep, timeout},
};

const CONTROL: &str = "gateway-control.json";
const OWNER: &str = "gateway-owner.lock";
const UI: &str = "gateway-ui.lock";
const ERROR: &str = "gateway-recovery-error.txt";
const UPGRADING: &str = "旧版网关仍在运行。请完全退出 Codex 并保持 Codex Skin 打开，等待网关显示运行中后再打开 Codex。";

fn acquire(dir: &Path, name: &str) -> Result<Option<File>> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(name))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e.into()),
    }
}

// The UI holds its lease until process exit, including crashes. A second
// lease serializes recovery, binding and teardown across worker generations.
#[derive(Default)]
pub(super) struct Client {
    lease: std::sync::OnceLock<File>,
    startup_error: String,
}

#[derive(Serialize, Deserialize)]
struct Control {
    #[serde(default)]
    sqlite: bool,
    #[serde(default)]
    animation: bool,
    port: u16,
    nonce: String,
    config: PathBuf,
}

impl Control {
    fn compatible(&self) -> bool {
        self.sqlite && self.animation
    }
}

#[derive(Serialize, Deserialize)]
pub(super) enum Request {
    Status { search: bool },
    Image(Config, Option<Vec<u8>>),
    Search(search::Settings, Option<Vec<u8>>),
}

type Reply = std::result::Result<Value, String>;

async fn send(socket: &mut TcpStream, value: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    ensure!(bytes.len() <= 65536, "网关消息过长");
    socket.write_u32(bytes.len() as u32).await?;
    socket.write_all(&bytes).await?;
    Ok(())
}

async fn receive<T: serde::de::DeserializeOwned>(socket: &mut TcpStream) -> Result<T> {
    let len = socket.read_u32().await?;
    ensure!(len <= 65536, "网关消息过长");
    let mut bytes = vec![0; len as usize];
    socket.read_exact(&mut bytes).await?;
    Ok(serde_json::from_slice(&bytes)?)
}

fn needed(dir: &Path) -> bool {
    dir.join(route::JOURNAL).exists()
        || Config::load(dir).is_ok_and(|s| s.enabled)
        || search::Settings::load(dir).is_ok_and(|s| s.enabled)
}

fn launch(dir: &Path) -> Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("--gateway-worker")
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("无法启动本地网关")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

async fn connect(dir: &Path) -> Result<TcpStream> {
    let mut started = false;
    for _ in 0..100 {
        if let Some(lock) = acquire(dir, OWNER)? {
            drop(lock);
            if !started {
                launch(dir)?;
                started = true;
            }
        } else if let Ok(bytes) = fs::read(dir.join(CONTROL))
            && let Ok(info) = serde_json::from_slice::<Control>(&bytes)
            && let Ok(mut socket) = TcpStream::connect(("127.0.0.1", info.port)).await
        {
            ensure!(info.compatible(), UPGRADING);
            ensure!(
                info.config == config_path()?,
                "后台网关使用了不同的 CODEX_HOME"
            );
            send(&mut socket, &info.nonce).await?;
            ensure!(receive::<bool>(&mut socket).await?, "本地网关验证失败");
            return Ok(socket);
        }
        sleep(Duration::from_millis(60)).await;
    }
    anyhow::bail!("本地网关未就绪，请检查配置后重试")
}

async fn call(dir: &Path, request: Request) -> Result<Value> {
    let mut socket = timeout(Duration::from_secs(8), connect(dir)).await??;
    timeout(Duration::from_secs(15), async {
        send(&mut socket, &request).await?;
        receive::<Reply>(&mut socket)
            .await?
            .map_err(anyhow::Error::msg)
    })
    .await?
}

// A worker can outlive the settings window. On a warm start it has already
// loaded the services, but another app may have replaced the Codex route.
// Use the existing protocol so workers from the previous release work too.
async fn resume(dir: &Path) -> Result<()> {
    let image = Config::load(dir);
    let search = search::Settings::load(dir);
    let use_search = !image.as_ref().is_ok_and(|cfg| cfg.enabled);
    let state = call(dir, Request::Status { search: use_search }).await?;
    if state["enabled"] == true && state["running"] == false {
        let request = if use_search {
            Request::Search(search?, None)
        } else {
            Request::Image(image?, None)
        };
        call(dir, request).await?;
    }
    Ok(())
}

// A legacy worker checks the UI lock twice before exiting. Holding it while
// waiting for that worker would prevent the handoff even after Codex quits.
fn claim_ui(dir: &Path) -> Result<Option<File>> {
    let lease = acquire(dir, UI)?.context("无法获取本地网关控制权")?;
    if acquire(dir, OWNER)?.is_none()
        && let Ok(bytes) = fs::read(dir.join(CONTROL))
        && let Ok(info) = serde_json::from_slice::<Control>(&bytes)
        && !info.compatible()
    {
        ensure!(
            info.config == config_path()?,
            "后台网关使用了不同的 CODEX_HOME"
        );
        return Ok(None);
    }
    Ok(Some(lease))
}

async fn prepare(dir: &Path) -> Result<Option<File>> {
    let lease = claim_ui(dir)?;
    if lease.is_some() || !matches!(desktop_running(dir).await, Ok(false)) {
        return Ok(lease);
    }
    // Give the old worker two four-second ticks before desktop auto-launch.
    for _ in 0..36 {
        sleep(Duration::from_millis(250)).await;
        if let Some(file) = claim_ui(dir)? {
            return Ok(Some(file));
        }
    }
    Ok(None)
}

pub fn init(app: &tauri::AppHandle) {
    let state = app.state::<Store>();
    let mut client = Client::default();
    let mut pending = false;
    if !state.isolated {
        let dir = &state.dir;
        match tauri::async_runtime::block_on(prepare(dir)) {
            Ok(Some(file)) => {
                let _ = client.lease.set(file);
            }
            Ok(None) => {
                client.startup_error = UPGRADING.into();
                pending = true;
            }
            Err(e) => client.startup_error = e.to_string(),
        }
        if client.lease.get().is_some() && needed(dir) {
            // Finish installing the route before the desktop auto-launch.
            if let Err(e) = tauri::async_runtime::block_on(resume(dir)) {
                client.startup_error = e.to_string();
            }
        }
    }
    app.manage(client);
    if pending {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let state = app.state::<Store>();
            let dir = &state.dir;
            let client = app.state::<Client>();
            loop {
                sleep(Duration::from_secs(1)).await;
                if let Ok(Some(file)) = claim_ui(dir) {
                    let _ = client.lease.set(file);
                    if needed(dir) {
                        let _ = resume(dir).await;
                    }
                    break;
                }
            }
        });
    }
}

impl Client {
    pub(super) async fn status(
        &self,
        dir: &Path,
        search: bool,
        isolated: bool,
        enabled: bool,
    ) -> Result<Value> {
        let mut g = Gateway::default();
        if !isolated && enabled {
            let error = if self.lease.get().is_none() {
                self.startup_error.clone()
            } else {
                match call(dir, Request::Status { search }).await {
                    Ok(reply) => return Ok(reply),
                    Err(e) => e.to_string(),
                }
            };
            g.error = error.clone();
            g.search_error = error;
        }
        status(dir, &g, search)
    }

    pub(super) async fn apply(&self, dir: &Path, request: Request) -> Result<Value> {
        ensure!(self.lease.get().is_some(), "{}", self.startup_error);
        call(dir, request).await
    }
}

fn status(dir: &Path, gateway: &Gateway, search: bool) -> Result<Value> {
    if search {
        Ok(search::Settings::load(dir)?.status(gateway))
    } else {
        Ok(gateway.status(&Config::load(dir)?))
    }
}

fn dispatch(dir: &Path, g: &mut Gateway, request: Request) -> Result<Value> {
    if let Request::Status { search } = &request {
        return status(dir, g, *search);
    }
    let mut db = storage::open(dir)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let previous = g.services();
    let mut next = previous.clone();
    let search = match request {
        Request::Status { .. } => unreachable!(),
        Request::Image(cfg, replacement) => {
            let old: Config = storage::service(&tx, IMAGE)?;
            if let Some(bytes) = replacement {
                vault::insert(&tx, &cfg.credential, &bytes)?;
            }
            if old.credential != cfg.credential && !old.credential.is_empty() {
                vault::remove(&tx, &old.credential)?;
            }
            next.image = cfg
                .enabled
                .then(|| cfg.saved_service(dir, &tx))
                .transpose()?
                .map(Arc::new);
            storage::save_service(&tx, IMAGE, &cfg)?;
            false
        }
        Request::Search(cfg, replacement) => {
            let old: search::Settings = storage::service(&tx, SEARCH)?;
            if let Some(bytes) = replacement {
                let id = cfg.credentials.get(&cfg.provider).context("缺少搜索凭据")?;
                vault::insert(&tx, id, &bytes)?;
            }
            for id in old.credentials.values() {
                if !cfg.credentials.values().any(|v| v == id) {
                    vault::remove(&tx, id)?;
                }
            }
            next.search = cfg
                .enabled
                .then(|| cfg.saved_service(dir, &tx))
                .transpose()?
                .map(Arc::new);
            storage::save_service(&tx, SEARCH, &cfg)?;
            true
        }
    };
    g.update(dir, next)?;
    if let Err(e) = tx.commit() {
        g.update(dir, previous)
            .context("保存失败，恢复原网关失败")?;
        return Err(e.into());
    }
    if search {
        g.search_error.clear();
    } else {
        g.error.clear();
    }
    status(dir, g, search)
}

async fn handle(dir: &Path, g: &mut Gateway, nonce: &str, mut socket: TcpStream) -> Result<()> {
    ensure!(
        receive::<String>(&mut socket).await? == nonce,
        "无效的网关请求"
    );
    send(&mut socket, &true).await?;
    let request = receive::<Request>(&mut socket).await?;
    let reply = dispatch(dir, g, request).map_err(|e| e.to_string());
    send(&mut socket, &reply).await
}

pub fn worker() -> Result<()> {
    let dir = std::env::args_os()
        .nth(2)
        .map(PathBuf::from)
        .context("缺少本地网关目录")?;
    ensure!(
        dir.is_absolute() && std::env::var_os("CODEX_SKIN_TEST_DIR").is_none(),
        "无效的网关目录"
    );
    let Some(_owner) = acquire(&dir, OWNER)? else {
        return Ok(());
    };
    ensure!(acquire(&dir, UI)?.is_none(), "请从 Codex Skin 启动网关");
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?
        .block_on(async {
            let _ = fs::remove_file(dir.join(CONTROL));
            let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
            let info = Control {
                sqlite: true,
                animation: true,
                port: listener.local_addr()?.port(),
                nonce: uuid::Uuid::new_v4().to_string(),
                config: config_path()?,
            };
            let mut gateway = load_gateway(&dir);
            if let Err(error) =
                settings::atomic_write(&dir.join(CONTROL), &serde_json::to_vec(&info)?)
            {
                gateway.stop(&dir)?;
                return Err(error);
            }
            serve(&dir, &mut gateway, listener, &info.nonce).await;
            let _ = fs::remove_file(dir.join(CONTROL));
            Ok(())
        })
}

async fn desktop_running(dir: &Path) -> Result<bool> {
    #[cfg(test)]
    if std::env::var_os("SKIN_WORKER_FIXTURE").is_some() {
        return Ok(dir.join("desktop").exists());
    }
    #[cfg(windows)]
    {
        let prefs = storage::prefs(dir)?;
        Ok(crate::windows_host::tray_target(&prefs).await?.is_some())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = dir;
        Ok(crate::mac_host::running()?.is_some())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = dir;
        let output = Command::new("pgrep")
            .args(["-x", "Codex|ChatGPT|codex"])
            .output()?;
        ensure!(
            matches!(output.status.code(), Some(0 | 1)),
            "无法查询 Codex"
        );
        Ok(output.status.success())
    }
}

fn maintain_route(dir: &Path, gateway: &mut Gateway) -> bool {
    let Some(running) = &gateway.running else {
        return false;
    };
    match running.route.repair(dir) {
        Ok(route::Repair::Relay) => {
            if let Err(e) = gateway.update(dir, gateway.services()) {
                gateway.error = e.to_string();
            }
            true
        }
        Ok(route::Repair::Restored) => true,
        _ => false,
    }
}

async fn serve(dir: &Path, gateway: &mut Gateway, listener: TcpListener, nonce: &str) {
    let mut absent = false;
    let mut last_repair = None;
    let mut ticks = tokio::time::interval(if cfg!(test) {
        Duration::from_millis(100)
    } else {
        Duration::from_secs(4)
    });
    loop {
        tokio::select! {
            incoming = listener.accept() => {
                if let Ok((socket, _)) = incoming {
                    let _ = timeout(Duration::from_secs(4), handle(dir, gateway, nonce, socket)).await;
                } else {
                    sleep(Duration::from_millis(250)).await;
                }
            }
            _ = ticks.tick() => {
                match acquire(dir, UI) {
                    Ok(Some(_)) => last_repair = None,
                    Ok(None) => {
                        absent = false;
                        // Bound writes if another program keeps resetting the address.
                        if last_repair.is_none_or(|t: std::time::Instant| t.elapsed() >= Duration::from_secs(60))
                            && maintain_route(dir, gateway)
                        {
                            last_repair = Some(std::time::Instant::now());
                        }
                        continue;
                    }
                    Err(_) => {
                        absent = false;
                        continue;
                    }
                }
                // Unknown host state must never disconnect a live session.
                if gateway.running.is_some() && !matches!(desktop_running(dir).await, Ok(false)) {
                    absent = false;
                    continue;
                }
                if !absent {
                    absent = true;
                    continue;
                }
                if !matches!(acquire(dir, UI), Ok(Some(_))) {
                    absent = false;
                    continue;
                }
                match gateway.stop(dir) {
                    Ok(()) => {
                        let _ = fs::remove_file(dir.join(ERROR));
                        break;
                    }
                    Err(e) => {
                        gateway.error = format!("恢复 Codex 配置失败，将自动重试。{e}");
                        gateway.search_error = gateway.error.clone();
                        let _ = settings::atomic_write(&dir.join(ERROR), e.to_string().as_bytes());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod lifecycle {
    use super::*;
    use axum::{Router, routing::post};

    #[test]
    fn resume_and_late_relay_keep_saved_services() -> Result<()> {
        // Run with an isolated config path, including the IPC client.
        let Some(root) = std::env::var_os("SKIN_WORKER_FIXTURE") else {
            let temp = tempfile::tempdir()?;
            let status = Command::new(std::env::current_exe()?)
                .args(["--exact", "image_gateway::background::lifecycle::resume_and_late_relay_keep_saved_services"])
                .env("SKIN_WORKER_FIXTURE", temp.path())
                .env("CODEX_HOME", temp.path())
                .status()?;
            assert!(status.success());
            return Ok(());
        };
        let dir = PathBuf::from(root);
        let config = dir.join("config.toml");
        assert_eq!(config_path()?, config);
        storage::initialize(&dir, true)?;
        let _owner = acquire(&dir, OWNER)?.unwrap();
        let _ui = acquire(&dir, UI)?.unwrap();
        fs::write(&config, "model = 'fixture'\n")?;
        tokio::runtime::Runtime::new()?.block_on(async {
            let mut gateway = Gateway::default();
            let image = Config {
                enabled: true,
                api_login: true,
                base_url: "https://images.example.org".into(),
                credential: "fixture".into(),
                ..Default::default()
            };
            let blob = vault::seal(&dir, "fixture", &image.scope(), "fixture-key")?;
            dispatch(&dir, &mut gateway, Request::Image(image, Some(blob)))?;
            let initial = fs::read_to_string(&config)?;
            let original = gateway.running.as_ref().unwrap().route.local.clone();
            let changed = initial.replace(&original, "https://other.example/v1");
            fs::write(&config, &changed)?;
            assert!(!maintain_route(&dir, &mut gateway));
            assert_eq!(fs::read_to_string(&config)?, changed);

            let relay = "http://127.0.0.1:9900/v1";
            let late = format!(
                "{}\n[model_providers.relay]\nbase_url = \"{relay}\"\nenv_key = 'TEST'\n",
                initial.replace(&original, relay)
            );
            fs::write(&config, late)?;
            assert!(maintain_route(&dir, &mut gateway));
            let running = gateway.running.as_ref().unwrap();
            assert_eq!(running.route.original.as_deref(), Some(relay));
            assert!(running.route.matches());
            let active = fs::read_to_string(&config)?;
            fs::write(&config, active.replace(&running.route.local, relay))?;
            let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
            let info = Control {
                sqlite: true, animation: true, port: listener.local_addr()?.port(),
                nonce: "fixture".into(), config: config.clone(),
            };
            settings::atomic_write(&dir.join(CONTROL), &serde_json::to_vec(&info)?)?;
            let server = async {
                loop {
                    let (socket, _) = listener.accept().await.unwrap();
                    handle(&dir, &mut gateway, &info.nonce, socket).await.unwrap();
                }
            };
            tokio::select! {
                result = resume(&dir) => result?,
                _ = server => unreachable!(),
            }
            assert_eq!(fs::read_to_string(&config)?, active);
            assert_eq!(status(&dir, &gateway, false)?["running"], true);
            gateway.stop(&dir)?;
            let restored = fs::read_to_string(&config)?;
            assert!(!restored.contains("codex-skin/"));
            assert_eq!(restored.matches(relay).count(), 2);
            Ok(())
        })
    }

    #[test]
    fn worker_fixture() -> Result<()> {
        let Some(root) = std::env::var_os("SKIN_WORKER_FIXTURE") else {
            return Ok(());
        };
        let dir = PathBuf::from(root);
        assert_eq!(config_path()?, dir.join("config.toml"));
        let _owner = acquire(&dir, OWNER)?.unwrap();
        let runtime = tokio::runtime::Runtime::new()?;
        runtime.block_on(async {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
            let info = Control {
                sqlite: true,
                animation: true,
                port: listener.local_addr()?.port(),
                nonce: uuid::Uuid::new_v4().to_string(),
                config: config_path()?,
            };
            let mut gateway = Gateway::default();
            gateway.bind(
                &dir,
                Services {
                    image: Some(Arc::new(
                        Config {
                            base_url: "http://127.0.0.1".into(),
                            ..Default::default()
                        }
                        .service("fixture")?,
                    )),
                    search: None,
                },
            )?;
            settings::atomic_write(&dir.join(CONTROL), &serde_json::to_vec(&info)?)?;
            serve(&dir, &mut gateway, listener, &info.nonce).await;
            Ok(())
        })
    }

    #[tokio::test]
    async fn worker_survives_skin_exit_and_recovers_after_desktop_exit() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        storage::initialize(dir, true)?;
        let ui = acquire(dir, UI)?.unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let original = format!(
            "model_provider = \"relay\"\n[model_providers.relay]\nbase_url = \"http://{}/v1\"\n",
            listener.local_addr()?
        );
        let config = dir.join("config.toml");
        fs::write(&config, &original)?;
        fs::write(dir.join("desktop"), "")?;
        let started = Arc::new(tokio::sync::Notify::new());
        let finish = Arc::new(tokio::sync::Notify::new());
        let router = Router::new().route(
            "/v1/responses",
            post({
                let started = started.clone();
                let finish = finish.clone();
                move || {
                    let started = started.clone();
                    let finish = finish.clone();
                    async move {
                        started.notify_one();
                        finish.notified().await;
                        "ok"
                    }
                }
            }),
        );
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let mut child = tokio::process::Command::new(std::env::current_exe()?)
            .args([
                "--exact",
                "image_gateway::background::lifecycle::worker_fixture",
            ])
            .env("SKIN_WORKER_FIXTURE", dir)
            .env("CODEX_HOME", dir)
            .env("NO_PROXY", "localhost,127.0.0.1")
            .kill_on_drop(true)
            .spawn()?;
        let wait_for = |path: PathBuf| async move {
            timeout(Duration::from_secs(6), async {
                while !path.exists() {
                    sleep(Duration::from_millis(25)).await;
                }
            })
            .await
        };
        wait_for(dir.join(CONTROL)).await?;
        let active = fs::read_to_string(&config)?;
        let route: Route = serde_json::from_slice(&fs::read(dir.join(route::JOURNAL))?)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(6))
            .build()?;
        let chat = || {
            client
                .post(format!("{}/responses", route.local))
                .header(route::ACTOR, route.local_token().unwrap())
                .send()
        };
        let request = tokio::spawn(chat());
        timeout(Duration::from_secs(5), started.notified()).await?;
        drop(ui);
        sleep(Duration::from_millis(400)).await;
        finish.notify_one();
        assert_eq!(request.await??.error_for_status()?.text().await?, "ok");
        let reopened = acquire(dir, UI)?.unwrap();
        assert!(acquire(dir, OWNER)?.is_none());
        let info: Control = serde_json::from_slice(&fs::read(dir.join(CONTROL))?)?;
        let mut socket = TcpStream::connect(("127.0.0.1", info.port)).await?;
        send(&mut socket, &info.nonce).await?;
        assert!(receive::<bool>(&mut socket).await?);
        send(&mut socket, &Request::Status { search: false }).await?;
        let status = receive::<Reply>(&mut socket).await?.unwrap();
        assert_eq!(status["running"], true);
        assert_eq!(fs::read_to_string(&config)?, active);
        fs::remove_file(dir.join("desktop"))?;
        sleep(Duration::from_millis(350)).await;
        assert!(child.try_wait()?.is_none());
        fs::write(&config, "[invalid")?;
        drop(reopened);
        wait_for(dir.join(ERROR)).await?;
        finish.notify_one();
        assert_eq!(chat().await?.error_for_status()?.text().await?, "ok");
        settings::atomic_write(&config, active.as_bytes())?;
        assert!(
            timeout(Duration::from_secs(5), child.wait())
                .await??
                .success()
        );
        assert_eq!(fs::read_to_string(config)?, original);
        assert!(!dir.join(route::JOURNAL).exists());
        assert!(!dir.join(ERROR).exists());
        Ok(())
    }
}

#[cfg(test)]
mod storage_tests {
    use super::*;
    use search::Provider;

    #[test]
    fn legacy_handoff_leaves_ui_unlocked_until_worker_exits() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        let owner = acquire(dir, OWNER)?.unwrap();
        let mut control = json!({"port":1,"config":config_path()?,"nonce":"fixture"});
        fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
        assert!(claim_ui(dir)?.is_none());
        assert!(acquire(dir, UI)?.is_some());
        drop(owner);
        let ui = claim_ui(dir)?.unwrap();
        assert!(acquire(dir, UI)?.is_none());
        drop(ui);
        let _owner = acquire(dir, OWNER)?.unwrap();
        control["sqlite"] = json!(true);
        fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
        assert!(claim_ui(dir)?.is_none());
        assert!(acquire(dir, UI)?.is_some());
        control["animation"] = json!(true);
        fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
        assert!(claim_ui(dir)?.is_some());
        Ok(())
    }

    #[test]
    fn migrate_keys_once_and_keep_providers_independent() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        fs::write(
            dir.join("image-service.json"),
            r#"{"baseUrl":"https://example.org","credential":"32131416-1111-4111-8111-223456789012","enabled":true}"#,
        )?;
        fs::write(
            dir.join("search-service.json"),
            r#"{"enabled":false,"provider":"Tavily","mode":"direct","limit":4,"credentials":{"Tavily":"32131416-1111-4111-8111-223456789013","Exa":"32131416-1111-4111-8111-223456789014"}}"#,
        )?;
        let mut calls = 0;
        storage::initialize_with(dir, |_, id| {
            calls += 1;
            match id.as_bytes().last()? {
                b'2' => Some("fixture-private-image".into()),
                b'3' => Some("fixture-private-search".into()),
                _ => None, // e.g. the user declined access to the unused provider.
            }
        })?;
        assert_eq!(calls, 3);
        storage::initialize_with(dir, |_, _| {
            panic!("must not access keychain after migration")
        })?;
        let db = storage::open(dir)?;
        let mut image = Config::load(dir)?;
        assert_eq!(image.saved_service(dir, &db)?.key, "fixture-private-image");
        let mut display = json!({"service":"image","target":image.base_url});
        assert_eq!(key_display(dir, &display)?, "fixt…mage");
        display["reveal"] = json!(true);
        assert_eq!(key_display(dir, &display)?, "fixture-private-image");
        display["target"] = json!("https://example.net");
        assert!(key_display(dir, &display).is_err());
        let search_display = json!({"service":"search","target":"Tavily"});
        assert_eq!(key_display(dir, &search_display)?, "fixt…arch");
        assert!(key_display(dir, &json!({"service":"search","target":"Exa","reveal":true})).is_err());
        image.base_url = "https://example.net".into();
        assert!(image.saved_service(dir, &db).is_err());
        let mut search = search::Settings::load(dir)?;
        assert_eq!(
            search.saved_service(dir, &db)?.key,
            "fixture-private-search"
        );
        assert!(!search.credentials.contains_key(&Provider::Exa));
        search.provider = Provider::Exa;
        assert!(search.saved_service(dir, &db).is_err());
        let file = fs::read(dir.join("codex-skin.db"))?;
        assert!(
            !file
                .windows(b"fixture-private".len())
                .any(|w| w == b"fixture-private")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                fs::metadata(dir.join("private/vault-v1.key"))?.mode() & 0o777,
                0o600
            );
            fs::remove_file(dir.join("private/vault-v1.key"))?;
            assert!(Config::load(dir)?.saved_service(dir, &db).is_err());
            assert!(!dir.join("private/vault-v1.key").exists());
        }
        Ok(())
    }

    #[test]
    fn replace_clear_and_rollback_are_atomic() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        storage::initialize(dir, true)?;
        let mut gateway = Gateway::default();
        let mut image = Config {
            base_url: "https://example.org".into(),
            credential: "first".into(),
            ..Default::default()
        };
        let seal = |id: &str, scope: &str| vault::seal(dir, id, scope, "fixture-key");
        let blob = seal("first", &image.scope())?;
        let reply = dispatch(dir, &mut gateway, Request::Image(image.clone(), Some(blob)))?;
        assert_eq!(reply["hasKey"], true);
        assert!(!reply.to_string().contains("fixture-key"));
        let db = storage::open(dir)?;
        let count = || {
            db.query_row("SELECT count(*) FROM credentials", [], |r| {
                r.get::<_, u32>(0)
            })
        };
        image.credential = "second".into();
        let mut invalid = seal("second", &image.scope())?;
        invalid[0] ^= 1;
        image.enabled = true;
        assert!(
            dispatch(
                dir,
                &mut gateway,
                Request::Image(image.clone(), Some(invalid))
            )
            .is_err()
        );
        assert_eq!(count()?, 1);
        assert_eq!(
            Config::load(dir)?.saved_service(dir, &db)?.key,
            "fixture-key"
        );
        image.enabled = false;
        let blob = seal("second", &image.scope())?;
        dispatch(dir, &mut gateway, Request::Image(image.clone(), Some(blob)))?;
        assert_eq!(count()?, 1);
        assert_eq!(Config::load(dir)?.credential, "second");
        image.credential.clear();
        dispatch(dir, &mut gateway, Request::Image(image, None))?;
        assert_eq!(count()?, 0);

        let mut search = search::Settings::default();
        for (provider, id) in [(Provider::Tavily, "first"), (Provider::Exa, "second")] {
            search.provider = provider;
            search.credentials.insert(provider, id.into());
            dispatch(
                dir,
                &mut gateway,
                Request::Search(search.clone(), Some(seal(id, provider.scope())?)),
            )?;
        }
        assert_eq!(count()?, 2);
        search.credentials.remove(&Provider::Tavily);
        dispatch(dir, &mut gateway, Request::Search(search, None))?;
        assert_eq!(count()?, 1);
        assert_eq!(
            search::Settings::load(dir)?.saved_service(dir, &db)?.key,
            "fixture-key"
        );
        Ok(())
    }
}
