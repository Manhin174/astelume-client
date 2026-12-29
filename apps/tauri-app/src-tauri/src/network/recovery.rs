use super::{system_proxy::Snapshot, tun::TunLease};
use crate::backups::{read_config, replace, safe_path, Result, IO};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Lease {
    pub pid: u32,
    pub started_at: i64,
    pub endpoint: String,
    pub original: Snapshot,
    pub phase: Phase,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Applying,
    Managed,
    Conflicted,
    Restoring,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SignedLease {
    lease: Lease,
    tag: Vec<u8>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SignedTun {
    tun: TunLease,
    tag: Vec<u8>,
}
const CORRUPT: &str = "代理快照损坏或无法认证，已停止自动写入";

impl Lease {
    pub fn managed(&self) -> Result<Snapshot> {
        let port = self
            .endpoint
            .strip_prefix("127.0.0.1:")
            .and_then(|s| s.parse::<u16>().ok())
            .ok_or(IO)?;
        if port < 1024
            || self.endpoint != format!("127.0.0.1:{port}")
            || self.pid == 0
            || self.started_at <= 0
        {
            return Err(IO);
        }
        self.original.validate()?;
        Ok(Snapshot {
            enabled: Some(1),
            server: Some(self.endpoint.clone()),
            bypass: Some("localhost;127.*;[::1];<local>".into()),
            pac: false,
        })
    }
}

pub struct RecoveryManager {
    dir: PathBuf,
    _lock: File,
    key: std::sync::OnceLock<hmac::Key>,
    pub last_event: Option<String>,
}
impl RecoveryManager {
    pub fn open(dir: &Path) -> Result<Self> {
        safe_path(dir)?;
        fs::create_dir_all(dir).map_err(|_| IO)?;
        let path = dir.join("owner.lock");
        safe_path(&path)?;
        let lock = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(path)
            .map_err(|_| IO)?;
        lock.try_lock()
            .map_err(|_| "其他 Astelume 实例正在管理网络")?;
        Ok(Self {
            dir: dir.to_owned(),
            _lock: lock,
            key: std::sync::OnceLock::new(),
            last_event: None,
        })
    }
    fn path(&self) -> PathBuf {
        self.dir.join("proxy-lease.json")
    }
    fn auth(&self, create: bool) -> Result<&hmac::Key> {
        if self.key.get().is_none() {
            let raw = if cfg!(test) {
                [23; 32]
            } else {
                crate::keyring::network_recovery_key(create)?
            };
            let _ = self.key.set(hmac::Key::new(hmac::HMAC_SHA256, &raw));
        }
        self.key.get().ok_or(IO)
    }
    pub fn read(&self) -> Result<Option<Lease>> {
        let Some(raw) = read_config(&self.path())? else {
            return Ok(None);
        };
        let signed: SignedLease = serde_json::from_slice(&raw).map_err(|_| CORRUPT)?;
        let bytes = serde_json::to_vec(&signed.lease).map_err(|_| CORRUPT)?;
        hmac::verify(self.auth(false)?, &bytes, &signed.tag).map_err(|_| CORRUPT)?;
        signed.lease.managed()?;
        Ok(Some(signed.lease))
    }
    pub fn write(&self, lease: Option<&Lease>) -> Result<()> {
        let desired = if let Some(lease) = lease {
            let bytes = serde_json::to_vec(lease).map_err(|_| IO)?;
            let tag = hmac::sign(self.auth(true)?, &bytes).as_ref().to_vec();
            Some(
                serde_json::to_vec(&SignedLease {
                    lease: lease.clone(),
                    tag,
                })
                .map_err(|_| IO)?,
            )
        } else {
            None
        };
        let prior = read_config(&self.path())?;
        replace(&self.path(), prior.as_deref(), desired.as_deref())?;
        if read_config(&self.path())? != desired {
            return Err(IO);
        }
        Ok(())
    }
    pub fn tun(&self) -> Result<Option<TunLease>> {
        let Some(raw) = read_config(&self.dir.join("tun-lease.json"))? else {
            return Ok(None);
        };
        let signed: SignedTun = serde_json::from_slice(&raw).map_err(|_| CORRUPT)?;
        let msg = serde_json::to_vec(&("astelume.tun.v1", &signed.tun)).map_err(|_| CORRUPT)?;
        hmac::verify(self.auth(false)?, &msg, &signed.tag).map_err(|_| CORRUPT)?;
        signed.tun.validate()?;
        Ok(Some(signed.tun))
    }
    pub fn write_tun(&self, lease: Option<&TunLease>) -> Result<()> {
        let path = self.dir.join("tun-lease.json");
        let desired = if let Some(tun) = lease {
            tun.validate()?;
            let msg = serde_json::to_vec(&("astelume.tun.v1", tun)).map_err(|_| IO)?;
            let tag = hmac::sign(self.auth(true)?, &msg).as_ref().to_vec();
            Some(
                serde_json::to_vec(&SignedTun {
                    tun: tun.clone(),
                    tag,
                })
                .map_err(|_| IO)?,
            )
        } else {
            None
        };
        let prior = read_config(&path)?;
        replace(&path, prior.as_deref(), desired.as_deref())?;
        if read_config(&path)? != desired {
            return Err(IO);
        }
        Ok(())
    }
    pub fn record(&mut self, event: &'static str) {
        if self.last_event.as_deref() == Some(event) {
            return;
        }
        self.last_event = Some(event.to_owned());
        let path = self.dir.join("recovery.jsonl");
        if safe_path(&path).is_err() {
            return;
        }
        // Fixed event identifiers only. No snapshot, proxy values, URLs or child output.
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let line = serde_json::json!({"at":chrono::Utc::now().to_rfc3339(),"event":event});
            let _ = writeln!(file, "{line}");
            let _ = file.sync_data();
        }
    }
}
