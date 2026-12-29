//! One-time Hub exchange. The WebView cannot nominate the server, read a
//! launch code or receive the signed URL, authorization or server error body.
use super::{checked_feed, plan, routing, save, Plan, Profile, Stored};
use reqwest::{Client, Url};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};

const OFFICIAL: &str = "https://astelume.cc.cd";
const OFFICIAL_FEED: &str = "https://sub.astelume.cc.cd";
const PATH: &str = "/hub-api/account/network/exchange-sync-code";
const LINK: &str = "astelume://net/sync?code=";
const TTL: Duration = Duration::from_secs(120);
const MAX_BODY: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncError {
    InvalidCode,
    InvalidSource,
    Busy,
    Expired,
    Invalidated,
    Forbidden,
    RateLimited,
    TimedOut,
    AlreadySaved,
    Unavailable,
    UnknownOutcome,
    InvalidResponse,
    Keyring,
}
use SyncError::*;

fn valid_code(code: &str) -> bool {
    code.len() == 32
        && code
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        && !code.to_ascii_lowercase().starts_with("sk-")
}

fn launch_code(mut args: impl Iterator<Item = OsString>) -> Option<String> {
    let arg = args.next()?;
    if args.next().is_some() {
        return None;
    }
    let code = arg.to_str()?.strip_prefix(LINK)?;
    valid_code(code).then(|| code.to_owned())
}

// An alternate deployment is opted into at build time, never by a deep link,
// an arbitrary IPC argument or a user-supplied inference provider.
fn endpoint(origin: &str, configured: Option<&str>) -> Result<Url, SyncError> {
    if origin == OFFICIAL_FEED || (origin != OFFICIAL && Some(origin) != configured) {
        return Err(InvalidSource);
    }
    let mut url = routing::public_url(origin).map_err(|_| InvalidSource)?;
    if url.origin().ascii_serialization() != origin {
        return Err(InvalidSource);
    }
    url.set_path(PATH);
    Ok(url)
}

fn configured_origin() -> &'static str {
    option_env!("ASTELUME_HUB_ORIGIN").unwrap_or(OFFICIAL)
}
pub(super) fn linked_origin(origin: &str) -> bool {
    [OFFICIAL, OFFICIAL_FEED, configured_origin()].contains(&origin)
}

#[derive(Serialize)]
pub struct Status {
    origin: String,
    pending: bool,
}

struct Receipt {
    fingerprint: [u8; 32],
    time: Instant,
    result: SyncError,
}

#[derive(Default)]
pub struct SyncState {
    pending: Mutex<Option<(Instant, String)>>,
    receipts: Mutex<Vec<Receipt>>,
    writing: tokio::sync::Mutex<()>,
}

impl SyncState {
    pub fn launch() -> Self {
        let state = Self::default();
        if cfg!(desktop) {
            state.accept(std::env::args_os().skip(1));
        }
        state
    }

    pub fn accept(&self, args: impl Iterator<Item = OsString>) -> bool {
        let Some(code) = launch_code(args) else {
            return false;
        };
        let Ok(mut slot) = self.pending.lock() else {
            return false;
        };
        if slot.as_ref().is_some_and(|(time, _)| time.elapsed() < TTL) {
            return false;
        }
        *slot = Some((Instant::now(), code));
        true
    }

    pub(super) fn lock(&self) -> Result<tokio::sync::MutexGuard<'_, ()>, &'static str> {
        self.writing.try_lock().map_err(|_| "已有套餐操作正在进行")
    }

    fn status(&self) -> Result<Status, SyncError> {
        let mut slot = self.pending.lock().map_err(|_| Busy)?;
        if slot.as_ref().is_some_and(|(time, _)| time.elapsed() >= TTL) {
            *slot = None;
        }
        // Scheme links carry no origin. They can only address the official Hub.
        let pending = slot.is_some();
        let origin = if pending {
            OFFICIAL
        } else {
            configured_origin()
        };
        endpoint(origin, Some(configured_origin()))?;
        Ok(Status {
            origin: origin.to_owned(),
            pending,
        })
    }

    async fn consume<F: Future<Output = Result<Value, SyncError>>>(
        &self,
        input: Option<String>,
        exchange: impl FnOnce(Url, String) -> F,
        store: impl FnOnce(&Stored) -> Result<(), &'static str>,
    ) -> Result<Plan, SyncError> {
        let _guard = self.writing.try_lock().map_err(|_| Busy)?;
        let (origin, code) = match input {
            Some(code) => (configured_origin(), code),
            None => {
                let (time, code) = self
                    .pending
                    .lock()
                    .map_err(|_| Busy)?
                    .take()
                    .ok_or(Expired)?;
                if time.elapsed() >= TTL {
                    return Err(Expired);
                }
                (OFFICIAL, code)
            }
        };
        if !valid_code(&code) {
            return Err(InvalidCode);
        }
        let target = endpoint(origin, Some(configured_origin()))?;
        let fingerprint = Sha256::digest(code.as_bytes()).into();
        {
            let mut receipts = self.receipts.lock().map_err(|_| Busy)?;
            receipts.retain(|r| r.time.elapsed() < TTL);
            if let Some(r) = receipts.iter().find(|r| r.fingerprint == fingerprint) {
                return Err(r.result);
            }
            if receipts.len() >= 64 {
                return Err(Busy);
            }
        }
        // The Hub owns issuance time and atomic cross-device consumption. Locally
        // suppress replays without misreporting a dropped response as "used".
        let result = exchange(target, code.clone()).await.and_then(|body| {
            let mut saved = parse(origin, &body)?;
            if let Stored::Linked { plan, .. } = &mut saved {
                if plan.name.as_deref().is_some_and(|s| s.contains(&code)) {
                    plan.name = None;
                }
            }
            store(&saved).map_err(|_| Keyring)?;
            match saved {
                Stored::Linked { plan, .. } => Ok(plan),
                Stored::Manual(_) => Err(InvalidResponse),
            }
        });
        self.receipts.lock().map_err(|_| Busy)?.push(Receipt {
            fingerprint,
            time: Instant::now(),
            result: result.as_ref().err().copied().unwrap_or(AlreadySaved),
        });
        result
    }
}

// Compare the original bytes. No URL normalization, path aliases or
// additional parameters are permitted on the Hub's signed subscription.
fn official_feed(raw: &str) -> bool {
    raw.strip_prefix(OFFICIAL_FEED)
        .and_then(|s| s.strip_prefix("/hub-api/subscription/"))
        .and_then(|s| s.strip_suffix("/universal"))
        .is_some_and(|signature| {
            signature.len() == 64
                && signature
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
}

fn parse(hub: &str, body: &Value) -> Result<Stored, SyncError> {
    let data = body.get("data").unwrap_or(body);
    if [body, data].iter().any(|v| {
        ["ok", "success"]
            .iter()
            .any(|k| v.get(k).is_some_and(|v| v != true))
    }) {
        return Err(InvalidResponse);
    }
    let origin = data["origin"].as_str().ok_or(InvalidSource)?;
    // The issuer of a one-time code and the subscription host have distinct
    // allowlists. A feed can never become an exchange endpoint.
    if origin != hub && !(hub == OFFICIAL && origin == OFFICIAL_FEED) {
        return Err(InvalidSource);
    }
    if data.get("subscribeUrl").is_some() && data.get("subscribe_url").is_some() {
        return Err(InvalidResponse);
    }
    for key in ["quotaBytes", "usedBytes", "expiresAt", "resetAt"] {
        if !data[key].is_null()
            && !data[key]
                .as_u64()
                .is_some_and(|n| n <= 9_007_199_254_740_991)
        {
            return Err(InvalidResponse);
        }
    }
    let field = |key: &str| match &data[key] {
        Value::Null => Ok(None),
        Value::String(v) if !v.is_empty() => Ok(Some(v.clone())),
        _ => Err(InvalidResponse),
    };
    let authorization = field("authorization")?;
    let subscribe_url = field("subscribeUrl")?.or(field("subscribe_url")?);
    if let Some(auth) = &authorization {
        let token = auth
            .split_once(' ')
            .map_or(auth.as_str(), |(scheme, value)| {
                if scheme.eq_ignore_ascii_case("bearer") {
                    value
                } else {
                    ""
                }
            });
        if token.is_empty()
            || token.eq_ignore_ascii_case("bearer")
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~+/=".contains(&b))
        {
            return Err(InvalidResponse);
        }
        Profile {
            origin: origin.to_owned(),
            authorization: auth.clone(),
        }
        .check()
        .map_err(|_| InvalidResponse)?;
    }
    if let Some(feed) = &subscribe_url {
        // Validate the signed wire format before the generic URL parser. A
        // malformed path from the right host is distinct from a foreign host.
        if hub == OFFICIAL && data.get("subscribeUrl").is_some() {
            if !feed
                .strip_prefix(OFFICIAL_FEED)
                .is_some_and(|path| path.starts_with('/'))
            {
                return Err(InvalidSource);
            }
            if origin != OFFICIAL_FEED || !official_feed(feed) {
                return Err(InvalidResponse);
            }
        }
        let url = checked_feed(origin, feed).map_err(|_| InvalidSource)?;
        if hub != OFFICIAL && url.origin().ascii_serialization() != hub {
            return Err(InvalidSource);
        }
        if url.path() == "/" && url.query().is_none_or(str::is_empty) {
            return Err(InvalidResponse);
        }
    } else if authorization.is_none() {
        return Err(InvalidResponse);
    }
    let mut summary = plan(origin.to_owned(), data, authorization.as_deref());
    summary.snapshot = authorization.is_none();
    Ok(Stored::Linked {
        plan: summary,
        authorization,
        subscribe_url,
    })
}

fn transport_error(error: reqwest::Error) -> SyncError {
    if error.is_timeout() {
        TimedOut
    } else {
        UnknownOutcome
    }
}

async fn post(client: Client, url: Url, code: String) -> Result<Value, SyncError> {
    let mut response = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("Cache-Control", "no-store")
        .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
        .body(serde_json::json!({"code":code}).to_string())
        .send()
        .await
        .map_err(transport_error)?;
    match response.status().as_u16() {
        200 => {}
        400 | 422 => return Err(InvalidCode),
        // Hub intentionally does not disclose whether a code was consumed,
        // expired, unknown, or invalidated by a reset or session revocation.
        409 => return Err(Invalidated),
        401 | 403 => return Err(Forbidden),
        410 => return Err(Expired),
        429 => return Err(RateLimited),
        404 | 405 | 503 => return Err(Unavailable),
        _ => return Err(UnknownOutcome),
    }
    if !response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"))
        || response
            .content_length()
            .is_some_and(|n| n > MAX_BODY as u64)
    {
        return Err(InvalidResponse);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if chunk.len() > MAX_BODY - body.len() {
            return Err(InvalidResponse);
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| InvalidResponse)
}

pub(super) fn sync_status(state: &SyncState, discard: Option<bool>) -> Result<Status, SyncError> {
    if !cfg!(desktop) {
        return Err(Unavailable);
    }
    if discard == Some(true) {
        *state.pending.lock().map_err(|_| Busy)? = None;
    }
    state.status()
}

pub(super) async fn sync_with_code(
    state: &SyncState,
    code: Option<String>,
) -> Result<Plan, SyncError> {
    if !cfg!(desktop) {
        return Err(Unavailable);
    }
    state
        .consume(
            code,
            |url, code| async move {
                let client = routing::subscription_client(&url)
                    .await
                    .map_err(|_| Unavailable)?;
                post(client, url, code).await
            },
            save,
        )
        .await
}

#[cfg(test)]
mod tests;
