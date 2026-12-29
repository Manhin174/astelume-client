//! Desktop-only registry of MCP configuration locations. Viewing never runs a
//! process, takes a snapshot, resolves DNS or reads a Keyring credential.
mod config;
#[cfg(test)]
mod tests;
mod tools;

use crate::{
    backups::{self, Result},
    keyring,
    network::routing,
};
use config::{Change, Document, Server, Source};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

const INVALID: &str = "配置无法安全解析，或服务名称和 HTTPS 地址不受支持";
const DENIED: &str = "请核对当前配置并单独确认这一次操作";
const LOCKED: &str = "MCP 正在处理其他请求，请稍后重试";
const TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reviewed {
    source: Source,
    revision: String,
    confirmed: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    source: Source,
    status: &'static str,
    revision: String,
    servers: Vec<Server>,
    snapshots: Vec<Summary>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    created_at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    status: Option<u16>,
    elapsed_ms: u64,
    timed_out: bool,
    snapshot_id: String,
}
struct Opened {
    path: PathBuf,
    original: Option<Vec<u8>>,
    doc: Document,
}

pub struct McpStore {
    home: PathBuf,
    dir: PathBuf,
    exclusive: Mutex<()>,
    grants: Mutex<tools::Grants>,
}

fn revision(value: Option<&[u8]>) -> String {
    value.map(backups::hash).unwrap_or_else(|| "absent".into())
}
impl McpStore {
    pub fn new(home: PathBuf, dir: PathBuf) -> Self {
        Self {
            home,
            dir,
            exclusive: Mutex::new(()),
            grants: Mutex::default(),
        }
    }
    fn lock(&self) -> Result<MutexGuard<'_, ()>> {
        if !cfg!(desktop) {
            return Err(DENIED);
        }
        self.exclusive.try_lock().map_err(|_| LOCKED)
    }
    fn open(&self, source: Source) -> Result<Opened> {
        let path = self.home.join(source.location());
        let original = backups::read_config(&path)?;
        let doc = Document::load(source, original.as_deref())?;
        Ok(Opened {
            path,
            original,
            doc,
        })
    }
    fn scan(&self, source: Source) -> Report {
        let mut report = Report {
            source,
            status: "blocked",
            revision: String::new(),
            servers: Vec::new(),
            snapshots: Vec::new(),
        };
        if let Ok(data) = self.open(source) {
            if let Ok(servers) = data.doc.servers() {
                report.revision = revision(data.original.as_deref());
                report.servers = servers;
                report.status = if data.original.is_none() {
                    "missing"
                } else {
                    "available"
                };
            }
        }
        // Snapshot IDs can be selected here, authentication is mandatory at restore time.
        if let Ok(rows) = backups::list(&self.dir) {
            report.snapshots = rows
                .into_iter()
                .filter(|row| {
                    row.tool == source.tag()
                        && chrono::DateTime::parse_from_rfc3339(&row.created_at).is_ok()
                })
                .take(32)
                .map(|row| Summary {
                    id: row.id,
                    created_at: row.created_at,
                })
                .collect();
        }
        report
    }
    fn reviewed(&self, request: &Reviewed) -> Result<Opened> {
        if !request.confirmed {
            return Err(DENIED);
        }
        let data = self.open(request.source)?;
        if revision(data.original.as_deref()) != request.revision {
            return Err(DENIED);
        }
        Ok(data)
    }
    fn save(&self, source: Source, data: &Opened, key: &[u8; 32]) -> Result<String> {
        Ok(backups::snapshot(&self.dir, source.tag(), data.original.as_deref(), key)?.id)
    }
    fn replace(
        &self,
        request: &Reviewed,
        data: &Opened,
        remove_empty: bool,
        key: &[u8; 32],
    ) -> Result<Report> {
        let next = data.doc.encode(remove_empty)?;
        Document::load(request.source, next.as_deref())?;
        self.save(request.source, data, key)?;
        backups::replace(&data.path, data.original.as_deref(), next.as_deref())?;
        if backups::read_config(&data.path)? != next {
            return Err(DENIED);
        }
        Ok(self.scan(request.source))
    }
    fn change(&self, request: &Reviewed, change: Change, key: &[u8; 32]) -> Result<Report> {
        let mut data = self.reviewed(request)?;
        data.doc.modify(change)?;
        self.replace(request, &data, false, key)
    }
    fn rollback(&self, request: &Reviewed, id: &str, key: &[u8; 32]) -> Result<Report> {
        let mut data = self.reviewed(request)?;
        let (metadata, bytes) = backups::restore(&self.dir, id, key)?;
        if metadata.tool != request.source.tag() {
            return Err(DENIED);
        }
        let previous = Document::load(request.source, metadata.existed.then_some(&bytes[..]))?;
        data.doc.restore(previous)?;
        self.replace(request, &data, !metadata.existed, key)
    }
    fn target(
        &self,
        request: &Reviewed,
        name: &str,
        key: &[u8; 32],
    ) -> Result<(reqwest::Url, String)> {
        let data = self.reviewed(request)?;
        let server = data
            .doc
            .servers()?
            .into_iter()
            .find(|s| s.name == name)
            .ok_or(DENIED)?;
        let url = config::probe_target(server.endpoint.as_deref().ok_or(DENIED)?)?;
        Ok((url, self.save(request.source, &data, key)?))
    }
}

#[tauri::command]
pub async fn astelume_mcp_tools(
    state: tauri::State<'_, McpStore>,
    network: tauri::State<'_, crate::network::Network>,
    request: Reviewed,
    name: String,
    conversation: String,
) -> Result<Vec<tools::Tool>> {
    tools::discover(&state, &network, request, name, conversation).await
}

#[tauri::command]
pub async fn astelume_mcp_allow(
    state: tauri::State<'_, McpStore>,
    conversation: String,
    handle: String,
    enabled: bool,
) -> Result<()> {
    state
        .grants
        .lock()
        .map_err(|_| LOCKED)?
        .allow(&conversation, &handle, enabled)
}

#[tauri::command]
pub async fn astelume_mcp_call(
    state: tauri::State<'_, McpStore>,
    network: tauri::State<'_, crate::network::Network>,
    conversation: String,
    handle: String,
    arguments: serde_json::Value,
) -> Result<tools::Outcome> {
    let next =
        state
            .grants
            .lock()
            .map_err(|_| LOCKED)?
            .prepare(&conversation, &handle, arguments)?;
    tools::execute(&state, &network, next).await
}
#[tauri::command]
pub async fn astelume_mcp_decide(
    state: tauri::State<'_, McpStore>,
    network: tauri::State<'_, crate::network::Network>,
    conversation: String,
    ticket: String,
    approved: bool,
) -> Result<tools::Outcome> {
    let next = state
        .grants
        .lock()
        .map_err(|_| LOCKED)?
        .decide(&conversation, &ticket, approved)?;
    tools::execute(&state, &network, next).await
}

#[tauri::command]
pub async fn astelume_mcp_scan(state: tauri::State<'_, McpStore>) -> Result<Vec<Report>> {
    let _lock = state.lock()?;
    Ok([Source::Claude, Source::Codex, Source::Cursor]
        .into_iter()
        .map(|s| state.scan(s))
        .collect())
}

fn authorized(request: &Reviewed, create: bool) -> Result<[u8; 32]> {
    if !request.confirmed {
        return Err(DENIED);
    }
    keyring::mcp_backup_key(create)
}

#[tauri::command]
pub async fn astelume_mcp_apply(
    state: tauri::State<'_, McpStore>,
    request: Reviewed,
    change: Change,
) -> Result<Report> {
    let _lock = state.lock()?;
    state.change(&request, change, &authorized(&request, true)?)
}

#[tauri::command]
pub async fn astelume_mcp_snapshot(
    state: tauri::State<'_, McpStore>,
    request: Reviewed,
) -> Result<Report> {
    let _lock = state.lock()?;
    let data = state.reviewed(&request)?;
    if data.original.is_none() {
        return Err(DENIED);
    }
    state.save(request.source, &data, &authorized(&request, true)?)?;
    Ok(state.scan(request.source))
}

#[tauri::command]
pub async fn astelume_mcp_rollback(
    state: tauri::State<'_, McpStore>,
    request: Reviewed,
    id: String,
) -> Result<Report> {
    let _lock = state.lock()?;
    state.rollback(&request, &id, &authorized(&request, false)?)
}

async fn head(url: reqwest::Url) -> Result<u16> {
    let url = config::probe_target(url.as_str())?;
    let host = url.host_str().ok_or(DENIED)?;
    let mut builder = routing::builder(routing::NetworkPurpose::Diagnostic, TIMEOUT.as_secs())?;
    if url.scheme() == "https" {
        builder = builder.resolve_to_addrs(host, &routing::resolve(host, 443).await?);
    }
    let client = builder.build().map_err(|_| DENIED)?;
    // No stdin, process launch, configuration headers, redirects or method calls.
    Ok(client
        .head(url)
        .send()
        .await
        .map_err(|_| DENIED)?
        .status()
        .as_u16())
}
async fn probe<F: std::future::Future<Output = Result<u16>>>(
    snapshot_id: String,
    timeout: Duration,
    query: F,
) -> Probe {
    let start = Instant::now();
    let outcome = tokio::time::timeout(timeout, query).await;
    Probe {
        elapsed_ms: start.elapsed().as_millis() as u64,
        timed_out: outcome.is_err(),
        status: outcome.ok().and_then(Result::ok),
        snapshot_id,
    }
}

#[tauri::command]
pub async fn astelume_mcp_probe(
    state: tauri::State<'_, McpStore>,
    network: tauri::State<'_, crate::network::Network>,
    request: Reviewed,
    name: String,
) -> Result<Probe> {
    let (url, id) = {
        let _lock = state.lock()?;
        state.target(&request, &name, &authorized(&request, true)?)?
    };
    if let Some(port) = url.port() {
        network.check_local_diagnostic(port)?
    }
    Ok(probe(id, TIMEOUT, head(url)).await)
}
