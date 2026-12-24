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
    lease: Option<File>,
    startup_error: String,
}

#[derive(Serialize, Deserialize)]
struct Control {
    port: u16,
    nonce: String,
    config: PathBuf,
}

#[derive(Serialize, Deserialize)]
pub(super) enum Request {
    Status { search: bool },
    Image(Config),
    Search(search::Settings),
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

pub fn init(app: &tauri::AppHandle) {
    let state = app.state::<Store>();
    let mut client = Client::default();
    if !state.isolated {
        let dir = &state.dir;
        match acquire(dir, UI) {
            Ok(Some(file)) => client.lease = Some(file),
            _ => client.startup_error = "无法获取本地网关控制权".into(),
        }
        if client.lease.is_some() && needed(dir) {
            // Finish installing the route before the desktop auto-launch.
            if let Err(e) =
                tauri::async_runtime::block_on(call(dir, Request::Status { search: false }))
            {
                client.startup_error = e.to_string();
            }
        }
    }
    app.manage(client);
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
        if !isolated {
            let error = if self.lease.is_none() {
                self.startup_error.clone()
            } else if enabled || dir.join(route::JOURNAL).exists() || !self.startup_error.is_empty()
            {
                match call(dir, Request::Status { search }).await {
                    Ok(reply) => return Ok(reply),
                    Err(e) => e.to_string(),
                }
            } else {
                String::new()
            };
            g.error = error.clone();
            g.search_error = error;
        }
        status(dir, &g, search)
    }

    pub(super) async fn apply(&self, dir: &Path, request: Request) -> Result<Value> {
        ensure!(self.lease.is_some(), "无法获取本地网关控制权");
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
    let mut next = g.services();
    let (search, name, settings, old) = match request {
        Request::Status { search } => return status(dir, g, search),
        Request::Image(cfg) => {
            next.image = cfg
                .enabled
                .then(|| cfg.service(""))
                .transpose()?
                .map(Arc::new);
            (
                false,
                PREFS,
                serde_json::to_vec(&cfg)?,
                serde_json::to_vec(&Config::load(dir)?)?,
            )
        }
        Request::Search(cfg) => {
            next.search = cfg
                .enabled
                .then(|| cfg.service(""))
                .transpose()?
                .map(Arc::new);
            (
                true,
                search::FILE,
                serde_json::to_vec(&cfg)?,
                serde_json::to_vec(&search::Settings::load(dir)?)?,
            )
        }
    };
    let file = dir.join(name);
    settings::atomic_write(&file, &settings)?;
    if let Err(e) = g.update(dir, next) {
        settings::atomic_write(&file, &old)?;
        return Err(e);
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
        let file = dir.join("settings.json");
        let prefs = if file.try_exists()? {
            serde_json::from_slice(&fs::read(file)?)?
        } else {
            crate::Prefs::default()
        };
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

async fn serve(dir: &Path, gateway: &mut Gateway, listener: TcpListener, nonce: &str) {
    let mut absent = false;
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
                if !matches!(acquire(dir, UI), Ok(Some(_))) {
                    absent = false;
                    continue;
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
