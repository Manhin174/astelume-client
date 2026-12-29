//! Device side only: main-window RPC calls and a cancellable event subscription.
//! The remote host, filesystem operations and Agent processes live in another binary.
use crate::{
    network::routing::{self, NetworkPurpose, NetworkRoute},
    wire::{
        transport::{limits, SessionIo},
        *,
    },
};
#[cfg(desktop)]
use ::keyring::{Entry, Error};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tokio::time::timeout;

const LOCKED: &str = "远控设备密钥链不可用";
#[derive(Default)]
pub struct RemoteState {
    enrollment: tokio::sync::Mutex<()>,
    stream: Mutex<Option<(String, tokio::sync::oneshot::Sender<()>)>>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    address: String,
    label: String,
    host_key: String,
    seed: [u8; 32],
}
#[derive(Serialize)]
pub struct HostInfo {
    id: String,
    device_id: String,
    address: String,
    label: String,
}
fn vault() -> Result<Entry> {
    Entry::new("cd.cc.astelume.remote.device", "paired.v1").map_err(|_| LOCKED)
}
fn read() -> Result<Option<Profile>> {
    match vault()?.get_password() {
        Err(Error::NoEntry) => Ok(None),
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|_| LOCKED),
        _ => Err(LOCKED),
    }
}
fn current(host_id: &str) -> Result<Profile> {
    read()?
        .filter(|p| fingerprint(&p.host_key) == host_id)
        .ok_or(AUTH)
}
impl Profile {
    fn metadata(&self) -> Result<HostInfo> {
        Ok(HostInfo {
            id: fingerprint(&self.host_key),
            device_id: fingerprint(&Identity::from_seed(&self.seed)?.public()),
            address: self.address.clone(),
            label: self.label.clone(),
        })
    }
    async fn connect(&self) -> Result<SessionIo> {
        let id = Identity::from_seed(&self.seed)?;
        let (socket, _) = handshake(&self.address, &id, Some(&self.host_key), None).await?;
        Ok(socket)
    }
    async fn rpc(&self, request: Request) -> Result<Response> {
        timeout(Duration::from_secs(18), async {
            let mut link = self.connect().await?;
            link.send(&request).await?;
            match link.read().await? {
                Response::Error(_) => Err("主机拒绝操作，请核对工作区、文件版本、授权及审批状态"),
                response => Ok(response),
            }
        })
        .await
        .map_err(|_| OFFLINE)?
    }
    async fn task(&self, request: Request) -> Result<Task> {
        match self.rpc(request).await? {
            Response::Task(task) => Ok(task),
            _ => Err(INVALID),
        }
    }
}
async fn handshake(
    address: &str,
    id: &Identity,
    pin: Option<&str>,
    code: Option<&str>,
) -> Result<(SessionIo, String)> {
    routing::check(
        NetworkPurpose::RemoteControl,
        NetworkRoute::Direct,
        None,
        None,
    )?;
    let url = endpoint(address)?;
    let (socket, _) =
        tokio_tungstenite::connect_async_with_config(url.as_str(), Some(limits()), true)
            .await
            .map_err(|_| OFFLINE)?;
    SessionIo::client(socket, id, pin, code).await
}
#[tauri::command]
pub async fn astelume_remote_hosts() -> Result<Vec<HostInfo>> {
    read()?.iter().map(Profile::metadata).collect()
}
#[tauri::command]
pub async fn astelume_remote_pair(
    state: tauri::State<'_, RemoteState>,
    address: String,
    label: String,
    code: String,
) -> Result<HostInfo> {
    let _guard = state.enrollment.lock().await;
    if read()?.is_some() {
        return Err("当前仅支持一台主机，请先撤销或移除原主机");
    }
    if code.len() != 32
        || decode(&code)?.len() != 24
        || label.trim().is_empty()
        || label.len() > 80
        || label.chars().any(char::is_control)
    {
        return Err(INVALID);
    }
    timeout(Duration::from_secs(16), async {
        let seed = random::<32>()?;
        let id = Identity::from_seed(&seed)?;
        let (mut io, host_key) = handshake(&address, &id, None, Some(&code)).await?;
        let profile = Profile {
            address: endpoint(&address)?.to_string(),
            host_key,
            label: label.clone(),
            seed,
        };
        let encoded = serde_json::to_string(&profile).map_err(|_| LOCKED)?;
        let entry = vault()?;
        // Persist the key before the request; a lost acknowledgement must not strand a paired device.
        entry.set_password(&encoded).map_err(|_| LOCKED)?;
        if entry.get_password().map_err(|_| LOCKED)? != encoded {
            return Err(LOCKED);
        }
        io.send(&Request::Pair { label }).await?;
        match io.read::<Response>().await? {
            Response::Ok => profile.metadata(),
            _ => {
                entry.delete_credential().map_err(|_| LOCKED)?;
                Err(AUTH)
            }
        }
    })
    .await
    .map_err(|_| OFFLINE)?
}
#[tauri::command]
pub async fn astelume_remote_forget(
    state: tauri::State<'_, RemoteState>,
    host_id: String,
) -> Result<()> {
    let _guard = state.enrollment.lock().await;
    current(&host_id)?;
    state.stream.lock().map_err(|_| LOCKED)?.take();
    vault()?.delete_credential().map_err(|_| LOCKED)
}
#[tauri::command]
pub async fn astelume_remote_overview(host_id: String) -> Result<Overview> {
    match current(&host_id)?.rpc(Request::Overview).await? {
        Response::Overview(view) => Ok(view),
        _ => Err(INVALID),
    }
}
#[tauri::command]
pub async fn astelume_remote_submit(host_id: String, task: Submission) -> Result<Task> {
    current(&host_id)?.task(Request::Submit { task }).await
}
#[tauri::command]
pub async fn astelume_remote_cancel(host_id: String, task_id: String) -> Result<Task> {
    current(&host_id)?.task(Request::Cancel { task_id }).await
}
#[tauri::command]
pub async fn astelume_remote_reconcile(host_id: String, approval_id: String) -> Result<Task> {
    current(&host_id)?
        .task(Request::Reconcile { approval_id })
        .await
}
#[tauri::command]
pub async fn astelume_remote_decide(
    host_id: String,
    approval_id: String,
    intent_hash: String,
    decision: Decision,
) -> Result<Task> {
    let profile = current(&host_id)?;
    let review = profile
        .task(Request::Reconcile {
            approval_id: approval_id.clone(),
        })
        .await?;
    let slip = review.approvals.last().ok_or(AUTH)?;
    if slip.approval_id != approval_id
        || slip.intent_hash != intent_hash
        || slip.status != Status::Pending
        || slip.expires_at <= now()
    {
        return Err("审批状态已改变，请先对账");
    }
    let receipt = Receipt::issue(
        &Identity::from_seed(&profile.seed)?,
        approval_id,
        intent_hash,
        decision,
    )?;
    // Never retry this call. Reconciliation uses a separate read-only request.
    profile.task(Request::Decide { receipt }).await
}
#[tauri::command]
pub async fn astelume_remote_revoke(host_id: String, device_id: String) -> Result<()> {
    match current(&host_id)?
        .rpc(Request::Revoke { device_id })
        .await?
    {
        Response::Ok => Ok(()),
        _ => Err(INVALID),
    }
}
#[tauri::command]
pub async fn astelume_remote_watch(
    state: tauri::State<'_, RemoteState>,
    host_id: String,
    stream_id: String,
    last_event_id: u64,
    channel: tauri::ipc::Channel<Vec<Event>>,
) -> Result<()> {
    let profile = current(&host_id)?;
    let (end, stop) = tokio::sync::oneshot::channel();
    *state.stream.lock().map_err(|_| LOCKED)? = Some((stream_id.clone(), end));
    let result = tokio::select! {
        _=stop=>Ok(()),
        value=async{
            let mut io=timeout(Duration::from_secs(10),profile.connect()).await.map_err(|_|OFFLINE)??;
            io.send(&Request::Subscribe{last_event_id}).await?;
            let mut seq=last_event_id;
            loop{
                let batch:Response=timeout(Duration::from_secs(12),io.read()).await.map_err(|_|OFFLINE)??;
                let Response::Events(rows)=batch else{return Err(INVALID)};
                for row in &rows{
                    if row.seq!=seq.checked_add(1).ok_or(INVALID)?{return Err("远控游标不连续")}
                    seq=row.seq;
                }
                channel.send(rows).map_err(|_|OFFLINE)?;
            }
        }=>value
    };
    stop_stream(&state, &stream_id)?;
    result
}
fn stop_stream(state: &RemoteState, id: &str) -> Result<()> {
    let mut guard = state.stream.lock().map_err(|_| LOCKED)?;
    if guard.as_ref().is_some_and(|(key, _)| key == id) {
        guard.take();
    }
    Ok(())
}
#[tauri::command]
pub async fn astelume_remote_unwatch(
    state: tauri::State<'_, RemoteState>,
    stream_id: String,
) -> Result<()> {
    stop_stream(&state, &stream_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn webview_never_receives_device_private_key_or_host_pin() {
        let profile = Profile {
            address: "ws://127.0.0.1:9000/astelume/v1".into(),
            host_key: encode([4; 32]),
            label: "my pc".into(),
            seed: [77; 32],
        };
        let text = serde_json::to_string(&profile.metadata().unwrap()).unwrap();
        assert!(
            !text.contains("seed") && !text.contains(&profile.host_key) && !text.contains("77,77")
        );
    }
}
