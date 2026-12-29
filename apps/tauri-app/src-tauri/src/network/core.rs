use super::{
    ports,
    routing::{check, NetworkPurpose, NetworkRoute},
    supervisor::{Controller, ManagedProcess},
};
use crate::{
    backups::{self, Result, IO},
    job::Job,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
const LIMIT: u64 = 256 * 1024 * 1024;
const BAD_CORE: &str = "代理内核二进制、版本或 SHA-256 校验不通过";
const START: &str = "无法启动已校验的代理内核";
const CONTROL: &str = "本地内核控制接口未就绪";
const INVALID: &str = "内核拒绝配置，未应用变更";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CoreKind {
    Mihomo,
    SingBox,
}

impl CoreKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Mihomo => "mihomo",
            Self::SingBox => "sing-box",
        }
    }
    fn manifest(self) -> &'static str {
        match self {
            Self::Mihomo => "installed.json",
            Self::SingBox => "sing-box-installed.json",
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Installed {
    pub name: CoreKind,
    pub version: String,
    pub sha256: String,
}
#[derive(Serialize)]
pub struct AdapterInfo {
    name: &'static str,
    version: Option<String>,
    supported: bool,
}
pub struct CoreSet {
    pub selected: Option<CoreKind>,
    mihomo: Result<Option<CheckedBinary>>,
    sing_box: Result<Option<CheckedBinary>>,
}
impl CoreSet {
    pub fn open(dir: &Path) -> Self {
        // Wave 2 persisted only installed.json. Never substitute a working
        // binary when the explicit selection or its manifest is damaged.
        let selected = match backups::read_config(&dir.join("selected-core.json")) {
            Ok(None)
                if matches!(
                    backups::read_config(&dir.join(CoreKind::SingBox.manifest())),
                    Ok(None)
                ) =>
            {
                Some(CoreKind::Mihomo)
            }
            Ok(None) => None,
            Ok(Some(data)) => serde_json::from_slice(&data).ok(),
            Err(_) => None,
        };
        Self {
            selected,
            mihomo: CheckedBinary::load(dir.to_owned(), CoreKind::Mihomo),
            sing_box: CheckedBinary::load(dir.to_owned(), CoreKind::SingBox),
        }
    }
    fn entry(&self, kind: CoreKind) -> &Result<Option<CheckedBinary>> {
        match kind {
            CoreKind::Mihomo => &self.mihomo,
            CoreKind::SingBox => &self.sing_box,
        }
    }
    pub fn active(&self) -> Result<Option<&CheckedBinary>> {
        self.entry(self.selected.ok_or(BAD_CORE)?)
            .as_ref()
            .map(Option::as_ref)
            .map_err(|err| *err)
    }
    pub fn adapters(&self) -> [AdapterInfo; 2] {
        [CoreKind::Mihomo, CoreKind::SingBox].map(|kind| AdapterInfo {
            name: kind.name(),
            supported: cfg!(windows),
            version: self
                .entry(kind)
                .as_ref()
                .ok()
                .and_then(Option::as_ref)
                .map(|i| i.installed.version.clone()),
        })
    }
    pub fn select(&mut self, dir: &Path, kind: CoreKind) -> Result<()> {
        let path = dir.join("selected-core.json");
        let old = backups::read_config(&path)?;
        backups::replace(
            &path,
            old.as_deref(),
            Some(&serde_json::to_vec(&kind).map_err(|_| IO)?),
        )?;
        self.selected = Some(kind);
        Ok(())
    }
    pub fn install(&mut self, dir: &Path, path: &Path, sha: String) -> Result<()> {
        let kind = self.selected.ok_or(BAD_CORE)?;
        let binary = CheckedBinary::install(dir, path, sha, kind)?;
        match kind {
            CoreKind::Mihomo => self.mihomo = Ok(Some(binary)),
            CoreKind::SingBox => self.sing_box = Ok(Some(binary)),
        }
        Ok(())
    }
}

pub trait ProxyCoreAdapter: Send {
    fn kind(&self) -> CoreKind;
    fn validate(&self, config: &Value) -> Result<()>;
    fn start(&self, config: &Value) -> Result<Box<dyn ManagedProcess>>;
}
pub struct Mihomo(CheckedBinary);
pub struct SingBox(CheckedBinary);

#[derive(Clone)]
pub struct CheckedBinary {
    dir: PathBuf,
    pub installed: Installed,
}
fn fingerprint(input: &mut File) -> Result<String> {
    if input.metadata().map_err(|_| IO)?.len() > LIMIT {
        return Err(BAD_CORE);
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut input.take(LIMIT + 1), &mut hash).map_err(|_| IO)?;
    Ok(format!("{:x}", hash.finalize()))
}
fn digest_ok(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn guarded(path: &Path) -> Result<File> {
    backups::safe_path(path)?;
    if !path.is_file() {
        return Err(BAD_CORE);
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Keep a read-only handle denying replacement and writes until spawn.
        options.share_mode(1);
    }
    options.open(path).map_err(|_| IO)
}

impl CheckedBinary {
    pub fn adapter(&self) -> Box<dyn ProxyCoreAdapter> {
        match self.installed.name {
            CoreKind::Mihomo => Box::new(Mihomo(self.clone())),
            CoreKind::SingBox => Box::new(SingBox(self.clone())),
        }
    }
    fn load(dir: PathBuf, kind: CoreKind) -> Result<Option<Self>> {
        let Some(meta) = backups::read_config(&dir.join(kind.manifest()))? else {
            return Ok(None);
        };
        let installed: Installed = serde_json::from_slice(&meta).map_err(|_| BAD_CORE)?;
        if installed.name != kind
            || !digest_ok(&installed.sha256)
            || !version_ok(kind, &installed.version)
        {
            return Err(BAD_CORE);
        }
        let this = Self { dir, installed };
        this.verify()?;
        Ok(Some(this))
    }
    fn install(dir: &Path, path: &Path, sha256: String, kind: CoreKind) -> Result<Self> {
        check(NetworkPurpose::CoreUpdate, NetworkRoute::Direct, None, None)?;
        if !cfg!(windows)
            || !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
            || !digest_ok(&sha256)
            || path.to_string_lossy().starts_with(r"\\")
        {
            return Err(BAD_CORE);
        }
        let mut source = guarded(path)?;
        if source.metadata().map_err(|_| IO)?.len() > LIMIT {
            return Err(BAD_CORE);
        }
        backups::safe_path(dir)?;
        fs::create_dir_all(dir).map_err(|_| IO)?;
        let mut stage = tempfile::Builder::new()
            .suffix(".exe")
            .tempfile_in(dir)
            .map_err(|_| IO)?;
        if std::io::copy(&mut (&mut source).take(LIMIT + 1), &mut stage).map_err(|_| IO)? > LIMIT {
            return Err(BAD_CORE);
        }
        stage.as_file().sync_all().map_err(|_| IO)?;
        let stage = stage.into_temp_path();
        let sha256 = sha256.to_ascii_lowercase();
        let mut this = Self {
            dir: dir.to_owned(),
            installed: Installed {
                name: kind,
                version: String::new(),
                sha256,
            },
        };
        if fingerprint(&mut guarded(&stage)?)? != this.installed.sha256 {
            return Err(BAD_CORE);
        }
        let exe = this.path();
        let manifest = dir.join(kind.manifest());
        let prior = backups::read_config(&manifest)?;
        backups::safe_path(&exe)?;
        if !exe.try_exists().map_err(|_| IO)? {
            stage.persist_noclobber(&exe).map_err(|_| IO)?;
        } else if fingerprint(&mut guarded(&exe)?)? != this.installed.sha256 {
            // Only an explicit, verified re-import may repair an app-owned
            // content-addressed copy. Never replace an unclaimed collision.
            let recorded: Installed =
                serde_json::from_slice(prior.as_deref().ok_or(BAD_CORE)?).map_err(|_| BAD_CORE)?;
            if recorded.name != kind
                || recorded.sha256 != this.installed.sha256
                || !version_ok(kind, &recorded.version)
            {
                return Err(BAD_CORE);
            }
            stage.persist(&exe).map_err(|_| IO)?;
        }
        let version = this.run_checked(true, None)?;
        this.installed.version = version;
        backups::replace(
            &manifest,
            prior.as_deref(),
            Some(&serde_json::to_vec(&this.installed).map_err(|_| IO)?),
        )?;
        Ok(this)
    }
    fn path(&self) -> PathBuf {
        self.dir.join(format!(
            "{}-{}.exe",
            self.installed.name.name(),
            self.installed.sha256
        ))
    }
    fn verify(&self) -> Result<File> {
        let mut lock = guarded(&self.path())?;
        if fingerprint(&mut lock)? != self.installed.sha256 {
            return Err(BAD_CORE);
        }
        Ok(lock)
    }
    fn spawn(&self, version: bool, validate: bool, config: Option<&Value>) -> Result<ChildGuard> {
        let _lock = self.verify()?;
        let mut cmd = Command::new(self.path());
        cmd.current_dir(&self.dir).env_clear().stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
            for key in ["SystemRoot", "WINDIR", "TEMP", "TMP"] {
                if let Some(value) = std::env::var_os(key) {
                    cmd.env(key, value);
                }
            }
        }
        let sing = self.installed.name == CoreKind::SingBox;
        if version {
            cmd.arg(if sing { "version" } else { "-v" })
                .stdout(Stdio::piped())
                .stdin(Stdio::null());
        } else if sing {
            cmd.args([if validate { "check" } else { "run" }, "-c", "stdin"])
                .stdout(Stdio::null())
                .stdin(Stdio::piped());
        } else {
            cmd.arg("-d")
                .arg(&self.dir)
                .args(["-f", "-"])
                .stdout(Stdio::null())
                .stdin(Stdio::piped());
            if validate {
                cmd.arg("-t");
            }
        }
        let mut child = cmd.spawn().map_err(|_| START)?;
        let job = Job::attach(&child).map_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
            START
        })?;
        let mut guard = ChildGuard { child, _job: job };
        if let Some(cfg) = config {
            let bytes = serde_json::to_vec(cfg).map_err(|_| INVALID)?;
            let mut stdin = guard.child.stdin.take().ok_or(START)?;
            // Dropping ChildStdin signals EOF. Bound even a stalled or incompatible binary.
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            thread::spawn(move || {
                let _ = tx.send(stdin.write_all(&bytes));
            });
            rx.recv_timeout(Duration::from_secs(3))
                .map_err(|_| START)?
                .map_err(|_| START)?;
        }
        Ok(guard)
    }
    fn run_checked(&self, version: bool, config: Option<&Value>) -> Result<String> {
        let mut guard = self.spawn(version, !version, config)?;
        let stdout = guard.child.stdout.take().map(|out| {
            thread::spawn(move || {
                let mut data = String::new();
                let _ = out.take(4096).read_to_string(&mut data);
                data
            })
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = guard.child.try_wait().map_err(|_| START)? {
                if !status.success() {
                    return Err(if version { BAD_CORE } else { INVALID });
                }
                break;
            }
            if Instant::now() > deadline {
                return Err("内核校验超时");
            }
            thread::sleep(Duration::from_millis(35));
        }
        drop(guard);
        if let Some(reader) = stdout {
            let output = reader.join().map_err(|_| BAD_CORE)?;
            let first = output.lines().next().unwrap_or("");
            let kind = self.installed.name;
            let prefix = match kind {
                CoreKind::Mihomo => "mihomo ",
                CoreKind::SingBox => "sing-box version ",
            };
            if !first.to_ascii_lowercase().starts_with(prefix) {
                return Err(BAD_CORE);
            }
            let version = first
                .split_ascii_whitespace()
                .find(|p| version_ok(kind, p))
                .ok_or(BAD_CORE)?;
            return Ok(version.to_owned());
        }
        Ok(String::new())
    }
}
fn version_ok(kind: CoreKind, text: &str) -> bool {
    if kind == CoreKind::SingBox {
        let version = text.strip_prefix('v').unwrap_or(text);
        return text.len() <= 64
            && text.ends_with(|c: char| c.is_ascii_alphanumeric())
            && text
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_+".contains(&b))
            && version.split(['-', '+']).next().is_some_and(|n| {
                let mut parts = n.split('.');
                (0..3).all(|_| parts.next().is_some_and(|v| v.parse::<u32>().is_ok()))
                    && parts.next().is_none()
            });
    }
    text.len() <= 64
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        && (text
            .strip_prefix('v')
            .is_some_and(|t| t.starts_with(|c: char| c.is_ascii_digit()) && t.contains('.'))
            || text.starts_with("alpha-"))
}
impl ProxyCoreAdapter for Mihomo {
    fn kind(&self) -> CoreKind {
        CoreKind::Mihomo
    }
    fn validate(&self, config: &Value) -> Result<()> {
        self.0.run_checked(false, Some(config)).map(drop)
    }
    fn start(&self, config: &Value) -> Result<Box<dyn ManagedProcess>> {
        Ok(Box::new(self.0.spawn(false, false, Some(config))?))
    }
}

impl ProxyCoreAdapter for SingBox {
    fn kind(&self) -> CoreKind {
        CoreKind::SingBox
    }
    fn validate(&self, config: &Value) -> Result<()> {
        self.0.run_checked(false, Some(config)).map(drop)
    }
    fn start(&self, config: &Value) -> Result<Box<dyn ManagedProcess>> {
        let binary = self.0.clone();
        super::relay::RollingCore::start(config, move |candidate| {
            binary.run_checked(false, Some(candidate))?;
            Ok(Box::new(binary.spawn(false, false, Some(candidate))?))
        })
    }
}

struct ChildGuard {
    child: Child,
    _job: Job,
}
impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl ManagedProcess for ChildGuard {
    fn pid(&self) -> u32 {
        self.child.id()
    }
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
    fn owns(&self, port: u16) -> bool {
        ports::belongs_to(self.pid(), port)
    }
    fn control(&mut self, controller: &Controller, config: Option<&Value>) -> Result<()> {
        let port = controller.port;
        if !self.owns(port) {
            return Err(CONTROL);
        }
        let timeout = Duration::from_secs(3);
        let mut socket = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), timeout)
            .map_err(|_| CONTROL)?;
        if !self.owns(port) {
            return Err(CONTROL);
        }
        socket
            .set_write_timeout(Some(timeout))
            .map_err(|_| CONTROL)?;
        socket
            .set_read_timeout(Some(timeout))
            .map_err(|_| CONTROL)?;
        let (method, body) = if let Some(cfg) = config {
            (
                "PUT /configs?force=true",
                json!({"path":"","payload":cfg.to_string()}).to_string(),
            )
        } else {
            ("GET /configs", String::new())
        };
        write!(socket,"{method} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",controller.secret,body.len()).map_err(|_|CONTROL)?;
        let mut status = String::new();
        BufReader::new(socket.take(512))
            .read_line(&mut status)
            .map_err(|_| CONTROL)?;
        if !matches!(status.split_ascii_whitespace().nth(1), Some("200" | "204")) {
            return Err(CONTROL);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/test-support/compile.rs"
    ));
    #[cfg(windows)]
    #[test]
    fn sing_box_is_independent_checks_stdin_and_swaps_only_ready_children() {
        use crate::network::{chain::Plan, supervisor::CoreSupervisor};
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path();
        let exe = offline_peer(path);
        let sha = backups::hash(&fs::read(&exe).unwrap());
        let mut set = CoreSet::open(path);
        set.install(path, &exe, sha.clone()).unwrap();
        set.select(path, CoreKind::SingBox).unwrap();
        assert!(set.active().unwrap().is_none());
        set.install(path, &exe, sha).unwrap();
        let set = CoreSet::open(path);
        assert_eq!(set.selected, Some(CoreKind::SingBox));
        assert_eq!(set.adapters()[0].version.as_deref(), Some("v1.19.2"));
        assert_eq!(set.adapters()[1].version.as_deref(), Some("1.12.0"));
        let checked = set.active().unwrap().unwrap();
        let core = checked.adapter();
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let plan = Plan {
            front_id: "node-a".into(),
            landing_id: "exit-b".into(),
            mixed_port: port,
        };
        let cfg = |label: &str| json!({"inbounds":[{"listen_port":port}],"outbounds":[{"detour":"node-a"}],"label":label});
        let read = || {
            let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut data = [0u8; 3];
            socket.read_exact(&mut data).unwrap();
            data
        };
        let mut supervisor = CoreSupervisor::default();
        supervisor
            .start(core.as_ref(), plan.clone(), cfg("one"))
            .unwrap();
        assert_eq!(&read(), b"one");
        let first = supervisor.identity();
        let owner = supervisor.proxy_owner().unwrap();
        assert_eq!(owner.0, std::process::id());
        assert!(supervisor
            .reload(core.as_ref(), plan.clone(), cfg("invalid-config"))
            .is_err());
        assert!(supervisor
            .reload(core.as_ref(), plan.clone(), cfg("reject-load"))
            .unwrap_err()
            .contains("已回滚"));
        assert_eq!(supervisor.identity(), first);
        assert_eq!(&read(), b"one");
        supervisor.reload(core.as_ref(), plan, cfg("two")).unwrap();
        assert_ne!(supervisor.identity(), first);
        assert_eq!(supervisor.proxy_owner(), Some(owner));
        assert_eq!(&read(), b"two");
        supervisor.stop();
        assert!(ports::reserve(port).is_ok());
        fs::write(checked.path(), b"tampered").unwrap();
        let mut set = CoreSet::open(path);
        assert!(set.active().is_err());
        assert_eq!(set.selected, Some(CoreKind::SingBox));
        set.select(path, CoreKind::Mihomo).unwrap();
        assert!(set.active().unwrap().is_some());
        fs::write(path.join("selected-core.json"), b"unknown").unwrap();
        assert!(CoreSet::open(path).active().is_err());
        fs::remove_file(path.join("selected-core.json")).unwrap();
        assert_eq!(CoreSet::open(path).selected, None);
    }

    #[cfg(windows)]
    #[test]
    fn explicit_verified_reimport_can_only_repair_its_own_installed_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path();
        let exe = offline_peer(path);
        let sha = backups::hash(&fs::read(&exe).unwrap());
        let kind = CoreKind::SingBox;
        let dest = path.join(format!("sing-box-{sha}.exe"));
        fs::write(&dest, b"foreign").unwrap();
        assert!(CheckedBinary::install(path, &exe, sha.clone(), kind).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"foreign");
        fs::remove_file(&dest).unwrap();
        CheckedBinary::install(path, &exe, sha.clone(), kind).unwrap();
        fs::write(&dest, b"corrupt").unwrap();
        assert!(CheckedBinary::load(path.to_owned(), kind).is_err());
        assert!(CheckedBinary::install(path, &dest, sha.clone(), kind).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"corrupt");
        CheckedBinary::install(path, &exe, sha, kind).unwrap();
        assert!(CheckedBinary::load(path.to_owned(), kind)
            .unwrap()
            .is_some());
    }

    #[cfg(windows)]
    #[test]
    fn offline_child_sha_stdin_pid_control_reload_and_reap() {
        use crate::network::{chain::Plan, supervisor::CoreSupervisor};
        let tmp = tempfile::tempdir().unwrap();
        let exe = offline_peer(tmp.path());
        let dir = tmp.path().join("managed core");
        let sha = backups::hash(&fs::read(&exe).unwrap());
        let core = CheckedBinary::install(&dir, &exe, sha, CoreKind::Mihomo).unwrap();
        assert_eq!(core.installed.version, "v1.19.2");
        let core = Mihomo(
            CheckedBinary::load(dir.clone(), CoreKind::Mihomo)
                .unwrap()
                .unwrap(),
        );
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let plan = Plan {
            front_id: "node-a".into(),
            landing_id: "exit-b".into(),
            mixed_port: port,
        };
        let cfg = |label: &str| json!({"mixed-port":port,"dialer-proxy":"node-a","label":label});
        let mut supervisor = CoreSupervisor::default();
        supervisor.start(&core, plan.clone(), cfg("first")).unwrap();
        assert!(supervisor.healthy());
        assert_eq!(supervisor.proxy_owner(), supervisor.identity());
        assert!(supervisor
            .reload(&core, plan.clone(), cfg("invalid-config"))
            .is_err());
        assert!(supervisor.healthy());
        supervisor
            .reload(&core, plan.clone(), cfg("second"))
            .unwrap();
        let error = supervisor
            .reload(&core, plan.clone(), cfg("reject-load"))
            .unwrap_err();
        assert!(error.contains("已回滚"));
        assert!(supervisor.healthy());
        supervisor.stop();
        assert!(ports::reserve(port).is_ok());
        supervisor.start(&core, plan.clone(), cfg("third")).unwrap();
        let _ = supervisor.reload(&core, plan, cfg("simulate-crash"));
        for _ in 0..30 {
            if supervisor.plan().is_none() || supervisor.poll_crashed() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(supervisor.plan().is_none());
        assert!(ports::reserve(port).is_ok());
        fs::write(core.0.path(), b"modified").unwrap();
        assert!(CheckedBinary::load(dir, CoreKind::Mihomo).is_err());
    }
    #[test]
    fn refuses_unverified_binaries_before_execution() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.exe");
        fs::write(&path, b"fixture").unwrap();
        assert!(
            CheckedBinary::install(tmp.path(), &path, "a".repeat(64), CoreKind::Mihomo).is_err()
        );
        assert!(!tmp.path().join("installed.json").exists());
        assert!(version_ok(CoreKind::Mihomo, "v1.19.5"));
        assert!(version_ok(CoreKind::SingBox, "1.14.0-beta.1"));
        for malformed in ["vv1.13.4", "1.12", "1.2.3-", "1.2.3.4", "1.12.0\nprivate"] {
            assert!(!version_ok(CoreKind::SingBox, malformed));
        }
        assert!(!version_ok(CoreKind::Mihomo, "v1.19.5\nsecret"));
    }
}
