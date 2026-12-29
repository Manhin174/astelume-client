//! Session-only read grants. Only a native directory picker can mint an opaque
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
const LIMIT: u64 = 512 * 1024;
const MAX_FILES: usize = 5000;
const MAX_VISITED: usize = 20000;

#[derive(Default)]
pub struct Folders(Mutex<HashMap<String, Grant>>);
struct Grant {
    root: PathBuf,
    files: BTreeSet<String>,
}
#[derive(Serialize)]
pub struct Mount {
    id: String,
    name: String,
    files: Vec<String>,
    truncated: bool,
}

fn excluded(name: &str) -> bool {
    let n = name.trim_end_matches([' ', '.']).to_lowercase();
    n.is_empty()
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
                | "credentials.json"
                | "id_dsa"
                | "id_ecdsa"
        )
        || name.contains([':', '\\', '/'])
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
fn metadata(path: &Path) -> Result<fs::Metadata> {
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
fn text(path: &Path) -> Result<String> {
    let meta = metadata(path)?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(DENIED);
    }
    let file = fs::File::open(path).map_err(|_| DENIED)?;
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
            || actual.dev() != meta.dev()
            || actual.ino() != meta.ino()
            || path.canonicalize().map_err(|_| DENIED)? != path
        {
            return Err(DENIED);
        }
    }
    let mut data = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut data)
        .map_err(|_| DENIED)?;
    if data.len() as u64 > LIMIT
        || data
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t' | '\x0c'))
    {
        return Err(DENIED);
    }
    Ok(data)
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
impl Folders {
    fn grant(&self, path: &Path) -> Result<Mount> {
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
        let name = root
            .file_name()
            .ok_or(DENIED)?
            .to_string_lossy()
            .to_string();
        let mut scan = Scan {
            grant: Grant {
                root: root.clone(),
                files: BTreeSet::new(),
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
            name,
            files,
            truncated: scan.truncated,
        })
    }
    fn read(&self, id: &str, rel: &str) -> Result<String> {
        let grants = self.0.lock().map_err(|_| DENIED)?;
        let grant = grants
            .get(id)
            .filter(|g| g.files.contains(rel))
            .ok_or(DENIED)?;
        let mut dir = grant.root.clone();
        let mut stack = Vec::new();
        let mut parts = rel.split('/').peekable();
        for part in std::iter::from_fn(|| parts.next().map(|p| (p, parts.peek().is_some()))) {
            if !metadata(&dir)?.is_dir() || excluded(part.0) {
                return Err(DENIED);
            }
            stack.push(rules(&dir)?);
            dir.push(part.0);
            if !allowed(&stack, &dir, part.1) {
                return Err(DENIED);
            }
        }
        text(&dir)
    }
}
#[tauri::command]
pub async fn astelume_folder_mount(
    app: tauri::AppHandle,
    state: tauri::State<'_, Folders>,
) -> Result<Option<Mount>> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;
        let dir = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title("选择只读目录")
                .blocking_pick_folder()
        })
        .await
        .map_err(|_| DENIED)?;
        dir.map(|d| state.grant(&d.into_path().map_err(|_| DENIED)?))
            .transpose()
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, state);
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
