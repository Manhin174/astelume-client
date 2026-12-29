use super::recovery::{Lease, Phase, RecoveryManager};
use crate::backups::{hash, Result};
use serde::{Deserialize, Serialize};
const CONFLICT: &str = "检测到系统代理所有权冲突，已保留当前设置";
const CHECK: &str = "系统代理写入后复核失败";
#[derive(Clone, Serialize, Deserialize, Default, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    pub enabled: Option<u32>,
    pub server: Option<String>,
    pub bypass: Option<String>,
    pub pac: bool,
}
impl Snapshot {
    pub fn validate(&self) -> Result<()> {
        if !matches!(self.enabled, None | Some(0 | 1))
            || self.pac
            || [self.server.as_deref(), self.bypass.as_deref()]
                .into_iter()
                .flatten()
                .any(|s| {
                    s.len() > 8192
                        || s.contains(['@', '?', '#', '/', '\\'])
                        || s.chars().any(char::is_control)
                })
        {
            return Err("检测到自动配置脚本或敏感代理字段，请先在 Windows 中手动处理");
        }
        Ok(())
    }
    pub fn revision(&self) -> String {
        hash(&serde_json::to_vec(self).unwrap_or_default())
    }
    // Disable first on release. Activate last on acquisition. An interrupted
    // sequence is recoverable only at a known, journaled transition.
    fn transitions(&self, target: &Self) -> Vec<Self> {
        let mut step = self.clone();
        let mut list = vec![step.clone()];
        if target.enabled != Some(1) {
            step.enabled = target.enabled;
            list.push(step.clone())
        }
        step.server.clone_from(&target.server);
        list.push(step.clone());
        step.bypass.clone_from(&target.bypass);
        list.push(step);
        list.push(target.clone());
        list.dedup();
        list
    }
}

pub trait Registry: Send {
    fn read(&self) -> Result<Snapshot>;
    fn change_one(&mut self, old: &Snapshot, new: &Snapshot) -> Result<()>;
    fn refresh(&mut self) -> Result<()>;
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ownership {
    pub state: &'static str,
    pub revision: String,
    pub last_event: Option<String>,
    pub can_release: bool,
    pub can_disable: bool,
}
pub struct SystemProxyManager<R: Registry> {
    pub registry: R,
    pub recovery: RecoveryManager,
    conflict: bool,
    monitoring: bool,
}
impl<R: Registry> SystemProxyManager<R> {
    pub fn new(registry: R, recovery: RecoveryManager) -> Self {
        Self {
            registry,
            recovery,
            conflict: false,
            monitoring: false,
        }
    }
    fn conflict(&mut self) -> &'static str {
        self.conflict = true;
        self.monitoring = false;
        if let Ok(Some(mut lease)) = self.recovery.read() {
            if lease.phase == Phase::Managed {
                lease.phase = Phase::Conflicted;
                let _ = self.recovery.write(Some(&lease));
            }
        }
        self.recovery.record("ownership-conflict");
        CONFLICT
    }
    pub fn monitor(&mut self) {
        if self.monitoring {
            self.status();
        }
    }
    pub fn status(&mut self) -> Ownership {
        let Ok(current) = self.registry.read() else {
            return Ownership {
                state: "degraded",
                revision: String::new(),
                last_event: Some("registry-unavailable".into()),
                can_release: false,
                can_disable: false,
            };
        };
        let mut can_release = false;
        let mut can_disable = false;
        let state = match self.recovery.read() {
            Ok(Some(lease))
                if !self.conflict
                    && lease.phase == Phase::Managed
                    && lease.managed().as_ref() == Ok(&current) =>
            {
                "managed"
            }
            Ok(Some(lease)) => {
                can_release = current.enabled != Some(1)
                    || current
                        .server
                        .as_ref()
                        .is_none_or(|s| !s.contains(&lease.endpoint));
                can_disable = current.enabled == Some(1)
                    && current.server.as_deref() == Some(&lease.endpoint)
                    && !current.pac;
                self.conflict();
                "degraded"
            }
            Ok(None) if current.validate().is_err() => "degraded",
            Ok(None) if current.enabled == Some(1) => "external",
            Ok(None) => "unmanaged",
            Err(_) => "degraded",
        };
        Ownership {
            state,
            revision: current.revision(),
            last_event: self.recovery.last_event.clone(),
            can_release,
            can_disable,
        }
    }
    fn swap(&mut self, from: &Snapshot, to: &Snapshot) -> Result<()> {
        self.follow(&from.transitions(to))
    }
    fn follow(&mut self, path: &[Snapshot]) -> Result<()> {
        for pair in path.windows(2) {
            if self.registry.read()? != pair[0] {
                return Err(self.conflict());
            }
            self.registry.change_one(&pair[0], &pair[1])?;
            if self.registry.read()? != pair[1] {
                return Err(CHECK);
            }
        }
        self.registry.refresh()?;
        if self.registry.read()? != *path.last().ok_or(CHECK)? {
            return Err(CHECK);
        }
        Ok(())
    }
    /// An explicit tray action can release our own lease or claim an idle
    /// system proxy. Only Network Center can ask to take over an external one.
    #[cfg(desktop)]
    pub fn toggle_owned(
        &mut self,
        target: impl FnOnce() -> Result<(u32, i64, u16)>,
    ) -> Result<bool> {
        let state = self.status();
        match state.state {
            "managed" => {
                self.recover("released")?;
                Ok(false)
            }
            "unmanaged" => {
                let (pid, started, port) = target()?;
                self.acquire(pid, started, port, &state.revision, false)?;
                Ok(true)
            }
            _ => Err("存在外部代理或恢复冲突，请在网络中心核对"),
        }
    }
    pub fn acquire(
        &mut self,
        pid: u32,
        started_at: i64,
        port: u16,
        revision: &str,
        take_over: bool,
    ) -> Result<()> {
        if self.recovery.tun()?.is_some() {
            return Err("TUN 租约存在，请先安全停止并恢复");
        }
        if self.recovery.read()?.is_some() {
            return Err("请先解除现有托管状态");
        }
        let original = self.registry.read()?;
        original.validate()?;
        if revision != original.revision() || (original.enabled == Some(1) && !take_over) {
            return Err(CONFLICT);
        }
        let mut lease = Lease {
            pid,
            started_at,
            endpoint: format!("127.0.0.1:{port}"),
            original,
            phase: Phase::Applying,
        };
        let desired = lease.managed()?;
        if lease.original.enabled == Some(1) && lease.original.server == desired.server {
            return Err(CONFLICT);
        }
        self.recovery.write(Some(&lease))?;
        self.conflict = false;
        let changed = self.swap(&lease.original, &desired).and_then(|_| {
            lease.phase = Phase::Managed;
            self.recovery.write(Some(&lease))
        });
        if let Err(error) = changed {
            self.recovery.record("activation-failed");
            let _ = self.recover("activation-rolled-back");
            return Err(error);
        }
        self.recovery.record("acquired");
        self.monitoring = true;
        Ok(())
    }
    pub fn recover(&mut self, event: &'static str) -> Result<()> {
        let Some(mut lease) = self.recovery.read()? else {
            return Ok(());
        };
        let owned = lease.managed()?;
        let current = self.registry.read()?;
        let expected = match lease.phase {
            Phase::Applying => lease.original.transitions(&owned).contains(&current),
            Phase::Managed => current == owned,
            Phase::Conflicted => false,
            Phase::Restoring => owned.transitions(&lease.original).contains(&current),
        };
        if !expected && current != lease.original {
            return Err(self.conflict());
        }
        if current != lease.original {
            // An interrupted acquisition must stay in Applying until it is
            // completely unwound, so a second interruption remains detectable.
            if lease.phase != Phase::Applying {
                lease.phase = Phase::Restoring;
                self.recovery.write(Some(&lease))?;
            }
            let result = if lease.phase == Phase::Applying {
                // Undo a partial acquisition along its exact reverse path so
                // another hard exit at any intermediate point is recoverable.
                let mut steps = lease.original.transitions(&owned);
                steps.truncate(steps.iter().position(|v| v == &current).ok_or(CHECK)? + 1);
                steps.reverse();
                self.follow(&steps)
            } else {
                self.swap(&current, &lease.original)
            };
            if let Err(e) = result {
                self.recovery.record("restore-failed");
                return Err(e);
            }
        } else {
            self.registry.refresh()?;
        }
        self.recovery.write(None)?;
        self.conflict = false;
        self.monitoring = false;
        self.recovery.record(event);
        Ok(())
    }
    // Explicit, revision-bound opt-out when a user edits the bypass list but
    // Windows still points at our endpoint. No other registry value is touched.
    pub fn disable_endpoint(&mut self, revision: &str) -> Result<()> {
        let status = self.status();
        if !status.can_disable || status.revision != revision || revision.is_empty() {
            return Err(CONFLICT);
        }
        let from = self.registry.read()?;
        if from.revision() != revision {
            return Err(CONFLICT);
        }
        let to = Snapshot {
            enabled: Some(0),
            ..from.clone()
        };
        self.swap(&from, &to)?;
        self.recovery.write(None)?;
        self.conflict = false;
        self.monitoring = false;
        self.recovery.record("managed-endpoint-disabled");
        Ok(())
    }
    pub fn relinquish(&mut self, revision: &str) -> Result<()> {
        let status = self.status();
        if !status.can_release || status.revision != revision || revision.is_empty() {
            return Err(CONFLICT);
        }
        self.recovery.write(None)?;
        self.conflict = false;
        self.monitoring = false;
        self.recovery.record("relinquished-without-write");
        Ok(())
    }
}

pub struct WinRegistry;
#[cfg(windows)]
const ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
#[cfg(windows)]
const ACCESS: &str = "无法访问当前用户的系统代理配置";
#[cfg(windows)]
impl Registry for WinRegistry {
    fn read(&self) -> Result<Snapshot> {
        use winreg::{enums::HKEY_CURRENT_USER, types::FromRegValue, RegKey};
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(ROOT)
            .map_err(|_| ACCESS)?;
        fn read<T: FromRegValue>(key: &RegKey, name: &str) -> Result<Option<T>> {
            match key.get_value(name) {
                Ok(v) => Ok(Some(v)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(_) => Err(ACCESS),
            }
        }
        Ok(Snapshot {
            enabled: read(&key, "ProxyEnable")?,
            server: read(&key, "ProxyServer")?,
            bypass: read(&key, "ProxyOverride")?,
            pac: read::<String>(&key, "AutoConfigURL")?.is_some_and(|s| !s.is_empty()),
        })
    }
    fn change_one(&mut self, old: &Snapshot, new: &Snapshot) -> Result<()> {
        use winreg::{
            enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
            types::ToRegValue,
            RegKey,
        };
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(ROOT, KEY_SET_VALUE)
            .map_err(|_| ACCESS)?;
        fn set<T: ToRegValue>(key: &RegKey, name: &str, value: &Option<T>) -> Result<()> {
            match value {
                Some(v) => key.set_value(name, v),
                None => key.delete_value(name),
            }
            .map_err(|_| ACCESS)
        }
        if self.read()? != *old {
            return Err(CONFLICT);
        }
        if old.enabled != new.enabled {
            set(&key, "ProxyEnable", &new.enabled)
        } else if old.server != new.server {
            set(&key, "ProxyServer", &new.server)
        } else {
            set(&key, "ProxyOverride", &new.bypass)
        }
    }
    fn refresh(&mut self) -> Result<()> {
        use windows_sys::Win32::Networking::WinInet::{
            InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
        };
        for option in [INTERNET_OPTION_SETTINGS_CHANGED, INTERNET_OPTION_REFRESH] {
            // SAFETY: these two notification options take no buffer or handle.
            if unsafe { InternetSetOptionW(std::ptr::null(), option, std::ptr::null(), 0) } == 0 {
                return Err("Windows 代理设置刷新失败");
            }
        }
        Ok(())
    }
}
#[cfg(not(windows))]
impl Registry for WinRegistry {
    fn read(&self) -> Result<Snapshot> {
        Err("仅 Windows 支持系统代理")
    }
    fn change_one(&mut self, _: &Snapshot, _: &Snapshot) -> Result<()> {
        Err("仅 Windows 支持系统代理")
    }
    fn refresh(&mut self) -> Result<()> {
        Err("仅 Windows 支持系统代理")
    }
}
