//! Shared data and authenticated transport only. The execution engine is in
//! src/host and is compiled exclusively into the remote-host binary.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{
    rand::{SecureRandom, SystemRandom},
    signature::{self, KeyPair},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::net::IpAddr;
#[path = "remote_wire/transport.rs"]
pub mod transport;
pub type Result<T> = std::result::Result<T, &'static str>;
pub const AUTH: &str = "配对无效、已撤销或时钟偏差过大";
pub const OFFLINE: &str = "主机连接中断，请重新连接并核对审批状态";
pub const INVALID: &str = "远控请求格式无效";
pub const DENIED: &str = "主机拒绝越权请求";
pub const MAX_FRAME: usize = 1024 * 1024;

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| AUTH)?;
    Ok(bytes)
}
pub fn encode(data: impl AsRef<[u8]>) -> String {
    B64.encode(data)
}
pub fn decode(value: &str) -> Result<Vec<u8>> {
    B64.decode(value).map_err(|_| AUTH)
}
pub fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}
pub fn fingerprint(key: &str) -> String {
    hash(key)[..24].to_owned()
}
pub fn payload<T: Serialize>(item: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(item).map_err(|_| INVALID)
}
pub struct Identity(signature::Ed25519KeyPair);
impl Identity {
    pub fn from_seed(seed: &[u8]) -> Result<Self> {
        signature::Ed25519KeyPair::from_seed_unchecked(seed)
            .map(Self)
            .map_err(|_| AUTH)
    }
    pub fn public(&self) -> String {
        encode(self.0.public_key())
    }
    pub fn sign(&self, bytes: &[u8]) -> String {
        encode(self.0.sign(bytes))
    }
}
pub fn verify(public: &str, bytes: &[u8], signature: &str) -> Result<()> {
    signature::UnparsedPublicKey::new(&signature::ED25519, decode(public)?)
        .verify(bytes, &decode(signature)?)
        .map_err(|_| AUTH)
}
pub fn private(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(a) => {
            a.is_private() || a.is_loopback() || {
                let [x, y, ..] = a.octets();
                x == 100 && (64..128).contains(&y)
            }
        }
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local(),
    }
}
pub fn endpoint(input: &str) -> Result<reqwest::Url> {
    if input.len() > 512 || input.contains('\\') || input.chars().any(char::is_whitespace) {
        return Err(INVALID);
    }
    let url = reqwest::Url::parse(input).map_err(|_| INVALID)?;
    if url.path() != "/astelume/v1"
        || url.password().is_some()
        || !url.username().is_empty()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port() == Some(0)
    {
        return Err(INVALID);
    }
    let host = url.host_str().ok_or(INVALID)?;
    if url.scheme() == "wss"
        || (url.scheme() == "ws" && host.trim_matches(['[', ']']).parse().is_ok_and(private))
    {
        return Ok(url);
    }
    Err("WS 仅限局域网或私网 IP，其他地址请使用自建 WSS")
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    ReadOnly,
    WorkspaceWrite,
}
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Agent {
    Local,
    Codex,
    Claude,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Submission {
    pub task_id: String,
    pub workspace: String,
    pub path: String,
    pub mode: Mode,
    pub agent: Agent,
    pub description: String,
    pub replacement: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    ApprovedRunning,
    Completed,
    Rejected,
    Expired,
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Receipt {
    pub approval_id: String,
    pub intent_hash: String,
    pub decision: Decision,
    pub signature: String,
}
impl Receipt {
    fn bytes(&self) -> Result<Vec<u8>> {
        payload(&(
            "astelume/approval/v1",
            &self.approval_id,
            &self.intent_hash,
            self.decision,
        ))
    }
    pub fn issue(
        identity: &Identity,
        approval_id: String,
        intent_hash: String,
        decision: Decision,
    ) -> Result<Self> {
        let mut receipt = Self {
            approval_id,
            intent_hash,
            decision,
            signature: String::new(),
        };
        receipt.signature = identity.sign(&receipt.bytes()?);
        Ok(receipt)
    }
    pub fn verify(&self, key: &str) -> Result<()> {
        verify(key, &self.bytes()?, &self.signature)
    }
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Device {
    pub id: String,
    pub label: String,
    pub paired_at: i64,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Session {
    pub id: String,
    pub workspace: String,
    pub agent: Agent,
    pub updated_at: i64,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Event {
    pub seq: u64,
    pub time: i64,
    pub session_id: String,
    pub kind: String,
    pub summary: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Approval {
    pub approval_id: String,
    pub intent_hash: String,
    pub action: String,
    pub summary: String,
    pub expires_at: i64,
    pub status: Status,
    pub result: Option<String>,
    pub diff: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Task {
    pub task_id: String,
    pub workspace: String,
    pub path: String,
    pub description: String,
    pub agent: Agent,
    pub mode: Mode,
    pub approvals: Vec<Approval>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Overview {
    pub devices: Vec<Device>,
    pub workspaces: Vec<String>,
    pub agents: Vec<Agent>,
    pub sessions: Vec<Session>,
    pub tasks: Vec<Task>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Pair { label: String },
    Overview,
    Subscribe { last_event_id: u64 },
    Revoke { device_id: String },
    Submit { task: Submission },
    Decide { receipt: Receipt },
    Reconcile { approval_id: String },
    Cancel { task_id: String },
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(
    tag = "type",
    content = "data",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Response {
    Ok,
    Error(String),
    Overview(Overview),
    Events(Vec<Event>),
    Task(Task),
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confines_channels_to_private_ips_or_explicit_wss() {
        for s in [
            "ws://127.0.0.1:9876",
            "ws://100.80.2.4:9876",
            "ws://192.168.1.5",
            "wss://me.example",
        ] {
            assert!(endpoint(&format!("{s}/astelume/v1")).is_ok());
        }
        for s in [
            "ws://0.0.0.0",
            "ws://service.test",
            "ws://169.254.169.254",
            "ws://8.8.8.8",
            "wss://user@a.test",
            "https://site.test",
        ] {
            assert!(endpoint(&format!("{s}/astelume/v1")).is_err());
        }
    }
    #[test]
    fn binds_receipt_to_digest_id_decision_and_device() {
        let id = Identity::from_seed(&random::<32>().unwrap()).unwrap();
        let receipt = Receipt::issue(&id, "a".into(), hash("x"), Decision::Approve).unwrap();
        receipt.verify(&id.public()).unwrap();
        assert!(receipt.verify(&encode([7; 32])).is_err());
        let mut other = receipt.clone();
        other.approval_id = "b".into();
        assert!(other.verify(&id.public()).is_err());
        other = receipt.clone();
        other.intent_hash = hash("other");
        assert!(other.verify(&id.public()).is_err());
        other = receipt;
        other.decision = Decision::Reject;
        assert!(other.verify(&id.public()).is_err());
    }
}
