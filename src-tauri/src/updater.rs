use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

fn valid_release(version: &str, url: &url::Url) -> bool {
    let Ok(next) = semver::Version::parse(version) else {
        return false;
    };
    if !next.pre.is_empty()
        || !next.build.is_empty()
        || next <= semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap()
    {
        return false;
    }
    let prefix = format!(
        "https://github.com/PubbleUp/CodexSkin/releases/download/v{version}/CodexSkin-{version}-"
    );
    let Some(asset) = url.as_str().strip_prefix(&prefix) else {
        return false;
    };
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => asset == "macos-arm64.app.tar.gz",
        ("macos", "x86_64") => asset == "macos-x64.app.tar.gz",
        ("windows", "x86_64") if asset == "windows-x64-setup.exe" => true,
        ("windows", "x86_64") => asset
            .strip_prefix("windows-x64-setup-")
            .and_then(|s| s.strip_suffix(".exe"))
            .is_some_and(|s| {
                s.len() == 15
                    && s.bytes().enumerate().all(|(i, b)| {
                        if i == 8 {
                            b == b'-'
                        } else {
                            b.is_ascii_digit()
                        }
                    })
            }),
        _ => false,
    }
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    pending: State<'_, Pending>,
) -> Result<Option<String>, String> {
    let mut slot = pending.0.try_lock().map_err(|_| "更新任务正在进行中")?;
    *slot = None;
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "更新配置不可用")?;
    let found = tokio::time::timeout(Duration::from_secs(20), updater.check())
        .await
        .map_err(|_| "检查更新超时，请稍后重试")?
        .map_err(|_| "无法获取正式版本，请检查网络或打开发行页")?;
    if let Some(update) = found {
        if !valid_release(&update.version, &update.download_url) {
            return Err("版本号或下载地址无效，已阻止更新".into());
        }
        let version = update.version.clone();
        *slot = Some(update);
        Ok(Some(version))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, Pending>,
    version: String,
) -> Result<(), String> {
    let slot = pending.0.try_lock().map_err(|_| "更新任务正在进行中")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("版本已变更，请重新检查")?;
    let mut received = 0u64;
    let mut last = 0u64;
    let data = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if received - last >= 128 * 1024 || Some(received) == total {
                    last = received;
                    let _ = app.emit_to(
                        "main",
                        "update-progress",
                        serde_json::json!({"received":received,"total":total}),
                    );
                }
            },
            || {
                let _ = app.emit_to(
                    "main",
                    "update-progress",
                    serde_json::json!({"verifying":true}),
                );
            },
        )
        .await
        .map_err(|_| "下载或签名验证失败，未安装更新。请重试或打开发行页。")?;
    let _ = app.emit_to(
        "main",
        "update-progress",
        serde_json::json!({"installing":true}),
    );
    let state = app.state::<super::Store>();
    let _guard = state.mutate.lock().await;
    let _ = tokio::time::timeout(Duration::from_secs(4), async {
        state
            .monitor
            .lock()
            .await
            .sync(&app, &state, false, true)
            .await
    })
    .await;
    if update.install(data).is_err() {
        state.wake.notify_one();
        return Err("无法安装更新，请检查应用目录权限或从发行页下载安装包".into());
    }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[test]
    fn windows_installer_names_match_published_formats() {
        let prefix =
            "https://github.com/PubbleUp/CodexSkin/releases/download/v99.0.0/CodexSkin-99.0.0-";
        let accepts =
            |name: &str| valid_release("99.0.0", &format!("{prefix}{name}").parse().unwrap());
        assert!(accepts("windows-x64-setup.exe"));
        assert!(accepts("windows-x64-setup-20261220-021500.exe"));
        for name in [
            "windows-x64-setup-.exe",
            "windows-x64-setup-20261220-02150x.exe",
            "windows-x64-setup.exe.bak",
            "windows-x64-setup.exe?download=1",
            "windows-arm64-setup.exe",
            "macos-x64.app.tar.gz",
        ] {
            assert!(!accepts(name), "{name}");
        }
    }

    #[test]
    fn source_version_and_platform_must_match() {
        let suffix = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("windows", "x86_64") => "windows-x64-setup.exe",
            ("macos", "aarch64") => "macos-arm64.app.tar.gz",
            ("macos", "x86_64") => "macos-x64.app.tar.gz",
            _ => return,
        };
        let url = format!(
            "https://github.com/PubbleUp/CodexSkin/releases/download/v99.0.0/CodexSkin-99.0.0-{suffix}"
        );
        assert!(valid_release("99.0.0", &url.parse().unwrap()));
        for other in [
            url.replace("PubbleUp", "other"),
            url.replace("https:", "http:"),
            url.replace(suffix, "wrong.zip"),
            url.replace("v99.", "v98."),
        ] {
            assert!(!valid_release("99.0.0", &other.parse().unwrap()));
        }
        for v in ["1.0.0", "99.0.0-beta.1"] {
            assert!(!valid_release(
                v,
                &url.replace("99.0.0", v).parse().unwrap()
            ));
        }
    }
}
