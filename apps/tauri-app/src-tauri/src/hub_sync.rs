//! Only the native transport can read this keychain entry. The webview
//! supplies neither an origin nor request headers, and never receives the token.
#[cfg(desktop)]
use ::keyring::{Entry, Error};
use base64::{engine::general_purpose::STANDARD, Engine};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error};
use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const VAULT: &str = "https://astelume.cc.cd/hub-api/sync/vault";
const LIMIT: usize = 25 * 1024 * 1024;
const ERROR: &str = "云端加密金库请求失败";
const LOCKED: &str = "无法访问系统同步凭据";
fn entry() -> Result<Entry, &'static str> {
    Entry::new("cd.cc.astelume.client.hub.sync", "vault-v1").map_err(|_| LOCKED)
}
fn valid_token(value: &str) -> bool {
    value.strip_prefix("astsync_").is_some_and(|s| {
        s.len() == 43
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    })
}

#[tauri::command]
pub async fn astelume_sync_token(
    action: String,
    value: Option<String>,
) -> Result<bool, &'static str> {
    let slot = entry()?;
    match (action.as_str(), value) {
        ("store", Some(raw)) if valid_token(&raw) => {
            slot.set_password(&raw).map_err(|_| LOCKED)?;
            if slot.get_password().map_err(|_| LOCKED)? != raw {
                return Err(LOCKED);
            }
            Ok(true)
        }
        ("clear", None) => match slot.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(false),
            Err(_) => Err(LOCKED),
        },
        ("status", None) => match slot.get_password() {
            Ok(raw) => Ok(valid_token(&raw)),
            Err(Error::NoEntry) => Ok(false),
            Err(_) => Err(LOCKED),
        },
        _ => Err("请使用有效的专用同步令牌"),
    }
}
fn tag(value: &str) -> bool {
    value.len() == 66
        && value.starts_with('"')
        && value.ends_with('"')
        && value[1..65]
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Envelope<'a> {
    format: &'a str,
    device_id: &'a str,
    created_at: u64,
    kdf: &'a str,
    iterations: u32,
    cipher: &'a str,
    salt: &'a str,
    iv: &'a str,
    ciphertext: &'a str,
}
fn encrypted(body: &str) -> bool {
    if body.len() > LIMIT || !body.is_ascii() || body.contains('\\') {
        return false;
    }
    let Ok(e) = serde_json::from_str::<Envelope<'_>>(body) else {
        return false;
    };
    e.format == "astelume.sync.v1"
        && (1..=180).contains(&e.device_id.len())
        && e.device_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        && (1..=9_007_199_254_740_991).contains(&e.created_at)
        && e.kdf == "PBKDF2-SHA256"
        && e.iterations == 600_000
        && e.cipher == "AES-256-GCM"
        && STANDARD.decode(e.salt).is_ok_and(|v| v.len() == 16)
        && STANDARD.decode(e.iv).is_ok_and(|v| v.len() == 12)
        && STANDARD.decode(e.ciphertext).is_ok_and(|v| v.len() > 16)
}
fn request(
    client: &Client,
    token: &str,
    body: Option<String>,
    expected: Option<String>,
) -> Result<RequestBuilder, &'static str> {
    if !valid_token(token) {
        return Err(LOCKED);
    }
    let request = match body {
        None if expected.is_none() => client.get(VAULT),
        Some(data) if encrypted(&data) => {
            let upload = client
                .put(VAULT)
                .header("Content-Type", "application/json")
                .body(data);
            match expected {
                Some(v) if tag(&v) => upload.header("If-Match", v),
                None => upload.header("If-None-Match", "*"),
                _ => return Err(ERROR),
            }
        }
        _ => return Err(ERROR),
    };
    Ok(request
        .bearer_auth(token)
        .header("Cache-Control", "no-store")
        .header("Accept", "application/json"))
}
#[derive(Serialize)]
pub struct VaultResponse {
    status: u16,
    etag: Option<String>,
    body: Option<String>,
}
#[tauri::command]
pub async fn astelume_sync_vault(
    body: Option<String>,
    expected: Option<String>,
) -> Result<VaultResponse, &'static str> {
    let token = entry()?.get_password().map_err(|_| LOCKED)?;
    let client = Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| ERROR)?;
    let reading = body.is_none();
    let mut response = request(&client, &token, body, expected)?
        .send()
        .await
        .map_err(|_| ERROR)?;
    let status = response.status().as_u16();
    let mut output = VaultResponse {
        status,
        etag: None,
        body: None,
    };
    if status != 200 {
        return Ok(output);
    }
    let etag = response
        .headers()
        .get("etag")
        .and_then(|h| h.to_str().ok())
        .filter(|h| tag(h))
        .ok_or(ERROR)?;
    output.etag = Some(etag.to_owned());
    if reading {
        if response
            .content_length()
            .is_some_and(|size| size > LIMIT as u64)
        {
            return Err(ERROR);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ERROR)? {
            if bytes.len() + chunk.len() > LIMIT {
                return Err(ERROR);
            }
            bytes.extend_from_slice(&chunk);
        }
        let data = String::from_utf8(bytes).map_err(|_| ERROR)?;
        if !encrypted(&data) {
            return Err(ERROR);
        }
        output.body = Some(data);
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn token_and_vault_are_scoped_and_conditional() {
        let token = format!("astsync_{}", "a".repeat(43));
        assert!(valid_token(&token));
        for bad in [
            "sk-test",
            "astsync_foo",
            &format!("{token}\n"),
            &"b".repeat(51),
        ] {
            assert!(!valid_token(bad))
        }
        let client = Client::builder().no_proxy().build().unwrap();
        let req = request(&client, &token, None, None)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(req.url().as_str(), VAULT);
        assert_eq!(req.method(), "GET");
        assert!(!req.headers().contains_key("cookie"));
        assert!(req.headers().contains_key("authorization"));
        let payload=serde_json::json!({"format":"astelume.sync.v1","deviceId":"a","createdAt":1,"kdf":"PBKDF2-SHA256","iterations":600000,"cipher":"AES-256-GCM","iv":STANDARD.encode([0;12]),"salt":STANDARD.encode([0;16]),"ciphertext":STANDARD.encode([1;64])}).to_string();
        let put = |v| {
            request(&client, &token, Some(payload.clone()), v)
                .unwrap()
                .build()
                .unwrap()
        };
        assert_eq!(put(None).headers()["if-none-match"], "*");
        let version = format!("\"{}\"", "b".repeat(64));
        assert_eq!(put(Some(version.clone())).headers()["if-match"], version);
        assert!(request(&client, &token, Some("plaintext".into()), None).is_err());
        assert!(request(&client, &token, Some(payload), Some("*".into())).is_err());
    }
}
