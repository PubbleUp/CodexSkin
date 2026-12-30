use crate::*;
use std::net::{Ipv4Addr, TcpListener};

pub const DESKTOP_PATH: &str = r"
$pkg = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
if (!$pkg.InstallLocation) { exit 0 }
$entries = (Get-AppxPackageManifest -Package $pkg).Package.Applications.Application
$entry = ($entries | Where-Object Id -eq 'App' | Select-Object -First 1).Executable
if (!$entry) { $entry = 'app\Codex.exe' }
$exe = Join-Path $pkg.InstallLocation $entry
";

#[derive(Default)]
pub struct Watcher {
    pub stopping: bool,
    handled: Option<(u32, u64)>,
}

#[derive(serde::Deserialize)]
struct Desktop {
    pid: u32,
    started: u64,
    path: PathBuf,
    fresh: bool,
    debugging: bool,
    #[serde(rename = "usesPort")]
    uses_port: bool,
}

impl Desktop {
    fn key(&self) -> (u32, u64) {
        (self.pid, self.started)
    }

    fn identity(&self) -> String {
        format!("{}:{}", self.pid, self.started)
    }
}

// Match the exact desktop executable. The CLI and helper processes share its name.
async fn inspect(pref: &Prefs) -> anyhow::Result<Option<Desktop>> {
    let output = tokio::process::Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .env("SKIN_DESKTOP", pref.executable.trim())
        .env("SKIN_PORT", pref.port.to_string())
        .env("SKIN_PROCESS", std::process::id().to_string())
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg([r#"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$session = (Get-Process -Id $PID).SessionId
$apps = @(Get-Process -Name Codex,ChatGPT -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $session -and $_.Path -notlike '*\resources\codex.exe' })
if (!$apps.Count) { exit 0 }
$ErrorActionPreference = 'Stop'
$exe = $env:SKIN_DESKTOP
if (!$exe) {
    "#, DESKTOP_PATH, r#"
}
$exe = $exe.Replace('/', '\')
$apps = @($apps | Where-Object { $_.Path -eq $exe })
if (!$apps.Count) { exit 0 }
$processes = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" |
    Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -eq $exe -and
        $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)' })
if ($processes.Count -ne 1) { exit 2 }
$app = $apps | Where-Object Id -eq $processes[0].ProcessId
if (!$app) { exit 0 }
$skin = Get-Process -Id $env:SKIN_PROCESS
$cmd = $processes[0].CommandLine
@{
    pid = $app.Id
    path = $app.Path
    started = $app.StartTime.ToFileTimeUtc()
    fresh = ($app.StartTime -gt $skin.StartTime -and ((Get-Date) - $app.StartTime).TotalSeconds -lt 15)
    debugging = ($cmd -match '--remote-debugging-(port|pipe)')
    usesPort = ($cmd -match ('(?:^|\s)--remote-debugging-port(?:=|\s+)' + $env:SKIN_PORT + '(?:\s|$)'))
} | ConvertTo-Json -Compress
"#].concat())
        .output()
        .await?;
    ensure!(
        output.status.code() != Some(2),
        "请只保留一个 Codex 实例再接管"
    );
    ensure!(
        output.status.success(),
        "无法确认 Codex 运行状态，请稍后重试"
    );
    if output.stdout.is_empty() {
        return Ok(None);
    }
    Ok(Some(serde_json::from_slice(&output.stdout)?))
}

pub async fn tray_target(pref: &Prefs) -> anyhow::Result<Option<String>> {
    Ok(inspect(pref).await?.map(|desktop| desktop.identity()))
}

pub async fn tray_launch(
    state: &Store,
    pref: &Prefs,
    target: Option<&str>,
    host: &mut Watcher,
) -> anyhow::Result<()> {
    match (inspect(pref).await?, target) {
        (None, None) => {
            state.gateway.wait_for_handoff().await?;
            launch(pref, &state.http).await
        }
        (Some(desktop), Some(id)) if desktop.identity() == id => {
            host.handled = Some(desktop.key());
            reopen(state, pref, &desktop, false).await
        }
        _ => bail!("Codex 实例已变化，请重试"),
    }
}

async fn reopen(
    state: &Store,
    pref: &Prefs,
    desktop: &Desktop,
    automatic: bool,
) -> anyhow::Result<()> {
    let current = state.prefs.lock().unwrap().clone();
    ensure!(
        current.port == pref.port
            && current.executable == pref.executable
            && (!automatic || (current.takeover && current.enabled)),
        "接管设置已变化"
    );
    ensure!(
        pref.port >= 1024
            && (desktop.uses_port || TcpListener::bind((Ipv4Addr::LOCALHOST, pref.port)).is_ok()),
        "本机连接已被占用，请稍后重试"
    );
    let status = tokio::process::Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .env("SKIN_TARGET", desktop.pid.to_string())
        .env("SKIN_STARTED", desktop.started.to_string())
        .env("SKIN_PATH", desktop.path.as_os_str())
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(r#"
$ErrorActionPreference = 'Stop'
$app = Get-Process -Id $env:SKIN_TARGET
if ($app.Path -ne $env:SKIN_PATH -or $app.StartTime.ToFileTimeUtc() -ne [long]$env:SKIN_STARTED) { exit 1 }
if ($app.MainWindowHandle -ne 0) {
    if (!$app.CloseMainWindow()) { exit 2 }
    if ($app.WaitForExit(3000)) { exit 0 }
    $app.Refresh()
    if ($app.HasExited) { exit 0 }
    if ($app.MainWindowHandle -ne 0) { exit 2 }
}
# The desktop app may keep its single instance in the tray after closing.
if ($app.Path -ne $env:SKIN_PATH -or $app.StartTime.ToFileTimeUtc() -ne [long]$env:SKIN_STARTED) { exit 1 }
$app.Kill()
if (!$app.WaitForExit(5000)) { exit 2 }
"#)
        .status()
        .await?;
    ensure!(
        status.success(),
        "Codex 尚未退出，请从托盘退出后点击「启动原生 Codex」"
    );
    ensure!(
        TcpListener::bind((Ipv4Addr::LOCALHOST, pref.port)).is_ok(),
        "本机连接已被占用，请稍后重试"
    );
    state.gateway.wait_for_handoff().await?;
    let mut next = pref.clone();
    next.executable = desktop.path.to_string_lossy().into_owned();
    launch(&next, &state.http).await
}

async fn connect(
    app: &AppHandle,
    state: &Store,
    monitor: &mut connection::Monitor,
    manual: bool,
) -> anyhow::Result<Value> {
    let mut report = monitor.sync(app, state, manual, false).await;
    if state.isolated || monitor.host.stopping || report["total"] != 0 {
        return Ok(report);
    }
    let pref = state.prefs.lock().unwrap().clone();
    if !manual && !pref.takeover {
        return Ok(report);
    }
    if let Some(desktop) = inspect(&pref).await? {
        if desktop.debugging {
            report["error"] = json!("正在等待 Codex 窗口就绪");
            return Ok(report);
        }
        let key = desktop.key();
        let automatic =
            !manual && pref.enabled && desktop.fresh && monitor.host.handled != Some(key);
        monitor.host.handled = Some(key);
        if !automatic && !manual {
            report["restartPid"] = json!(desktop.pid);
            report["error"] = json!("Codex 已运行，点击「重启并接管」即可连接");
            return Ok(report);
        }
        report["error"] = json!("正在重新打开 Codex 并连接…");
        let _ = app.emit("status", &report);
        if let Err(error) = reopen(state, &pref, &desktop, automatic).await {
            report["error"] = json!(error.to_string());
            report["restartPid"] = json!(desktop.pid);
            return Ok(report);
        }
    } else if manual {
        state.gateway.wait_for_handoff().await?;
        launch(&pref, &state.http).await?;
    } else {
        return Ok(report);
    }
    Ok(monitor.sync(app, state, manual, false).await)
}

pub async fn start(app: &AppHandle, state: &Store) -> anyhow::Result<Value> {
    let mut monitor = state.monitor.lock().await;
    connect(app, state, &mut monitor, true).await
}

pub async fn poll(app: &AppHandle, state: &Store, monitor: &mut connection::Monitor) -> Value {
    match connect(app, state, monitor, false).await {
        Ok(report) => report,
        Err(e) => json!({"total":0, "applied":0, "error":e.to_string()}),
    }
}
