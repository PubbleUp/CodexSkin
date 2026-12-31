use crate::*;
use objc2::rc::Retained;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;
use std::{
    process::Command,
    time::{Instant, SystemTime},
};

const HOSTS: [&str; 2] = ["Codex", "ChatGPT"];

fn resolve(configured: &str, applications: &Path) -> anyhow::Result<PathBuf> {
    let path = Path::new(configured.trim());
    for name in HOSTS {
        let bundle = format!("{name}.app");
        let binary = Path::new("Contents/MacOS").join(name);
        let exe = if path.as_os_str().is_empty() {
            applications.join(bundle).join(binary)
        } else if path.ends_with(&bundle) {
            path.join(binary)
        } else if path.file_name().is_some_and(|file| file == name) {
            path.to_owned()
        } else {
            continue;
        };
        if exe.is_absolute() && exe.is_file() {
            return Ok(exe);
        }
    }
    bail!("未找到 Codex 或 ChatGPT，请检查应用路径（.app 或可执行文件的绝对路径）")
}

pub(crate) fn running() -> anyhow::Result<Option<Retained<NSRunningApplication>>> {
    let mut apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(
        &NSString::from_str("com.openai.codex"),
    )
    .to_vec();
    apps.retain(|app| !app.isTerminated());
    ensure!(
        apps.len() <= 1,
        "检测到多个 Codex 实例，请只保留一个窗口再试"
    );
    Ok(apps.pop())
}

fn port_from_args(args: &str) -> anyhow::Result<Option<u16>> {
    let mut words = args.split_whitespace();
    let mut port = None;
    while let Some(word) = words.next() {
        ensure!(
            !word.starts_with("--user-data-dir")
                && !word.starts_with("--type=")
                && !word.starts_with("--remote-debugging-pipe"),
            "请从 Codex Skin 重新启动此实例"
        );
        if word.starts_with("--remote-debugging-port") {
            let value = if word == "--remote-debugging-port" {
                words.next()
            } else {
                word.strip_prefix("--remote-debugging-port=")
            };
            ensure!(port.is_none(), "发现重复的连接参数，请从 Codex Skin 重新启动");
            port = Some(
                value
                    .and_then(|s| s.parse::<u16>().ok())
                    .filter(|p| *p >= 1024)
                    .context("请从 Codex Skin 重新启动此实例")?,
            );
        }
    }
    Ok(port)
}

struct Instance {
    app: Retained<NSRunningApplication>,
    exe: PathBuf,
    port: Option<u16>,
}

fn inspect(pref: &Prefs) -> anyhow::Result<Option<Instance>> {
    let Some(app) = running()? else {
        return Ok(None);
    };
    let pid = app.processIdentifier();
    ensure!(pid > 0 && app.isFinishedLaunching(), "正在等待 Codex 启动");
    let path = app
        .executableURL()
        .and_then(|url| url.path())
        .context("无法确定 Codex 路径")?;
    let exe = resolve(&path.to_string(), Path::new("/Applications"))?;
    if !pref.executable.trim().is_empty() {
        ensure!(
            resolve(&pref.executable, Path::new("/Applications"))?.canonicalize()?
                == exe.canonicalize()?,
            "运行中的 Codex 与所选路径不符，请核对路径"
        );
    }
    let output = Command::new("/bin/ps")
        .args(["-ww", "-p", &pid.to_string(), "-o", "args="])
        .output()?;
    let args = std::str::from_utf8(&output.stdout)?.trim();
    ensure!(
        output.status.success() && args.starts_with(&path.to_string()) && !app.isTerminated(),
        "无法确认 Codex 启动参数，稍后重试"
    );
    Ok(Some(Instance {
        app,
        exe,
        port: port_from_args(args)?,
    }))
}

fn available(port: u16) -> anyhow::Result<()> {
    ensure!(port >= 1024, "连接设置无效");
    ensure!(
        std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).is_ok(),
        "本机连接暂不可用，请关闭冲突的应用后重试"
    );
    Ok(())
}

// Never read the contents of conversations. Older sessions may still be active.
fn recent_write(dir: &Path, depth: u8) -> std::io::Result<bool> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_dir() && depth > 0 && recent_write(&entry.path(), depth - 1)? {
            return Ok(true);
        }
        if kind.is_file()
            && entry.path().extension().is_some_and(|ext| ext == "jsonl")
            && entry.metadata()?.modified()?.elapsed().unwrap_or_default() < Duration::from_secs(20)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn active() -> anyhow::Result<bool> {
    let home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|dir| dir.join(".codex")))
        .context("无法定位会话目录")?;
    ensure!(home.is_absolute(), "无法定位会话目录");
    let dir = home.join("sessions");
    Ok(dir.try_exists()? && recent_write(&dir, 3)?)
}

#[derive(Default)]
pub struct Watcher {
    pub stopping: bool,
    pub restart_pid: Option<i32>,
    candidate: Option<(i32, u16, SystemTime)>,
    last_check: Option<SystemTime>,
    attempted: Option<i32>,
    manual_pid: Option<i32>,
    attempts: Vec<Instant>,
}

impl Watcher {
    fn ready(&mut self, pid: i32, port: u16, now: SystemTime) -> Result<(), &'static str> {
        if self.manual_pid == Some(pid) {
            return Err("此实例已切换为手动接管，点击「重启并接管」继续");
        }
        if self.attempted == Some(pid) {
            return Err("本次自动重启未完成，请手动重试");
        }
        self.attempts
            .retain(|t| t.elapsed() < Duration::from_secs(3600));
        if self.attempts.len() >= 6 {
            return Err("一小时内自动重启已达 6 次，已暂停自动重启");
        }
        if self.last_check.replace(now).is_some_and(|last| {
            now.duration_since(last).unwrap_or_default() > Duration::from_secs(30)
        }) {
            self.candidate = None;
        }
        let since = match self.candidate {
            Some((id, p, start)) if id == pid && p == port => start,
            _ => {
                self.candidate = Some((pid, port, now));
                now
            }
        };
        if now.duration_since(since).unwrap_or_default() < Duration::from_secs(20) {
            return Err("检测到普通启动的 Codex，正在等待自动重启接管");
        }
        Ok(())
    }

    pub async fn discover(
        &mut self,
        http: &reqwest::Client,
        pref: &Prefs,
    ) -> anyhow::Result<(u16, Vec<Value>)> {
        self.restart_pid = None;
        let Some(instance) = inspect(pref)? else {
            self.candidate = None;
            bail!("等待 Codex 启动");
        };
        if let Some(port) = instance.port {
            self.candidate = None;
            ensure!(port != pref.port, "正在等待 Codex 就绪");
            let pages = connection::targets(http, port)
                .await
                .context("正在等待 Codex 就绪")?;
            return Ok((port, pages));
        }
        available(pref.port)?;
        self.restart_pid = Some(instance.app.processIdentifier());
        bail!("Codex 已运行，需重启一次以建立连接")
    }
}

fn app_bundle(exe: &Path) -> Option<&Path> {
    let macos = exe.parent()?;
    let bundle = macos.parent()?.parent()?;
    (macos.ends_with("Contents/MacOS") && bundle.extension()? == "app").then_some(bundle)
}

// Show the same target as automatic connection, without pinning it in preferences.
pub(crate) fn detect_codex() -> Option<PathBuf> {
    let applications = Path::new("/Applications");
    let exe = match running().ok()? {
        Some(app) => resolve(&app.executableURL()?.path()?.to_string(), applications),
        None => resolve("", applications),
    }
    .ok()?;
    Some(app_bundle(&exe).unwrap_or(&exe).to_owned())
}

async fn launch(exe: &Path, port: u16, http: &reqwest::Client) -> anyhow::Result<()> {
    available(port)?;
    ensure!(running()?.is_none(), "Codex 已重新启动，正在检查连接");
    let port_arg = format!("--remote-debugging-port={port}");
    let args = ["--remote-debugging-address=127.0.0.1", &port_arg];
    let resolved = exe.canonicalize()?;
    if let Some(bundle) = app_bundle(exe).or_else(|| app_bundle(&resolved)) {
        // LaunchServices gives the host its own privacy attribution. Spawning the
        // bundle executable directly makes macOS ask Skin for the host's access.
        let output = tokio::process::Command::new("/usr/bin/open")
            .arg("-a")
            .arg(bundle)
            .arg("--args")
            .args(args)
            .output()
            .await
            .with_context(|| format!("无法启动 {}", bundle.display()))?;
        ensure!(
            output.status.success(),
            "无法启动 {}：{}",
            bundle.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        );
    } else {
        // Explicit standalone executables have no application bundle to open.
        let mut child = Command::new(exe)
            .args(args)
            .spawn()
            .with_context(|| format!("无法启动 {}", exe.display()))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if connection::targets(http, port)
                .await
                .is_ok_and(|pages| pages.iter().any(connection::eligible))
            {
                break;
            }
        }
    })
    .await
    .context("启动后尚未找到 Codex 窗口，请重新打开 Codex")
}

pub async fn tray_target(_: &Prefs) -> anyhow::Result<Option<String>> {
    Ok(running()?.map(|app| app.processIdentifier().to_string()))
}

pub async fn tray_launch(
    state: &Store,
    pref: &Prefs,
    target: Option<&str>,
    host: &mut Watcher,
) -> anyhow::Result<()> {
    match target {
        Some(pid) => restart(state, pref, pid.parse()?, Restart::Tray, host).await,
        None => {
            ensure!(running()?.is_none(), "Codex 已启动，请重新确认");
            state.gateway.wait_for_handoff().await?;
            connect(&state.http, pref).await
        }
    }
}

#[derive(PartialEq)]
enum Restart {
    Automatic,
    Takeover,
    Tray,
}

async fn restart(
    state: &Store,
    pref: &Prefs,
    pid: i32,
    mode: Restart,
    host: &mut Watcher,
) -> anyhow::Result<()> {
    let instance = inspect(pref)?.context("Codex 已退出")?;
    ensure!(
        instance.app.processIdentifier() == pid
            && (instance.port.is_none() || mode == Restart::Tray),
        "Codex 实例已变化，请重试"
    );
    let automatic = mode == Restart::Automatic;
    if automatic {
        ensure!(
            !active().context("无法判断会话活动，请手动接管")?,
            "近期有会话活动，等待空闲后自动重启"
        );
    }
    // The instance being restarted may still hold its own connection port.
    // launch() checks it again after the application has exited.
    if instance.port != Some(pref.port) {
        available(pref.port)?;
    }
    {
        let current = state.prefs.lock().unwrap();
        ensure!(
            current.port == pref.port
                && current.executable == pref.executable
                && (!automatic || (current.takeover && current.auto_restart)),
            "接管设置已变化"
        );
        host.attempted = Some(pid);
        if automatic {
            host.attempts.push(Instant::now());
        }
        ensure!(
            !instance.app.isTerminated() && instance.app.terminate(),
            "Codex 拒绝退出，请手动重试"
        );
    }
    tokio::time::timeout(Duration::from_secs(15), async {
        while !instance.app.isTerminated() {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .context("Codex 尚未退出，请检查是否有待确认的操作")?;
    state.gateway.wait_for_handoff().await?;
    launch(&instance.exe, pref.port, &state.http).await
}

pub async fn start(
    app: &AppHandle,
    state: &Store,
    restart_pid: Option<i64>,
) -> anyhow::Result<Value> {
    let mut monitor = state.monitor.lock().await;
    ensure!(!state.isolated && !monitor.host.stopping, "接管已暂停");
    let pref = state.prefs.lock().unwrap().clone();
    let report = monitor.sync(app, state, true, false).await;
    if report["total"].as_u64().unwrap_or_default() > 0 {
        return Ok(report);
    }
    if let Some(pid) = restart_pid {
        let pid = i32::try_from(pid)?;
        ensure!(
            monitor.host.restart_pid == Some(pid),
            "Codex 实例已变化，请重新检查连接"
        );
        restart(state, &pref, pid, Restart::Takeover, &mut monitor.host).await?;
    } else if monitor.host.restart_pid.is_some() {
        // A pending or declined manual confirmation must not race the background restart.
        monitor.host.manual_pid = monitor.host.restart_pid;
        return Ok(report);
    } else {
        state.gateway.wait_for_handoff().await?;
        connect(&state.http, &pref).await?;
    }
    Ok(monitor.sync(app, state, true, false).await)
}

pub async fn poll(
    app: &AppHandle,
    state: &Store,
    monitor: &mut connection::Monitor,
    startup: bool,
) -> Value {
    let pref = state.prefs.lock().unwrap().clone();
    let mut report = monitor.sync(app, state, false, false).await;
    let host = &mut monitor.host;
    if host.restart_pid.is_none() {
        host.candidate = None;
    }
    if state.isolated || host.stopping || report["total"] != 0 {
        return report;
    }
    let result = if let Some(pid) = host.restart_pid {
        if !pref.takeover || !pref.auto_restart {
            host.candidate = None;
            host.manual_pid = None;
            return report;
        }
        if let Err(message) = host.ready(pid, pref.port, SystemTime::now()) {
            report["error"] = json!(message);
            return report;
        }
        restart(state, &pref, pid, Restart::Automatic, host).await
    } else if startup && pref.launch_host {
        match state.gateway.wait_for_handoff().await {
            Ok(()) => connect(&state.http, &pref).await,
            Err(e) => Err(e),
        }
    } else {
        return report;
    };
    if let Err(e) = result {
        report["error"] = json!(e.to_string());
        return report;
    }
    monitor.sync(app, state, false, false).await
}

async fn connect(http: &reqwest::Client, pref: &Prefs) -> anyhow::Result<()> {
    let port = pref.port;
    ensure!(port >= 1024, "连接设置无效");
    if let Ok(pages) = connection::targets(http, port).await {
        ensure!(
            pages.iter().any(connection::eligible),
            "本机连接已被占用，请检查 Codex 窗口"
        );
        return Ok(());
    }
    available(port)?;
    ensure!(running()?.is_none(), "Codex 已运行，请检查连接状态");
    let exe = resolve(&pref.executable, Path::new("/Applications"))?;
    launch(&exe, port, http).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Write};

    #[test]
    fn existing_settings_do_not_opt_in_to_restart() {
        let prefs: Prefs = serde_json::from_str(r#"{"takeover":true,"launch_host":true}"#).unwrap();
        assert!(prefs.takeover && !prefs.auto_restart);
    }

    #[test]
    fn ordinary_launch_and_managed_instances_are_distinct() {
        assert_eq!(
            port_from_args("/Applications/ChatGPT.app/Contents/MacOS/ChatGPT").unwrap(),
            None
        );
        for args in [
            "Codex --remote-debugging-port 9432",
            "Codex --remote-debugging-port=9432",
        ] {
            assert_eq!(port_from_args(args).unwrap(), Some(9432));
        }
        for args in [
            "Codex --remote-debugging-port=0",
            "Codex --user-data-dir=/tmp/test",
            "Codex --type=renderer",
            "Codex --remote-debugging-port=9200 --remote-debugging-port=9201",
        ] {
            assert!(port_from_args(args).is_err());
        }
    }

    #[test]
    fn restart_requires_a_stable_instance_and_stops_after_failure_or_sleep() {
        let mut watcher = Watcher::default();
        let start = SystemTime::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        assert!(watcher.ready(10, 9229, at(0)).is_err());
        assert!(watcher.ready(10, 9229, at(19)).is_err());
        assert!(watcher.ready(11, 9229, at(20)).is_err());
        assert!(watcher.ready(11, 9229, at(40)).is_ok());
        assert!(watcher.ready(11, 9229, at(90)).is_err());
        assert!(watcher.ready(11, 9229, at(110)).is_ok());
        watcher.attempted = Some(11);
        assert!(watcher.ready(11, 9229, at(115)).is_err());
        watcher.attempts = vec![Instant::now(); 6];
        assert!(watcher.ready(12, 9229, at(120)).is_err());
        assert!(watcher.ready(12, 9229, at(140)).is_err());
    }

    #[test]
    fn activity_in_an_older_session_defers_restart() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let day = tmp.path().join("2025/03/20");
        fs::create_dir_all(&day)?;
        let file = fs::File::create(day.join("rollout.jsonl"))?;
        assert!(recent_write(tmp.path(), 3)?);
        file.set_modified(SystemTime::now() - Duration::from_secs(60))?;
        assert!(!recent_write(tmp.path(), 3)?);
        Ok(())
    }

    #[test]
    #[ignore = "read-only probe requiring a running macOS Codex desktop app"]
    fn detects_live_host() -> anyhow::Result<()> {
        let instance = inspect(&Prefs::default())?.context("No Codex desktop instance")?;
        let detected = detect_codex().context("No detected application path")?;
        assert_eq!(
            resolve(detected.to_str().unwrap(), Path::new("/Applications"))?,
            instance.exe
        );
        println!(
            "Detected {} port {:?}",
            instance.exe.display(),
            instance.port
        );
        Ok(())
    }

    #[test]
    fn launch_uses_the_enclosing_app_only_for_bundle_executables() {
        let bundle = Path::new("/Applications/My Apps/ChatGPT.app");
        assert_eq!(
            app_bundle(&bundle.join("Contents/MacOS/ChatGPT")),
            Some(bundle)
        );
        assert_eq!(app_bundle(Path::new("/usr/local/bin/Codex")), None);
        assert_eq!(app_bundle(&bundle.join("Contents/Resources/Codex")), None);
        assert_eq!(app_bundle(Path::new("/tmp/Contents/MacOS/Codex")), None);
    }

    #[test]
    fn discovers_chatgpt_and_respects_explicit_selection() -> anyhow::Result<()> {
        let apps = tempfile::tempdir()?;
        let install = |name: &str| -> anyhow::Result<PathBuf> {
            let exe = apps
                .path()
                .join(format!("{name}.app/Contents/MacOS/{name}"));
            fs::create_dir_all(exe.parent().unwrap())?;
            fs::File::create(&exe)?;
            Ok(exe)
        };
        let chat = install("ChatGPT")?;
        assert_eq!(resolve("", apps.path())?, chat);
        let codex = install("Codex")?;
        assert_eq!(resolve("", apps.path())?, codex);
        for path in [apps.path().join("ChatGPT.app"), chat.clone()] {
            assert_eq!(resolve(path.to_str().unwrap(), apps.path())?, chat);
        }
        let other = install("Other")?;
        assert!(resolve(other.to_str().unwrap(), apps.path()).is_err());
        assert!(resolve("ChatGPT.app", apps.path()).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn reuses_live_window_and_rejects_unrelated_listeners() -> anyhow::Result<()> {
        let http = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()?;
        for (body, expected) in [
            (
                r#"[{"type":"page","url":"app://-/index.html","id":"abc"}]"#,
                None,
            ),
            (
                r#"[{"type":"page","url":"app://-/index.html?initialRoute=/avatar-overlay"}]"#,
                Some("检查 Codex 窗口"),
            ),
            ("not json", Some("本机连接暂不可用")),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
            let pref = Prefs {
                port: listener.local_addr()?.port(),
                executable: "missing".into(),
                ..Prefs::default()
            };
            let server = listener.try_clone()?;
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = server.accept().unwrap();
                let mut reader = std::io::BufReader::new(&stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with("GET /json/list "));
                while line != "\r\n" {
                    line.clear();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            });
            let result = connect(&http, &pref).await;
            worker.join().unwrap();
            match expected {
                Some(reason) => assert!(result.unwrap_err().to_string().contains(reason)),
                None => result?,
            }
        }
        Ok(())
    }
}
