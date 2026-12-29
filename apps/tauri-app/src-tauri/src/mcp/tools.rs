//! User-mounted Streamable HTTP only. No child processes, auth forwarding,
//! dynamic URLs or endpoint-supplied approval decisions. Session IDs remain native.
use super::*;
use crate::network::Network;
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;
const FAILED: &str = "MCP 服务未返回有效结果，执行状态待核对，请勿自动重试";
const VERSION: &str = "2025-06-18";
const MAX: usize = 512 * 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    handle: String,
    name: String,
    description: String,
    input_schema: Value,
    read_only: bool,
}
#[derive(Clone)]
struct Binding {
    conversation: String,
    source: Source,
    revision: String,
    server: String,
    tool: Tool,
    enabled: bool,
    session: Session,
}
#[derive(Default)]
pub(super) struct Grants {
    tools: HashMap<String, Binding>,
    pending: HashMap<String, Call>,
}
pub(super) struct Call {
    binding: Binding,
    arguments: Value,
    created: Instant,
}
pub(super) enum Next {
    Reply(Outcome),
    Run(Box<Call>),
}
#[derive(Serialize, Debug)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Outcome {
    Approval { ticket: String },
    Result { text: String, failed: bool },
    Rejected,
}

impl Grants {
    pub(super) fn allow(&mut self, conversation: &str, handle: &str, enabled: bool) -> Result<()> {
        let binding = self
            .tools
            .get_mut(handle)
            .filter(|b| b.conversation == conversation)
            .ok_or(DENIED)?;
        binding.enabled = enabled;
        if !enabled {
            self.pending.retain(|_, c| c.binding.tool.handle != handle)
        }
        Ok(())
    }
    pub(super) fn prepare(
        &mut self,
        conversation: &str,
        handle: &str,
        arguments: Value,
    ) -> Result<Next> {
        let binding = self
            .tools
            .get(handle)
            .filter(|b| b.conversation == conversation && b.enabled)
            .ok_or(DENIED)?
            .clone();
        if !arguments.is_object() || arguments.to_string().len() > 32 * 1024 {
            return Err(DENIED);
        }
        let call = Call {
            binding,
            arguments,
            created: Instant::now(),
        };
        if call.binding.tool.read_only {
            return Ok(Next::Run(Box::new(call)));
        }
        self.pending
            .retain(|_, c| c.created.elapsed() < Duration::from_secs(300));
        if self.pending.len() >= 32 {
            return Err(LOCKED);
        }
        let ticket = Uuid::new_v4().to_string();
        self.pending.insert(ticket.clone(), call);
        Ok(Next::Reply(Outcome::Approval { ticket }))
    }
    pub(super) fn decide(
        &mut self,
        conversation: &str,
        ticket: &str,
        approved: bool,
    ) -> Result<Next> {
        // Consume before I/O. A lost response can never replay the authorization.
        let call = self.pending.remove(ticket).ok_or(DENIED)?;
        if call.binding.conversation != conversation
            || call.created.elapsed() >= Duration::from_secs(300)
            || !self
                .tools
                .get(&call.binding.tool.handle)
                .is_some_and(|b| b.enabled && b.conversation == conversation)
        {
            return Err(DENIED);
        }
        if approved {
            Ok(Next::Run(Box::new(call)))
        } else {
            Ok(Next::Reply(Outcome::Rejected))
        }
    }
}
fn endpoint(
    store: &McpStore,
    network: &Network,
    request: &Reviewed,
    name: &str,
) -> Result<reqwest::Url> {
    let _lock = store.lock()?;
    let data = store.reviewed(request)?;
    let server = data
        .doc
        .servers()?
        .into_iter()
        .find(|s| s.name == name)
        .ok_or(DENIED)?;
    let url = config::probe_target(server.endpoint.as_deref().ok_or(DENIED)?)?;
    if let Some(port) = url.port() {
        network.check_local_diagnostic(port)?
    }
    Ok(url)
}
// Hints from a server alone are not authority to skip review. Require an
// explicitly read-only, closed-world operation with a known read contract.
fn project(value: &Value) -> Result<Tool> {
    let name = value["name"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 64
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
        .ok_or(FAILED)?;
    let schema = &value["inputSchema"];
    if schema["type"] != "object" || schema.to_string().len() > 16 * 1024 {
        return Err(FAILED);
    }
    let hints = &value["annotations"];
    let read_only = matches!(
        name,
        "read_file"
            | "read_text_file"
            | "list_directory"
            | "list_files"
            | "get_file_info"
            | "search_docs"
            | "lookup_documentation"
            | "list_resources"
    ) && hints["readOnlyHint"] == true
        && hints.get("destructiveHint").is_none_or(|v| v == false)
        && hints.get("idempotentHint").is_none_or(|v| v == true)
        && hints["openWorldHint"] == false;
    Ok(Tool {
        handle: Uuid::new_v4().to_string(),
        name: name.into(),
        description: value["description"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(512)
            .collect(),
        input_schema: schema.clone(),
        read_only,
    })
}

#[derive(Clone)]
struct Session {
    client: reqwest::Client,
    url: reqwest::Url,
    id: Option<String>,
}
impl Session {
    async fn connect(url: reqwest::Url) -> Result<Self> {
        let mut builder = routing::builder(routing::NetworkPurpose::Diagnostic, 25)?;
        if url.scheme() == "https" {
            let host = url.host_str().ok_or(DENIED)?;
            builder = builder.resolve_to_addrs(host, &routing::resolve(host, 443).await?);
        }
        let mut session = Self {
            client: builder.build().map_err(|_| FAILED)?,
            url,
            id: None,
        };
        let init=session.post(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":VERSION,"capabilities":{},"clientInfo":{"name":"astelume","version":env!("CARGO_PKG_VERSION")}
        }})).await?;
        session.id = init
            .headers()
            .get("mcp-session-id")
            .map(|v| {
                v.to_str()
                    .ok()
                    .filter(|v| !v.is_empty() && v.len() <= 512)
                    .map(String::from)
                    .ok_or(FAILED)
            })
            .transpose()?;
        let reply = response(init, 1).await?;
        if reply["protocolVersion"] != VERSION || !reply["capabilities"]["tools"].is_object() {
            return Err(FAILED);
        }
        session
            .post(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        Ok(session)
    }
    async fn post(&self, body: Value) -> Result<reqwest::Response> {
        let mut request = self
            .client
            .post(self.url.clone())
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .header("MCP-Protocol-Version", VERSION);
        if let Some(id) = &self.id {
            request = request.header("Mcp-Session-Id", id)
        }
        let res = request
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| FAILED)?;
        if !res.status().is_success() {
            return Err(FAILED);
        }
        Ok(res)
    }
    async fn list(&self) -> Result<Vec<Tool>> {
        let mut tools = Vec::new();
        let mut cursors = std::collections::HashSet::new();
        let mut params = json!({});
        for _ in 0..4 {
            let page = self.rpc("tools/list", params).await?;
            for item in page["tools"].as_array().ok_or(FAILED)? {
                let Ok(tool) = project(item) else {
                    continue;
                };
                if tools.iter().any(|t: &Tool| t.name == tool.name) {
                    return Err(FAILED);
                }
                tools.push(tool);
                if tools.len() >= 64 {
                    return Ok(tools);
                }
            }
            let Some(cursor) = page["nextCursor"].as_str() else {
                break;
            };
            if cursor.is_empty() || cursor.len() > 1024 || !cursors.insert(cursor.to_string()) {
                return Err(FAILED);
            }
            params = json!({"cursor":cursor});
        }
        Ok(tools)
    }
    async fn rpc(&self, method: &str, params: Value) -> Result<Value> {
        static ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(2);
        let id = ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        response(
            self.post(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
                .await?,
            id,
        )
        .await
    }
}
fn result(bytes: &[u8], id: u32) -> Result<Option<Value>> {
    let mut v: Value = serde_json::from_slice(bytes).map_err(|_| FAILED)?;
    if v["jsonrpc"] != "2.0" {
        return Err(FAILED);
    }
    if v["id"] != id {
        return Ok(None);
    }
    if !v["result"].is_object() || v.get("error").is_some() {
        return Err(FAILED);
    }
    Ok(Some(v["result"].take()))
}
async fn response(mut res: reqwest::Response, id: u32) -> Result<Value> {
    let content = res
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.split(';').next())
        .ok_or(FAILED)?
        .trim();
    let sse = content.eq_ignore_ascii_case("text/event-stream");
    if !sse && !content.eq_ignore_ascii_case("application/json") {
        return Err(FAILED);
    }
    let mut bytes = Vec::new();
    let mut total = 0;
    let mut event = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| FAILED)? {
        total += chunk.len();
        if total > MAX {
            return Err(FAILED);
        }
        if !sse {
            bytes.extend_from_slice(&chunk);
            continue;
        }
        for b in chunk {
            if b != b'\n' {
                bytes.push(b);
                continue;
            }
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
            if let Some(line) = bytes.strip_prefix(b"data:") {
                event.extend_from_slice(line);
                event.push(b'\n');
            }
            if bytes.is_empty() && !event.is_empty() {
                if let Some(v) = result(&event, id)? {
                    return Ok(v);
                }
                event.clear();
            }
            bytes.clear();
        }
    }
    result(&bytes, id)?.ok_or(FAILED)
}
pub(super) async fn discover(
    store: &McpStore,
    network: &Network,
    request: Reviewed,
    name: String,
    conversation: String,
) -> Result<Vec<Tool>> {
    if conversation.is_empty() || conversation.len() > 256 {
        return Err(DENIED);
    }
    let session = Session::connect(endpoint(store, network, &request, &name)?).await?;
    let tools = session.list().await?;
    let mut grants = store.grants.lock().map_err(|_| LOCKED)?;
    grants.tools.retain(|_, b| {
        b.enabled
            || b.conversation != conversation
            || b.source != request.source
            || b.server != name
    });
    // Unselected listings can be discarded. Do not evict active grants.
    if grants.tools.len() + tools.len() > 512 {
        grants.tools.retain(|_, b| b.enabled);
    }
    if grants.tools.len() + tools.len() > 512 {
        return Err(LOCKED);
    }
    for tool in &tools {
        grants.tools.insert(
            tool.handle.clone(),
            Binding {
                conversation: conversation.clone(),
                source: request.source,
                revision: request.revision.clone(),
                server: name.clone(),
                tool: tool.clone(),
                enabled: false,
                session: session.clone(),
            },
        );
    }
    Ok(tools)
}
pub(super) async fn execute(store: &McpStore, network: &Network, next: Next) -> Result<Outcome> {
    let call = match next {
        Next::Reply(reply) => return Ok(reply),
        Next::Run(call) => call,
    };
    let b = &call.binding;
    let url = endpoint(
        store,
        network,
        &Reviewed {
            source: b.source,
            revision: b.revision.clone(),
            confirmed: true,
        },
        &b.server,
    )?;
    if url != b.session.url
        || !store
            .grants
            .lock()
            .map_err(|_| LOCKED)?
            .tools
            .get(&b.tool.handle)
            .is_some_and(|active| active.enabled && active.conversation == b.conversation)
    {
        return Err(DENIED);
    }
    let response = b
        .session
        .rpc(
            "tools/call",
            json!({"name":b.tool.name,"arguments":call.arguments}),
        )
        .await?;
    let text = response["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| v["type"] == "text")
        .filter_map(|v| v["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let text = if text.is_empty() && response["structuredContent"].is_object() {
        response["structuredContent"].to_string()
    } else {
        text
    };
    Ok(Outcome::Result {
        text: text.chars().take(12000).collect(),
        failed: response["isError"] == true,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn setup(name: &str, hints: Value) -> (Grants, String) {
        let tool =
            project(&json!({"name":name,"inputSchema":{"type":"object"},"annotations":hints}))
                .unwrap();
        let handle = tool.handle.clone();
        let mut g = Grants::default();
        g.tools.insert(
            handle.clone(),
            Binding {
                conversation: "thread".into(),
                source: Source::Claude,
                revision: "v".into(),
                server: "local".into(),
                tool,
                enabled: false,
                session: Session {
                    client: routing::direct(routing::NetworkPurpose::Diagnostic, 2).unwrap(),
                    url: reqwest::Url::parse("http://127.0.0.1:8888/mcp").unwrap(),
                    id: None,
                },
            },
        );
        (g, handle)
    }
    #[test]
    fn only_scoped_known_reads_can_skip_approval() {
        let (mut g, id) = setup(
            "read_file",
            json!({"readOnlyHint":true,"openWorldHint":false}),
        );
        assert!(g.prepare("thread", &id, json!({})).is_err());
        assert!(g.allow("other", &id, true).is_err());
        g.allow("thread", &id, true).unwrap();
        assert!(g.prepare("other", &id, json!({})).is_err());
        assert!(matches!(
            g.prepare("thread", &id, json!({})),
            Ok(Next::Run(_))
        ));
        assert!(g.prepare("thread", &id, json!([])).is_err());
    }
    #[test]
    fn unknown_and_side_effecting_tools_require_a_fresh_bound_decision() {
        for (name, hints) in [
            ("read_file", json!({})),
            (
                "read_file",
                json!({"readOnlyHint":true,"destructiveHint":true,"openWorldHint":false}),
            ),
            ("write", json!({"readOnlyHint":true,"openWorldHint":false})),
            (
                "read_file",
                json!({"readOnlyHint":true,"destructiveHint":"true","openWorldHint":false}),
            ),
            (
                "search_docs",
                json!({"readOnlyHint":true,"idempotentHint":false,"openWorldHint":false}),
            ),
            ("unknown", Value::Null),
        ] {
            let (mut g, id) = setup(name, hints);
            g.allow("thread", &id, true).unwrap();
            for mode in 0..4 {
                let Next::Reply(Outcome::Approval { ticket }) =
                    g.prepare("thread", &id, json!({"exact":1})).unwrap()
                else {
                    panic!()
                };
                match mode {
                    0 => assert!(g.decide("other", &ticket, true).is_err()),
                    1 => assert!(matches!(
                        g.decide("thread", &ticket, false),
                        Ok(Next::Reply(Outcome::Rejected))
                    )),
                    2 => assert!(
                        matches!(g.decide("thread",&ticket,true),Ok(Next::Run(c)) if c.arguments==json!({"exact":1}))
                    ),
                    _ => g.allow("thread", &id, false).unwrap(),
                }
                assert!(g.decide("thread", &ticket, true).is_err())
            }
        }
    }
    #[tokio::test]
    async fn local_streamable_http_handshake_paging_and_one_call_keep_session_native() {
        use tokio::{
            io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
        };
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = format!("http://{}/mcp", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for (i, method) in [
                "initialize",
                "notifications/initialized",
                "tools/list",
                "tools/list",
                "tools/call",
            ]
            .into_iter()
            .enumerate()
            {
                let (socket, _) = listener.accept().await.unwrap();
                let mut io = BufReader::new(socket);
                let mut head = String::new();
                while !head.ends_with("\r\n\r\n") {
                    assert!(head.len() < 16384 && io.read_line(&mut head).await.unwrap() > 0);
                }
                let head = head.to_ascii_lowercase();
                assert!(head.starts_with("post /mcp http/1.1\r\n"));
                assert!(head.contains(&format!("mcp-protocol-version: {VERSION}")));
                assert_eq!(head.contains("mcp-session-id: local-session"), i != 0);
                assert!(
                    !head.contains("authorization:")
                        && !head.contains("cookie:")
                        && !head.contains("api-key:")
                );
                let length = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                let mut body = vec![0; length];
                io.read_exact(&mut body).await.unwrap();
                let data: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(data["method"], method);
                if i == 1 {
                    assert!(data.get("id").is_none());
                    io.get_mut().write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                    continue;
                }
                let result = match i {
                    0 => {
                        assert_eq!(data["params"]["protocolVersion"], VERSION);
                        json!({"protocolVersion":VERSION,"capabilities":{"tools":{}}})
                    }
                    2 => {
                        assert_eq!(data["params"], json!({}));
                        json!({"tools":[{"name":"search_docs","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":true,"openWorldHint":false}}],"nextCursor":"local-page"})
                    }
                    3 => {
                        assert_eq!(data["params"], json!({"cursor":"local-page"}));
                        json!({"tools":[{"name":"unknown","inputSchema":{"type":"object"}}]})
                    }
                    _ => {
                        assert_eq!(
                            data["params"],
                            json!({"name":"search_docs","arguments":{"q":"tile"}})
                        );
                        json!({"content":[{"type":"text","text":"one answer"}]})
                    }
                };
                let reply = json!({"jsonrpc":"2.0","id":data["id"],"result":result});
                let (typ, body) = if i == 0 {
                    ("application/json", reply.to_string())
                } else {
                    ("text/event-stream",format!(": heartbeat\r\n\r\ndata: {{\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}}\r\n\r\nevent: message\r\ndata: {reply}\r\n\r\n"))
                };
                let cookie = if i == 0 {
                    "Mcp-Session-Id: local-session\r\nSet-Cookie: ignored=1\r\n"
                } else {
                    ""
                };
                let header=format!("HTTP/1.1 200 OK\r\nContent-Type: {typ}; charset=utf-8\r\n{cookie}Content-Length: {}\r\nConnection: close\r\n\r\n",body.len());
                io.get_mut().write_all(header.as_bytes()).await.unwrap();
                for bytes in body.as_bytes().chunks(11) {
                    io.get_mut().write_all(bytes).await.unwrap();
                }
            }
        });
        tokio::time::timeout(Duration::from_secs(7), async {
            let session = Session::connect(config::probe_target(&address).unwrap())
                .await
                .unwrap();
            let tools = session.list().await.unwrap();
            assert_eq!(tools.len(), 2);
            assert!(tools[0].read_only && !tools[1].read_only);
            assert!(!serde_json::to_string(&tools)
                .unwrap()
                .contains("local-session"));
            let data = session
                .rpc(
                    "tools/call",
                    json!({"name":tools[0].name,"arguments":{"q":"tile"}}),
                )
                .await
                .unwrap();
            assert_eq!(data["content"][0]["text"], "one answer");
            server.await.unwrap();
        })
        .await
        .unwrap();
    }
    #[test]
    fn rpc_result_must_match_id_and_be_an_object() {
        assert!(result(br#"{"jsonrpc":"2.0","id":1,"result":{}}"#, 2)
            .unwrap()
            .is_none());
        assert!(result(br#"{"jsonrpc":"2.0","id":2,"error":{}}"#, 2).is_err());
        assert_eq!(
            result(br#"{"jsonrpc":"2.0","id":2,"result":{"a":1}}"#, 2).unwrap(),
            Some(json!({"a":1}))
        );
    }
}
