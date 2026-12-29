use reqwest::{Client, Url};
use serde::Serialize;
use serde_json::Value;
use std::time::Instant;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    status_code: Option<u16>,
    models_code: Option<u16>,
    latency_ms: u64,
    authenticated: Option<bool>,
}

pub fn normalize(input: &str) -> Result<String, &'static str> {
    const INVALID: &str = "网关地址不安全";
    let url = Url::parse(input.trim()).map_err(|_| INVALID)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || input.contains('\\')
        || input.chars().any(char::is_whitespace)
        || url.path().contains("//")
        || url.path().to_ascii_lowercase().contains("sk-")
    {
        return Err(INVALID);
    }
    let base = url.as_str().trim_end_matches('/');
    Ok(base.strip_suffix("/v1").unwrap_or(base).to_owned())
}

async fn check(client: &Client, url: String, key: Option<&str>) -> Option<u16> {
    let mut request = client.get(url);
    if let Some(api_key) = key {
        request = request.bearer_auth(api_key)
    }
    let mut response = request.send().await.ok()?;
    let code = response.status();
    if !code.is_success() {
        return Some(code.as_u16());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let valid = if key.is_some() {
        value["data"].is_array()
    } else {
        value.as_object().is_some_and(|map| !map.is_empty()) && value["success"] != false
    };
    valid.then_some(code.as_u16())
}

#[tauri::command]
pub async fn astelume_probe_gateway(
    base_url: String,
    api_key: Option<String>,
) -> Result<ProbeResult, &'static str> {
    let base = normalize(&base_url)?;
    let client =
        crate::network::routing::direct(crate::network::routing::NetworkPurpose::Diagnostic, 10)?;
    let key = api_key.as_deref().filter(|s| !s.is_empty());
    let start = Instant::now();
    let (status_code, models_code) =
        tokio::join!(check(&client, format!("{base}/api/status"), None), async {
            match key {
                Some(k) => check(&client, format!("{base}/v1/models"), Some(k)).await,
                None => None,
            }
        });
    Ok(ProbeResult {
        status_code,
        models_code,
        latency_ms: start.elapsed().as_millis() as u64,
        authenticated: key.map(|_| matches!(models_code, Some(200..=299))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn webview_http_scope_accepts_gateways_but_rejects_remote_cleartext() {
        use urlpattern::{UrlPattern, UrlPatternInit, UrlPatternMatchInput};
        let caps: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let rules = caps["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["identifier"] == "http:default")
            .unwrap();
        let rules: Vec<UrlPattern> = rules["allow"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                let raw = entry["url"].as_str().unwrap();
                let mut init =
                    UrlPatternInit::parse_constructor_string::<regex::Regex>(raw, None).unwrap();
                // Match the plugin's default path and query expansion.
                init.pathname = Some("*".into());
                init.hash = Some("*".into());
                init.search = Some("*".into());
                UrlPattern::parse(init, Default::default()).unwrap()
            })
            .collect();
        let allows = |target: &str| {
            rules.iter().any(|rule| {
                rule.test(UrlPatternMatchInput::Url(Url::parse(target).unwrap()))
                    .unwrap()
            })
        };
        for target in [
            "https://astelume.cc.cd/v1/models",
            "https://custom.test:9876/api/log/self?p=1",
            "http://localhost:3000/api/status",
            "http://[::1]:8080/v1/models",
            "http://127.0.0.1:8080/v1/chat/completions",
        ] {
            assert!(allows(target), "{target}")
        }
        assert!(!allows("http://custom.test/api/status"));
        assert!(!allows("file:///etc/hosts"));
    }
    #[test]
    fn protects_auth_and_strips_only_trailing_v1() {
        assert_eq!(
            normalize("https://gateway.test/api/v1/").unwrap(),
            "https://gateway.test/api"
        );
        assert_eq!(
            normalize("http://localhost:3210").unwrap(),
            "http://localhost:3210"
        );
        for bad in [
            "http://remote.test",
            "https://a:b@test",
            "https://test?auth=x",
            "https://test#x",
            "file:///test",
        ] {
            assert!(normalize(bad).is_err())
        }
    }
}
