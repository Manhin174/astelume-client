//! One user-requested document. Never use the gateway transport, credentials or
//! environment proxy. A new client pins every redirect's independently checked DNS.
use crate::{
    backups::Result,
    desktop::valid_citation,
    network::routing::{self, NetworkPurpose},
};
use reqwest::{header, Url};
use serde::Serialize;
use std::{net::IpAddr, time::Duration};

const DENIED: &str = "仅可读取公开 HTTP(S) 网页，请检查地址、重定向与网络";
const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    url: String,
    content_type: String,
    body: String,
}

fn target(raw: &str) -> Result<Url> {
    if !valid_citation(raw) {
        return Err(DENIED);
    }
    let mut url = Url::parse(raw).map_err(|_| DENIED)?;
    if url.port().is_some() {
        return Err(DENIED);
    }
    url.set_fragment(None);
    let host = url.host_str().ok_or(DENIED)?;
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if !routing::public_ip(ip) {
            return Err(DENIED);
        }
    } else {
        routing::check_host(host).map_err(|_| DENIED)?;
    }
    Ok(url)
}

fn redirect(base: &Url, raw: &str) -> Result<Url> {
    if raw.contains('\\') || raw.chars().any(char::is_control) {
        return Err(DENIED);
    }
    let url = base.join(raw).map_err(|_| DENIED)?;
    if base.scheme() == "https" && url.scheme() != "https" {
        return Err(DENIED);
    }
    target(url.as_str())
}

async fn download(raw: &str) -> Result<Page> {
    let mut url = target(raw)?;
    for hop in 0..=4 {
        let host = url.host_str().ok_or(DENIED)?;
        let mut builder = routing::builder(NetworkPurpose::Webpage, 12)?;
        if host.trim_matches(['[', ']']).parse::<IpAddr>().is_err() {
            let addresses =
                routing::resolve(host, url.port_or_known_default().ok_or(DENIED)?).await?;
            builder = builder.resolve_to_addrs(host, &addresses);
        }
        let mut res = builder
            .build()
            .map_err(|_| DENIED)?
            .get(url.clone())
            .header(
                header::ACCEPT,
                "text/html, text/plain, application/xhtml+xml",
            )
            .send()
            .await
            .map_err(|_| DENIED)?;
        if matches!(res.status().as_u16(), 301 | 302 | 303 | 307 | 308) && hop < 4 {
            let location = res
                .headers()
                .get(header::LOCATION)
                .and_then(|s| s.to_str().ok())
                .ok_or(DENIED)?;
            url = redirect(&url, location)?;
            continue;
        }
        if !res.status().is_success() {
            return Err(DENIED);
        }
        let content_type = res
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|s| s.to_str().ok())
            .and_then(|s| s.split(';').next())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            content_type.as_str(),
            "text/html" | "application/xhtml+xml" | "text/plain"
        ) {
            return Err("此地址未返回网页或纯文本");
        }
        let mut data = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| DENIED)? {
            if data.len() + chunk.len() > LIMIT {
                return Err("网页超过 2 MiB，请粘贴需要的段落");
            }
            data.extend_from_slice(&chunk);
        }
        return Ok(Page {
            url: url.to_string(),
            content_type,
            body: String::from_utf8_lossy(&data).into_owned(),
        });
    }
    Err(DENIED)
}
#[tauri::command]
pub async fn astelume_webpage(url: String) -> Result<Page> {
    tokio::time::timeout(Duration::from_secs(20), download(&url))
        .await
        .map_err(|_| DENIED)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn forbidden_destinations_are_denied_before_dns_and_on_each_hop() {
        let base = target("http://example.org/article").unwrap();
        for host in [
            "127.92.3.5",
            "127.1",
            "0177.0.0.1",
            "0x7f000001",
            "2130706433",
            "10.23.4.5",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "[::1]",
            "[fe80::ff]",
            "[fc00::1]",
            "[fdff::1]",
            "[::ffff:127.0.0.1]",
            "[64:ff9b::a00:1]",
            "[3fff:fff::1]",
            "localhost",
            "x.local",
            "a.internal",
        ] {
            assert!(target(&format!("https://{host}/")).is_err(), "{host}");
            assert!(
                redirect(&base, &format!("//{host}/private")).is_err(),
                "{host}"
            );
        }
        for url in [
            "file:///c:/",
            "data:text/plain,a",
            "https://u:p@abc.org",
            "https://abc.org/?token=x",
            "https://abc.org:9222/path",
            "https://abc.org/ghp_mocktest",
            "https://abc.org/%2567hp_mocktest",
            "https://abc.org/AKIA1234567890ABCDEF",
            "https://abc.org/eyJhbGci.eyJyb2xl.signature",
            "http:///abc.org",
            "javascript:a",
        ] {
            assert!(target(url).is_err(), "{url}");
        }
        let next = redirect(&base, "https://example.org/doc").unwrap();
        assert!(redirect(&next, "http://example.org/").is_err());
        assert!(redirect(&next, "/next?%2574oken=x").is_err());
        assert!(redirect(&next, "//example.org:8443/private").is_err());
        assert_eq!(
            redirect(&next, "../about#title").unwrap().as_str(),
            "https://example.org/about"
        );
        assert!(target("https://[2606:4700:4700::1111]/").is_ok());
    }
}
