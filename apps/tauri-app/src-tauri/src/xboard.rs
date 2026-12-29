use crate::network::routing;
#[cfg(desktop)]
use ::keyring::{Entry, Error};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) mod sync;

const SERVICE: &str = "cd.cc.astelume.xboard";
const LOCKED: &str = "Xboard 独立凭据暂不可用";
const INVALID: &str = "请核对 Xboard HTTPS 站点和独立授权值";
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    origin: String,
    authorization: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    origin: String,
    name: Option<String>,
    expires_at: Option<u64>,
    quota: Option<u64>,
    used: Option<u64>,
    reset_at: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    snapshot: bool,
}

// Older versions stored just Profile. Only native code can construct the linked
// form, and neither variant is ever a response type of a WebView command.
#[derive(Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
enum Stored {
    Manual(Profile),
    Linked {
        plan: Plan,
        authorization: Option<String>,
        subscribe_url: Option<String>,
    },
}

fn entry() -> Result<Entry, &'static str> {
    Entry::new(SERVICE, "subscription.v1").map_err(|_| LOCKED)
}
fn read() -> Result<Option<Stored>, &'static str> {
    read_from(&entry()?)
}

fn read_from(vault: &Entry) -> Result<Option<Stored>, &'static str> {
    match vault.get_secret() {
        // Legacy Windows passwords use UTF-16. New JSON is UTF-8 to fit the
        // native credential blob even when a signed URL accompanies the auth.
        // Decode the original snapshot instead of reading a second time.
        Ok(data) if data.starts_with(b"{\0") => {
            let (pairs, remainder) = data.as_chunks::<2>();
            if !remainder.is_empty() {
                return Err(LOCKED);
            }
            let units: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
            let json = String::from_utf16(&units).map_err(|_| LOCKED)?;
            serde_json::from_str(&json).map(Some).map_err(|_| LOCKED)
        }
        Ok(data) => serde_json::from_slice(&data).map(Some).map_err(|_| LOCKED),
        Err(Error::NoEntry) => Ok(None),
        Err(_) => Err(LOCKED),
    }
}

fn save(value: &Stored) -> Result<(), &'static str> {
    save_to(&entry()?, value)
}

fn save_to(vault: &Entry, value: &Stored) -> Result<(), &'static str> {
    let bytes = serde_json::to_vec(value).map_err(|_| LOCKED)?;
    if bytes.len() > 2560 {
        return Err(LOCKED);
    }
    vault.set_secret(&bytes).map_err(|_| LOCKED)
}

impl Profile {
    fn check(&self) -> Result<(), &'static str> {
        let url = routing::public_url(&self.origin).map_err(|_| INVALID)?;
        if url.scheme() != "https"
            || url.origin().ascii_serialization() != self.origin
            || self.authorization.is_empty()
            || self.authorization.trim() != self.authorization
            || self.authorization.len() > 1850
            || !self.authorization.bytes().all(|b| (32..=126).contains(&b))
            || self.authorization.contains("://")
            || self
                .authorization
                .to_ascii_lowercase()
                .trim_start_matches("bearer ")
                .trim_start()
                .starts_with("sk-")
        {
            return Err(INVALID);
        }
        Ok(())
    }

    async fn fetch(&self) -> Result<Value, &'static str> {
        self.check()?;
        const ERR: &str = "无法读取 Xboard 套餐，请检查授权和站点";
        let client = routing::subscription_client(&routing::public_url(&self.origin)?).await?;
        let mut response = client
            .get(format!("{}/api/v1/user/getSubscribe", self.origin))
            .header("Authorization", &self.authorization)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| ERR)?;
        if !response.status().is_success() {
            return Err(ERR);
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ERR)? {
            if body.len() + chunk.len() > 512 * 1024 {
                return Err(ERR);
            }
            body.extend_from_slice(&chunk);
        }
        let mut value: Value = serde_json::from_slice(&body).map_err(|_| ERR)?;
        if !value["data"].is_object() || value["success"] == false {
            return Err(ERR);
        }
        Ok(value["data"].take())
    }
}

fn checked_feed(origin: &str, raw: &str) -> Result<Url, &'static str> {
    if raw.len() > 2048 {
        return Err(INVALID);
    }
    let url = routing::public_url(raw)?;
    let source = routing::public_url(origin)?;
    let official = source
        .host_str()
        .is_some_and(|h| h == "astelume.cc.cd" || h.ends_with(".astelume.cc.cd"));
    if url.origin() != source.origin()
        && !(official && url.host_str() == Some("sub.astelume.cc.cd"))
    {
        return Err("跨站订阅地址已拦截，请核对后用外部订阅导入");
    }
    Ok(url)
}
fn subscription_url(origin: &str, data: &Value) -> Result<Url, &'static str> {
    checked_feed(
        origin,
        data["subscribe_url"].as_str().ok_or("套餐未提供订阅地址")?,
    )
}

impl Stored {
    fn into_profile(self) -> Result<Profile, &'static str> {
        match self {
            Self::Manual(p) => Ok(p),
            Self::Linked {
                plan,
                authorization: Some(authorization),
                ..
            } => Ok(Profile {
                origin: plan.origin,
                authorization,
            }),
            _ => Err(INVALID),
        }
    }
}
// The signed subscription URL is never sent to the WebView.
pub(crate) async fn subscription() -> Result<Url, &'static str> {
    let saved = read()?.ok_or("请先授权 Xboard 套餐")?;
    if let Stored::Linked {
        plan,
        subscribe_url: Some(raw),
        ..
    } = &saved
    {
        return checked_feed(&plan.origin, raw);
    }
    let p = saved.into_profile()?;
    subscription_url(&p.origin, &p.fetch().await?)
}

fn contains_feed_secret(name: &str, raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return true;
    };
    // Don't compare a plan's display name with the public host or endpoint
    // segments. A short path such as /s/ must not hide a name like "Plus".
    let contains = |part: &str| {
        let mut value = part.to_owned();
        for _ in 0..=3 {
            if !value.is_empty() && name.contains(&value) {
                return true;
            }
            let next = percent_encoding::percent_decode_str(&value).decode_utf8_lossy();
            if next == value {
                break;
            }
            value = next.into_owned();
        }
        false
    };
    url.query_pairs().any(|(_, value)| contains(&value))
        || url.path_segments().is_some_and(|mut path| {
            path.rfind(|s| !s.is_empty()).is_some_and(contains)
                || path.any(|s| s.len() >= 8 && contains(s))
        })
}

fn safe_plan_name(name: &str, credentials: [Option<&str>; 2], feeds: [Option<&str>; 2]) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 80
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " ·-+()（）./".contains(c))
        && !name.contains("//")
        && !name.to_ascii_lowercase().contains("sk-")
        && !credentials
            .into_iter()
            .flatten()
            .flat_map(str::split_ascii_whitespace)
            .any(|token| name.contains(token))
        && !feeds
            .into_iter()
            .flatten()
            .any(|raw| contains_feed_secret(name, raw))
}

fn plan(origin: String, data: &Value, authorization: Option<&str>) -> Plan {
    // Treat display text as untrusted even inside a successful response.
    let name = data["planName"]
        .as_str()
        .or_else(|| data["plan"]["name"].as_str())
        .filter(|name| {
            safe_plan_name(
                name,
                [authorization, data["token"].as_str()],
                [
                    data["subscribe_url"].as_str(),
                    data["subscribeUrl"].as_str(),
                ],
            )
        });
    Plan {
        origin,
        snapshot: false,
        name: name.map(str::to_owned),
        quota: data["quotaBytes"]
            .as_u64()
            .or_else(|| data["transfer_enable"].as_u64())
            .or_else(|| data["quota"].as_u64()),
        expires_at: data["expiresAt"]
            .as_u64()
            .or_else(|| data["expired_at"].as_u64())
            .or_else(|| data["expires_at"].as_u64()),
        reset_at: data["resetAt"]
            .as_u64()
            .or_else(|| data["next_reset_at"].as_u64())
            .or_else(|| data["reset_at"].as_u64()),
        used: data["usedBytes"].as_u64().or_else(|| {
            data["u"]
                .as_u64()
                .zip(data["d"].as_u64())
                .and_then(|(a, b)| a.checked_add(b))
                .or_else(|| data["used"].as_u64())
        }),
    }
}
#[tauri::command]
pub async fn astelume_xboard_sync_status(
    state: tauri::State<'_, sync::SyncState>,
    discard: Option<bool>,
) -> Result<sync::Status, sync::SyncError> {
    sync::sync_status(&state, discard)
}

#[tauri::command]
pub async fn astelume_xboard_sync_with_code(
    state: tauri::State<'_, sync::SyncState>,
    code: Option<String>,
) -> Result<Plan, sync::SyncError> {
    sync::sync_with_code(&state, code).await
}

#[tauri::command]
pub async fn astelume_xboard_plan(
    state: tauri::State<'_, sync::SyncState>,
    profile: Option<Profile>,
    snapshot_only: Option<bool>,
) -> Result<Option<Plan>, &'static str> {
    let _guard = state.lock()?;
    // Opening a panel must never refresh a manual Xboard account or transmit
    // anything. This branch can return only a linked, local plan summary.
    if snapshot_only == Some(true) {
        if profile.is_some() {
            return Err(INVALID);
        }
        return local_snapshot(read()?);
    }
    let persist = profile.is_some();
    let p = match profile {
        Some(p) => p,
        None => match read()? {
            saved @ Some(Stored::Linked {
                authorization: None,
                ..
            }) => return local_snapshot(saved),
            Some(saved) => saved.into_profile()?,
            None => return Ok(None),
        },
    };
    let data = p.fetch().await?;
    let summary = plan(p.origin.clone(), &data, Some(&p.authorization));
    if persist {
        save(&Stored::Manual(p))?;
    }
    Ok(Some(summary))
}

fn local_snapshot(saved: Option<Stored>) -> Result<Option<Plan>, &'static str> {
    let Some(Stored::Linked {
        plan: mut summary,
        authorization,
        subscribe_url,
    }) = saved
    else {
        return Ok(None);
    };
    // Treat deserialized Keyring entries as untrusted. No URL, path or token
    // from a damaged record may escape in an origin or a display name.
    if !sync::linked_origin(&summary.origin)
        || routing::public_url(&summary.origin)?
            .origin()
            .ascii_serialization()
            != summary.origin
    {
        return Err(INVALID);
    }
    if let Some(raw) = &subscribe_url {
        checked_feed(&summary.origin, raw)?;
    } else if authorization.is_none() {
        return Err(INVALID);
    }
    summary.name = summary.name.filter(|name| {
        safe_plan_name(
            name,
            [authorization.as_deref(), None],
            [subscribe_url.as_deref(), None],
        )
    });
    summary.snapshot = true;
    Ok(Some(summary))
}
#[tauri::command]
pub async fn astelume_xboard_forget(
    state: tauri::State<'_, sync::SyncState>,
) -> Result<(), &'static str> {
    let _guard = state.lock()?;
    forget_from(&entry()?)
}

fn forget_from(vault: &Entry) -> Result<(), &'static str> {
    match vault.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(_) => Err(LOCKED),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn subscription_is_confined_to_origin_or_official_feed() {
        let feed = serde_json::json!({"subscribe_url":"https://sub.astelume.cc.cd/feed"});
        assert!(subscription_url("https://astelume.cc.cd", &feed).is_ok());
        assert!(subscription_url("https://notastelume.cc.cd", &feed).is_err());
        assert!(subscription_url(
            "https://plans.test",
            &serde_json::json!({"subscribe_url":"https://plans.test/feed"})
        )
        .is_ok());
        assert!(subscription_url(
            "https://plans.test",
            &serde_json::json!({"subscribe_url":"https://other.test/feed"})
        )
        .is_err());
    }
    #[test]
    fn snapshot_never_exposes_private_material_or_an_untrusted_origin() {
        let signature = "ab12".repeat(16);
        let origin = "https://sub.astelume.cc.cd";
        let stored = |site: &str, name: &str| {
            Some(Stored::Linked {
                plan: plan(
                    site.to_owned(),
                    &serde_json::json!({"planName":name,"usedBytes":0}),
                    None,
                ),
                authorization: Some("Bearer hidden".into()),
                subscribe_url: Some(format!(
                    "{origin}/hub-api/subscription/{signature}/universal"
                )),
            })
        };
        for label in [signature.as_str(), "Net hidden"] {
            let value =
                serde_json::to_value(local_snapshot(stored(origin, label)).unwrap()).unwrap();
            assert!(value["name"].is_null());
            assert_eq!(value["snapshot"], true);
            assert_eq!(value["used"], 0);
            assert!(!value.to_string().contains("subscription"));
        }
        assert!(local_snapshot(stored("https://untrusted.test", "Net")).is_err());
        assert!(local_snapshot(stored(&format!("{origin}/feed"), "Net")).is_err());
        assert!(local_snapshot(Some(Stored::Manual(Profile {
            origin: origin.into(),
            authorization: "hidden".into()
        })))
        .unwrap()
        .is_none());
    }
    #[test]
    fn isolates_credentials_and_only_returns_plan_fields() {
        let p = |origin: &str, auth: &str| Profile {
            origin: origin.to_owned(),
            authorization: auth.to_owned(),
        };
        assert!(p("https://plans.example", "credential").check().is_ok());
        for origin in [
            "http://example.org",
            "https://a@site.test",
            "https://example.org?token=x",
            "https://example.org/api",
        ] {
            assert!(p(origin, "a").check().is_err());
        }
        assert!(p("https://plans.example", "Bearer sk-fixture")
            .check()
            .is_err());
        let value=serde_json::to_value(plan("https://plans.example".into(),&serde_json::json!({"token":"private","subscribe_url":"private","email":"private","plan":{"name":"paid"},"u":0,"d":3,"transfer_enable":0}),None)).unwrap();
        assert_eq!(value["used"], 3);
        assert_eq!(value["quota"], 0);
        assert!(value["expiresAt"].is_null());
        assert!(!value.to_string().contains("private"));
    }
}
