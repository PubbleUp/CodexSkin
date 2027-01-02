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
const UPGRADING: &str =
    "旧版网关仍在运行。请完全退出 Codex 并保持 Codex Skin 打开，等待网关显示运行中后再打开 Codex。";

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
pub(crate) struct Client {
    // Empty only during a handoff. Publish the lease after route installation.
    restart_lock: tokio::sync::Mutex<()>,
    startup: std::sync::OnceLock<Result<File, String>>,
}

#[derive(Serialize, Deserialize)]
struct Control {
    #[serde(default)]
    sqlite: bool,
    #[serde(default)]
    animation: bool,
    #[serde(default)]
    chat_timeouts: bool,
    #[serde(default)]
    overview: bool,
    port: u16,
    nonce: String,
    config: PathBuf,
}

impl Control {
    fn compatible(&self) -> bool {
        self.sqlite && self.animation && self.chat_timeouts && self.overview
    }
}

#[derive(Serialize, Deserialize)]
pub(super) enum Request {
    Restart { pid: u64 },
    Overview,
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

fn build_id() -> &'static str {
    use sha2::{Digest, Sha256};
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        let mut digest = Sha256::new();
        std::env::current_exe()
            .and_then(File::open)
            .and_then(|mut file| std::io::copy(&mut file, &mut digest))
            .map(|_| format!("{:x}", digest.finalize()))
            .unwrap_or_default()
    })
}

#[cfg(not(windows))]
async fn stop_legacy(_: &Path, _: u64) -> Result<()> {
    anyhow::bail!("此版本需先完全退出 Codex 和 Codex Skin，再启动新版客户端")
}

#[cfg(windows)]
async fn stop_legacy(dir: &Path, pid: u64) -> Result<()> {
    let control: Control = serde_json::from_slice(&fs::read(dir.join(CONTROL))?)?;
    ensure!(
        control.config == config_path()? && control.compatible(),
        "无法核实旧网关配置"
    );
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.creation_flags(0x08000000).kill_on_drop(true)
        .env("SKIN_GATEWAY_PID", pid.to_string())
        .env("SKIN_GATEWAY_PORT", control.port.to_string())
        .env("SKIN_GATEWAY_DIR", dir)
        .args(["-NoProfile", "-NonInteractive", "-Command", r#"
$ErrorActionPreference = 'Stop'
$id = [int]$env:SKIN_GATEWAY_PID
$p = Get-Process -Id $id
$null = $p.Handle
$worker = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
$pattern = '\s--gateway-worker\s+"?' + [regex]::Escape($env:SKIN_GATEWAY_DIR) + '"?\s*$'
if ($worker.CommandLine -notmatch $pattern -or $p.HasExited) { exit 1 }
$listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ([int]$env:SKIN_GATEWAY_PORT) -State Listen
if ($listener.OwningProcess -ne $id) { exit 1 }
[Console]::WriteLine('ready')
if ([Console]::ReadLine() -ne 'stop' -or $p.HasExited) { exit 1 }
$p.Kill()
"#]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    timeout(Duration::from_secs(12), async {
        use tokio::io::AsyncBufReadExt;
        let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
        ensure!(
            lines.next_line().await?.as_deref() == Some("ready"),
            "旧网关进程核验失败，未执行重启"
        );
        let latest = call(dir, Request::Overview).await?;
        ensure!(
            latest["route"]["pid"] == pid
                && latest["activity"]["inFlight"] == 0
                && latest["state"] == "active",
            "网关忙碌或状态已变化，请稍后重试"
        );
        child.stdin.take().unwrap().write_all(b"stop\r\n").await?;
        ensure!(child.wait().await?.success(), "旧网关未能退出");
        Ok(())
    })
    .await
    .context("旧网关重启超时")?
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

async fn authenticate(socket: &mut TcpStream, info: &Control) -> Result<()> {
    ensure!(
        info.config == config_path()?,
        "后台网关使用了不同的 CODEX_HOME"
    );
    send(socket, &info.nonce).await?;
    ensure!(receive::<bool>(socket).await?, "本地网关验证失败");
    Ok(())
}

async fn exchange(socket: &mut TcpStream, request: Request) -> Result<Value> {
    send(socket, &request).await?;
    receive::<Reply>(socket).await?.map_err(anyhow::Error::msg)
}

// Older workers understand Status. Never launch, resume or mutate one while
// waiting for it to release the route, and never hold the UI lease here.
async fn legacy_status(dir: &Path, search: bool) -> Option<Value> {
    timeout(Duration::from_secs(1), async {
        if acquire(dir, OWNER).ok()?.is_some() {
            return None;
        }
        let info: Control = serde_json::from_slice(&fs::read(dir.join(CONTROL)).ok()?).ok()?;
        if info.compatible()
            || !info.sqlite
            || !info.animation
            || info.config != config_path().ok()?
        {
            return None;
        }
        let mut socket = TcpStream::connect(("127.0.0.1", info.port)).await.ok()?;
        authenticate(&mut socket, &info).await.ok()?;
        let value = exchange(&mut socket, Request::Status { search })
            .await
            .ok()?;
        value["running"].as_bool()?;
        Some(value)
    })
    .await
    .ok()
    .flatten()
}

async fn connect(dir: &Path, allow_launch: bool) -> Result<TcpStream> {
    let mut started = false;
    let attempts = if allow_launch { 100 } else { 1 };
    for _ in 0..attempts {
        if let Some(lock) = acquire(dir, OWNER)? {
            drop(lock);
            if !allow_launch {
                break;
            }
            if !started {
                launch(dir)?;
                started = true;
            }
        } else if let Ok(bytes) = fs::read(dir.join(CONTROL))
            && let Ok(info) = serde_json::from_slice::<Control>(&bytes)
            && let Ok(mut socket) = TcpStream::connect(("127.0.0.1", info.port)).await
        {
            ensure!(info.compatible(), UPGRADING);
            authenticate(&mut socket, &info).await?;
            return Ok(socket);
        }
        sleep(Duration::from_millis(60)).await;
    }
    anyhow::bail!("本地网关未就绪，请检查配置后重试")
}

async fn call(dir: &Path, request: Request) -> Result<Value> {
    let allow_launch = !matches!(request, Request::Overview);
    let mut socket = timeout(Duration::from_secs(8), connect(dir, allow_launch)).await??;
    timeout(Duration::from_secs(15), exchange(&mut socket, request)).await?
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
    let dir = &state.dir;
    let client = &state.gateway;
    if state.isolated {
        let _ = client.startup.set(Err("隔离模式下无法连接网关".into()));
        return;
    }
    match tauri::async_runtime::block_on(prepare(dir)) {
        Ok(Some(file)) => tauri::async_runtime::block_on(client.activate(dir, file)),
        Err(e) => {
            let _ = client.startup.set(Err(e.to_string()));
        }
        Ok(None) => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<Store>();
                loop {
                    sleep(Duration::from_secs(1)).await;
                    if let Ok(Some(file)) = claim_ui(&state.dir) {
                        state.gateway.activate(&state.dir, file).await;
                        break;
                    }
                }
            });
        }
    }
}

impl Client {
    async fn activate(&self, dir: &Path, file: File) {
        if needed(dir) {
            // Keep the lease even on failure so settings can retry or fix it.
            let _ = resume(dir).await;
        }
        let _ = self.startup.set(Ok(file));
    }

    // A Skin-managed restart must leave the desktop closed long enough for
    // the previous worker to observe its exit and restore the original route.
    pub(crate) async fn wait_for_handoff(&self) -> Result<()> {
        timeout(Duration::from_secs(15), async {
            while self.startup.get().is_none() {
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .context("网关仍在交接，请在「网关配置」确认运行中后再启动 Codex")
    }

    pub(super) async fn restart(&self, dir: &Path, pid: u64) -> Result<Value> {
        let _guard = self.restart_lock.try_lock().context("网关正在重启")?;
        ensure!(
            matches!(self.startup.get(), Some(Ok(_))),
            "网关尚未完成交接"
        );
        let old = call(dir, Request::Overview).await?;
        ensure!(
            old["state"] == "active" && old["route"]["pid"] == pid,
            "网关状态已变化，请刷新后重试"
        );
        ensure!(
            old["activity"]["inFlight"] == 0,
            "仍有请求进行中，请稍后重试"
        );
        if old["worker"]["restart"] == true {
            call(dir, Request::Restart { pid }).await?;
        } else {
            stop_legacy(dir, pid).await?;
        }
        timeout(Duration::from_secs(6), async {
            loop {
                if acquire(dir, OWNER)?.is_some() {
                    break;
                }
                if let Ok(next) = call(dir, Request::Overview).await
                    && next["route"]["pid"].as_u64().is_some_and(|id| id != pid)
                {
                    break;
                }
                sleep(Duration::from_millis(80)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await
        .context("等待旧网关退出超时")??;
        resume(dir).await?;
        let next = self.overview(dir).await?;
        ensure!(
            next["state"] == "active"
                && next["route"]["pid"].as_u64().is_some_and(|id| id != pid)
                && next["worker"]["current"] == true
                && (!old["imageEnabled"].as_bool().unwrap_or(false) || next["image"].is_object())
                && (!old["searchEnabled"].as_bool().unwrap_or(false) || next["search"].is_object()),
            "新网关未通过运行检查，请检查扩展设置"
        );
        ensure!(
            next["route"]["local"] == old["route"]["local"],
            "网关地址已变更，请重新启动 Codex"
        );
        Ok(next)
    }

    // Reading the overview must never launch a worker or install a route.
    pub(super) async fn overview(&self, dir: &Path) -> Result<Value> {
        match self.startup.get() {
            None => {
                let mut view = overview::snapshot(dir, None)?;
                let image = if view["imageEnabled"] == true {
                    legacy_status(dir, false).await
                } else {
                    None
                };
                let search = if view["searchEnabled"] == true {
                    legacy_status(dir, true).await
                } else {
                    None
                };
                overview::handoff(dir, &mut view, image, search);
                return Ok(view);
            }
            Some(Ok(_)) if dir.join(CONTROL).is_file() => {
                if let Ok(Ok(value)) =
                    timeout(Duration::from_secs(3), call(dir, Request::Overview)).await
                {
                    let mut value = value;
                    let current = value["worker"]["build"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && id == build_id());
                    value["worker"]["current"] = json!(current);
                    value["worker"]["clientVersion"] = json!(env!("CARGO_PKG_VERSION"));
                    return Ok(value);
                }
            }
            _ => {}
        }
        overview::snapshot(dir, None)
    }

    pub(super) async fn status(
        &self,
        dir: &Path,
        search: bool,
        isolated: bool,
        enabled: bool,
    ) -> Result<Value> {
        let mut g = Gateway::default();
        if isolated {
            return status(dir, &g, search);
        }
        let Some(startup) = self.startup.get() else {
            let mut view = status(dir, &g, search)?;
            view["pendingUpgrade"] = json!(true);
            view["error"] = json!("");
            if enabled {
                if let Some(reply) = legacy_status(dir, search).await {
                    view["running"] = reply["running"].clone();
                    for field in ["chatSeen", "imageCount", "lastImage", "count", "last"] {
                        if let Some(value) = reply.get(field) {
                            view[field] = value.clone();
                        }
                    }
                } else {
                    view["statusUnknown"] = json!(true);
                }
            }
            return Ok(view);
        };
        if enabled {
            let _guard = self.restart_lock.try_lock().context("网关正在重启")?;
            let error = match startup {
                Err(e) => e.clone(),
                Ok(_) => match call(dir, Request::Status { search }).await {
                    Ok(reply) => return Ok(reply),
                    Err(e) => e.to_string(),
                },
            };
            g.error = error.clone();
            g.search_error = error;
        }
        status(dir, &g, search)
    }

    pub(super) async fn apply(&self, dir: &Path, request: Request) -> Result<Value> {
        match self.startup.get() {
            None => anyhow::bail!(UPGRADING),
            Some(Err(e)) => anyhow::bail!("{e}"),
            Some(Ok(_)) => {}
        }
        let _guard = self.restart_lock.try_lock().context("网关正在重启")?;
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
    if matches!(request, Request::Overview) {
        let started = worker_started();
        let mut value = overview::snapshot(dir, Some(g))?;
        value["worker"] = json!({"restart":true,"version":env!("CARGO_PKG_VERSION"),
            "build":build_id(),"started":started});
        return Ok(value);
    }
    if let Request::Restart { pid } = &request {
        ensure!(*pid == u64::from(std::process::id()), "网关进程已变更");
        let running = g.running.as_ref().context("网关未运行")?;
        let mut services = running.target.lock().unwrap();
        ensure!(
            running.monitor.lock().unwrap().in_flight == 0
                && services
                    .image
                    .as_ref()
                    .is_none_or(|s| Arc::strong_count(s) == 1)
                && services
                    .search
                    .as_ref()
                    .is_none_or(|s| Arc::strong_count(s) == 1),
            "仍有请求进行中，请稍后重试"
        );
        *services = Services::default();
        g.restarting = true;
        return Ok(json!(true));
    }
    if let Request::Status { search } = &request {
        return status(dir, g, *search);
    }
    let mut db = storage::open(dir)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let previous = g.services();
    let mut next = previous.clone();
    let search = match request {
        Request::Restart { .. } | Request::Status { .. } | Request::Overview => unreachable!(),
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

fn worker_started() -> u64 {
    static START: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *START.get_or_init(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    })
}

pub fn worker() -> Result<()> {
    worker_started();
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
                chat_timeouts: true,
                overview: true,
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
                    if gateway.restarting {
                        // Keep the recovery journal and preferred endpoint for the next worker.
                        return;
                    }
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
                sqlite: true,
                animation: true,
                chat_timeouts: true,
                overview: true,
                port: listener.local_addr()?.port(),
                nonce: "fixture".into(),
                config: config.clone(),
            };
            settings::atomic_write(&dir.join(CONTROL), &serde_json::to_vec(&info)?)?;
            let server = async {
                loop {
                    let (socket, _) = listener.accept().await.unwrap();
                    handle(&dir, &mut gateway, &info.nonce, socket)
                        .await
                        .unwrap();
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
    fn read_only_handoff_waits_for_the_new_route() -> Result<()> {
        let Some(root) = std::env::var_os("SKIN_WORKER_FIXTURE") else {
            let temp = tempfile::tempdir()?;
            let status = Command::new(std::env::current_exe()?)
                .args(["--exact", "image_gateway::background::lifecycle::read_only_handoff_waits_for_the_new_route"])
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
        fs::write(
            &config,
            "openai_base_url = 'http://127.0.0.1:5000/private-relay/v1'\n",
        )?;
        tokio::runtime::Runtime::new()?.block_on(async {
            let owner = acquire(&dir, OWNER)?.unwrap();
            let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
            let mut control = json!({
                "sqlite":true, "animation":true, "config":config,
                "port":listener.local_addr()?.port(), "nonce":"private-nonce"
            });
            let mut gateway = Gateway::default();
            let image = Config {
                enabled: true,
                base_url: "https://example.org/private-image/v1".into(),
                credential: "fixture".into(),
                ..Default::default()
            };
            let blob = vault::seal(&dir, "fixture", &image.scope(), "private-key")?;
            dispatch(&dir, &mut gateway, Request::Image(image, Some(blob)))?;
            let before = fs::read(&config)?;
            let local = gateway.running.as_ref().unwrap().route.local.clone();
            fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
            let client = Client::default();
            assert!(claim_ui(&dir)?.is_none());
            let checks = async {
                let view = client.overview(&dir).await?;
                assert_eq!(view["state"], "legacy");
                assert_eq!(
                    view["route"]["upstream"],
                    "http://127.0.0.1:5000/********/v1"
                );
                assert_eq!(view["image"]["endpoint"], "https://example.org/********/v1");
                assert!(!view.to_string().contains("private-"));
                assert!(!view.to_string().contains(&local));
                assert!(view["timeouts"].is_null() && view["activity"].is_null());
                let image = client.status(&dir, false, false, true).await?;
                assert_eq!(image["running"], true);
                assert_eq!(image["pendingUpgrade"], true);
                assert_eq!(image["error"], "");
                let search = client.status(&dir, true, false, false).await?;
                assert_eq!(search["pendingUpgrade"], true);
                assert!(
                    client
                        .apply(&dir, Request::Image(Config::default(), None))
                        .await
                        .is_err()
                );
                assert!(acquire(&dir, UI)?.is_some());
                assert_eq!(fs::read(&config)?, before);
                Ok::<_, anyhow::Error>(())
            };
            let server = async {
                for _ in 0..2 {
                    let (mut socket, _) = listener.accept().await?;
                    assert_eq!(receive::<String>(&mut socket).await?, "private-nonce");
                    send(&mut socket, &true).await?;
                    assert!(matches!(
                        receive::<Request>(&mut socket).await?,
                        Request::Status { search: false }
                    ));
                    let reply: Reply = Ok(status(&dir, &gateway, false)?);
                    send(&mut socket, &reply).await?;
                }
                Ok::<_, anyhow::Error>(())
            };
            timeout(Duration::from_secs(4), async {
                tokio::try_join!(checks, server)
            })
            .await??;
            // Stale journals, unknown protocols and other CODEX_HOMEs cannot
            // be used as evidence that this configuration is in service.
            fs::write(&config, "model = 'other'\n")?;
            let mut view = overview::snapshot(&dir, None)?;
            overview::handoff(&dir, &mut view, Some(json!({"running": true})), None);
            assert_eq!(view["state"], "handoff");
            assert!(view["route"].is_null());
            fs::write(&config, &before)?;
            control["config"] = json!(dir.join("other.toml"));
            fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
            assert_eq!(client.overview(&dir).await?["state"], "handoff");
            control["config"] = json!(config);
            control["animation"] = json!(false);
            fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
            assert_eq!(client.overview(&dir).await?["state"], "handoff");
            assert_eq!(
                client.status(&dir, false, false, true).await?["statusUnknown"],
                true
            );
            assert!(
                timeout(Duration::from_millis(20), client.wait_for_handoff())
                    .await
                    .is_err()
            );
            gateway.stop(&dir)?;
            drop(owner);
            let lease = claim_ui(&dir)?.unwrap();
            let _owner = acquire(&dir, OWNER)?.unwrap();
            control["animation"] = json!(true);
            control["chat_timeouts"] = json!(true);
            control["overview"] = json!(true);
            fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
            let mut gateway = load_gateway(&dir);
            let server = async {
                loop {
                    let (socket, _) = listener.accept().await.unwrap();
                    handle(&dir, &mut gateway, "private-nonce", socket)
                        .await
                        .unwrap();
                }
            };
            let check = async {
                client.activate(&dir, lease).await;
                client.wait_for_handoff().await?;
                let view = client.overview(&dir).await?;
                assert_eq!(view["state"], "active");
                assert_eq!(view["timeouts"]["first"], 90);
                let image = client.status(&dir, false, false, true).await?;
                assert!(image["pendingUpgrade"].is_null());
                assert_eq!(image["running"], true);
                Ok::<_, anyhow::Error>(())
            };
            tokio::select! {
                result = timeout(Duration::from_secs(5), check) => result??,
                _ = server => unreachable!(),
            }
            gateway.stop(&dir)?;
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
                chat_timeouts: true,
                overview: true,
                port: listener.local_addr()?.port(),
                nonce: uuid::Uuid::new_v4().to_string(),
                config: config_path()?,
            };
            let mut gateway = Gateway::default();
            gateway.stop(&dir)?;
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
        let exe = std::env::current_exe()?;
        let spawn_worker = || {
            tokio::process::Command::new(&exe)
                .args([
                    "--exact",
                    "image_gateway::background::lifecycle::worker_fixture",
                ])
                .env("SKIN_WORKER_FIXTURE", dir)
                .env("CODEX_HOME", dir)
                .env("NO_PROXY", "localhost,127.0.0.1")
                .kill_on_drop(true)
                .spawn()
        };
        let mut child = spawn_worker()?;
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
        let control: Control = serde_json::from_slice(&fs::read(dir.join(CONTROL))?)?;
        let mut busy = TcpStream::connect(("127.0.0.1", control.port)).await?;
        send(&mut busy, &control.nonce).await?;
        assert!(receive::<bool>(&mut busy).await?);
        let attempt = exchange(
            &mut busy,
            Request::Restart {
                pid: child.id().unwrap().into(),
            },
        )
        .await;
        assert!(attempt.unwrap_err().to_string().contains("进行中"));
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
        let mut socket = TcpStream::connect(("127.0.0.1", info.port)).await?;
        send(&mut socket, &info.nonce).await?;
        assert!(receive::<bool>(&mut socket).await?);
        send(&mut socket, &Request::Overview).await?;
        let summary = receive::<Reply>(&mut socket).await?.unwrap();
        assert_eq!(summary["state"], "active");
        assert_eq!(summary["worker"]["restart"], true);
        assert_eq!(summary["worker"]["build"], build_id());
        assert_eq!(summary["activity"]["requests"], 1);
        assert_eq!(summary["activity"]["last"]["status"], 200);
        assert_eq!(summary["timeouts"]["first"], 90);
        assert!(!summary.to_string().contains(route.local_token().unwrap()));
        assert_eq!(fs::read_to_string(&config)?, active);
        let mut socket = TcpStream::connect(("127.0.0.1", info.port)).await?;
        send(&mut socket, &info.nonce).await?;
        assert!(receive::<bool>(&mut socket).await?);
        let first_pid = child.id().unwrap();
        assert_eq!(
            exchange(
                &mut socket,
                Request::Restart {
                    pid: first_pid.into()
                }
            )
            .await?,
            true
        );
        assert!(
            timeout(Duration::from_secs(5), child.wait())
                .await??
                .success()
        );
        fs::remove_file(dir.join(CONTROL))?;
        let mut child = spawn_worker()?;
        wait_for(dir.join(CONTROL)).await?;
        assert_ne!(child.id(), Some(first_pid));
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
        assert!(claim_ui(dir)?.is_none());
        assert!(acquire(dir, UI)?.is_some());
        control["chat_timeouts"] = json!(true);
        fs::write(dir.join(CONTROL), serde_json::to_vec(&control)?)?;
        assert!(claim_ui(dir)?.is_none());
        control["overview"] = json!(true);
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
        assert!(
            key_display(
                dir,
                &json!({"service":"search","target":"Exa","reveal":true})
            )
            .is_err()
        );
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
