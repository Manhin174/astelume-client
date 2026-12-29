use crate::wire::*;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;
const MAX_TEXT: u64 = 32 * 1024;
pub fn safe(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if !path.is_absolute()
            || !matches!(
                path.components().next(),
                Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
            )
        {
            return Err(DENIED);
        }
    }
    for p in path.ancestors() {
        let meta = fs::symlink_metadata(p).map_err(|_| DENIED)?;
        if meta.is_symlink() {
            return Err(DENIED);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(DENIED);
            }
        }
    }
    Ok(())
}
pub fn canonical_root(path: &Path) -> Result<PathBuf> {
    // Check syntax before metadata so an invalid UNC name cannot initiate SMB.
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) {
        return Err(DENIED);
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::Disk(_))
    ) {
        return Err(DENIED);
    }
    safe(path)?;
    if !path.is_dir() {
        return Err(DENIED);
    }
    let root = path.canonicalize().map_err(|_| DENIED)?;
    if root.parent().is_none() {
        return Err(DENIED);
    }
    Ok(root)
}
fn check_open_file(file: &File, expected: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let actual = file.metadata().map_err(|_| DENIED)?;
        let path = expected.symlink_metadata().map_err(|_| DENIED)?;
        if actual.nlink() != 1 || actual.ino() != path.ino() || actual.dev() != path.dev() {
            return Err(DENIED);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the file handle is valid for this synchronous query.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
            || info.dwFileAttributes & 0x400 != 0
        {
            return Err(DENIED);
        }
        // Check the opened object as well as both path lookups. A directory
        // swapped between validation and open must not redirect a read.
        let mut buf = vec![0_u16; 32768];
        // SAFETY: file remains open and buf has the advertised writable capacity.
        let len = unsafe {
            GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
        } as usize;
        if len == 0
            || len >= buf.len()
            || std::ffi::OsString::from_wide(&buf[..len]) != expected.as_os_str()
        {
            return Err(DENIED);
        }
    }
    Ok(())
}

fn file_under(root: &Path, path: &Path) -> Result<PathBuf> {
    if !path.starts_with(root) || path.components().any(|c| c == Component::ParentDir) {
        return Err(DENIED);
    }
    safe(path)?;
    let expected = path.canonicalize().map_err(|_| DENIED)?;
    if !path.is_file() || !expected.starts_with(root) {
        return Err(DENIED);
    }
    Ok(expected)
}
pub fn open_under(root: &Path, path: &Path) -> Result<File> {
    let expected = file_under(root, path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| DENIED)?;
    check_open_file(&file, &expected)?;
    safe(path)?;
    if path.canonicalize().map_err(|_| DENIED)? != expected {
        return Err(DENIED);
    }
    Ok(file)
}

fn check_stage(root: &Path, stage: &NamedTempFile) -> Result<()> {
    let expected = file_under(root, stage.path())?;
    check_open_file(stage.as_file(), &expected)
}
fn check_relative(path: &str) -> Result<()> {
    if path.is_empty()
        || path.len() > 256
        || path.starts_with('/')
        || path.contains(['\\', ':', '%', '*', '?', '"', '<', '>', '|'])
        || path
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || path.split('/').any(|part| {
            let stem = part
                .split('.')
                .next()
                .unwrap_or_default()
                .trim_end()
                .to_ascii_uppercase();
            part.is_empty()
                || part.starts_with('.')
                || part.ends_with(['.', ' '])
                || matches!(
                    stem.as_str(),
                    "CON" | "PRN" | "NUL" | "AUX" | "CONIN$" | "CONOUT$"
                )
                || stem
                    .strip_prefix("COM")
                    .or_else(|| stem.strip_prefix("LPT"))
                    .is_some_and(|n| {
                        n.chars().count() == 1
                            && n.contains([
                                '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³',
                            ])
                    })
        })
    {
        return Err(DENIED);
    }
    let lower = path.to_ascii_lowercase();
    if [
        "secret",
        "credentials",
        "id_rsa",
        "password",
        "token",
        "keyring",
        "auth.json",
        "config.toml",
        "settings.json",
        "package.json",
        "cargo.toml",
        "build.rs",
        "node_modules/",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return Err(DENIED);
    }
    if !matches!(
        Path::new(&lower).extension().and_then(|e| e.to_str()),
        Some(
            "md" | "txt"
                | "rs"
                | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "py"
                | "go"
                | "html"
                | "css"
                | "json"
                | "yaml"
                | "toml"
                | "java"
                | "c"
                | "h"
                | "cpp"
        )
    ) {
        return Err(DENIED);
    }
    Ok(())
}
pub fn read(root: &Path, relative: &str) -> Result<String> {
    check_relative(relative)?;
    let file = open_under(root, &root.join(relative))?;
    let mut text = String::new();
    file.take(MAX_TEXT + 1)
        .read_to_string(&mut text)
        .map_err(|_| DENIED)?;
    if text.len() as u64 > MAX_TEXT || text.contains('\0') {
        return Err(DENIED);
    }
    Ok(text)
}
pub fn replace(root: &Path, relative: &str, expected: &str, next: &str) -> Result<()> {
    const STALE: &str = "文件内容已变化，请重新提交";
    if next.len() as u64 > MAX_TEXT
        || next.contains('\0')
        || hash(read(root, relative)?) != expected
    {
        return Err(STALE);
    }
    let path = root.join(relative);
    let parent = path.parent().ok_or(DENIED)?;
    let permissions = open_under(root, &path)?
        .metadata()
        .map_err(|_| DENIED)?
        .permissions();
    safe(parent)?;
    let mut stage = NamedTempFile::new_in(parent).map_err(|_| DENIED)?;
    // The staging file must be inside the granted directory and still be
    // the same private file before either writing data or replacing a path.
    check_stage(root, &stage)?;
    stage.write_all(next.as_bytes()).map_err(|_| DENIED)?;
    stage
        .as_file()
        .set_permissions(permissions)
        .map_err(|_| DENIED)?;
    stage.as_file().sync_all().map_err(|_| DENIED)?;
    if hash(read(root, relative)?) != expected {
        return Err(STALE);
    }
    check_stage(root, &stage)?;
    stage.persist(path).map_err(|_| DENIED)?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replacements_check_stage_identity_and_never_overwrite_a_stale_target() {
        let tmp = tempfile::tempdir().unwrap();
        let work = tmp.path().join("permitted");
        fs::create_dir(&work).unwrap();
        let root = canonical_root(&work).unwrap();
        let outside = NamedTempFile::new_in(tmp.path()).unwrap();
        assert!(check_stage(&root, &outside).is_err());
        let stage = NamedTempFile::new_in(&root).unwrap();
        assert!(check_stage(&root, &stage).is_ok());
        fs::hard_link(stage.path(), tmp.path().join("second")).unwrap();
        assert!(check_stage(&root, &stage).is_err());
        fs::write(root.join("note.md"), "before").unwrap();
        let expected = hash("before");
        replace(&root, "note.md", &expected, "after").unwrap();
        assert!(replace(&root, "note.md", &expected, "stale").is_err());
        assert_eq!(read(&root, "note.md").unwrap(), "after");
    }

    #[test]
    fn rejects_device_names_and_aliases_before_any_filesystem_lookup() {
        for raw in [
            "NUL.txt",
            "docs/con.md",
            "AUX .js",
            "com1/readme.md",
            "LPT².json",
            "a. /test.rs",
            "src/\u{202e}safe.py",
        ] {
            assert!(check_relative(raw).is_err(), "{raw}");
        }
        assert!(check_relative("company/comment.md").is_ok());
        let dir = tempfile::tempdir().unwrap();
        let root = canonical_root(dir.path()).unwrap();
        for name in ["x.txt", "y.txt"] {
            fs::write(root.join(name), "fixture").unwrap();
        }
        let file = open_under(&root, &root.join("x.txt")).unwrap();
        assert!(check_open_file(&file, &root.join("y.txt")).is_err());
    }
    #[test]
    fn traversals_secrets_reparse_and_hard_links_stay_out() {
        let tmp = tempfile::tempdir().unwrap();
        let work = tmp.path().join("permitted");
        fs::create_dir(&work).unwrap();
        let outside = tmp.path().join("file.txt");
        fs::write(&outside, b"outside").unwrap();
        let root = canonical_root(&work).unwrap();
        for bad in [
            "../file.txt",
            "..\\file.txt",
            "/file.txt",
            "C:/file.txt",
            "x:stream.txt",
            "a/../x.md",
            ".env.txt",
            ".git/hooks/hello.md",
            "secret.txt",
            "%2e%2e/file.txt",
        ] {
            assert!(read(&root, bad).is_err(), "{bad}")
        }
        fs::hard_link(&outside, root.join("hard.txt")).unwrap();
        assert!(read(&root, "hard.txt").is_err());
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("link.txt")).unwrap();
        #[cfg(windows)]
        {
            // Developer Mode is optional. Always exercise a real directory
            // reparse point as well as the unprivileged hard-link case.
            let external = tmp.path().join("external");
            fs::create_dir(&external).unwrap();
            fs::write(external.join("only.txt"), "outside").unwrap();
            let link = work.join("junction");
            let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
            let created=std::process::Command::new(powershell)
                .args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:ASTELUME_TEST_LINK -Target $env:ASTELUME_TEST_TARGET | Out-Null"])
                .env("ASTELUME_TEST_LINK",&link).env("ASTELUME_TEST_TARGET",&external).status().unwrap();
            assert!(created.success());
            assert!(link.join("only.txt").is_file());
            assert!(read(&root, "junction/only.txt").is_err());
            assert!(canonical_root(&link).is_err());
            match std::os::windows::fs::symlink_file(
                external.join("only.txt"),
                root.join("link.txt"),
            ) {
                Ok(()) => assert!(read(&root, "link.txt").is_err()),
                Err(e) => assert_eq!(e.raw_os_error(), Some(1314)),
            }
        }
        #[cfg(unix)]
        assert!(read(&root, "link.txt").is_err());
        assert_eq!(fs::read_to_string(outside).unwrap(), "outside");
    }
}
