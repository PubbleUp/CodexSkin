use super::*;
#[cfg(target_os = "macos")]
mod panel;
#[cfg(target_os = "macos")]
use objc2::MainThreadMarker;
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSEvent, NSEventMask, NSScreen, NSWindow};
#[cfg(target_os = "macos")]
use objc2_core_graphics::{CGDisplayPixelsHigh, CGMainDisplayID};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSPoint, NSRect, NSSize};
use std::sync::atomic::AtomicBool;
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};

#[cfg(not(target_os = "macos"))]
type Anchor = PhysicalPosition<f64>;

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
struct Anchor {
    icon: NSRect,
    visible: NSRect,
}

#[cfg(target_os = "macos")]
impl Anchor {
    fn from_click(rect: tauri::Rect, position: tauri::PhysicalPosition<f64>) -> Option<Self> {
        let mtm = MainThreadMarker::new()?;
        let desktop_top = CGDisplayPixelsHigh(CGMainDisplayID()) as f64;
        let cursor = NSEvent::mouseLocation();
        // Use the clicked copy of the icon. The native status button may
        // still point to a copy on another screen while macOS switches focus.
        NSScreen::screens(mtm)
            .iter()
            .filter_map(|screen| {
                let scale = screen.backingScaleFactor();
                let origin = rect.position.to_logical::<f64>(scale);
                let size = rect.size.to_logical::<f64>(scale);
                // Undo tray-icon's per-screen pixel scaling and top-down Y.
                let icon = NSRect::new(
                    NSPoint::new(origin.x, desktop_top - origin.y - size.height),
                    NSSize::new(size.width, size.height),
                );
                let center = NSPoint::new(
                    icon.origin.x + size.width / 2.,
                    icon.origin.y + size.height / 2.,
                );
                let frame = screen.frame();
                if center.x < frame.origin.x
                    || center.x >= frame.max().x
                    || center.y < frame.origin.y
                    || center.y >= frame.max().y
                {
                    return None;
                }
                // On mixed-DPI layouts, prefer the conversion that best
                // matches the cursor in native points if multiple fit.
                let score = (position.x / scale - cursor.x)
                    .hypot(desktop_top - position.y / scale - cursor.y);
                Some((
                    score,
                    Self {
                        icon,
                        visible: screen.visibleFrame(),
                    },
                ))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|(_, anchor)| anchor)
    }

    fn from_tray(tray: &TrayIcon) -> Option<Self> {
        tray.with_inner_tray_icon(|tray| {
            let button = tray.ns_status_item()?.button(MainThreadMarker::new()?)?;
            let window = button.window()?;
            Some(Self {
                icon: window.convertRectToScreen(button.convertRect_toView(button.bounds(), None)),
                visible: window.screen()?.visibleFrame(),
            })
        })
        .ok()
        .flatten()
    }

    fn popup_frame(self, menu: bool) -> NSRect {
        let (width, height) = popup_size(menu);
        let left = self.visible.origin.x + 8.;
        let right = self.visible.origin.x + self.visible.size.width - width - 8.;
        let bottom = self.visible.origin.y + 8.;
        let top = self.visible.origin.y + self.visible.size.height - height;
        let x =
            (self.icon.origin.x + (self.icon.size.width - width) / 2.).clamp(left, right.max(left));
        // AppKit's Y axis points up. Place the panel below the icon, or below
        // the menu bar if the icon frame overlaps the work area boundary.
        let y = (self.icon.origin.y - height - 4.).clamp(bottom, top.max(bottom));
        NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
    }
}

fn popup_size(menu: bool) -> (f64, f64) {
    if menu { (170., 110.) } else { (278., 292.) }
}

#[derive(Default)]
pub struct Popup {
    pub menu: AtomicBool,
    ticket: AtomicU64,
    pending: AtomicBool,
    ignore_up: AtomicBool,
    #[cfg(target_os = "macos")]
    icon: Mutex<Option<NSRect>>,
}

#[cfg(target_os = "macos")]
fn install_outside_click_monitors(app: &AppHandle) {
    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject};
    use std::{cell::RefCell, ptr::NonNull};

    thread_local! {
        // The tray window and its monitors live for the entire app session.
        static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
    }

    let dismiss = {
        let app = app.clone();
        move |event: &NSEvent| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let Some(window) = panel::get() else {
                return;
            };
            if !window.isVisible() || event.windowNumber() == window.windowNumber() {
                return;
            }
            let location = event.locationInWindow();
            let point = event
                .window(mtm)
                .map_or(location, |target| target.convertPointToScreen(location));
            if app
                .state::<Popup>()
                .icon
                .lock()
                .unwrap()
                .is_some_and(|icon| {
                    point.x >= icon.origin.x
                        && point.x < icon.max().x
                        && point.y >= icon.origin.y
                        && point.y < icon.max().y
                })
            {
                // Leave clicks on the current tray icon to the existing toggle gesture.
                return;
            }
            window.orderOut(None);
        }
    };
    let mask =
        NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::OtherMouseDown;
    let local = RcBlock::new({
        let dismiss = dismiss.clone();
        move |event: NonNull<NSEvent>| {
            dismiss(unsafe { event.as_ref() });
            event.as_ptr()
        }
    });
    let global = RcBlock::new(move |event: NonNull<NSEvent>| dismiss(unsafe { event.as_ref() }));
    // Local events include clicks in our own app; the global monitor sees
    // other apps and the menu bar even when our popup keeps keyboard focus.
    let local_token =
        unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) };
    let global_token = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global);
    MONITORS.with(|tokens| {
        tokens
            .borrow_mut()
            .extend([local_token, global_token].into_iter().flatten())
    });
}

pub fn hide(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(|| {
        if let Some(panel) = panel::get() {
            panel.orderOut(None);
        }
    });
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = app.get_webview_window("tray") {
        let _ = w.hide();
    }
}

fn present(app: &AppHandle, menu: bool, anchor: Anchor) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if MainThreadMarker::new().is_none() {
        let handle = app.clone();
        return app.run_on_main_thread(move || {
            let _ = present(&handle, menu, anchor);
        });
    }
    let Some(w) = app.get_webview_window("tray") else {
        return Ok(());
    };
    let popup = app.state::<Popup>();
    let same = popup.menu.swap(menu, Ordering::SeqCst) == menu;
    #[cfg(target_os = "macos")]
    {
        let window = panel::get().ok_or(tauri::Error::WindowNotFound)?;
        if same && window.isVisible() {
            window.orderOut(None);
            return Ok(());
        }
        window.setFrame_display(anchor.popup_frame(menu), false);
        *popup.icon.lock().unwrap() = Some(anchor.icon);
        w.emit("popup-refresh", menu)?;
        window.makeKeyAndOrderFront(None);
        // Focus the webview inside the panel, never its hidden Tauri window.
        w.as_ref().set_focus()
    }
    #[cfg(not(target_os = "macos"))]
    {
        if same && w.is_visible()? {
            return w.hide();
        }
        if !position_popup(app, &w, menu, anchor)? {
            return Ok(());
        }
        w.emit("popup-refresh", menu)?;
        w.show()?;
        w.set_focus()
    }
}

#[cfg(not(target_os = "macos"))]
fn position_popup(
    app: &AppHandle,
    w: &tauri::WebviewWindow,
    menu: bool,
    point: Anchor,
) -> tauri::Result<bool> {
    let Some(monitor) = app
        .monitor_from_point(point.x, point.y)?
        .or(app.primary_monitor()?)
    else {
        return Ok(false);
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let px = |n: f64| (n * scale).round() as i32;
    let (width, height) = popup_size(menu);
    let (width, height) = (px(width), px(height));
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
    Ok(true)
}

fn gesture(app: &AppHandle, button: MouseButton, double: bool, anchor: Anchor) {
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
        let _ = present(app, true, anchor);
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
            let _ = present(&a, false, anchor);
        }
    });
}

fn tray_click(
    tray: &TrayIcon,
    button: MouseButton,
    double: bool,
    position: tauri::PhysicalPosition<f64>,
    _rect: tauri::Rect,
) {
    #[cfg(target_os = "macos")]
    let Some(anchor) = Anchor::from_click(_rect, position) else {
        return;
    };
    #[cfg(not(target_os = "macos"))]
    let anchor = position;
    gesture(tray.app_handle(), button, double, anchor);
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    app.manage(Popup::default());
    let tray = TrayIconBuilder::with_id(TRAY_ID);
    #[cfg(target_os = "macos")]
    let tray = tray.icon_templated(tauri::include_image!("icons/tray.png"));
    #[cfg(not(target_os = "macos"))]
    let tray = tray.icon(app.default_window_icon().expect("missing icon").clone());

    tray.tooltip("Codex Skin · 单击快捷设置，双击打开主界面")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|t, event| match event {
            TrayIconEvent::Click {
                button: button @ (MouseButton::Left | MouseButton::Right),
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } => tray_click(t, button, false, position, rect),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                position,
                rect,
                ..
            } => tray_click(t, MouseButton::Left, true, position, rect),
            _ => {}
        })
        .build(app)?;
    #[cfg(target_os = "macos")]
    {
        panel::install(app)?;
        install_outside_click_monitors(app.handle());
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn popups_stay_below_the_icon_on_an_offset_display() {
        let rect = |x, y, w, h| NSRect::new(NSPoint::new(x, y), NSSize::new(w, h));
        let mut anchor = Anchor {
            icon: rect(-450., 1156., 24., 24.),
            visible: rect(-1920., 100., 1920., 1056.),
        };
        assert_eq!(anchor.popup_frame(false), rect(-577., 860., 278., 292.));
        assert_eq!(anchor.popup_frame(true), rect(-523., 1042., 170., 110.));
        // Right edge of the left-hand display borders the primary display.
        anchor.icon.origin.x = -24.;
        assert_eq!(anchor.popup_frame(false), rect(-286., 860., 278., 292.));
        assert_eq!(anchor.popup_frame(true), rect(-178., 1042., 170., 110.));
    }
}

#[cfg(target_os = "macos")]
async fn on_panel_thread<T: Send + 'static>(
    app: &AppHandle,
    inspect: impl FnOnce(&NSWindow) -> T + Send + 'static,
) -> anyhow::Result<T> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = send.send(panel::get().map(|panel| inspect(&panel)));
    })?;
    receive.await?.context("托盘面板未创建")
}

async fn popup_visible(app: &AppHandle) -> anyhow::Result<bool> {
    #[cfg(target_os = "macos")]
    return on_panel_thread(app, NSWindow::isVisible).await;
    #[cfg(not(target_os = "macos"))]
    Ok(app
        .get_webview_window("tray")
        .context("托盘窗口未创建")?
        .is_visible()?)
}

pub async fn verify(app: &AppHandle, dir: &Path) -> anyhow::Result<()> {
    let main = app.get_webview_window("main").unwrap();
    #[cfg(target_os = "macos")]
    let pos = app
        .tray_by_id(TRAY_ID)
        .as_ref()
        .and_then(Anchor::from_tray)
        .context("菜单栏图标未定位")?;
    #[cfg(not(target_os = "macos"))]
    let pos = app.cursor_position()?;
    #[cfg(target_os = "macos")]
    {
        let tray = app
            .get_webview_window("tray")
            .context("托盘宿主窗口未创建")?;
        on_panel_thread(app, move |panel| -> anyhow::Result<()> {
            // SAFETY: The isolated tray lives throughout this main-thread check.
            let host = unsafe { &*tray.ns_window()?.cast::<NSWindow>() };
            let view = host.contentView().context("托盘宿主窗口缺少内容视图")?;
            let content = panel.contentView().context("托盘面板缺少内容视图")?;
            // Exercise resize and cross-display callbacks without reconfiguring the desktop.
            let original = host.frame();
            let size = view.frame().size;
            host.setContentSize(NSSize::new(size.width + 1., size.height));
            host.setContentSize(size);
            for screen in NSScreen::screens(MainThreadMarker::new().unwrap()).iter() {
                host.setFrameOrigin(screen.visibleFrame().origin);
            }
            host.setFrameOrigin(original.origin);
            ensure!(
                !host.isVisible()
                    && view != content
                    && host.contentView().as_ref() == Some(&view)
                    && panel.contentView().as_ref() == Some(&content),
                "调整托盘宿主窗口后视图归属异常"
            );
            Ok(())
        })
        .await??;
        verify_popups(app, dir, pos, true, false).await?;
        // Move only the isolated test window, leaving the menu on the original display.
        let window = main.clone();
        let moved = on_panel_thread(app, move |_| -> anyhow::Result<bool> {
            let screens = NSScreen::screens(MainThreadMarker::new().unwrap());
            let Some(other) = screens.iter().find(|s| s.visibleFrame() != pos.visible) else {
                return Ok(false);
            };
            // SAFETY: The test window is alive and this runs on the AppKit thread.
            let window = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
            let area = other.visibleFrame();
            let size = window.frame().size;
            window.setFrameOrigin(NSPoint::new(
                area.origin.x + (area.size.width - size.width) / 2.,
                area.origin.y + (area.size.height - size.height) / 2.,
            ));
            ensure!(
                window.screen().is_some_and(|s| s.visibleFrame() == area),
                "主窗口未移至另一屏幕"
            );
            Ok(true)
        })
        .await??;
        if moved {
            verify_popups(app, dir, pos, true, true).await?;
        }
    }
    main.hide()?;
    verify_popups(app, dir, pos, false, false).await?;
    gesture(app, MouseButton::Left, false, pos);
    gesture(app, MouseButton::Left, true, pos);
    gesture(app, MouseButton::Left, false, pos);
    tokio::time::sleep(Duration::from_millis(430)).await;
    ensure!(
        !popup_visible(app).await? && main.is_visible()?,
        "双击未打开主界面"
    );
    Ok(())
}

async fn verify_popups(
    app: &AppHandle,
    dir: &Path,
    pos: Anchor,
    main_visible: bool,
    _background: bool,
) -> anyhow::Result<()> {
    let main = app.get_webview_window("main").context("主窗口未创建")?;
    for (button, marker) in [
        (MouseButton::Left, "quick.json"),
        (MouseButton::Right, "menu.json"),
    ] {
        let path = dir.join(marker);
        if path.exists() {
            fs::remove_file(&path)?;
        }
        #[cfg(target_os = "macos")]
        if _background {
            app.run_on_main_thread(|| {
                objc2_app_kit::NSApp(MainThreadMarker::new().unwrap()).deactivate();
            })?;
            for _ in 0..50 {
                if !main.is_focused()? {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
            ensure!(!main.is_focused()?, "主窗口未失焦");
        }
        gesture(app, button, false, pos);
        for _ in 0..70 {
            if path.exists() && popup_visible(app).await? {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        ensure!(
            popup_visible(app).await? && main.is_visible()? == main_visible && path.exists(),
            "托盘面板未显示: {marker}, main={}, popup={}, ready={}",
            main.is_visible()?,
            popup_visible(app).await?,
            path.exists()
        );
        #[cfg(target_os = "macos")]
        {
            let frame = on_panel_thread(app, NSWindow::frame).await?;
            let expected = pos.popup_frame(button == MouseButton::Right);
            ensure!(
                (frame.origin.x - expected.origin.x).abs() <= 1.
                    && (frame.origin.y - expected.origin.y).abs() <= 1.
                    && frame.size == expected.size,
                "菜单栏面板位置或尺寸错误: {marker}, {frame:?}, expected {expected:?}"
            );
            // Let queued focus events run before checking ownership of the keyboard.
            tokio::time::sleep(Duration::from_millis(450)).await;
            let focused = on_panel_thread(app, |panel| {
                panel.isVisible() && panel.isKeyWindow() && !panel.isMainWindow()
            })
            .await?;
            ensure!(
                focused && !main.is_focused()?,
                "托盘面板失焦: {marker}, main_visible={main_visible}"
            );
            if main_visible && button == MouseButton::Right {
                main.set_focus()?;
                for _ in 0..50 {
                    if !popup_visible(app).await? && main.is_focused()? {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(40)).await;
                }
                ensure!(
                    !popup_visible(app).await? && main.is_focused()?,
                    "切回主窗口时菜单未关闭"
                );
                continue;
            }
        }
        hide(app);
    }
    Ok(())
}
