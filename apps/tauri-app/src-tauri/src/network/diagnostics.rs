use super::routing;
use crate::backups::Result;
use serde::Serialize;
use serde_json::Value;
use std::{net::IpAddr, time::Instant};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    ip: Option<String>,
    asn: Option<u64>,
    organization: Option<String>,
    region: Option<String>,
    dns: Vec<String>,
    ipv6: Option<String>,
    http_status: Option<u16>,
    first_byte_ms: Option<u64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    checked_at: String,
    target: &'static str,
    direct: Probe,
    managed: Option<Probe>,
    same_ipv6: Option<bool>,
}
async fn data(client: &reqwest::Client, url: &str) -> Option<Value> {
    let mut response = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 65536 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}
fn ip(value: &Value) -> Option<IpAddr> {
    value.as_str()?.parse().ok()
}
fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
        .map(str::to_owned)
}
async fn probe(client: reqwest::Client, target: &str) -> Probe {
    let dns_url = format!("https://dns.google/resolve?name={target}&type=A");
    let site = format!("https://{target}/");
    let (geo, dns, ipv6, head) = tokio::join!(
        data(&client, "https://ipwho.is/"),
        data(&client, &dns_url),
        data(&client, "https://api6.ipify.org?format=json"),
        async {
            let start = Instant::now();
            client
                .head(site)
                .send()
                .await
                .ok()
                .map(|r| (r.status().as_u16(), start.elapsed().as_millis() as u64))
        }
    );
    let geo = geo.unwrap_or(Value::Null);
    let mut records: Vec<String> = dns
        .as_ref()
        .and_then(|v| v["Answer"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|row| ip(&row["data"]))
        .filter(IpAddr::is_ipv4)
        .map(|v| v.to_string())
        .take(16)
        .collect();
    records.sort();
    records.dedup();
    let region = [text(&geo["country"]), text(&geo["region"])]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
    Probe {
        ip: ip(&geo["ip"]).map(|i| i.to_string()),
        asn: geo["connection"]["asn"].as_u64(),
        organization: text(&geo["connection"]["org"]),
        region: (!region.is_empty()).then_some(region),
        dns: records,
        ipv6: ipv6
            .and_then(|v| ip(&v["ip"]))
            .filter(IpAddr::is_ipv6)
            .map(|addr| addr.to_string()),
        http_status: head.map(|h| h.0),
        first_byte_ms: head.map(|h| h.1),
    }
}
pub async fn compare(port: Option<u16>, target: &str) -> Result<Comparison> {
    let target = match target {
        "openai" => "api.openai.com",
        "anthropic" => "api.anthropic.com",
        _ => return Err("请选择预设诊断站点"),
    };
    let direct = routing::diagnostic(None)?;
    let managed = port.map(|p| routing::diagnostic(Some(p))).transpose()?;
    let (direct, managed) = tokio::join!(probe(direct, target), async {
        match managed {
            Some(c) => Some(probe(c, target).await),
            None => None,
        }
    });
    let same_ipv6 = direct
        .ipv6
        .as_ref()
        .zip(managed.as_ref().and_then(|p| p.ipv6.as_ref()))
        .map(|(a, b)| a == b);
    Ok(Comparison {
        checked_at: chrono::Utc::now().to_rfc3339(),
        target,
        direct,
        managed,
        same_ipv6,
    })
}
