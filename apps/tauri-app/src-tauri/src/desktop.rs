use crate::{
    backups::Result,
    network::routing::{direct, NetworkPurpose},
};
mod installer;
pub use installer::UpdateState;
use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::Manager;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const RELEASE: &str = "https://astelume.cc.cd/downloads/client/release.json";
const MAX_MANIFEST: usize = 128 * 1024;
const INVALID: &str = "版本清单无效，请稍后重试";
const UNAVAILABLE: &str = "无法直连官方下载站，请稍后重试";

pub struct TraySettings {
    enabled: AtomicBool,
    available: bool,
    file: PathBuf,
}
impl TraySettings {
    #[cfg(desktop)]
    pub fn load(file: PathBuf, available: bool) -> Self {
        let enabled = !std::fs::read(&file).is_ok_and(|value| value == b"off");
        Self {
            enabled: AtomicBool::new(enabled),
            available,
            file,
        }
    }
    pub fn resident(&self) -> bool {
        self.available && self.enabled.load(Ordering::Acquire)
    }
    fn change(&self, enabled: bool) -> Result<()> {
        use std::io::Write;
        if !self.available {
            return Err("托盘不可用");
        }
        let save = || -> std::io::Result<()> {
            let dir = self.file.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
            std::fs::create_dir_all(dir)?;
            let mut temp = tempfile::NamedTempFile::new_in(dir)?;
            temp.write_all(if enabled { b"on" } else { b"off" })?;
            temp.as_file().sync_all()?;
            temp.persist(&self.file)?;
            Ok(())
        };
        save().map_err(|_| "无法保存托盘设置")?;
        self.enabled.store(enabled, Ordering::Release);
        Ok(())
    }
}

#[derive(Serialize)]
pub struct DesktopStatus {
    version: &'static str,
    available: bool,
    resident: bool,
}
#[tauri::command]
pub async fn astelume_tray_settings(
    app: tauri::AppHandle,
    resident: Option<bool>,
) -> Result<DesktopStatus> {
    let settings = app.try_state::<TraySettings>().ok_or("仅桌面端可用")?;
    if let Some(value) = resident {
        settings.change(value)?;
    }
    Ok(DesktopStatus {
        version: VERSION,
        available: settings.available,
        resident: settings.resident(),
    })
}

#[derive(Debug, Serialize)]
pub struct Update {
    version: String,
    newer: bool,
    notes: String,
    checksums: Vec<Checksum>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checksum {
    kind: String,
    sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    signed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bytes: Option<u64>,
}
fn artifact_name(version: &str, kind: &str) -> Result<String> {
    match kind {
        "windows-nsis" => Ok(format!("Astelume_{version}_x64-setup.exe")),
        "windows-portable" => Ok(format!("astelume-{version}-windows-x64-portable.zip")),
        "remote-host-win64" => Ok(format!("astelume-remote-host-{version}-windows-x64.zip")),
        _ => Err(INVALID),
    }
}
fn artifact(
    kind: &str,
    file: &Value,
    version: &Version,
    default_signed: Option<bool>,
) -> Result<Checksum> {
    let mut result = checksum(kind, &file["sha256"])?;
    let name = artifact_name(&version.to_string(), kind)?;
    if file.get("file").is_some_and(|n| n.as_str() != Some(&name)) {
        return Err(INVALID);
    }
    if let Some(url) = file.get("downloadUrl") {
        let expected = format!(
            "https://github.com/Manhin174/astelume-client/releases/download/v{version}/{name}"
        );
        // Compare the unparsed bytes. A URL parser could silently normalize dot segments.
        if url.as_str() != Some(&expected) {
            return Err(INVALID);
        }
        result.download_url = Some(expected);
    }
    result.signed = file
        .get("signed")
        .map(|s| s.as_bool().ok_or(INVALID))
        .transpose()?
        .or(default_signed);
    result.bytes = file
        .get("bytes")
        .map(|b| b.as_u64().filter(|n| *n > 0).ok_or(INVALID))
        .transpose()?;
    Ok(result)
}
fn checksum(kind: &str, value: &Value) -> Result<Checksum> {
    let raw = value.as_str().ok_or(INVALID)?;
    if raw.len() != 64 || !raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID);
    }
    Ok(Checksum {
        kind: kind.into(),
        sha256: raw.to_ascii_lowercase(),
        download_url: None,
        signed: None,
        bytes: None,
    })
}
fn parse_release(bytes: &[u8], current: &str) -> Result<Update> {
    if bytes.len() > MAX_MANIFEST {
        return Err(INVALID);
    }
    let manifest: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let raw = manifest["version"]
        .as_str()
        .filter(|s| s.len() <= 100)
        .ok_or(INVALID)?;
    let version = Version::parse(raw.strip_prefix('v').unwrap_or(raw)).map_err(|_| INVALID)?;
    let local = Version::parse(current).map_err(|_| INVALID)?;
    let mut checksums = Vec::new();
    let default_signed = manifest
        .get("signed")
        .map(|s| s.as_bool().ok_or(INVALID))
        .transpose()?;
    if let Some(files) = manifest["artifacts"].as_array() {
        for kind in ["windows-nsis", "windows-portable", "remote-host-win64"] {
            let mut matches = files.iter().filter(|f| f["id"] == kind);
            if let Some(file) = matches.next() {
                if matches.next().is_some() {
                    return Err(INVALID);
                }
                checksums.push(artifact(kind, file, &version, default_signed)?);
            }
        }
    }
    if checksums.iter().all(|c| c.kind == "remote-host-win64") {
        checksums.push(checksum("windows", &manifest["sha256"])?);
    }
    let notes = match manifest
        .get("changelog")
        .or_else(|| manifest.get("notes"))
        .or_else(|| manifest.get("releaseNotes"))
    {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    Ok(Update {
        version: version.to_string(),
        newer: version.cmp_precedence(&local).is_gt(),
        notes: notes.chars().take(8000).collect(),
        checksums,
    })
}

#[tauri::command]
pub async fn astelume_check_update() -> Result<Update> {
    if !cfg!(desktop) {
        return Err("仅桌面端可用");
    }
    // Fixed URL only. Do not follow the manifest's links or accept an IPC-supplied URL.
    let mut response = direct(NetworkPurpose::CoreUpdate, 15)?
        .get(RELEASE)
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    if !response.status().is_success() {
        return Err(UNAVAILABLE);
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if data.len() + chunk.len() > MAX_MANIFEST {
            return Err(INVALID);
        }
        data.extend_from_slice(&chunk);
    }
    parse_release(&data, VERSION)
}

#[tauri::command]
pub async fn astelume_download_update(
    version: String,
    sha256: String,
    progress: tauri::ipc::Channel<installer::Progress>,
    state: tauri::State<'_, UpdateState>,
) -> Result<installer::Receipt> {
    state.download(version, sha256, progress).await
}

#[tauri::command]
pub async fn astelume_launch_installer(
    id: String,
    confirmed: bool,
    state: tauri::State<'_, UpdateState>,
) -> Result<()> {
    state.launch(id, confirmed).await
}

// Validate once at the IPC boundary even when the UI has already validated
// the URL. Percent-encoded paths, user info, nested queries and fragments
// must not provide a way to publish a credential through the system opener.
pub(crate) fn valid_citation(url: &str) -> bool {
    use std::sync::LazyLock;
    static SENSITIVE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(concat!(
          r"(?i)(?:astsync_[\w-]+|\bsk-[\w.-]+|\b(?:gh[pousr]_|github_pat_)[\w-]{4,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]{3,}\.[\w-]+\.[\w-]+|access[_-]?token|(?:bearer|basic)\s+\S+|",
          r"/hub-api/subscription/|/api/v1/client/subscribe\b|://sub\.astelume\.cc\.cd\.?(?::\d+)?/|\p{Cf}|",
          r"\b(?:sid|session(?:[_-]?(?:cookie|id|token))?|(?:x[_-]?)?csrf(?:[_-]?token)?|x-auth-session|authorization|auth[_-]?data|(?:refresh|auth)[_-]?token|xboard[_-]?(?:token|authorization)|(?:subscription|subscribe)[_-]?(?:url|token)|sync[_-]?code)\s*[:=]|",
          r"[?&#;](?:api[_-]?key|auth|key|token|signature|password|secret|(?:x-(?:amz|goog)-)?(?:signature|security-token|credential))=)"
        )).expect("constant URL filter")
    });
    if url.len() > 4096
        || url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return false;
    }
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || authority.is_empty()
        || authority.contains(['@', '%'])
    {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let mut decoded = url.to_owned();
    for _ in 0..4 {
        if SENSITIVE.is_match(&decoded) || decoded.chars().any(|c| c.is_control() || c == '\\') {
            return false;
        }
        let Ok(next) = percent_encoding::percent_decode_str(&decoded).decode_utf8() else {
            return false;
        };
        if next == decoded {
            return true;
        }
        decoded = next.into_owned();
    }
    false
}
#[tauri::command]
pub async fn astelume_open_citation(app: tauri::AppHandle, url: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    if !valid_citation(&url) {
        return Err("来源地址无效");
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "未能打开来源")
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn tray_defaults_to_resident_only_if_present_and_persists_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tray");
        let state = TraySettings::load(path.clone(), true);
        assert!(state.resident());
        state.change(false).unwrap();
        assert!(!state.resident());
        assert!(!TraySettings::load(path.clone(), true).resident());
        state.change(true).unwrap();
        assert!(TraySettings::load(path.clone(), true).resident());
        let missing = TraySettings::load(path, false);
        assert!(!missing.resident());
        assert!(missing.change(true).is_err());
    }
    #[test]
    fn versions_use_semver_and_only_allowlisted_artifact_checksums_return() {
        for (version, newer) in [
            ("v0.10.0", true),
            ("0.2.0+build", false),
            ("0.2.0-rc.2", false),
            ("0.2.0", false),
            ("0.1.9", false),
        ] {
            let v = json!({"version":version,"changelog":["a","b"],"artifacts":[
                {"id":"windows-nsis","url":"file:///bad","sha256":"AB".repeat(32)},{"id":"other","sha256":"bad"}
            ]});
            let update = parse_release(v.to_string().as_bytes(), "0.2.0").unwrap();
            assert_eq!(update.newer, newer);
            assert_eq!(update.notes, "a\nb");
            assert_eq!(update.checksums.len(), 1);
            assert_eq!(update.checksums[0].sha256, "ab".repeat(32));
            assert!(!serde_json::to_string(&update).unwrap().contains("file:"));
        }
    }
    #[test]
    fn opener_validates_nested_paths_query_and_fragment_before_opening() {
        for url in [
            "https://docs.example/a?q=abc#ref",
            "http://docs.example/a%20b",
            "https://docs.example/%E6%B5%8B%E8%AF%95",
        ] {
            assert!(valid_citation(url));
        }
        for url in [
            "javascript:bad",
            "data:text/plain,oops",
            "file:///a",
            "//evil.example",
            "https:///example",
            "https://@evil.example",
            "https://user:pw@evil.example",
            "https://example.org/%2573%256B%252Dfoo",
            "https://example.org/a#token=x",
            "https://example.org/a?X-Amz-Signature=abc",
            "https://example.org/a?%2574oken=bad",
            "https://docs.example/a?%2573id=private",
            "https://docs.example/#refresh_token=private",
            "https://docs.example/x/subscribeToken=private",
            "https://docs.example/%252Fhub-api%252Fsubscription%252Fprivate",
            "https://sub.astelume.cc.cd/",
            "https://sub.astelume.cc.cd/s/private",
            "https://docs.example/api/v1/client/subscribe",
            "https://docs.example/%E2%80%AEtxt",
            "https://example.org/a%0Ab",
            "https://example.org/%FF",
            r"https://docs.example\bad",
        ] {
            assert!(!valid_citation(url));
        }
    }
    #[test]
    fn malformed_release_does_not_offer_an_update() {
        for (v, sha) in [
            ("0.3", "a".repeat(64)),
            ("0.3.0", "x".repeat(64)),
            ("0.3.0", "a".repeat(63)),
        ] {
            assert!(parse_release(
                json!({"version":v,"sha256":sha}).to_string().as_bytes(),
                VERSION
            )
            .is_err());
        }
        assert!(parse_release(&vec![b' '; MAX_MANIFEST + 1], VERSION).is_err());
        assert_eq!(
            RELEASE,
            "https://astelume.cc.cd/downloads/client/release.json"
        );
    }
}
