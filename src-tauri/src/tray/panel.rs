use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSPanel, NSPopUpMenuWindowLevel, NSView, NSWindow,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use std::cell::OnceCell;
use tauri::Manager;

// A borderless panel must opt into keyboard input. AppKit can then give it
// the keyboard without activating the application or raising its main window.
define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "CodexSkinTrayPanel"]
    struct TrayPanel;

    impl TrayPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool { true }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool { false }

        #[unsafe(method(resignKeyWindow))]
        fn resign_key(&self) {
            // SAFETY: Forward NSWindow's no-argument override before dismissing.
            unsafe { let _: () = msg_send![super(self), resignKeyWindow]; }
            if self.isVisible() {
                self.orderOut(None);
            }
        }
    }
);

thread_local! {
    static PANEL: OnceCell<Retained<NSPanel>> = const { OnceCell::new() };
}

pub(super) fn get() -> Option<Retained<NSPanel>> {
    PANEL.with(|cell| cell.get().cloned())
}

pub(super) fn install(app: &tauri::App) -> tauri::Result<()> {
    let mtm = MainThreadMarker::new().expect("AppKit setup runs on the main thread");
    let tray = app
        .get_webview_window("tray")
        .ok_or(tauri::Error::WindowNotFound)?;
    // SAFETY: Tauri owns this window throughout setup on the main thread.
    let host = unsafe { &*tray.ns_window()?.cast::<NSWindow>() };
    let content = host.contentView().ok_or(tauri::Error::WindowNotFound)?;
    // SAFETY: Use NSPanel's designated initializer with the nonactivating
    // style from creation. The panel is retained for the tray's lifetime.
    let panel: Retained<TrayPanel> = unsafe {
        msg_send![TrayPanel::alloc(mtm),
            initWithContentRect: host.frame(),
            styleMask: NSWindowStyleMask::NonactivatingPanel,
            backing: NSBackingStoreType::Buffered,
            defer: false,
        ]
    };
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(true);
    panel.setLevel(NSPopUpMenuWindowLevel);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Transient,
    );
    // Tao reads the hidden host's content view on resize and scale changes,
    // including when closing the lid moves windows to an external display.
    let placeholder = NSView::initWithFrame(NSView::alloc(mtm), content.frame());
    host.setContentView(Some(&placeholder));
    panel.setContentView(Some(&content));
    PANEL.with(|cell| cell.set(Retained::into_super(panel)).unwrap());
    Ok(())
}
