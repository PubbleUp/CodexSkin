use crate::*;
use std::process::Command;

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

fn running(exe: &Path) -> anyhow::Result<bool> {
    let output = Command::new("/bin/ps")
        .args(["-axww", "-o", "comm="])
        .output()?;
    ensure!(output.status.success(), "无法检查应用是否正在运行");
    Ok(String::from_utf8_lossy(&output.stdout).lines().any(|line| {
        let path = Path::new(line.trim());
        path == exe
            || HOSTS
                .iter()
                .any(|name| path.ends_with(format!("{name}.app/Contents/MacOS/{name}")))
    }))
}

async fn connect(http: &reqwest::Client, pref: &Prefs) -> anyhow::Result<()> {
    let port = pref.port;
    ensure!(port >= 1024, "端口范围 1024–65535");
    match connection::targets(http, port).await {
        Ok(pages) if pages.iter().any(connection::eligible) => return Ok(()),
        Ok(_) => bail!("端口 {port} 已开启，请打开 Codex 窗口或检查端口设置"),
        Err(_) => ensure!(
            std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).is_ok(),
            "端口 {port} 已被占用或无法访问，请检查端口设置"
        ),
    }
    let exe = resolve(&pref.executable, Path::new("/Applications"))?;
    ensure!(
        !running(&exe)?,
        "Codex 或 ChatGPT 正在运行，但未连接端口 {port}。请完全退出应用后再从这里启动，或核对端口"
    );
    let mut child = Command::new(&exe)
        .arg("--remote-debugging-address=127.0.0.1")
        .arg(format!("--remote-debugging-port={port}"))
        .spawn()
        .with_context(|| format!("无法启动 {}", exe.display()))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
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
    .context("启动后尚未找到 Codex 窗口，请打开 Codex 并检查端口设置")
}

pub async fn start(app: &AppHandle, state: &Store, manual: bool) -> anyhow::Result<Value> {
    // Serialize startup and user requests so only one host can be spawned.
    let mut monitor = state.monitor.lock().await;
    let pref = state.prefs.lock().unwrap().clone();
    if let Err(e) = connect(&state.http, &pref).await {
        monitor.launch_error = Some((pref.port, pref.executable, e.to_string()));
        state.wake.notify_one();
        return Err(e);
    }
    monitor.launch_error = None;
    Ok(monitor.sync(app, state, manual, false).await)
}

pub fn on_startup(app: &AppHandle) {
    let state = app.state::<Store>();
    if state.isolated || !state.prefs.lock().unwrap().launch_host {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = start(&app, &app.state::<Store>(), false).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Write};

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
                Some("打开 Codex 窗口"),
            ),
            ("not json", Some("已被占用")),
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
