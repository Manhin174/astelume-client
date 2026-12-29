use crate::{desktop::TraySettings, network::Network};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Default)]
pub struct ShortcutHint(pub Option<String>);

pub fn reveal(app: &AppHandle, quick: bool) {
    let label = if quick { "quick-ask" } else { "main" };
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    } else if quick {
        let _ = WebviewWindowBuilder::new(app, "quick-ask", WebviewUrl::App("quick.html".into()))
            .title("Astelume · Quick Ask")
            .inner_size(700., 530.)
            .min_inner_size(360., 400.)
            .always_on_top(true)
            .center()
            .build();
    }
}

pub(crate) fn safe_quit(
    restore: impl FnOnce() -> crate::backups::Result<()>,
    exit: impl FnOnce(),
) -> crate::backups::Result<()> {
    restore()?;
    exit();
    Ok(())
}

fn tray_action(app: &AppHandle, quit: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let network = app.state::<Network>();
        let result = if quit {
            safe_quit(|| network.shutdown(), || app.exit(0)).map(|()| "")
        } else {
            network.toggle_system_proxy().map(|on| {
                if on {
                    "系统代理已开启"
                } else {
                    "系统代理已恢复"
                }
            })
        };
        let message = match result {
            Ok(_) if quit => return,
            Ok(message) => message,
            Err(error) => {
                reveal(&app, false);
                error
            }
        };
        let _ = app.emit_to("main", "astelume://tray-notice", message);
    });
}

pub fn setup(app: &App) -> tauri::Result<()> {
    let mut registered = None;
    for shortcut in ["Alt+Space", "Ctrl+Shift+Space"] {
        if app
            .global_shortcut()
            .on_shortcut(shortcut, |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    reveal(app, true)
                }
            })
            .is_ok()
        {
            registered = Some(shortcut.replace(
                "Alt",
                if cfg!(target_os = "macos") {
                    "Option"
                } else {
                    "Alt"
                },
            ));
            break;
        }
    }
    app.manage(ShortcutHint(registered));
    let open = MenuItem::with_id(app, "open", "打开主窗口", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "ask", "快速提问", true, None::<&str>)?;
    let proxy = MenuItem::with_id(app, "proxy", "切换系统代理", cfg!(windows), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "安全退出并恢复代理", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quick, &proxy, &quit])?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("Astelume")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => reveal(app, false),
            "ask" => reveal(app, true),
            "proxy" => tray_action(app, false),
            "quit" => tray_action(app, true),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                reveal(tray.app_handle(), false);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone())
    }
    let available = tray.build(app).is_ok();
    app.manage(TraySettings::load(
        app.path().app_config_dir()?.join("tray-close"),
        available,
    ));
    if let Some(main) = app.get_webview_window("main") {
        let window = main.clone();
        main.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if !window.state::<TraySettings>().resident() || window.hide().is_err() {
                    tray_action(window.app_handle(), true);
                }
            }
        });
    }
    Ok(())
}
