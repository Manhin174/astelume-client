//! Session-only grants, read-only unless the workspace picker is explicitly used.
//! Only a native directory picker can mint an opaque
//! handle. The webview never supplies a root or receives an absolute path.
use crate::backups::Result;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};

const DENIED: &str = "无法读取此文件，请重新选择目录并检查忽略规则";
pub(crate) const LIMIT: u64 = 512 * 1024;
const MAX_FILES: usize = 5000;
const MAX_VISITED: usize = 20000;

#[derive(Default, Clone)]
pub struct Folders(std::sync::Arc<Mutex<HashMap<String, Grant>>>);
#[derive(Clone)]
pub(crate) struct Grant {
    pub(crate) root: PathBuf,
    pub(crate) files: BTreeSet<String>,
    workspace: bool,
    _held: Option<std::sync::Arc<fs::File>>,
}
#[derive(Serialize)]
pub struct Mount {
    pub(crate) id: String,
    workspace: bool,
    name: String,
    files: Vec<String>,
    truncated: bool,
}

fn excluded(name: &str) -> bool {
    let n = name.trim_end_matches([' ', '.']).to_lowercase();
    let stem = n.split('.').next().unwrap_or_default().trim_end();
    n.is_empty()
        || name.ends_with([' ', '.'])
        || name.contains(['<', '>', '"', '|', '?', '*'])
        || matches!(stem, "con" | "nul" | "prn" | "aux" | "conin$" | "conout$")
        || stem
            .strip_prefix("com")
            .or_else(|| stem.strip_prefix("lpt"))
            .is_some_and(|n| {
                matches!(
                    n,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        || n.starts_with(".astelume-edit-")
        || matches!(
            n.as_str(),
            "credentials"
                | "passwords"
                | "secrets"
                | "secret"
                | ".secret"
                | ".git-credentials"
                | ".docker"
                | ".kube"
                | ".azure"
                | ".configstore"
        )
        || n.starts_with("secret.")
        || n.starts_with("password.")
        || n.starts_with("passwords.")
        || n.ends_with(".secret")
        || n.starts_with(".secrets")
        || n.starts_with("secrets.")
        || n.starts_with("credentials.")
        || n.ends_with(".keystore")
        || n.ends_with(".jks")
        || n.ends_with(".ppk")
        || n.ends_with(".kdbx")
        || n.starts_with(".env")
        || n.starts_with("id_rsa")
        || n.starts_with("id_ed25519")
        || n.ends_with(".pem")
        || n.ends_with(".key")
        || n.ends_with(".pfx")
        || n.ends_with(".p12")
        || matches!(
            n.as_str(),
            ".git"
                | ".svn"
                | ".hg"
                | ".ssh"
                | ".aws"
                | ".gnupg"
                | ".npmrc"
                | ".netrc"
                | ".pypirc"
                | "node_modules"
                | "workspace_snapshots"
                | "credentials.json"
                | "id_dsa"
                | "id_ecdsa"
        )
        || name.contains([':', '\\', '/'])
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
pub(crate) fn metadata(path: &Path) -> Result<fs::Metadata> {
    let meta = path.symlink_metadata().map_err(|_| DENIED)?;
    if meta.file_type().is_symlink() {
        return Err(DENIED);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(DENIED);
        }
    }
    Ok(meta)
}
pub(crate) fn text(path: &Path) -> Result<String> {
    let data = read_validated(path, LIMIT)?;
    validate_text(&data)?;
    Ok(data)
}
pub(crate) fn read_validated(path: &Path, limit: u64) -> Result<String> {
    let meta = metadata(path)?;
    if !meta.is_file() || meta.len() > limit {
        return Err(DENIED);
    }
    let file = fs::File::open(path).map_err(|_| DENIED)?;
    verify_handle(path, &file, &meta)?;
    let mut data = String::new();
    file.take(limit + 1)
        .read_to_string(&mut data)
        .map_err(|_| DENIED)?;
    if data.len() as u64 > limit {
        return Err(DENIED);
    }
    Ok(data)
}
pub(crate) fn verify_handle(path: &Path, file: &fs::File, _meta: &fs::Metadata) -> Result<()> {
    // Verify the object opened, including swaps between enumeration and use.
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
        };
        let mut buf = vec![0u16; 32768];
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file is live, both output buffers are exclusively borrowed.
        let len = unsafe {
            if GetFileInformationByHandle(file.as_raw_handle(), &mut info) == 0
                || info.nNumberOfLinks != 1
            {
                return Err(DENIED);
            }
            GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
        } as usize;
        if len == 0
            || len >= buf.len()
            || std::ffi::OsString::from_wide(&buf[..len]) != path.as_os_str()
        {
            return Err(DENIED);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let actual = file.metadata().map_err(|_| DENIED)?;
        if actual.nlink() != 1
            || actual.dev() != _meta.dev()
            || actual.ino() != _meta.ino()
            || path.canonicalize().map_err(|_| DENIED)? != path
        {
            return Err(DENIED);
        }
    }
    Ok(())
}
pub(crate) fn validate_text(data: &str) -> Result<()> {
    if data.len() as u64 > LIMIT
        || data
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t' | '\x0c'))
    {
        return Err(DENIED);
    }
    Ok(())
}
fn rules(dir: &Path) -> Result<Gitignore> {
    let mut builder = GitignoreBuilder::new(dir);
    builder
        .case_insensitive(cfg!(windows))
        .map_err(|_| DENIED)?;
    let path = dir.join(".gitignore");
    match path.symlink_metadata() {
        Ok(_) => {
            for line in text(&path)?.trim_start_matches('\u{feff}').lines() {
                builder.add_line(None, line).map_err(|_| DENIED)?;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(DENIED),
    }
    builder.build().map_err(|_| DENIED)
}
fn allowed(rules: &[Gitignore], path: &Path, is_dir: bool) -> bool {
    for rule in rules.iter().rev() {
        let m = rule.matched(path, is_dir);
        if !m.is_none() {
            return m.is_whitelist();
        }
    }
    true
}
struct Scan {
    grant: Grant,
    visited: usize,
    bytes: u64,
    truncated: bool,
}
impl Scan {
    fn visit(&mut self, dir: &Path, stack: &mut Vec<Gitignore>) -> Result<()> {
        if stack.len() >= 32 {
            self.truncated = true;
            return Ok(());
        }
        stack.push(rules(dir)?);
        for entry in fs::read_dir(dir).map_err(|_| DENIED)?.flatten() {
            self.visited += 1;
            if self.visited > MAX_VISITED
                || self.grant.files.len() >= MAX_FILES
                || self.bytes > 128 * 1024 * 1024
            {
                self.truncated = true;
                break;
            }
            let path = entry.path();
            if path
                .file_name()
                .and_then(|s| s.to_str())
                .is_none_or(excluded)
            {
                continue;
            }
            let Ok(meta) = metadata(&path) else { continue };
            if !allowed(stack, &path, meta.is_dir()) {
                continue;
            }
            if meta.is_dir() {
                self.visit(&path, stack)?;
            } else if meta.is_file() && meta.len() <= LIMIT {
                self.bytes += meta.len();
                if text(&path).is_ok() {
                    let rel = path.strip_prefix(&self.grant.root).map_err(|_| DENIED)?;
                    self.grant
                        .files
                        .insert(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        stack.pop();
        Ok(())
    }
}
// On Windows the handle denies directory replacement for the duration of the grant
// or transaction. Do not follow junctions opened between metadata checks.
pub(crate) fn hold_directory(path: &Path) -> Result<fs::File> {
    if !metadata(path)?.is_dir() || path.canonicalize().map_err(|_| DENIED)? != path {
        return Err(DENIED);
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            FILE_SHARE_WRITE,
        };
        options
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| DENIED)?;
    if !metadata(path)?.is_dir()
        || !file.metadata().map_err(|_| DENIED)?.is_dir()
        || path.canonicalize().map_err(|_| DENIED)? != path
    {
        return Err(DENIED);
    }
    Ok(file)
}
impl Grant {
    pub(crate) fn verify(&self) -> Result<()> {
        if !metadata(&self.root)?.is_dir()
            || self.root.canonicalize().map_err(|_| DENIED)? != self.root
        {
            return Err(DENIED);
        }
        #[cfg(unix)]
        if let Some(file) = &self._held {
            use std::os::unix::fs::MetadataExt;
            let before = file.metadata().map_err(|_| DENIED)?;
            let now = metadata(&self.root)?;
            if before.dev() != now.dev() || before.ino() != now.ino() {
                return Err(DENIED);
            }
        }
        Ok(())
    }
    pub(crate) fn resolve(&self, rel: &str, allow_missing: bool) -> Result<PathBuf> {
        self.verify()?;
        if rel.len() > 1024 || rel.split('/').count() > 32 {
            return Err(DENIED);
        }
        let mut path = self.root.clone();
        let mut stack = Vec::new();
        let mut missing = false;
        let mut parts = rel.split('/').peekable();
        while let Some(part) = parts.next() {
            if excluded(part) {
                return Err(DENIED);
            }
            if !missing {
                stack.push(rules(&path)?);
            }
            path.push(part);
            let is_dir = parts.peek().is_some();
            if !allowed(&stack, &path, is_dir) {
                return Err(DENIED);
            }
            if is_dir && !missing {
                match path.symlink_metadata() {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound && allow_missing => {
                        missing = true
                    }
                    Ok(_)
                        if metadata(&path)?.is_dir()
                            && path.canonicalize().map_err(|_| DENIED)? == path => {}
                    _ => return Err(DENIED),
                }
            }
        }
        Ok(path)
    }
    pub(crate) fn read(&self, rel: &str) -> Result<String> {
        if !self.files.contains(rel) {
            return Err(DENIED);
        }
        text(&self.resolve(rel, false)?)
    }
}
impl Folders {
    pub(crate) fn workspace(&self, id: &str) -> Result<Grant> {
        let grant = self
            .0
            .lock()
            .map_err(|_| DENIED)?
            .get(id)
            .filter(|g| g.workspace)
            .cloned()
            .ok_or("请先通过工作区选择器授权目录")?;
        grant.verify()?;
        Ok(grant)
    }
    pub(crate) fn active(&self, id: &str) -> bool {
        self.0
            .lock()
            .is_ok_and(|grants| grants.get(id).is_some_and(|g| g.workspace))
    }
    pub(crate) fn refresh(&self, id: &str, changes: &[(String, bool)]) {
        if let Ok(mut grants) = self.0.lock() {
            if let Some(grant) = grants.get_mut(id) {
                for (name, present) in changes {
                    if *present {
                        grant.files.insert(name.clone());
                    } else {
                        grant.files.remove(name);
                    }
                }
            }
        }
    }
    #[cfg(test)]
    fn grant(&self, path: &Path) -> Result<Mount> {
        self.grant_mode(path, false)
    }
    pub(crate) fn grant_mode(&self, path: &Path, workspace: bool) -> Result<Mount> {
        // Do not trigger an SMB lookup for a network picker result.
        #[cfg(windows)]
        if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::VerbatimDisk(_)|std::path::Prefix::Disk(_)))
        {
            return Err(DENIED);
        }
        if !path.is_absolute()
            || path
                .components()
                .any(|p| p == std::path::Component::ParentDir)
        {
            return Err(DENIED);
        }
        if !metadata(path)?.is_dir() {
            return Err(DENIED);
        }
        let root = path.canonicalize().map_err(|_| DENIED)?;
        #[cfg(windows)]
        if !matches!(root.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::VerbatimDisk(_)|std::path::Prefix::Disk(_)))
        {
            return Err(DENIED);
        }
        if workspace && root.components().any(|p| matches!(p, std::path::Component::Normal(name) if name.to_str().is_none_or(excluded))) {
            return Err(DENIED);
        }
        let name = root
            .file_name()
            .ok_or(DENIED)?
            .to_string_lossy()
            .to_string();
        let mut scan = Scan {
            grant: Grant {
                root: root.clone(),
                files: BTreeSet::new(),
                workspace,
                _held: if workspace {
                    Some(std::sync::Arc::new(hold_directory(&root)?))
                } else {
                    None
                },
            },
            visited: 0,
            bytes: 0,
            truncated: false,
        };
        scan.visit(&root, &mut Vec::new())?;
        let id = uuid::Uuid::new_v4().to_string();
        let files = scan.grant.files.iter().cloned().collect();
        let mut grants = self.0.lock().map_err(|_| DENIED)?;
        if grants.len() >= 32 {
            return Err("已挂载 32 个文件夹，请先解除不用的挂载");
        }
        grants.insert(id.clone(), scan.grant);
        Ok(Mount {
            id,
            workspace,
            name,
            files,
            truncated: scan.truncated,
        })
    }
    fn read(&self, id: &str, rel: &str) -> Result<String> {
        let grants = self.0.lock().map_err(|_| DENIED)?;
        grants.get(id).ok_or(DENIED)?.read(rel)
    }
}
#[tauri::command]
pub async fn astelume_folder_mount(
    app: tauri::AppHandle,
    workspace: Option<bool>,
    state: tauri::State<'_, Folders>,
) -> Result<Option<Mount>> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let workspace = workspace.unwrap_or(false);
        let dir = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title(if workspace {
                    "授权工作区 · 可在逐次确认后写入和运行检查"
                } else {
                    "选择只读目录"
                })
                .blocking_pick_folder()
        })
        .await
        .map_err(|_| DENIED)?;
        dir.map(|d| state.grant_mode(&d.into_path().map_err(|_| DENIED)?, workspace))
            .transpose()
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, state, workspace);
        Err(DENIED)
    }
}
#[tauri::command]
pub async fn astelume_folder_read(
    state: tauri::State<'_, Folders>,
    id: String,
    path: String,
) -> Result<String> {
    state.read(&id, &path)
}
#[tauri::command]
pub async fn astelume_folder_release(state: tauri::State<'_, Folders>, id: String) -> Result<()> {
    state.0.lock().map_err(|_| DENIED)?.remove(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_enumerated_text_files_can_be_read_and_ignores_are_rechecked() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("sub")).unwrap();
        for n in [
            "sub/a.txt",
            "sub/b.txt",
            "sub/c.log",
            "out.log",
            ".env",
            ".Env.production",
            "secret.PEM",
            "credential.key",
            "id_rsa",
            "id_ed25519",
            "ok.rs",
        ] {
            fs::write(root.join(n), "hello\n").unwrap()
        }
        fs::write(root.join("raw"), [0, 1, 2]).unwrap();
        fs::write(root.join("large"), vec![b'a'; LIMIT as usize + 1]).unwrap();
        fs::write(root.join(".gitignore"), "**/*.log\nsub/*.txt\n!sub/a.txt\n").unwrap();
        fs::write(root.join("sub/.gitignore"), "!c.log\n").unwrap();
        let folders = Folders::default();
        let mount = folders.grant(root).unwrap();
        assert_eq!(
            mount.files,
            [
                ".gitignore",
                "ok.rs",
                "sub/.gitignore",
                "sub/a.txt",
                "sub/c.log"
            ]
        );
        for n in [
            "../ok.rs",
            "sub/../ok.rs",
            "/ok.rs",
            "OK.RS",
            ".env",
            "sub/b.txt",
            "ok.rs:stream",
        ] {
            assert!(folders.read(&mount.id, n).is_err())
        }
        assert_eq!(folders.read(&mount.id, "sub/a.txt").unwrap(), "hello\n");
        fs::write(root.join("sub/.gitignore"), "*.txt\n").unwrap();
        assert!(folders.read(&mount.id, "sub/a.txt").is_err());
        fs::write(root.join("ok.rs"), [1, 0, 2]).unwrap();
        assert!(folders.read(&mount.id, "ok.rs").is_err());
        assert!(folders.read("other", "sub/c.log").is_err());
    }
    #[test]
    fn ignores_path_aliases_and_misleading_display_names() {
        for name in ["", ".", "..", ".. ", "name\u{202e}txt.md"] {
            assert!(excluded(name));
        }
    }
    #[test]
    fn hardlinked_secrets_are_excluded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("id_rsa"), "not a real secret").unwrap();
        fs::hard_link(root.join("id_rsa"), root.join("a.md")).unwrap();
        assert!(Folders::default().grant(root).unwrap().files.is_empty());
    }
}
