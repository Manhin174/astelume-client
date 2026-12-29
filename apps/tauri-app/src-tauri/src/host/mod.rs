mod sessions;
mod store;
mod tasks;
#[cfg(test)]
mod tests;
mod workspace;

use crate::wire::{
    transport::{limits, Hello, SessionIo},
    *,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use store::Store;
use tokio::{
    net::{TcpListener, TcpStream},
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    accept_hdr_async_with_config, tungstenite::handshake::server, MaybeTlsStream,
};
const IO: &str = "主机配置、状态目录或系统密钥链不可用";

#[derive(Deserialize, Clone, Serialize)]
#[serde(deny_unknown_fields)]
struct Program {
    path: PathBuf,
    sha256: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    listen: SocketAddr,
    allowed_workspaces: BTreeMap<String, PathBuf>,
    codex: Option<Program>,
    claude: Option<Program>,
}
impl Config {
    fn validate(&mut self) -> Result<()> {
        if !private(self.listen.ip())
            || self.listen.port() < 1024
            || self.allowed_workspaces.is_empty()
            || self.allowed_workspaces.len() > 32
        {
            return Err(DENIED);
        }
        for (id, path) in &mut self.allowed_workspaces {
            if id.is_empty()
                || id.len() > 48
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err(INVALID);
            }
            *path = workspace::canonical_root(path)?;
        }
        for program in [&mut self.codex, &mut self.claude].into_iter().flatten() {
            if !program.path.is_absolute()
                || program.sha256.len() != 64
                || !program.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            {
                return Err(INVALID);
            }
            workspace::safe(&program.path)?;
            program.path = program.path.canonicalize().map_err(|_| DENIED)?;
            if self
                .allowed_workspaces
                .values()
                .any(|p| program.path.starts_with(p))
            {
                return Err(DENIED);
            }
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
struct Paired {
    device: Device,
    public: String,
    revoked: bool,
}
struct Pairing {
    code: String,
    expires: i64,
}
struct Host {
    config: Config,
    store: Store,
    pairing: Option<Pairing>,
    nonces: HashMap<String, i64>,
    running: HashMap<String, Arc<std::sync::atomic::AtomicBool>>,
}
type Shared = Arc<Mutex<Host>>;
fn lock(host: &Shared) -> Result<std::sync::MutexGuard<'_, Host>> {
    host.lock().map_err(|_| IO)
}
fn redact(input: &str) -> String {
    static SENSITIVE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
        r#"(?i)(?:authorization|bearer|basic |(?:api[-_ ]?)?key["']?\s*[:=]|token|secret|password|sk-[a-z0-9]|https?://[^\s]+[?@]|BEGIN [A-Z ]*PRIVATE KEY)"#
    ).unwrap()
    });
    let mut private_key = false;
    input
        .split('\n')
        .map(|line| {
            let was_private = private_key;
            if line.contains("BEGIN ") && line.contains("PRIVATE KEY") {
                private_key = true
            }
            if line.contains("END ") && line.contains("PRIVATE KEY") {
                private_key = false
            }
            if was_private || private_key || SENSITIVE.is_match(line) {
                "[已脱敏]"
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}
impl Host {
    fn new(config: Config, store: Store) -> Result<Self> {
        // A device pairs to a particular grant. Reusing a workspace label for
        // another directory must never expand a prior grant or leak old events.
        let scope = hash(payload(&(
            &config.allowed_workspaces,
            config.codex.is_some(),
            config.claude.is_some(),
        ))?);
        match store.get::<String>("meta", "scope")? {
            None => store.put("meta", "scope", &scope)?,
            Some(previous) if previous == scope => (),
            _ => return Err("工作区或 Agent 授权已变化，请将新配置放在独立目录并重新配对"),
        }
        let mut this = Self {
            config,
            store,
            pairing: None,
            nonces: HashMap::new(),
            running: HashMap::new(),
        };
        this.recover_tasks()?;
        Ok(this)
    }
    fn issue(&mut self) -> Result<String> {
        let code = encode(random::<24>()?);
        self.pairing = Some(Pairing {
            expires: now() + 120,
            code: code.clone(),
        });
        self.store.audit("host", "pairing-window-opened")?;
        Ok(code)
    }
    fn authorize(&mut self, hello: &Hello) -> Result<Option<String>> {
        self.nonces.retain(|_, deadline| *deadline > now());
        if self.nonces.len() >= 4096 || self.nonces.contains_key(&hello.nonce) {
            return Err(AUTH);
        }
        self.nonces.insert(hello.nonce.clone(), now() + 125);
        if hello.pairing {
            return self
                .pairing
                .as_ref()
                .filter(|p| now() < p.expires)
                .map(|p| Some(p.code.clone()))
                .ok_or(AUTH);
        }
        self.active(&hello.public)?;
        Ok(None)
    }
    fn active(&self, public: &str) -> Result<()> {
        self.store
            .get::<Paired>("device", &fingerprint(public))?
            .filter(|p| !p.revoked && p.public == public)
            .map(drop)
            .ok_or(AUTH)
    }
    fn pair(&mut self, public: &str, code: &str, label: &str) -> Result<()> {
        if label.trim().is_empty()
            || label.len() > 80
            || label.chars().any(char::is_control)
            || redact(label) != label
        {
            return Err(INVALID);
        }
        if !self
            .pairing
            .as_ref()
            .is_some_and(|p| p.expires > now() && p.code == code)
        {
            return Err(AUTH);
        }
        let id = fingerprint(public);
        if self.store.get::<Paired>("device", &id)?.is_some() {
            return Err(AUTH);
        }
        self.pairing = None;
        let row = Paired {
            public: public.into(),
            device: Device {
                id: id.clone(),
                label: label.into(),
                paired_at: now(),
            },
            revoked: false,
        };
        self.store.put("device", &id, &row)?;
        self.store.audit(public, "paired")
    }
    fn revoke(&mut self, id: &str) -> Result<()> {
        let mut row = self.store.get::<Paired>("device", id)?.ok_or(AUTH)?;
        row.revoked = true;
        self.store.put("device", id, &row)?;
        self.revoke_tasks(&row.public)?;
        self.store.audit(&row.public, "revoked")
    }
    fn devices(&self) -> Result<Vec<Device>> {
        Ok(self
            .store
            .list::<Paired>("device")?
            .into_iter()
            .filter(|p| !p.revoked)
            .map(|p| p.device)
            .collect())
    }
    fn overview(&mut self, public: &str) -> Result<Overview> {
        let mut agents = vec![Agent::Local];
        if self.config.codex.is_some() {
            agents.push(Agent::Codex)
        }
        if self.config.claude.is_some() {
            agents.push(Agent::Claude)
        }
        let sessions = self
            .store
            .list::<sessions::Cursor>("session")?
            .into_iter()
            .map(|c| c.session)
            .filter(|s| self.config.allowed_workspaces.contains_key(&s.workspace))
            .take(256)
            .collect();
        Ok(Overview {
            devices: self.devices()?,
            workspaces: self.config.allowed_workspaces.keys().cloned().collect(),
            sessions,
            agents,
            tasks: self.tasks(public)?,
        })
    }
}

fn dispatch(shared: &Shared, public: &str, request: Request) -> Result<Response> {
    let mut host = lock(shared)?;
    host.active(public)?;
    let result = match request {
        Request::Overview => host.overview(public).map(Response::Overview),
        Request::Revoke { device_id } => host.revoke(&device_id).map(|_| Response::Ok),
        Request::Submit { task } => host.submit(public, task).map(Response::Task),
        Request::Decide { receipt } => host
            .decide(shared.clone(), public, receipt)
            .map(Response::Task),
        Request::Cancel { task_id } => host.cancel(public, &task_id).map(Response::Task),
        Request::Reconcile { approval_id } => {
            host.reconcile(public, &approval_id).map(Response::Task)
        }
        _ => Err(DENIED),
    };
    if result.is_err() {
        host.store.audit(public, "request-denied")?
    }
    result
}

async fn connection(tcp: TcpStream, id: Arc<Identity>, shared: Shared) -> Result<()> {
    let (mut socket, hello, code) = timeout(Duration::from_secs(8), async {
        let channel = accept_hdr_async_with_config(
            MaybeTlsStream::Plain(tcp),
            |req: &server::Request, response: server::Response| {
                if req.uri().path_and_query().map(|p| p.as_str()) != Some("/astelume/v1")
                    || req.headers().contains_key("origin")
                {
                    let mut denied = server::ErrorResponse::new(None);
                    *denied.status_mut() =
                        tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
                    return Err(denied);
                }
                Ok(response)
            },
            Some(limits()),
        )
        .await
        .map_err(|_| AUTH)?;
        SessionIo::server(channel, &id, |h| lock(&shared)?.authorize(h)).await
    })
    .await
    .map_err(|_| OFFLINE)??;
    let request = timeout(Duration::from_secs(10), socket.read::<Request>())
        .await
        .map_err(|_| OFFLINE)??;
    let public = &hello.public;
    let result = match (code, request) {
        (Some(code), Request::Pair { label }) => lock(&shared)?
            .pair(public, &code, &label)
            .map(|_| Response::Ok),
        (None, Request::Subscribe { last_event_id }) => {
            let mut cursor = last_event_id;
            let mut elapsed = 0;
            loop {
                let batch = {
                    let host = lock(&shared)?;
                    host.active(public)?;
                    host.store.events(cursor)?
                };
                if !batch.is_empty() || elapsed == 0 || elapsed >= 12 {
                    if let Some(last) = batch.last() {
                        cursor = last.seq
                    }
                    let full = batch.len() == 128;
                    timeout(
                        Duration::from_secs(5),
                        socket.send(&Response::Events(batch)),
                    )
                    .await
                    .map_err(|_| OFFLINE)??;
                    elapsed = 1;
                    if full {
                        continue;
                    }
                }
                sleep(Duration::from_millis(350)).await;
                elapsed += 1;
            }
        }
        (None, r) => dispatch(&shared, public, r),
        _ => Err(DENIED),
    };
    let reply = result.unwrap_or_else(|e| Response::Error(e.to_string()));
    timeout(Duration::from_secs(5), socket.send(&reply))
        .await
        .map_err(|_| OFFLINE)?
}

pub async fn serve() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() != 2 || args[0] != "--config" {
        return Err("用法：remote-host --config <本机 JSON 配置>");
    }
    let path = std::path::absolute(&args[1]).map_err(|_| IO)?;
    workspace::safe(&path)?;
    let path = path.canonicalize().map_err(|_| IO)?;
    if path.metadata().map_err(|_| IO)?.len() > 65536 {
        return Err(IO);
    }
    let mut config: Config =
        serde_json::from_slice(&std::fs::read(&path).map_err(|_| IO)?).map_err(|_| INVALID)?;
    config.validate()?;
    let dir = path.parent().ok_or(IO)?.join(".astelume-remote-host");
    if config
        .allowed_workspaces
        .values()
        .any(|root| dir.starts_with(root) || root.starts_with(&dir) || path.starts_with(root))
    {
        return Err("主机配置应放在允许的工作区之外");
    }
    std::fs::create_dir_all(&dir).map_err(|_| IO)?;
    workspace::safe(&dir)?;
    for file in [
        "running.lock",
        "state.sqlite",
        "state.sqlite-wal",
        "state.sqlite-shm",
        "state.sqlite-journal",
    ] {
        let local = dir.join(file);
        if local.try_exists().map_err(|_| IO)? {
            workspace::open_under(&dir, &local)?;
        }
    }
    let lockfile = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("running.lock"))
        .map_err(|_| IO)?;
    lockfile.try_lock().map_err(|_| "该配置目录已被主机占用")?;
    let db = dir.join("state.sqlite");
    let entry = keyring::Entry::new(
        "cd.cc.astelume.remote.host",
        &hash(dir.to_string_lossy().as_bytes()),
    )
    .map_err(|_| IO)?;
    let keys = match entry.get_secret() {
        Ok(value) => value,
        Err(keyring::Error::NoEntry) if !db.exists() => {
            entry.set_secret(&random::<64>()?).map_err(|_| IO)?;
            entry.get_secret().map_err(|_| IO)?
        }
        _ => return Err(IO),
    };
    if keys.len() != 64 {
        return Err(IO);
    }
    let identity = Arc::new(Identity::from_seed(&keys[..32])?);
    let store = Store::open(&db, &keys[32..])?;
    let roots = config.allowed_workspaces.clone();
    let observations = Store::open(&db, &keys[32..])?;
    let listener = TcpListener::bind(config.listen)
        .await
        .map_err(|_| "主机监听地址不可用")?;
    let shared = Arc::new(Mutex::new(Host::new(config, store)?));
    terminal(shared.clone(), &identity)?;
    // Session traversal must not hold the authorization mutex or stall device
    // revocation. A separate connection appends the same authenticated log.
    std::thread::spawn(move || loop {
        for (id, root) in &roots {
            sessions::scan(&observations, root, id)
        }
        std::thread::sleep(Duration::from_secs(2));
    });
    let slots = Arc::new(tokio::sync::Semaphore::new(32));
    loop {
        let (tcp, addr) = listener.accept().await.map_err(|_| OFFLINE)?;
        if !private(addr.ip()) {
            continue;
        }
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let id = identity.clone();
        let shared = shared.clone();
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(AUTH) = connection(tcp, id, shared.clone()).await {
                if let Ok(host) = lock(&shared) {
                    let _ = host.store.audit("unknown", "authentication-denied");
                }
            }
        });
    }
}
fn terminal(shared: Shared, identity: &Identity) -> Result<()> {
    use std::io::{BufRead, IsTerminal};
    if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
        return Ok(());
    }
    eprintln!(
        "Astelume Host · {} · 本地命令 pair / devices / revoke <id>",
        fingerprint(&identity.public())
    );
    std::thread::spawn(move || {
        for line in std::io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            let Ok(mut host) = lock(&shared) else { break };
            match line.trim() {
                "pair" => {
                    if let Ok(code) = host.issue() {
                        eprintln!("一次性配对码（120 秒） {code}")
                    }
                }
                "devices" => {
                    if let Ok(items) = host.devices() {
                        for d in items {
                            eprintln!("{}  {}", d.id, d.label)
                        }
                    }
                }
                s if s.starts_with("revoke ") => eprintln!(
                    "{}",
                    if host.revoke(s[7..].trim()).is_ok() {
                        "设备已撤销"
                    } else {
                        "无法撤销"
                    }
                ),
                _ => eprintln!("pair / devices / revoke <id>"),
            }
        }
    });
    Ok(())
}
