//! There is intentionally no IPC command for capture. The main window can
//! configure shortcuts and receive a completed, user-initiated action only.
use crate::backups::Result;
use serde::{Deserialize, Serialize};
#[cfg(windows)]
mod windows;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Shortcuts {
    enabled: bool,
    screenshot: String,
    selection: String,
}
impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            enabled: true,
            screenshot: "Ctrl+Shift+A".into(),
            selection: "Ctrl+Shift+E".into(),
        }
    }
}
#[cfg(any(test, windows))]
impl Shortcuts {
    fn valid(&self) -> bool {
        let valid = |s: &str| {
            ["Ctrl+Shift+", "Ctrl+Alt+", "Alt+Shift+"]
                .iter()
                .any(|prefix| {
                    s.strip_prefix(prefix)
                        .is_some_and(|key| key.len() == 1 && key.as_bytes()[0].is_ascii_uppercase())
                })
        };
        self.screenshot != self.selection && valid(&self.screenshot) && valid(&self.selection)
    }
    fn keys(&self) -> Vec<&str> {
        if self.enabled {
            vec![&self.screenshot, &self.selection]
        } else {
            vec![]
        }
    }
}
#[cfg(windows)]
#[derive(Default)]
struct Active {
    settings: std::sync::Mutex<Option<Shortcuts>>,
    running: std::sync::atomic::AtomicBool,
}
#[cfg(windows)]
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Action {
    Screenshot { image: String },
    Selection { action: &'static str, text: String },
}

#[cfg(windows)]
fn trigger(app: &tauri::AppHandle, key: &str) {
    use std::sync::atomic::Ordering;
    use tauri::{Emitter, Manager};
    let state = app.state::<Active>();
    let screenshot = {
        // A settings transaction may be waiting for the main thread.
        let Ok(guard) = state.settings.try_lock() else {
            return;
        };
        let Some(config) = guard.as_ref().filter(|c| c.keys().contains(&key)) else {
            return;
        };
        config.screenshot == key
    };
    if state.running.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = if screenshot {
            windows::region()
        } else {
            windows::selection()
        };
        app.state::<Active>()
            .running
            .store(false, Ordering::Release);
        match result {
            Ok(Some(action)) => {
                crate::quick_ask::reveal(&app, false);
                let _ = app.emit_to("main", "astelume://companion", action);
            }
            Ok(None) => (),
            Err(reason) => {
                crate::quick_ask::reveal(&app, false);
                let _ = app.emit_to("main", "astelume://tray-notice", reason);
            }
        }
    });
}
#[cfg(windows)]
fn configure(
    app: &tauri::AppHandle,
    change: Option<Shortcuts>,
    persist: bool,
) -> Result<Shortcuts> {
    use tauri::Manager;
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    const FAIL: &str = "快捷键已被占用或无法保存，请更换组合";
    let active = app.state::<Active>();
    let mut locked = active.settings.lock().map_err(|_| FAIL)?;
    let Some(next) = change else {
        return Ok(locked.clone().unwrap_or_default());
    };
    if !next.valid() {
        return Err("请使用两组不同的 Ctrl+Shift、Ctrl+Alt 或 Alt+Shift 加大写字母");
    }
    let previous = locked.as_ref().map(Shortcuts::keys).unwrap_or_default();
    let desired = next.keys();
    let manager = app.global_shortcut();
    let mut added: Vec<&str> = Vec::new();
    let save = || -> std::io::Result<()> {
        use std::io::Write;
        let dir = app.path().app_config_dir().map_err(std::io::Error::other)?;
        std::fs::create_dir_all(&dir)?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(&serde_json::to_vec(&next)?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join("companion-keys.json"))?;
        Ok(())
    };
    let result = (|| {
        for &key in &desired {
            if previous.contains(&key) {
                continue;
            }
            let label = key.to_string();
            manager
                .on_shortcut(key, move |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        trigger(app, &label)
                    }
                })
                .map_err(|_| FAIL)?;
            added.push(key);
        }
        if persist {
            save().map_err(|_| FAIL)?
        }
        Ok(())
    })();
    if let Err(e) = result {
        for k in added {
            let _ = manager.unregister(k);
        }
        return Err(e);
    }
    for old in previous {
        if !desired.contains(&old) {
            let _ = manager.unregister(old);
        }
    }
    *locked = Some(next.clone());
    Ok(next)
}
#[cfg(windows)]
pub fn setup(app: &tauri::App) {
    use tauri::Manager;
    app.manage(Active::default());
    let mut settings: Shortcuts = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|dir| std::fs::read(dir.join("companion-keys.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(Shortcuts::valid)
        .unwrap_or_default();
    if configure(app.handle(), Some(settings.clone()), false).is_err() {
        settings.enabled = false;
        let _ = configure(app.handle(), Some(settings), false);
    }
}
#[tauri::command]
pub async fn astelume_companion_settings(
    app: tauri::AppHandle,
    settings: Option<Shortcuts>,
) -> Result<Shortcuts> {
    #[cfg(windows)]
    {
        configure(&app, settings, true)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, settings);
        Err("仅 Windows 桌面端可用")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shortcuts_can_be_disabled_remapped_and_cannot_collide() {
        let mut s = Shortcuts::default();
        assert!(s.valid());
        assert_eq!(s.keys(), ["Ctrl+Shift+A", "Ctrl+Shift+E"]);
        for key in [
            "A",
            "Alt+Space",
            "Ctrl+Shift+Space",
            "Ctrl+Shift+E",
            "Ctrl+Alt+ab",
            "Ctrl+Alt+\n",
        ] {
            s.screenshot = key.into();
            assert!(!s.valid())
        }
        s.screenshot = "Alt+Shift+Z".into();
        assert!(s.valid());
        s.enabled = false;
        assert!(s.keys().is_empty())
    }
}
