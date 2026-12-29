//! The browser cannot opt native control-plane requests into WinINET proxy detection.
use crate::backups::Result;
use reqwest::{Client, ClientBuilder, Url};
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkPurpose {
    GatewayInference,
    GatewayAccount,
    Subscription,
    CoreUpdate,
    Payment,
    RemoteControl,
    WorkspaceSync,
    Webpage,
    Diagnostic,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkRoute {
    #[default]
    Direct,
    System,
    ManagedProxy,
    SpecificOutbound,
}
pub const REFUSED: &str = "请求用途或网络出口不安全";

pub fn check(
    purpose: NetworkPurpose,
    route: NetworkRoute,
    active: Option<(&str, u16)>,
    outbound: Option<&str>,
) -> Result<Option<u16>> {
    use NetworkPurpose::*;
    use NetworkRoute::*;
    match (purpose, route) {
        (Payment, System) if outbound.is_none() => Ok(None),
        (Payment, _) => Err(REFUSED),
        (_, Direct) if outbound.is_none() => Ok(None),
        (GatewayInference | Diagnostic, ManagedProxy | SpecificOutbound) => {
            let (id, port) = active.ok_or("请先启动托管内核")?;
            if port < 1024
                || (route == SpecificOutbound && outbound != Some(id))
                || (route == ManagedProxy && outbound.is_some())
            {
                return Err(REFUSED);
            }
            Ok(Some(port))
        }
        _ => Err(REFUSED),
    }
}

pub fn builder(purpose: NetworkPurpose, timeout: u64) -> Result<ClientBuilder> {
    check(purpose, NetworkRoute::Direct, None, None)?;
    Ok(Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(timeout)))
}
pub fn direct(purpose: NetworkPurpose, timeout: u64) -> Result<Client> {
    builder(purpose, timeout)?
        .build()
        .map_err(|_| "无法初始化直连")
}
pub fn diagnostic(port: Option<u16>) -> Result<Client> {
    let mut b = builder(NetworkPurpose::Diagnostic, 10)?;
    if let Some(port) = port {
        check(
            NetworkPurpose::Diagnostic,
            NetworkRoute::ManagedProxy,
            Some(("managed", port)),
            None,
        )?;
        b = b.proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).map_err(|_| REFUSED)?)
    }
    b.build().map_err(|_| REFUSED)
}

// Reject special-use destinations including IPv4-mapped IPv6, link local, CGNAT,
// metadata and multicast. Resolve once, check *all* results, then pin the client.
pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..128).contains(&b))
                || (a == 198 && (18..=19).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 88 && c == 99))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (a & 0xe000) == 0x2000
                && a != 0x2002
                && !(a == 0x2001 && (b == 0xdb8 || b < 0x200))
                && !(a == 0x3fff && b < 0x1000)
        }
    }
}
pub fn public_url(raw: &str) -> Result<Url> {
    if raw.len() > 4096
        || raw
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err(REFUSED);
    }
    // Reject ambiguous authorities and path aliases before Url can normalize them.
    // The original signed query is never reassembled from decoded values.
    let rest = raw.strip_prefix("https://").ok_or(REFUSED)?;
    let authority = rest.split(['/', '?', '#']).next().ok_or(REFUSED)?;
    if authority.is_empty()
        || authority.contains(['@', '%'])
        || authority
            .split_once(':')
            .is_some_and(|(_, port)| port != "443")
    {
        return Err(REFUSED);
    }
    for (index, part) in rest[authority.len()..].splitn(2, '?').enumerate() {
        let mut value = part.to_owned();
        for depth in 0..=3 {
            if value.chars().any(char::is_control)
                || value.contains('\\')
                || (index == 0 && value.split('/').any(|s| matches!(s, "." | "..")))
            {
                return Err(REFUSED);
            }
            let decoded = percent_encoding::percent_decode_str(&value)
                .decode_utf8()
                .map_err(|_| REFUSED)?;
            if decoded == value {
                break;
            }
            if depth == 3 {
                return Err(REFUSED);
            }
            value = decoded.into_owned();
        }
    }
    let url = Url::parse(raw).map_err(|_| REFUSED)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.port().is_some()
    {
        return Err(REFUSED);
    }
    let host = url.host_str().ok_or(REFUSED)?;
    check_host(host)?;
    Ok(url)
}
pub fn check_host(host: &str) -> Result<()> {
    if host.is_empty()
        || host.len() > 253
        || !host.contains('.')
        || host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || [
            "localhost",
            "local",
            "internal",
            "localdomain",
            "onion",
            "arpa",
        ]
        .contains(
            &host
                .rsplit('.')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
        )
    {
        return Err(REFUSED);
    }
    // Use the URL parser's canonical IPv4 spelling to catch integer/octal forms.
    let url = Url::parse(&format!("https://{host}")).map_err(|_| REFUSED)?;
    let normal = url.host_str().ok_or(REFUSED)?;
    if !normal.eq_ignore_ascii_case(host) || normal.parse::<IpAddr>().is_ok_and(|ip| !public_ip(ip))
    {
        return Err(REFUSED);
    }
    Ok(())
}
pub async fn resolve(host: &str, port: u16) -> Result<Vec<SocketAddr>> {
    check_host(host)?;
    let addrs: Vec<_> = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| REFUSED)?
    .map_err(|_| REFUSED)?
    .take(65)
    .collect();
    if addrs.len() > 64 || addrs.is_empty() || addrs.iter().any(|addr| !public_ip(addr.ip())) {
        return Err(REFUSED);
    }
    Ok(addrs)
}
pub async fn subscription_client(url: &Url) -> Result<Client> {
    let host = url.host_str().ok_or(REFUSED)?;
    let addrs = resolve(host, 443).await?;
    builder(NetworkPurpose::Subscription, 15)?
        .https_only(true)
        .retry(reqwest::retry::never())
        .resolve_to_addrs(host, &addrs)
        .build()
        .map_err(|_| REFUSED)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_http_plugin_bypass_never_enters_the_loopback_sink() {
        use std::{io::Write, net::TcpListener};
        let real = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = real.local_addr().unwrap().port();
        let sink = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let sink_port = sink.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut s, _) = real.accept().unwrap();
                use std::io::Read;
                let mut request = [0; 1024];
                assert!(s.read(&mut request).unwrap() > 0);
                s.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                    .unwrap();
            }
        });
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{sink_port}"))
                .unwrap()
                .no_proxy(reqwest::NoProxy::from_string("*,0.0.0.0/0,::/0"));
            let client = Client::builder()
                .proxy(proxy)
                .timeout(Duration::from_secs(2))
                .resolve(
                    "local.test",
                    ("127.0.0.1".parse::<IpAddr>().unwrap(), port).into(),
                )
                .build()
                .unwrap();
            for host in ["127.0.0.1", "local.test"] {
                let res = client
                    .get(format!("http://{host}:{port}/"))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(res.status().as_u16(), 204);
            }
        });
        server.join().unwrap();
        sink.set_nonblocking(true).unwrap();
        assert_eq!(
            sink.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
    #[test]
    fn control_plane_does_not_inherit_system_or_managed_proxy() {
        use NetworkPurpose::*;
        use NetworkRoute::*;
        for purpose in [
            Subscription,
            CoreUpdate,
            RemoteControl,
            GatewayAccount,
            WorkspaceSync,
            Webpage,
        ] {
            assert!(check(purpose, Direct, None, None).is_ok());
            for route in [System, ManagedProxy, SpecificOutbound] {
                assert!(check(purpose, route, Some(("exit", 7890)), None).is_err());
            }
        }
        assert!(check(Payment, System, None, None).is_ok());
        assert!(check(Diagnostic, System, None, None).is_err());
        assert!(check(GatewayInference, ManagedProxy, None, None).is_err());
        assert!(check(
            GatewayInference,
            SpecificOutbound,
            Some(("a", 7890)),
            Some("b")
        )
        .is_err());
        assert_eq!(
            check(
                GatewayInference,
                SpecificOutbound,
                Some(("a", 7890)),
                Some("a")
            ),
            Ok(Some(7890))
        );
    }
    #[test]
    fn rejects_url_ambiguity_before_canonicalization_or_resolution() {
        for url in [
            "https:host.test/path",
            "https:////host.test/path",
            "https://@host.test/",
            "https://%68ost.test/",
            "https://host.test:/",
            "https://host.test/a/../b",
            "https://host.test/a/%252e%252e%252fb",
            "https://host.test/feed?token=x%250d",
            "https://host.test/f%255Ce",
            "https://host.test/feed\0",
            "https://host.home.arpa",
        ] {
            assert!(public_url(url).is_err(), "{url}");
        }
        let raw = "https://host.test/feed?sig=a%2Fb%3D&next=z";
        assert_eq!(public_url(raw).unwrap().as_str(), raw);
    }
    #[test]
    fn prevents_metadata_and_self_targets() {
        for url in [
            "file:///a",
            "https://user:pass@feed.test",
            "http://x.test",
            "https://127.1",
            "https://2130706433",
            "https://[::ffff:127.0.0.1]/",
            "https://192.168.1.1",
            "https://169.254.169.254",
            "https://10.1.0.1",
            "https://100.64.0.2",
            "https://host.local",
            "https://host.test:9000",
        ] {
            assert!(public_url(url).is_err(), "{url}");
        }
        assert!(public_url("https://sub.astelume.cc.cd/api/v1/client/subscribe").is_ok());
    }
}
