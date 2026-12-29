use super::routing::{check_host, subscription_client};
use crate::backups::{hash, Result};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const INVALID: &str = "订阅格式不受支持，请提供 Clash YAML 或 JSON 节点列表";
const LIMIT: usize = 1024 * 1024;
const MAX_NODES: usize = 512;

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub server: String,
    pub port: u16,
    pub authenticated: bool,
}

// This type is private to native memory. It is deliberately neither Debug nor Serialize.
#[derive(Clone)]
pub struct Connection {
    pub node: Node,
    pub fields: Value,
}

#[derive(Serialize, Clone)]
pub struct Issue {
    pub index: Option<usize>,
    pub code: &'static str,
    pub field: Option<&'static str>,
}
#[derive(Serialize, Default, Clone)]
pub struct Report {
    pub accepted: usize,
    pub rejected: usize,
    pub warnings: Vec<Issue>,
}
pub type Catalogue = BTreeMap<String, Connection>;

pub fn node_id(prefix: &str, kind: &str, server: &str, port: u16, label: &str) -> String {
    let descriptor = json!([kind, server.to_ascii_lowercase(), port, label]);
    format!(
        "{prefix}-{}",
        &hash(descriptor.to_string().as_bytes())[..20]
    )
}

fn visible(text: &str) -> bool {
    !text.is_empty() && text.len() <= 512 && !text.chars().any(|c| c.is_control())
}

fn parse_node(v: &Value) -> Result<Connection> {
    let fields = v.as_object().ok_or("invalid-node")?;
    let kind = v["type"].as_str().ok_or("missing-type")?;
    let server = v["server"].as_str().ok_or("missing-host")?;
    check_host(server).map_err(|_| "unsafe-host")?;
    let port = v["port"]
        .as_u64()
        .and_then(|n| u16::try_from(n).ok())
        .filter(|n| *n > 0)
        .ok_or("bad-port")?;
    let label = v["name"]
        .as_str()
        .filter(|n| visible(n))
        .ok_or("missing-name")?;
    let id = node_id("node", kind, server, port, label);
    let mut out = json!({"name":id,"type":kind,"server":server,"port":port,"udp":false});
    let mut allowed = vec!["name", "type", "server", "port", "udp", "skip-cert-verify"];
    let mut required = Vec::new();
    match kind {
        "vless" | "vmess" => {
            required.push("uuid");
            allowed.extend([
                "uuid",
                "tls",
                "servername",
                "network",
                "ws-opts",
                "grpc-opts",
                "client-fingerprint",
                "alpn",
            ]);
            if kind == "vmess" {
                allowed.extend(["alterId", "cipher"]);
                out["cipher"] = json!("auto");
                out["alterId"] = json!(0);
            } else {
                allowed.extend(["flow", "reality-opts"]);
            }
        }
        "trojan" => {
            required.push("password");
            allowed.extend([
                "password",
                "sni",
                "network",
                "ws-opts",
                "grpc-opts",
                "client-fingerprint",
                "alpn",
            ]);
        }
        "ss" => {
            required.extend(["password", "cipher"]);
            allowed.extend(["password", "cipher"]);
        }
        "hysteria2" | "tuic" => {
            required.push("password");
            allowed.extend(["password", "sni", "alpn"]);
            if kind == "tuic" {
                allowed.extend(["uuid", "congestion-controller"]);
                required.push("uuid");
            } else {
                allowed.extend(["obfs", "obfs-password"]);
            }
        }
        "socks5" | "http" => {
            allowed.extend(["username", "password", "tls", "sni"]);
            if fields.contains_key("username") || fields.contains_key("password") {
                required.extend(["username", "password"])
            }
        }
        _ => return Err("unsupported-type"),
    }
    for key in required {
        if !v[key].as_str().is_some_and(visible) {
            return Err("missing-credential-or-cipher");
        }
    }
    for (key, value) in fields {
        let k = key.as_str();
        if !allowed.contains(&k) {
            return Err("forbidden-node-field");
        }
        let text = value.as_str().unwrap_or("");
        match k {
            "name" | "type" | "server" | "port" | "udp" => continue,
            "skip-cert-verify" if value == false => continue,
            "username" | "password" | "obfs-password" if visible(text) => {}
            "uuid" if uuid::Uuid::parse_str(text).is_ok() => {}
            "alterId" if value.as_u64().is_some_and(|n| n <= 65535) => {}
            "cipher"
                if visible(text)
                    && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') => {}
            "tls" if value.is_boolean() => {}
            "servername" | "sni" if check_host(text).is_ok() => {}
            "flow" if text == "xtls-rprx-vision" || text.is_empty() => {}
            "network" if matches!(text, "tcp" | "grpc" | "ws") => {}
            "client-fingerprint"
                if matches!(
                    text,
                    "chrome" | "firefox" | "safari" | "ios" | "android" | "edge" | "random"
                ) => {}
            "alpn"
                if value.as_array().is_some_and(|a| {
                    a.len() <= 5
                        && a.iter()
                            .all(|x| matches!(x.as_str(), Some("h2" | "http/1.1" | "h3")))
                }) => {}
            "obfs" if text == "salamander" => {}
            "congestion-controller" if matches!(text, "bbr" | "cubic" | "new_reno") => {}
            "ws-opts" => {
                let path = value["path"].as_str().unwrap_or("/");
                if !visible(path)
                    || !path.starts_with('/')
                    || !only_keys(value, &["path", "headers"])
                {
                    return Err("invalid-ws");
                }
                let mut opts = json!({"path":path});
                if let Some(headers) = value.get("headers") {
                    if !only_keys(headers, &["Host"]) {
                        return Err("invalid-header");
                    }
                    check_host(headers["Host"].as_str().ok_or("invalid-header")?)
                        .map_err(|_| "invalid-header")?;
                    opts["headers"] = json!({"Host":headers["Host"]})
                }
                out[k] = opts;
                continue;
            }
            "grpc-opts"
                if only_keys(value, &["grpc-service-name"])
                    && value["grpc-service-name"].as_str().is_some_and(visible) => {}
            "reality-opts"
                if only_keys(value, &["public-key", "short-id"])
                    && value["public-key"].as_str().is_some_and(visible)
                    && value.get("short-id").is_none_or(|s| {
                        s.as_str().is_some_and(|t| {
                            t.len() <= 16 && t.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                    }) => {}
            _ => return Err("invalid-node-field"),
        }
        out[k] = value.clone();
    }
    let authenticated = out.get("password").is_some() || out.get("uuid").is_some();
    Ok(Connection {
        node: Node {
            id,
            kind: kind.into(),
            server: server.into(),
            port,
            authenticated,
        },
        fields: out,
    })
}

fn only_keys(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|m| m.keys().all(|k| keys.contains(&k.as_str())))
}

pub fn parse(raw: &[u8]) -> Result<(Catalogue, Report)> {
    if raw.is_empty() || raw.len() > LIMIT {
        return Err(INVALID);
    }
    let body = std::str::from_utf8(raw).map_err(|_| INVALID)?;
    // No aliases, merge keys, tags or multi-document interpretation in imported files.
    if body
        .split(|c: char| c.is_whitespace() || "[:,{".contains(c))
        .any(|s| s.starts_with(['&', '*', '!']) || s == "<<")
    {
        return Err(INVALID);
    }
    let parsed: serde_yaml_ng::Value = serde_yaml_ng::from_str(body).map_err(|_| INVALID)?;
    let doc = serde_json::to_value(parsed).map_err(|_| INVALID)?;
    let mut report = Report::default();
    let mut items = Catalogue::new();
    let list = if let Some(obj) = doc.as_object() {
        const DANGER: [&str; 14] = [
            "external-controller",
            "external-controller-tls",
            "external-ui",
            "script",
            "scripts",
            "rules",
            "rule-providers",
            "rule-provider",
            "proxy-providers",
            "tproxy-port",
            "tproxy",
            "dns",
            "tun",
            "hosts",
        ];
        for key in obj.keys().filter(|k| k.as_str() != "proxies").take(64) {
            let field = DANGER.iter().copied().find(|d| *d == key);
            report.warnings.push(Issue {
                index: None,
                code: if field.is_some() {
                    "blocked-control-field"
                } else {
                    "ignored-section"
                },
                field,
            });
        }
        &doc["proxies"]
    } else {
        &doc
    };
    let list = list
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= MAX_NODES)
        .ok_or(INVALID)?;
    for (idx, value) in list.iter().enumerate() {
        let code = match parse_node(value) {
            Ok(item) if items.contains_key(&item.node.id) => "duplicate-id",
            Ok(item) => {
                items.insert(item.node.id.clone(), item);
                continue;
            }
            Err(code) => code,
        };
        report.warnings.push(Issue {
            index: Some(idx + 1),
            code,
            field: None,
        });
        report.rejected += 1;
    }
    report.accepted = items.len();
    Ok((items, report))
}
pub async fn download(url: Url) -> Result<(Catalogue, Report)> {
    const ERROR: &str = "订阅请求失败，请检查站点与授权";
    // Never forward the account's Authorization header to a subscription endpoint.
    let mut response = subscription_client(&url)
        .await?
        .get(url)
        .header("User-Agent", "clash.meta")
        .send()
        .await
        .map_err(|_| ERROR)?;
    if !response.status().is_success()
        || response.content_length().is_some_and(|n| n > LIMIT as u64)
    {
        return Err(ERROR);
    }
    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ERROR)? {
        if buf.len() + chunk.len() > LIMIT {
            return Err(INVALID);
        }
        buf.extend_from_slice(&chunk)
    }
    parse(&buf)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strips_control_sections_and_never_serializes_credentials() {
        let (catalogue, report) = parse(
            br#"
external-controller: 0.0.0.0:9988
external-ui: /tmp
script: bad
dns: {enable: true}
tproxy-port: 80
rule-providers: {exec: true}
proxies:
  - {name: example, type: trojan, password: fixture, server: a.example, port: 443}
  - {name: other, type: socks5, server: x.test, port: 1234, dialer-proxy: other}
  - {name: other, type: http, server: x.test, port: 1234, script: bad}
  - {name: x, type: vless, server: x.test, port: 443, uuid: bad}
  - {name: x, type: ssh, server: x.test, port: 22}
  - {name: x, type: http, server: 127.0.0.1, port: 7890}
  - {name: example, type: trojan, password: fixture2, server: a.example, port: 443}
"#,
        )
        .unwrap();
        assert_eq!((report.accepted, report.rejected), (1, 6));
        assert_eq!(
            report.warnings.iter().filter(|i| i.field.is_some()).count(),
            6
        );
        let conn = catalogue.values().next().unwrap();
        let metadata = serde_json::to_string(&(&report, &conn.node)).unwrap();
        assert!(!metadata.contains("fixture"));
        assert_eq!(conn.fields["password"], "fixture");
        assert!(conn.fields.get("external-controller").is_none());
    }
    #[test]
    fn rejects_aliases_duplicate_keys_malformed_and_oversized_input() {
        for data in [
            "",
            "proxies: [",
            "proxies: []",
            "proxies: &a [*a]",
            "proxies: [{name: a,name: b}]",
            "proxies: [{}]\n---\nproxies: [{}]",
            "proxies: !unsafe [x]",
        ] {
            assert!(parse(data.as_bytes()).is_err(), "{data}");
        }
        assert!(parse(&vec![b' '; LIMIT + 1]).is_err());
    }
    #[test]
    fn eight_typed_adapters_and_stable_ids() {
        let mut list = Vec::new();
        for t in [
            "ss",
            "trojan",
            "vless",
            "vmess",
            "hysteria2",
            "tuic",
            "http",
            "socks5",
        ] {
            let mut v = json!({"name":t,"type":t,"server":"proxy.test","port":443});
            if matches!(t, "ss" | "trojan" | "hysteria2" | "tuic") {
                v["password"] = json!("test");
            }
            if matches!(t, "vmess" | "tuic" | "vless") {
                v["uuid"] = json!(uuid::Uuid::nil().to_string());
            }
            if t == "ss" {
                v["cipher"] = json!("aes-128-gcm")
            }
            list.push(v);
        }
        let (all, _) = parse(&serde_json::to_vec(&list).unwrap()).unwrap();
        list.reverse();
        let (rev, _) = parse(&serde_json::to_vec(&list).unwrap()).unwrap();
        assert_eq!(all.len(), 8);
        assert!(all.keys().eq(rev.keys()));
        let hostile = json!({"type":"trojan","name":"n","password":"x","port":443,"server":"node.test","ws-opts":{"headers":{"Authorization":"test"}}});
        assert!(parse_node(&hostile).is_err());
    }
}
