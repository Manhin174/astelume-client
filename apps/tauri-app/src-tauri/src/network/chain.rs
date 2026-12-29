use super::{
    core::CoreKind,
    routing,
    subscription::{node_id, Connection, Node},
};
use crate::backups::Result;
#[cfg(desktop)]
use ::keyring::{Entry, Error};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const LOCKED: &str = "落地代理密钥链暂不可用";
const INVALID: &str = "请选择有效且互不重复的前置节点与落地代理";
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Landing {
    #[serde(rename = "type")]
    kind: String,
    server: String,
    port: u16,
    username: String,
    password: String,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Plan {
    pub front_id: String,
    pub landing_id: String,
    pub mixed_port: u16,
}
impl Landing {
    fn connection(&self) -> Result<Connection> {
        routing::check_host(&self.server)?;
        if !matches!(self.kind.as_str(), "http" | "socks5")
            || self.port == 0
            || self.username.is_empty() != self.password.is_empty()
            || self.username.len() > 255
            || self.password.len() > 255
            || self.username.contains(':')
            || self
                .username
                .chars()
                .chain(self.password.chars())
                .any(char::is_control)
        {
            return Err("请核对代理协议、端口及成对的账号和密码");
        }
        let node = Node {
            id: node_id("exit", &self.kind, &self.server, self.port, ""),
            kind: self.kind.clone(),
            server: self.server.clone(),
            port: self.port,
            authenticated: !self.username.is_empty(),
        };
        let mut fields = json!({"name":node.id,"type":node.kind,"server":node.server,"port":node.port,"udp":false});
        if node.authenticated {
            fields["username"] = json!(self.username);
            fields["password"] = json!(self.password);
        }
        Ok(Connection { node, fields })
    }
    fn entry() -> Result<Entry> {
        Entry::new("cd.cc.astelume.network.landing", "v1").map_err(|_| LOCKED)
    }
    pub fn load() -> Result<Option<Connection>> {
        match Self::entry()?.get_password() {
            Ok(data) => serde_json::from_str::<Self>(&data)
                .map_err(|_| LOCKED)?
                .connection()
                .map(Some),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(LOCKED),
        }
    }
    pub fn store(value: Option<Self>) -> Result<Option<Node>> {
        let vault = Self::entry()?;
        if let Some(profile) = value {
            let node = profile.connection()?.node;
            let data = serde_json::to_string(&profile).map_err(|_| LOCKED)?;
            vault.set_password(&data).map_err(|_| LOCKED)?;
            if vault.get_password().map_err(|_| LOCKED)? != data {
                return Err(LOCKED);
            }
            Ok(Some(node))
        } else {
            match vault.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(None),
                Err(_) => Err(LOCKED),
            }
        }
    }
}

pub fn check_dialers(nodes: &[Value]) -> Result<()> {
    let mut edges = BTreeMap::new();
    for node in nodes {
        let id = node["name"].as_str().ok_or(INVALID)?;
        if id.len() <= 5
            || id.len() > 64
            || !(id.starts_with("node-") || id.starts_with("exit-"))
            || !id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            return Err(INVALID);
        }
        let dialer = node
            .get("dialer-proxy")
            .map(|v| v.as_str().ok_or(INVALID))
            .transpose()?;
        if edges.insert(id, dialer).is_some() {
            return Err("节点 ID 重复");
        }
    }
    for &node in edges.keys() {
        let mut path = BTreeSet::new();
        let mut next = Some(node);
        while let Some(id) = next {
            if !path.insert(id) {
                return Err("链式代理循环引用");
            }
            next = *edges.get(id).ok_or("节点引用缺失")?;
        }
    }
    Ok(())
}

// Only the native process sees the rendered configuration. Front nodes are from
// the last successful import, while the last hop comes exclusively from Keyring.
pub fn config(plan: &Plan, front: &Connection, landing: &Connection) -> Result<Value> {
    if plan.mixed_port < 1024
        || !plan.front_id.starts_with("node-")
        || !plan.landing_id.starts_with("exit-")
        || front.fields["name"] != plan.front_id
        || landing.fields["name"] != plan.landing_id
        || plan.front_id != front.node.id
        || plan.landing_id != landing.node.id
        || !matches!(landing.node.kind.as_str(), "socks5" | "http")
        || (front.node.server.eq_ignore_ascii_case(&landing.node.server)
            && front.node.port == landing.node.port)
        || front.fields.get("detour").is_some()
        || landing.fields.get("detour").is_some()
        || front.fields.get("dialer-proxy").is_some()
        || landing.fields.get("dialer-proxy").is_some()
    {
        return Err(INVALID);
    }
    let mut exit = landing.fields.clone();
    exit["dialer-proxy"] = json!(front.node.id);
    let nodes = [front.fields.clone(), exit];
    check_dialers(&nodes)?;
    Ok(json!({
        "mixed-port":plan.mixed_port,
        "allow-lan":false,
        "bind-address":"127.0.0.1",
        "ipv6":false,
        "mode":"rule",
        "log-level":"silent",
        "geo-auto-update":false,
        "profile":{"store-selected":false,"store-fake-ip":false},
        "proxies":nodes,
        "rules":["NETWORK,UDP,REJECT",format!("MATCH,{}",landing.node.id)]
    }))
}

// Translate the already validated, DNS-pinned fields explicitly. Never
// forward a subscription object, an arbitrary transport or an outbound tag.
fn sing_outbound(node: &Value) -> Result<Value> {
    let kind = node["type"].as_str().ok_or(INVALID)?;
    let protocol = match kind {
        "socks5" => "socks",
        "ss" => "shadowsocks",
        "http" | "trojan" | "vless" | "vmess" | "tuic" | "hysteria2" => kind,
        _ => return Err(INVALID),
    };
    let mut out = json!({"tag":node["name"],"type":protocol, "server":node["server"], "server_port":node["port"]});
    // HTTP CONNECT has no 'network' field. UDP is rejected at the route layer too.
    if kind != "http" {
        out["network"] = json!("tcp");
    }
    if kind == "socks5" {
        if node["tls"] == true {
            return Err("sing-box 不支持该 SOCKS5 TLS 配置，未降低认证等级");
        }
        out["version"] = json!("5");
    }
    for key in ["username", "password", "uuid", "flow"] {
        if let Some(v) = node.get(key) {
            out[key] = v.clone()
        }
    }
    match kind {
        "vmess" => {
            out["security"] = node["cipher"].clone();
            out["alter_id"] = node["alterId"].clone();
        }
        "ss" => out["method"] = node["cipher"].clone(),
        "hysteria2" if node.get("obfs").is_some() || node.get("obfs-password").is_some() => {
            if node["obfs"] != "salamander" || !node["obfs-password"].is_string() {
                return Err(INVALID);
            }
            out["obfs"] = json!({"type":"salamander","password":node["obfs-password"]});
        }
        "tuic" if node.get("congestion-controller").is_some() => {
            out["congestion_control"] = node["congestion-controller"].clone()
        }
        _ => {}
    }
    if node["tls"] == true || matches!(kind, "trojan" | "tuic" | "hysteria2") {
        let mut tls = json!({"enabled":true});
        if let Some(host) = node.get("servername").or_else(|| node.get("sni")) {
            tls["server_name"] = host.clone();
        }
        if let Some(alpn) = node.get("alpn") {
            tls["alpn"] = alpn.clone();
        }
        if let Some(fp) = node.get("client-fingerprint") {
            tls["utls"] = json!({"enabled":true,"fingerprint":fp});
        }
        if let Some(r) = node.get("reality-opts") {
            tls["reality"] = json!({"enabled":true,"public_key":r["public-key"],"short_id":r["short-id"].as_str().unwrap_or("")});
        }
        out["tls"] = tls;
    } else if node.get("reality-opts").is_some() {
        return Err(INVALID);
    }
    match node["network"].as_str() {
        Some("ws") => {
            let opts = &node["ws-opts"];
            out["transport"] = json!({"type":"ws","path":opts["path"].as_str().unwrap_or("/")});
            if let Some(host) = opts["headers"].get("Host") {
                out["transport"]["headers"] = json!({"Host":host});
            }
        }
        Some("grpc") => {
            out["transport"] = json!({"type":"grpc","service_name":node["grpc-opts"]["grpc-service-name"].as_str().unwrap_or("")})
        }
        None | Some("tcp") => {}
        _ => return Err(INVALID),
    }
    Ok(out)
}

fn sing_config(cfg: &Value) -> Result<Value> {
    let nodes = cfg["proxies"]
        .as_array()
        .filter(|v| v.len() == 2)
        .ok_or(INVALID)?;
    check_dialers(nodes)?;
    if nodes[0].get("dialer-proxy").is_some() || nodes[1]["dialer-proxy"] != nodes[0]["name"] {
        return Err(INVALID);
    }
    let front = sing_outbound(&nodes[0])?;
    let mut exit = sing_outbound(&nodes[1])?;
    exit["detour"] = front["tag"].clone();
    Ok(json!({
        "log":{"disabled":true},
        "dns":{"strategy":"ipv4_only"},
        "inbounds":[{"type":"mixed","tag":"local","listen":"127.0.0.1","listen_port":cfg["mixed-port"]}],
        "outbounds":[front,exit],
        "route":{"rules":[{"network":"udp","action":"reject"},{"ip_version":6,"action":"reject"}],"final":exit["tag"]}
    }))
}

pub async fn pinned_config(
    kind: CoreKind,
    plan: &Plan,
    front: Connection,
    landing: Connection,
) -> Result<Value> {
    let cfg = config(plan, &front, &landing)?;
    let answers = [
        routing::resolve(&front.node.server, front.node.port).await?,
        routing::resolve(&landing.node.server, landing.node.port).await?,
    ];
    finish_pinning(kind, cfg, answers)
}

fn finish_pinning(
    kind: CoreKind,
    mut cfg: Value,
    answers: [Vec<std::net::SocketAddr>; 2],
) -> Result<Value> {
    let proxies = cfg["proxies"]
        .as_array_mut()
        .filter(|v| v.len() == 2)
        .ok_or(INVALID)?;
    for (node, addrs) in proxies.iter_mut().zip(answers) {
        let host = node["server"].as_str().ok_or(INVALID)?.to_owned();
        let port = node["port"].as_u64().ok_or(INVALID)? as u16;
        if addrs.len() > 64
            || addrs
                .iter()
                .any(|a| a.port() != port || !routing::public_ip(a.ip()))
        {
            return Err(INVALID);
        }
        let ip = addrs
            .iter()
            .find(|a| a.is_ipv4())
            .ok_or("当前前置与落地节点需要可用的 IPv4 地址")?
            .ip();
        // Preserve TLS verification and the original WS Host when pinning.
        if host.parse::<std::net::Ipv4Addr>().is_err() {
            let kind = node["type"].as_str().ok_or(INVALID)?;
            let sni = if matches!(kind, "vmess" | "vless") {
                "servername"
            } else {
                "sni"
            };
            if (node["tls"] == true || matches!(kind, "trojan" | "tuic" | "hysteria2"))
                && node.get(sni).is_none()
            {
                node[sni] = json!(host);
            }
            if node["network"] == "ws" && node["ws-opts"]["headers"].is_null() {
                node["ws-opts"]["headers"] = json!({"Host":host});
            }
        }
        node["server"] = json!(ip.to_string());
    }
    if cfg["proxies"][0]["server"] == cfg["proxies"][1]["server"]
        && cfg["proxies"][0]["port"] == cfg["proxies"][1]["port"]
    {
        return Err(INVALID);
    }
    match kind {
        CoreKind::Mihomo => Ok(cfg),
        CoreKind::SingBox => sing_config(&cfg),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sing_box_preserves_only_allowed_tls_transport_fields() {
        let node = json!({"name":"node-a","type":"vless","server":"8.8.8.8","port":443,"tls":true,"servername":"vpn.test","network":"ws","ws-opts":{"path":"/w","headers":{"Host":"vpn.test"}},"uuid":"test","script":"blocked","detour":"exit-b"});
        let out = sing_outbound(&node).unwrap();
        assert_eq!(out["tls"]["server_name"], "vpn.test");
        assert_eq!(out["transport"]["headers"]["Host"], "vpn.test");
        assert_eq!(out["server"], "8.8.8.8");
        assert!(out.get("script").is_none() && out.get("detour").is_none());
        assert!(sing_outbound(&json!({"type":"socks5","tls":true})).is_err());
        assert_eq!(
            sing_outbound(&json!({"type":"ss","cipher":"aes-128-gcm"})).unwrap()["method"],
            "aes-128-gcm"
        );
        assert_eq!(
            sing_outbound(&json!({"type":"vmess","alterId":0})).unwrap()["alter_id"],
            0
        );
    }
    #[test]
    fn pins_all_public_answers_preserves_tls_and_refuses_mixed_dns_or_an_alias_cycle() {
        let cfg = json!({"mixed-port":1080,"proxies":[
          {"name":"node-a","type":"trojan","network":"ws","server":"front.example","port":443,"password":"fixture"},
          {"name":"exit-b","type":"http","server":"exit.example","port":443,"dialer-proxy":"node-a"}
        ]});
        let front = "8.8.8.8:443".parse().unwrap();
        let exit = "1.1.1.1:443".parse().unwrap();
        for kind in [CoreKind::Mihomo, CoreKind::SingBox] {
            for answers in [
                [vec![front], vec![front]],
                [vec![front], vec![exit, "127.0.0.1:443".parse().unwrap()]],
                [vec![front], vec!["1.1.1.1:80".parse().unwrap()]],
                [vec![front; 65], vec![exit]],
                [
                    vec!["[2606:4700:4700::1111]:443".parse().unwrap()],
                    vec![exit],
                ],
                [vec![], vec![exit]],
            ] {
                assert!(finish_pinning(kind, cfg.clone(), answers).is_err());
            }
        }
        let out = finish_pinning(CoreKind::SingBox, cfg, [vec![front], vec![exit]]).unwrap();
        assert_eq!(out["outbounds"][0]["server"], "8.8.8.8");
        assert_eq!(out["outbounds"][0]["tls"]["server_name"], "front.example");
        assert_eq!(
            out["outbounds"][0]["transport"]["headers"]["Host"],
            "front.example"
        );
        assert_eq!(out["outbounds"][1]["server"], "1.1.1.1");
        assert_eq!(out["outbounds"][1]["detour"], "node-a");
    }
    #[test]
    fn rejects_cycles_missing_nodes_and_duplicate_ids() {
        for edges in [
            json!([{"name":"node-"}]),
            json!([{"name":"node-a","dialer-proxy":"node-a"}]),
            json!([{"name":"node-a","dialer-proxy":"node-b"},{"name":"node-b","dialer-proxy":"node-a"}]),
            json!([{"name":"node-a","dialer-proxy":"node-b"}]),
            json!([{"name":"node-a"},{"name":"node-a"}]),
        ] {
            assert!(check_dialers(edges.as_array().unwrap()).is_err());
        }
    }
    #[test]
    fn only_serializes_masked_metadata_and_places_dialer_on_last_hop() {
        let front = super::super::subscription::parse(
            b"proxies: [{name: a, type: http, server: a.test, port: 80}]",
        )
        .unwrap()
        .0
        .into_values()
        .next()
        .unwrap();
        let mut landing = Landing {
            kind: "socks5".into(),
            server: "b.test".into(),
            port: 1080,
            username: "fixture-user".into(),
            password: "fixture-pass".into(),
        };
        let exit = landing.connection().unwrap();
        assert!(!serde_json::to_string(&exit.node)
            .unwrap()
            .contains("fixture"));
        let mut plan = Plan {
            front_id: front.node.id.clone(),
            landing_id: exit.node.id.clone(),
            mixed_port: 7890,
        };
        let cfg = config(&plan, &front, &exit).unwrap();
        assert_eq!(cfg["bind-address"], "127.0.0.1");
        assert_eq!(cfg["allow-lan"], false);
        assert_eq!(cfg["proxies"][1]["dialer-proxy"], front.node.id);
        assert!(cfg["proxies"][0].get("dialer-proxy").is_none());
        assert_eq!(cfg["proxies"][1]["password"], "fixture-pass");
        let sing = sing_config(&cfg).unwrap();
        assert_eq!(sing["inbounds"][0]["listen"], "127.0.0.1");
        assert_eq!(sing["outbounds"][1]["type"], "socks");
        assert_eq!(sing["outbounds"][1]["detour"], front.node.id);
        assert_eq!(sing["outbounds"][1]["network"], "tcp");
        assert_eq!(sing["outbounds"][1]["password"], "fixture-pass");
        assert!(sing["outbounds"][0].get("detour").is_none());
        assert_eq!(
            sing["route"]["rules"][0],
            json!({"network":"udp","action":"reject"})
        );
        assert_eq!(sing["route"]["rules"][1]["ip_version"], 6);
        assert_eq!(sing["route"]["final"], exit.node.id);
        let mut cycle = cfg.clone();
        cycle["proxies"][0]["dialer-proxy"] = json!(exit.node.id);
        assert!(sing_config(&cycle).is_err());
        plan.mixed_port = 0;
        assert!(config(&plan, &front, &exit).is_err());
        landing.password.clear();
        assert!(landing.connection().is_err());
    }
}
