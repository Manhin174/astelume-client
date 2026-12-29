use super::{
    artifact_name, astelume_check_update, direct, NetworkPurpose, Result, INVALID, UNAVAILABLE,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tauri::ipc::Channel;
use tempfile::TempDir;
use tokio::sync::Mutex;
use uuid::Uuid;

const LIMIT: u64 = 128 * 1024 * 1024;
const DISK: &str = "无法安全读写临时安装包";
const MISMATCH: &str = "安装包 SHA-256 不匹配，已弃用下载文件";
const EXPIRED: &str = "安装包已失效，请重新检查更新";
const BUSY: &str = "正在处理另一项更新";

#[derive(Serialize)]
pub struct Progress {
    received: u64,
    total: Option<u64>,
}
#[derive(Serialize, Debug, PartialEq, Eq, Clone)]
struct Signature {
    status: &'static str,
    code: String,
    publisher: Option<String>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    id: String,
    sha256: String,
    bytes: u64,
    signature: Signature,
    can_launch: bool,
}
struct Installer {
    // Dropped before TempDir cleanup. Keep the directory from being swapped
    // between inspection and the user's separate launch confirmation.
    _held: File,
    _dir: TempDir,
    path: PathBuf,
    declared_signed: bool,
    receipt: Receipt,
}
#[derive(Default)]
pub struct UpdateState(Mutex<Option<Installer>>);

fn asset_redirect(raw: &str) -> Result<reqwest::Url> {
    // GitHub issues a short-lived signed URL. Never follow it off the release CDN.
    let prefix = "https://release-assets.githubusercontent.com/github-production-release-asset/";
    let path = raw
        .strip_prefix(prefix)
        .ok_or(INVALID)?
        .split('?')
        .next()
        .unwrap_or_default();
    if raw.len() > 16384
        || raw.contains(['#', '\\'])
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || path.is_empty()
        || path.split('/').any(|part| {
            part.is_empty() || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return Err(INVALID);
    }
    reqwest::Url::parse(raw).map_err(|_| INVALID)
}
fn length_ok(bytes: u64, expected: Option<u64>) -> bool {
    bytes > 0 && bytes <= LIMIT && expected.is_none_or(|n| n == bytes)
}
fn checked_file(path: &Path, bytes: u64, sha256: &str) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        if path.symlink_metadata().map_err(|_| DISK)?.file_attributes()
            & FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return Err(DISK);
        }
        options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options.open(path).map_err(|_| DISK)?;
    let meta = file.metadata().map_err(|_| DISK)?;
    if !meta.is_file() || !length_ok(meta.len(), Some(bytes)) {
        return Err(MISMATCH);
    }
    let canonical = path.canonicalize().map_err(|_| DISK)?;
    crate::folders::verify_handle(&canonical, &file, &meta).map_err(|_| DISK)?;
    let mut hash = Sha256::new();
    io::copy(&mut (&mut file).take(LIMIT + 1), &mut hash).map_err(|_| DISK)?;
    if format!("{:x}", hash.finalize()) != sha256 {
        return Err(MISMATCH);
    }
    io::Seek::rewind(&mut file).map_err(|_| DISK)?;
    Ok(file)
}
fn allowed(signature: &Signature, declared_signed: bool) -> bool {
    // Match the publisher check used for a signed release in stage-windows.
    (signature.status == "valid" && signature.publisher.as_deref() == Some("SignPath Foundation"))
        || (!declared_signed && signature.status == "unsigned")
}

#[cfg(windows)]
fn authenticode(path: &Path, file: &File) -> Signature {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Win32::Security::{
        Cryptography::{CertGetNameStringW, CERT_NAME_SIMPLE_DISPLAY_TYPE},
        WinTrust::*,
    };
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: name.as_ptr(),
        hFile: file.as_raw_handle(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_DISABLE_MD2_MD4,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // SAFETY: path, info and the locked handle outlive both calls. Provider pointers
    // are owned by WinTrust and only accessed until WTD_STATEACTION_CLOSE.
    unsafe {
        let code = WinVerifyTrust(std::ptr::null_mut(), &mut action, (&raw mut data).cast()) as u32;
        let publisher = (|| {
            if data.hWVTStateData.is_null() {
                return None;
            }
            let p = WTHelperProvDataFromStateData(data.hWVTStateData);
            if p.is_null() {
                return None;
            }
            let signer = WTHelperGetProvSignerFromChain(p, 0, 0, 0);
            if signer.is_null() {
                return None;
            }
            let cert = WTHelperGetProvCertFromChain(signer, 0).as_ref()?.pCert;
            if cert.is_null() {
                return None;
            }
            let mut buf = [0; 512];
            let len = CertGetNameStringW(
                cert,
                CERT_NAME_SIMPLE_DISPLAY_TYPE,
                0,
                std::ptr::null(),
                buf.as_mut_ptr(),
                buf.len() as u32,
            ) as usize;
            (len > 1 && len <= buf.len()).then(|| String::from_utf16_lossy(&buf[..len - 1]))
        })();
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(std::ptr::null_mut(), &mut action, (&raw mut data).cast());
        Signature {
            status: match code {
                0 => "valid",
                0x800B0100 => "unsigned",
                _ => "invalid",
            },
            code: format!("0x{code:08X}"),
            publisher,
        }
    }
}
#[cfg(not(windows))]
fn authenticode(_path: &Path, _file: &File) -> Signature {
    Signature {
        status: "unavailable",
        code: String::new(),
        publisher: None,
    }
}

fn finish(
    dir: TempDir,
    path: PathBuf,
    bytes: u64,
    sha256: String,
    declared_signed: bool,
) -> Result<Installer> {
    if path.parent() != Some(dir.path())
        || !crate::folders::metadata(dir.path()).is_ok_and(|m| m.is_dir())
    {
        return Err(DISK);
    }
    let held = crate::folders::hold_directory(&dir.path().canonicalize().map_err(|_| DISK)?)
        .map_err(|_| DISK)?;
    let file = checked_file(&path, bytes, &sha256)?;
    let signature = authenticode(&path, &file);
    let can_launch = allowed(&signature, declared_signed);
    Ok(Installer {
        _held: held,
        _dir: dir,
        path,
        declared_signed,
        receipt: Receipt {
            id: Uuid::new_v4().to_string(),
            sha256,
            bytes,
            signature,
            can_launch,
        },
    })
}
impl UpdateState {
    pub async fn download(
        &self,
        version: String,
        sha256: String,
        progress: Channel<Progress>,
    ) -> Result<Receipt> {
        if !cfg!(all(windows, target_arch = "x86_64")) {
            return Err("仅支持 Windows x64 安装包");
        }
        let mut guard = self.0.try_lock().map_err(|_| BUSY)?;
        *guard = None;
        let update = astelume_check_update().await?;
        if !update.newer || update.version != version {
            return Err(EXPIRED);
        }
        let artifact = update
            .checksums
            .into_iter()
            .find(|a| a.kind == "windows-nsis" && a.sha256 == sha256)
            .ok_or(EXPIRED)?;
        let url = artifact.download_url.ok_or(INVALID)?;
        let client = direct(NetworkPurpose::CoreUpdate, 120)?;
        let mut response = client.get(url).send().await.map_err(|_| UNAVAILABLE)?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or(INVALID)?;
            response = client
                .get(asset_redirect(location)?)
                .send()
                .await
                .map_err(|_| UNAVAILABLE)?;
        }
        if response.status() != reqwest::StatusCode::OK {
            return Err(UNAVAILABLE);
        }
        let total = artifact.bytes.or_else(|| response.content_length());
        if total.is_some_and(|n| !length_ok(n, response.content_length())) {
            return Err(INVALID);
        }
        let dir = tempfile::Builder::new()
            .prefix("astelume-update-")
            .tempdir()
            .map_err(|_| DISK)?;
        let path = dir.path().join(artifact_name(&version, "windows-nsis")?);
        let mut file = File::create_new(&path).map_err(|_| DISK)?;
        let mut received = 0;
        let mut sent = 0;
        while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
            received += chunk.len() as u64;
            if received > total.unwrap_or(LIMIT) {
                return Err(INVALID);
            }
            file.write_all(&chunk).map_err(|_| DISK)?;
            if received - sent >= 256 * 1024 {
                progress
                    .send(Progress { received, total })
                    .map_err(|_| EXPIRED)?;
                sent = received;
            }
        }
        if !length_ok(received, total) {
            return Err(INVALID);
        }
        file.sync_all().map_err(|_| DISK)?;
        drop(file);
        progress
            .send(Progress {
                received,
                total: Some(received),
            })
            .map_err(|_| EXPIRED)?;
        let installer = tokio::task::spawn_blocking(move || {
            finish(dir, path, received, sha256, artifact.signed == Some(true))
        })
        .await
        .map_err(|_| DISK)??;
        let response = installer.receipt.clone();
        if response.can_launch {
            *guard = Some(installer);
        }
        Ok(response)
    }
    pub async fn launch(&self, id: String, confirmed: bool) -> Result<()> {
        if !confirmed || !cfg!(all(windows, target_arch = "x86_64")) {
            return Err("需要明确确认安装");
        }
        let mut guard = self.0.try_lock().map_err(|_| BUSY)?;
        if !guard.as_ref().is_some_and(|i| i.receipt.id == id) {
            return Err(EXPIRED);
        }
        let installer = guard.take().ok_or(EXPIRED)?;
        tokio::task::spawn_blocking(move || {
            let receipt = &installer.receipt;
            let file = checked_file(&installer.path, receipt.bytes, &receipt.sha256)?;
            let sig = authenticode(&installer.path, &file);
            if sig != receipt.signature || !allowed(&sig, installer.declared_signed) {
                return Err(EXPIRED);
            }
            // Keep the deny-write, deny-delete handle until CreateProcess has opened the image.
            let mut child = std::process::Command::new(&installer.path)
                .current_dir(installer._dir.path())
                .spawn()
                .map_err(|_| "安装程序无法启动")?;
            drop(file);
            std::thread::spawn(move || {
                let _ = child.wait();
                drop(installer);
            });
            Ok(())
        })
        .await
        .map_err(|_| DISK)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::parse_release;
    use serde_json::json;

    #[test]
    fn download_source_is_pinned_per_artifact_and_version() {
        let correct="https://github.com/Manhin174/astelume-client/releases/download/v1.0.0/Astelume_1.0.0_x64-setup.exe";
        let mut v = json!({"version":"1.0.0","artifacts":[{"id":"windows-nsis","signed":false,"sha256":"a".repeat(64),"downloadUrl":correct,"bytes":125}]});
        let read = |v: &serde_json::Value| parse_release(v.to_string().as_bytes(), "0.6.0");
        let good = read(&v).unwrap();
        assert_eq!(good.checksums[0].download_url.as_deref(), Some(correct));
        assert_eq!(good.checksums[0].signed, Some(false));
        for url in [
            correct.replace("github.com", "github.com.evil.example"),
            correct.replace("github.com", "github.com@evil.example"),
            correct.replace("/v1.", "/../v1."),
            correct.replace("/v1.", "/%2e%2e/v1."),
            correct.replace("/v1.", "/v2."),
            correct.replace("https", "http"),
            correct.replace(".exe", ".exe?download=1"),
            correct.replace("setup", "bad"),
        ] {
            v["artifacts"][0]["downloadUrl"] = json!(url);
            assert!(read(&v).is_err());
        }
        v["artifacts"][0]["downloadUrl"] = json!(correct);
        v["artifacts"][0]["signed"] = json!("false");
        assert!(read(&v).is_err());
    }
    #[test]
    fn redirects_and_payloads_are_bounded() {
        let url="https://release-assets.githubusercontent.com/github-production-release-asset/123/ab-19?some=token";
        assert!(asset_redirect(url).is_ok());
        for bad in [
            url.replace("githubusercontent.com", "example.org"),
            url.replace("123", ".."),
            url.replace("ab-19", "%2e%2e"),
            url.replace("https:", "http:"),
        ] {
            assert!(asset_redirect(&bad).is_err());
        }
        assert!(!length_ok(0, None));
        assert!(!length_ok(20, Some(21)));
        assert!(!length_ok(LIMIT + 1, None));
    }
    #[test]
    fn hash_mismatch_discards_temporary_installer_and_post_download_changes_fail() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("setup.exe");
        std::fs::write(&path, b"original").unwrap();
        let hash = format!("{:x}", Sha256::digest(b"original"));
        assert!(checked_file(&path, 8, &hash).is_ok());
        let alias = dir.path().join("another.exe");
        std::fs::hard_link(&path, &alias).unwrap();
        assert!(checked_file(&path, 8, &hash).is_err());
        std::fs::remove_file(alias).unwrap();
        std::fs::write(&path, b"modified").unwrap();
        assert_eq!(
            finish(dir, path.clone(), 8, hash, true).err(),
            Some(MISMATCH)
        );
        assert!(!path.exists());
    }
    #[test]
    fn invalid_signature_or_false_promise_is_never_launchable() {
        let mut sig = Signature {
            status: "unsigned",
            code: String::new(),
            publisher: None,
        };
        assert!(!allowed(&sig, true));
        assert!(allowed(&sig, false));
        sig.status = "invalid";
        assert!(!allowed(&sig, false));
        sig.status = "valid";
        assert!(!allowed(&sig, true));
        sig.publisher = Some("Another valid publisher".into());
        assert!(!allowed(&sig, true));
        assert!(!allowed(&sig, false));
        sig.publisher = Some("SignPath Foundation".into());
        assert!(allowed(&sig, true));
        #[cfg(windows)]
        {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fake.exe");
            std::fs::write(&path, b"not an installer").unwrap();
            let file = File::open(&path).unwrap();
            assert_ne!(authenticode(&path, &file).status, "valid");
        }
    }
    #[tokio::test]
    async fn refuses_unconfirmed_or_unknown_handles() {
        let state = UpdateState::default();
        assert!(state.launch("unknown".into(), false).await.is_err());
        assert!(state.launch("unknown".into(), true).await.is_err());
    }
}
