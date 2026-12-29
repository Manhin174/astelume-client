//! Only these projections cross IPC. No raw command, args, header, env value or
//! user-provided configuration text is ever returned to a WebView.
use super::*;
use serde_json::{json, Value};
use toml_edit::{DocumentMut, Item, Table};

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Claude,
    Codex,
    Cursor,
}

impl Source {
    pub fn location(self) -> &'static str {
        match self {
            Self::Claude => ".claude.json",
            Self::Codex => ".codex/config.toml",
            Self::Cursor => ".cursor/mcp.json",
        }
    }
    pub fn tag(self) -> &'static str {
        match self {
            Self::Claude => "mcp-claude",
            Self::Codex => "mcp-codex",
            Self::Cursor => "mcp-cursor",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub name: String,
    pub transport: &'static str,
    pub endpoint: Option<String>,
    env_keys: Vec<String>,
    env_count: usize,
    args_count: usize,
    pub protected: bool,
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !matches!(name, "__proto__" | "constructor" | "prototype")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}
fn env_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.len() <= 64
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

// Narrow URL grammar prevents leaking access tokens embedded in paths and query strings.
// Even when a server has custom headers, the test never forwards them.
pub(super) fn endpoint(raw: &str) -> Result<reqwest::Url> {
    let url = routing::public_url(raw).map_err(|_| INVALID)?;
    if url.query().is_some()
        || !matches!(url.path(), "/" | "/mcp" | "/sse" | "/v1/mcp" | "/api/mcp")
        || ![url.as_str(), url.as_str().trim_end_matches('/')].contains(&raw)
    {
        return Err(INVALID);
    }
    Ok(url)
}
// A locally installed HTTP service can be tested in place, never added
// through an imported backup. Require a literal loopback IP and MCP path.
pub(super) fn probe_target(raw: &str) -> Result<reqwest::Url> {
    if raw.starts_with("http://127.0.0.1:") {
        let url = reqwest::Url::parse(raw).map_err(|_| INVALID)?;
        let port = url.port().filter(|p| *p >= 1024).ok_or(INVALID)?;
        if !matches!(url.path(), "/mcp" | "/sse")
            || raw != format!("http://127.0.0.1:{port}{}", url.path())
        {
            return Err(INVALID);
        }
        return Ok(url);
    }
    endpoint(raw)
}
impl Server {
    fn new(name: &str, entry: &Value) -> Result<Self> {
        let fields = entry.as_object().ok_or(INVALID)?;
        if !valid_name(name) || fields.len() > 128 {
            return Err(INVALID);
        }
        let stdio = fields.contains_key("command")
            || fields.get("type").and_then(Value::as_str) == Some("stdio");
        let endpoint = if stdio {
            None
        } else {
            fields
                .get("url")
                .and_then(Value::as_str)
                .and_then(|u| probe_target(u).ok())
                .map(|u| u.to_string())
        };
        let env = fields.get("env").and_then(Value::as_object);
        let env_count = env.map_or(0, |map| map.len());
        let mut env_keys: Vec<_> = env
            .into_iter()
            .flat_map(|map| map.keys())
            .filter(|name| env_name(name))
            .take(64)
            .cloned()
            .collect();
        env_keys.sort();
        let args_count = fields
            .get("args")
            .and_then(Value::as_array)
            .map_or(0, |v| v.len());
        let loopback = endpoint
            .as_ref()
            .is_some_and(|url| url.starts_with("http://"));
        let protected = endpoint.is_none()
            || loopback
            || fields.keys().any(|k| !matches!(k.as_str(), "url" | "type"))
            || fields.get("type").is_some_and(|t| t != "http");
        Ok(Self {
            name: name.to_owned(),
            transport: if stdio {
                "stdio"
            } else if loopback {
                "loopback"
            } else if endpoint.is_some() {
                "https"
            } else {
                "unsupported"
            },
            endpoint,
            env_keys,
            env_count,
            args_count,
            protected,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Change {
    Add { name: String, endpoint: String },
    Remove { name: String },
}
pub enum Document {
    Json(Value),
    Toml(DocumentMut),
}

impl Document {
    pub fn load(source: Source, bytes: Option<&[u8]>) -> Result<Self> {
        if bytes.is_some_and(|raw| raw.len() > 2 * 1024 * 1024) {
            return Err(INVALID);
        }
        let doc = match source {
            Source::Codex => {
                let text = std::str::from_utf8(bytes.unwrap_or_default()).map_err(|_| INVALID)?;
                Self::Toml(text.parse().map_err(|_| INVALID)?)
            }
            _ => Self::Json(serde_json::from_slice(bytes.unwrap_or(b"{}")).map_err(|_| INVALID)?),
        };
        doc.servers()?;
        Ok(doc)
    }
    pub fn servers(&self) -> Result<Vec<Server>> {
        let mut servers = Vec::new();
        match self {
            Self::Json(value) => {
                if let Some(section) = value.as_object().ok_or(INVALID)?.get("mcpServers") {
                    let section = section.as_object().ok_or(INVALID)?;
                    if section.len() > 128 {
                        return Err(INVALID);
                    }
                    for (name, entry) in section {
                        servers.push(Server::new(name, entry)?);
                    }
                }
            }
            Self::Toml(value) => {
                if let Some(section) = value.get("mcp_servers") {
                    let section = section.as_table_like().ok_or(INVALID)?;
                    if section.len() > 128 {
                        return Err(INVALID);
                    }
                    for (name, entry) in section.iter() {
                        let entry = entry.as_table_like().ok_or(INVALID)?;
                        let mut fields = serde_json::Map::new();
                        for (key, v) in entry.iter() {
                            let field = match key {
                                "url" | "type" => json!(v.as_str()),
                                "env" => Value::Object(
                                    v.as_table_like()
                                        .into_iter()
                                        .flat_map(|e| e.iter())
                                        .map(|(k, _)| (k.to_string(), Value::Null))
                                        .collect(),
                                ),
                                "args" => Value::Array(vec![
                                    Value::Null;
                                    v.as_array().map_or(0, |a| a.len())
                                ]),
                                _ => Value::Null,
                            };
                            fields.insert(key.to_string(), field);
                        }
                        servers.push(Server::new(name, &Value::Object(fields))?);
                    }
                }
            }
        }
        servers.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(servers)
    }

    pub fn modify(&mut self, change: Change) -> Result<()> {
        let (name, new) = match change {
            Change::Add {
                name,
                endpoint: raw,
            } => (name, Some(endpoint(&raw)?.to_string())),
            Change::Remove { name } => (name, None),
        };
        if !valid_name(&name) || self.servers()?.iter().any(|s| s.name == name) == new.is_some() {
            return Err(INVALID);
        }
        match self {
            Self::Json(value) => {
                let map = value
                    .as_object_mut()
                    .ok_or(INVALID)?
                    .entry("mcpServers")
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .ok_or(INVALID)?;
                if let Some(url) = new {
                    map.insert(name, json!({"type":"http","url":url}));
                } else {
                    map.remove(&name);
                }
            }
            Self::Toml(value) => {
                let section = value
                    .as_table_mut()
                    .entry("mcp_servers")
                    .or_insert(Item::Table(Table::new()))
                    .as_table_like_mut()
                    .ok_or(INVALID)?;
                if let Some(url) = new {
                    let mut table = Table::new();
                    table.insert("url", toml_edit::value(url));
                    section.insert(&name, Item::Table(table));
                } else {
                    section.remove(&name);
                }
            }
        }
        self.servers()?;
        Ok(())
    }

    // Restore only the MCP subtree, never account keys, project settings or
    // unrelated changes made by another client after a snapshot.
    pub fn restore(&mut self, old: Self) -> Result<()> {
        match (self, old) {
            (Self::Json(current), Self::Json(mut prev)) => {
                let map = current.as_object_mut().ok_or(INVALID)?;
                map.remove("mcpServers");
                if let Some(section) = prev.as_object_mut().ok_or(INVALID)?.remove("mcpServers") {
                    map.insert("mcpServers".into(), section);
                }
            }
            (Self::Toml(current), Self::Toml(mut prev)) => {
                current.remove("mcp_servers");
                if let Some(section) = prev.remove("mcp_servers") {
                    current.insert("mcp_servers", section);
                }
            }
            _ => return Err(INVALID),
        }
        Ok(())
    }
    pub fn encode(&self, remove_empty: bool) -> Result<Option<Vec<u8>>> {
        let bytes = match self {
            Self::Json(value)
                if remove_empty && value.as_object().is_some_and(|map| map.is_empty()) =>
            {
                return Ok(None)
            }
            Self::Toml(doc) if remove_empty && doc.to_string().trim().is_empty() => {
                return Ok(None)
            }
            Self::Json(value) => serde_json::to_vec_pretty(value).map_err(|_| INVALID)?,
            Self::Toml(doc) => doc.to_string().into_bytes(),
        };
        Ok(Some(bytes))
    }
}
