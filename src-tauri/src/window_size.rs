use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalSize, Manager};

// Use the same logical client area as the size settings and CSS breakpoints.
pub(crate) fn update_title(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        let size = window.inner_size()?.to_logical::<u32>(window.scale_factor()?);
        if size.width > 0 && size.height > 0 {
            window.set_title(&format!("Codex Skin · {} × {} px", size.width, size.height))?;
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct WindowSize {
    width: u32,
    height: u32,
    min_width: u32,
    min_height: u32,
}

impl Default for WindowSize {
    fn default() -> Self {
        Self {
            width: 1150,
            height: 785,
            min_width: 940,
            min_height: 660,
        }
    }
}

impl WindowSize {
    pub fn validate(self) -> Result<()> {
        ensure!(
            self.min_width >= 720 && self.min_height >= 480,
            "主窗口最小尺寸不能低于 720 × 480 px"
        );
        ensure!(
            self.width >= self.min_width && self.height >= self.min_height,
            "默认宽高不能小于最小宽高"
        );
        ensure!(
            self.width <= 16384 && self.height <= 16384,
            "窗口宽高不能超过 16384 px"
        );
        Ok(())
    }

    fn fit(self, width: u32, height: u32) -> Self {
        Self {
            width: self.width.min(width),
            height: self.height.min(height),
            min_width: self.min_width.min(width),
            min_height: self.min_height.min(height),
        }
    }

    pub fn apply(self, app: &AppHandle, startup: bool) -> Result<()> {
        self.validate()?;
        let window = app.get_webview_window("main").context("找不到主窗口")?;
        let inner = window.inner_size()?;
        let outer = window.outer_size()?;
        let scale = window.scale_factor()?;
        let current = inner.to_logical::<u32>(scale);
        // Fit the client area without saving a smaller preference on a small display.
        let mut size = self;
        if let Some(screen) = window.current_monitor()?.or(window.primary_monitor()?) {
            let work = screen.work_area().size;
            let available = |total: u32, frame: u32| {
                (total.saturating_sub(frame) as f64 / screen.scale_factor()).floor() as u32
            };
            let width = available(work.width, outer.width.saturating_sub(inner.width));
            let height = available(work.height, outer.height.saturating_sub(inner.height));
            if width > 0 && height > 0 {
                size = self.fit(width, height);
            }
        }
        window.set_min_size(Some(LogicalSize::new(size.min_width, size.min_height)))?;
        if startup {
            window.set_size(LogicalSize::new(size.width, size.height))?;
            window.center()?;
        } else if (current.width < size.min_width || current.height < size.min_height)
            && !window.is_maximized()?
            && !window.is_fullscreen()?
        {
            window.set_size(LogicalSize::new(
                current.width.max(size.min_width),
                current.height.max(size.min_height),
            ))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Prefs, storage};

    #[test]
    fn old_preferences_and_smaller_displays_keep_startup_size() -> Result<()> {
        let dir = tempfile::tempdir()?;
        std::fs::write(dir.path().join("settings.json"), r#"{"silent":false}"#)?;
        storage::initialize(dir.path(), true)?;
        let mut prefs: Prefs = storage::prefs(dir.path())?;
        assert_eq!(prefs.window_size, WindowSize::default());
        let custom = WindowSize {
            width: 1440,
            height: 900,
            min_width: 1080,
            min_height: 700,
        };
        custom.validate()?;
        assert!(
            WindowSize {
                width: 1000,
                ..custom
            }
            .validate()
            .is_err()
        );
        assert!(
            WindowSize {
                height: 600,
                ..custom
            }
            .validate()
            .is_err()
        );
        prefs.window_size = custom;
        storage::save_prefs(dir.path(), &prefs)?;
        let small = storage::prefs(dir.path())?.window_size.fit(1024, 650);
        assert_eq!(
            (small.width, small.height, small.min_width, small.min_height),
            (1024, 650, 1024, 650)
        );
        assert_eq!(storage::prefs(dir.path())?.window_size, custom);
        Ok(())
    }
}
