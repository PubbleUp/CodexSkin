use super::*;
use std::sync::atomic::AtomicBool;
use tauri::{
    PhysicalPosition, PhysicalSize,
    tray::{MouseButton, MouseButtonState, TrayIconEvent},
};

#[derive(Default)]
pub struct Popup {
    pub menu: AtomicBool,
    ticket: AtomicU64,
    pending: AtomicBool,
    ignore_up: AtomicBool,
}

pub fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("tray") {
        let _ = w.hide();
    }
}

fn present(app: &AppHandle, menu: bool, point: PhysicalPosition<f64>) -> tauri::Result<()> {
    let Some(w) = app.get_webview_window("tray") else {
        return Ok(());
    };
    let popup = app.state::<Popup>();
    let same = popup.menu.swap(menu, Ordering::SeqCst) == menu;
    if w.is_visible()? && same {
        return w.hide();
    }
    let Some(monitor) = app
        .monitor_from_point(point.x, point.y)?
        .or(app.primary_monitor()?)
    else {
        return Ok(());
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |n: f64| (n * scale).round() as i32;
    let (width, height) = if menu {
        (px(228.), px(114.))
    } else {
        (px(312.), px(290.))
    };
    let left = work.position.x + px(8.);
    let top = work.position.y + px(8.);
    let right = work.position.x + work.size.width as i32 - width - px(8.);
    let bottom = work.position.y + work.size.height as i32 - height - px(8.);
    let x = (point.x as i32 - width / 2).clamp(left, right.max(left));
    let y = if point.y as i32 - height - px(16.) >= top {
        point.y as i32 - height - px(16.)
    } else {
        point.y as i32 + px(16.)
    };
    w.set_position(PhysicalPosition::new(x, y.clamp(top, bottom.max(top))))?;
    w.set_size(PhysicalSize::new(width as u32, height as u32))?;
    w.emit("popup-refresh", menu)?;
    w.show()?;
    w.set_focus()
}

fn gesture(app: &AppHandle, button: MouseButton, double: bool, pos: PhysicalPosition<f64>) {
    let popup = app.state::<Popup>();
    if double {
        popup.ticket.fetch_add(1, Ordering::SeqCst);
        popup.pending.store(false, Ordering::SeqCst);
        popup.ignore_up.store(true, Ordering::SeqCst);
        show(app);
        return;
    }
    if button == MouseButton::Left && popup.ignore_up.swap(false, Ordering::SeqCst) {
        return;
    }
    let ticket = popup.ticket.fetch_add(1, Ordering::SeqCst) + 1;
    if button == MouseButton::Right {
        popup.pending.store(false, Ordering::SeqCst);
        let _ = present(app, true, pos);
        return;
    }
    // macOS sends two single clicks. Cancel the delayed panel when a second click arrives.
    if popup.pending.swap(true, Ordering::SeqCst) {
        popup.pending.store(false, Ordering::SeqCst);
        show(app);
        return;
    }
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(340)).await;
        let popup = a.state::<Popup>();
        if popup.ticket.load(Ordering::SeqCst) == ticket
            && popup.pending.swap(false, Ordering::SeqCst)
        {
            let _ = present(&a, false, pos);
        }
    });
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    app.manage(Popup::default());
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().expect("missing icon").clone())
        .tooltip("Codex Skin · 单击快捷设置，双击打开主界面")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|t, event| match event {
            TrayIconEvent::Click {
                button: button @ (MouseButton::Left | MouseButton::Right),
                button_state: MouseButtonState::Up,
                position,
                ..
            } => gesture(t.app_handle(), button, false, position),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                position,
                ..
            } => gesture(t.app_handle(), MouseButton::Left, true, position),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

pub async fn verify(app: &AppHandle, dir: &Path) -> anyhow::Result<()> {
    let w = app.get_webview_window("tray").context("托盘窗口未创建")?;
    let main = app.get_webview_window("main").unwrap();
    main.hide()?;
    let pos = app.cursor_position()?;
    for (button, marker) in [
        (MouseButton::Left, "quick.json"),
        (MouseButton::Right, "menu.json"),
    ] {
        let path = dir.join(marker);
        if path.exists() {
            fs::remove_file(&path)?;
        }
        gesture(app, button, false, pos);
        for _ in 0..70 {
            if path.exists() && w.is_visible()? {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        ensure!(
            w.is_visible()? && !main.is_visible()? && path.exists(),
            "托盘面板未显示: {marker}, main={}, popup={}, ready={}",
            main.is_visible()?,
            w.is_visible()?,
            path.exists()
        );
        w.hide()?;
    }
    gesture(app, MouseButton::Left, false, pos);
    gesture(app, MouseButton::Left, true, pos);
    gesture(app, MouseButton::Left, false, pos);
    tokio::time::sleep(Duration::from_millis(430)).await;
    ensure!(!w.is_visible()? && main.is_visible()?, "双击未打开主界面");
    Ok(())
}
