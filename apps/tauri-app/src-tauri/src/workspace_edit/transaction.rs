//! Validate the entire set before staging. The durable journal precedes the first
//! replacement. A failed commit compensates in reverse order. An interrupted
//! journal remains discoverable after a fresh picker grant, even without Git.
use super::{Folders, Grant, Result, FAILED, STALE};
use crate::folders::{
    hold_directory, metadata, read_validated, text, validate_text, verify_handle,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;

const MAX_EDITS: usize = 64;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_JOURNAL: u64 = 32 * 1024 * 1024;
const INVALID: &str = "改动为空、重复、过大或包含不可用路径";
const SNAPSHOT: &str = "还原点无效或不可用";
const INTERRUPTED: &str = "操作中断，请检查工作区并从待恢复的快照回滚";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    path: String,
    #[serde(deserialize_with = "required_image")]
    expected_sha256: Option<String>,
    #[serde(deserialize_with = "required_image")]
    content: Option<String>,
}
// An explicit null means "absent". A missing field must not turn an incomplete
// IPC payload into a deletion or create a file without a pre-image assertion.
fn required_image<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<String>, D::Error> {
    Option::<String>::deserialize(input)
}
struct Change {
    path: String,
    before: Option<String>,
    after: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    path: String,
    original: Option<String>,
    updated_sha256: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    root_hash: String,
    files: Vec<Backup>,
    created_directories: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    snapshot_id: String,
    created_at: i64,
    files: usize,
    pending: bool,
    changes: Vec<(String, bool)>,
}
fn digest(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}
fn hash(value: &Option<String>) -> Option<String> {
    value.as_deref().map(digest)
}
fn root_key(grant: &Grant) -> String {
    format!(
        "{:x}",
        Sha256::digest(grant.root.as_os_str().as_encoded_bytes())
    )
}
fn directory(base: &Path, grant: &Grant) -> Result<(PathBuf, File)> {
    fs::create_dir_all(base).map_err(|_| SNAPSHOT)?;
    if !metadata(base)?.is_dir() {
        return Err(SNAPSHOT);
    }
    let base = base.canonicalize().map_err(|_| SNAPSHOT)?;
    if grant.root.starts_with(&base) {
        return Err(SNAPSHOT);
    }
    let _base = hold_directory(&base)?;
    let dir = base.join(root_key(grant));
    fs::create_dir_all(&dir).map_err(|_| SNAPSHOT)?;
    let held = hold_directory(&dir)?;
    Ok((dir, held))
}
fn parse_info(id: &str, pending: bool) -> Result<SnapshotInfo> {
    if id.len() > 144 {
        return Err(SNAPSHOT);
    }
    let mut parts = id.split('_');
    let timestamp = parts.next().ok_or(SNAPSHOT)?;
    let count = parts.next().ok_or(SNAPSHOT)?;
    let uuid = parts.next().ok_or(SNAPSHOT)?;
    let checksum = parts.next().ok_or(SNAPSHOT)?;
    if parts.next().is_some()
        || timestamp.len() != 13
        || !timestamp.bytes().all(|b| b.is_ascii_digit())
        || !count.bytes().all(|b| b.is_ascii_digit())
        || checksum.len() != 64
        || !checksum.bytes().all(|b| b.is_ascii_hexdigit())
        || Uuid::parse_str(uuid).map_err(|_| SNAPSHOT)?.to_string() != uuid
    {
        return Err(SNAPSHOT);
    }
    let files = count.parse().map_err(|_| SNAPSHOT)?;
    if !(1..=MAX_EDITS).contains(&files) {
        return Err(SNAPSHOT);
    }
    Ok(SnapshotInfo {
        snapshot_id: id.into(),
        created_at: timestamp.parse().map_err(|_| SNAPSHOT)?,
        files,
        pending,
        changes: Vec::new(),
    })
}
pub(super) fn list(grant: &Grant, base: &Path) -> Result<Vec<SnapshotInfo>> {
    let (directory, _hold) = directory(base, grant)?;
    let mut results = vec![];
    for file in fs::read_dir(directory).map_err(|_| SNAPSHOT)?.flatten() {
        let name = file.file_name();
        let Some((id, extension)) = name.to_str().and_then(|n| n.rsplit_once('.')) else {
            continue;
        };
        if !matches!(extension, "json" | "pending") || !file.file_type().is_ok_and(|t| t.is_file())
        {
            continue;
        }
        if let Ok(info) = parse_info(id, extension == "pending") {
            results.push(info);
        }
    }
    results.sort_unstable_by(|a, b| {
        b.pending
            .cmp(&a.pending)
            .then(b.created_at.cmp(&a.created_at))
    });
    results.truncate(100);
    Ok(results)
}

fn observed(grant: &Grant, relative: &str) -> Result<Option<String>> {
    if relative
        .split('/')
        .any(|part| part.eq_ignore_ascii_case(".gitignore"))
    {
        return Err(INVALID);
    }
    let path = grant.resolve(relative, true)?;
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(_) => {
            if !grant.files.contains(relative) || metadata(&path)?.permissions().readonly() {
                return Err(STALE);
            }
            Ok(Some(text(&path)?))
        }
        _ => Err(STALE),
    }
}
fn validate(changes: &[Change]) -> Result<()> {
    if changes.is_empty() || changes.len() > MAX_EDITS {
        return Err(INVALID);
    }
    let mut total = 0;
    let mut seen = HashSet::new();
    for change in changes {
        if change.before == change.after || !seen.insert(change.path.to_lowercase()) {
            return Err(INVALID);
        }
        for data in [&change.before, &change.after].into_iter().flatten() {
            validate_text(data)?;
            total += data.len();
            if total > MAX_BYTES {
                return Err(INVALID);
            }
        }
    }
    for path in &seen {
        if Path::new(path)
            .ancestors()
            .skip(1)
            .any(|p| p.to_str().is_some_and(|s| seen.contains(s)))
        {
            return Err(INVALID);
        }
    }
    Ok(())
}
struct Parents {
    held: Vec<File>,
    created: Vec<PathBuf>,
    retained: bool,
}
impl Drop for Parents {
    fn drop(&mut self) {
        self.held.clear();
        if !self.retained {
            for path in self.created.iter().rev() {
                let _ = fs::remove_dir(path);
            }
        }
    }
}
impl Parents {
    fn prepare(grant: &Grant, changes: &[Change]) -> Result<Self> {
        let mut parents = Self {
            held: vec![],
            created: vec![],
            retained: false,
        };
        let mut unique = HashSet::new();
        for change in changes {
            let target = grant.resolve(&change.path, true)?;
            let parent = target.parent().ok_or(INVALID)?;
            let mut dir = grant.root.clone();
            for part in parent.strip_prefix(&dir).map_err(|_| INVALID)?.iter() {
                dir.push(part);
                if !unique.insert(dir.clone()) {
                    continue;
                }
                if dir.symlink_metadata().is_err() {
                    fs::create_dir(&dir).map_err(|_| FAILED)?;
                    parents.created.push(dir.clone());
                }
                parents.held.push(hold_directory(&dir)?);
            }
            if grant.resolve(&change.path, false)? != target {
                return Err(STALE);
            }
        }
        Ok(parents)
    }
}
fn stage(path: &Path, bytes: &str, permissions: Option<fs::Permissions>) -> Result<NamedTempFile> {
    let mut temp = Builder::new()
        .prefix(".astelume-edit-")
        .tempfile_in(path.parent().ok_or(INVALID)?)
        .map_err(|_| FAILED)?;
    verify_handle(temp.path(), temp.as_file(), &metadata(temp.path())?)?;
    temp.write_all(bytes.as_bytes()).map_err(|_| FAILED)?;
    if let Some(mode) = permissions {
        temp.as_file().set_permissions(mode).map_err(|_| FAILED)?;
    }
    temp.as_file().sync_all().map_err(|_| FAILED)?;
    Ok(temp)
}
struct Step {
    path: PathBuf,
    forward: Option<NamedTempFile>,
    reverse: Option<NamedTempFile>,
}
fn stage_all(grant: &Grant, changes: &[Change]) -> Result<Vec<Step>> {
    changes
        .iter()
        .map(|change| {
            let path = grant.resolve(&change.path, false)?;
            let mode = change
                .before
                .as_ref()
                .map(|_| metadata(&path).map(|m| m.permissions()))
                .transpose()?;
            let prepare = |data: &String| stage(&path, data, mode.clone());
            Ok(Step {
                forward: change.after.as_ref().map(prepare).transpose()?,
                reverse: change.before.as_ref().map(prepare).transpose()?,
                path,
            })
        })
        .collect()
}

fn replace(
    grant: &Grant,
    relative: &str,
    path: &Path,
    expected: &Option<String>,
    next: &Option<String>,
    file: Option<NamedTempFile>,
) -> Result<()> {
    if grant.resolve(relative, false)? != path {
        return Err(STALE);
    }
    if let Some(staged) = &file {
        verify_handle(staged.path(), staged.as_file(), &metadata(staged.path())?)?;
        if Some(text(staged.path())?) != *next {
            return Err(STALE);
        }
    }
    match expected {
        Some(data) if text(path)? == *data => (),
        None if path
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) => {}
        _ => return Err(STALE),
    }
    match file {
        None => fs::remove_file(path).map_err(|_| FAILED)?,
        Some(file) if expected.is_none() => {
            file.persist_noclobber(path).map_err(|_| FAILED)?;
        }
        Some(file) => {
            file.persist(path).map_err(|_| FAILED)?;
        }
    }
    Ok(())
}
fn commit(
    grant: &Grant,
    changes: &[Change],
    steps: &mut [Step],
    mut check: impl FnMut(usize) -> Result<()>,
    finish: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let mut done = 0;
    let result = (|| {
        for (change, step) in changes.iter().zip(steps.iter_mut()) {
            check(done)?;
            replace(
                grant,
                &change.path,
                &step.path,
                &change.before,
                &change.after,
                step.forward.take(),
            )?;
            done += 1;
        }
        finish()
    })();
    if result.is_err() {
        let mut interrupted = false;
        for i in (0..done).rev() {
            let change = &changes[i];
            let step = &mut steps[i];
            if replace(
                grant,
                &change.path,
                &step.path,
                &change.after,
                &change.before,
                step.reverse.take(),
            )
            .is_err()
            {
                interrupted = true;
            }
        }
        if interrupted {
            return Err(INTERRUPTED);
        }
    }
    result
}

fn update(folders: &Folders, id: &str, info: &mut SnapshotInfo, changes: &[Change]) {
    info.changes = changes
        .iter()
        .map(|c| (c.path.clone(), c.after.is_some()))
        .collect();
    folders.refresh(id, &info.changes);
}
fn active(folders: &Folders, id: &str) -> Result<()> {
    if folders.active(id) {
        Ok(())
    } else {
        Err(STALE)
    }
}

pub(super) fn apply(
    folders: &Folders,
    id: &str,
    base: &Path,
    edits: Vec<Edit>,
) -> Result<SnapshotInfo> {
    if edits.is_empty() || edits.len() > MAX_EDITS {
        return Err(INVALID);
    }
    let grant = folders.workspace(id)?;
    let mut changes = Vec::new();
    for edit in edits {
        let before = observed(&grant, &edit.path)?;
        if hash(&before) != edit.expected_sha256 {
            return Err(STALE);
        }
        changes.push(Change {
            path: edit.path,
            before,
            after: edit.content,
        });
    }
    validate(&changes)?;
    let (directory, _hold) = directory(base, &grant)?;
    let mut parents = Parents::prepare(&grant, &changes)?;
    let mut steps = stage_all(&grant, &changes)?;
    let journal = Journal {
        root_hash: root_key(&grant),
        files: changes
            .iter()
            .map(|c| Backup {
                path: c.path.clone(),
                original: c.before.clone(),
                updated_sha256: hash(&c.after),
            })
            .collect(),
        created_directories: parents
            .created
            .iter()
            .map(|dir| {
                dir.strip_prefix(&grant.root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .map_err(|_| INVALID)
            })
            .collect::<Result<Vec<_>>>()?,
    };
    let bytes = serde_json::to_string(&journal).map_err(|_| SNAPSHOT)?;
    if bytes.len() as u64 > MAX_JOURNAL {
        return Err(SNAPSHOT);
    }
    let key = format!(
        "{}_{}_{}_{}",
        chrono::Utc::now().timestamp_millis(),
        changes.len(),
        Uuid::new_v4(),
        digest(&bytes)
    );
    let mut info = parse_info(&key, false)?;
    let pending = directory.join(format!("{key}.pending"));
    let saved = directory.join(format!("{key}.json"));
    stage(&pending, &bytes, None)?
        .persist_noclobber(&pending)
        .map_err(|_| SNAPSHOT)?;
    if let Err(error) = commit(
        &grant,
        &changes,
        &mut steps,
        |_| active(folders, id),
        || fs::rename(&pending, &saved).map_err(|_| SNAPSHOT),
    ) {
        if error != INTERRUPTED {
            let _ = fs::remove_file(&pending);
        }
        return Err(error);
    }
    parents.retained = true;
    update(folders, id, &mut info, &changes);
    Ok(info)
}

pub(super) fn rollback(
    folders: &Folders,
    id: &str,
    base: &Path,
    key: &str,
) -> Result<SnapshotInfo> {
    let mut info = parse_info(key, false)?;
    let grant = folders.workspace(id)?;
    let (directory, _hold) = directory(base, &grant)?;
    let pending = directory.join(format!("{key}.pending"));
    let saved = directory.join(format!("{key}.json"));
    info.pending = pending.symlink_metadata().is_ok();
    let bytes = read_validated(if info.pending { &pending } else { &saved }, MAX_JOURNAL)?;
    if key.rsplit('_').next() != Some(&digest(&bytes)) {
        return Err(SNAPSHOT);
    }
    let journal: Journal = serde_json::from_str(&bytes).map_err(|_| SNAPSHOT)?;
    if journal.files.len() != info.files || journal.root_hash != root_key(&grant) {
        return Err(SNAPSHOT);
    }
    let mut changes = Vec::new();
    for file in journal.files {
        let current = observed(&grant, &file.path)?;
        // A crash may have left some targets at either known image. Never
        // overwrite a third state, including edits made after a successful patch.
        if info.pending && current == file.original {
            continue;
        }
        if hash(&current) != file.updated_sha256 {
            return Err(STALE);
        }
        changes.push(Change {
            path: file.path,
            before: current,
            after: file.original,
        });
    }
    if !changes.is_empty() {
        validate(&changes)?;
        let mut parents = Parents::prepare(&grant, &changes)?;
        let mut steps = stage_all(&grant, &changes)?;
        if !info.pending {
            fs::rename(&saved, &pending).map_err(|_| SNAPSHOT)?;
        }
        if let Err(error) = commit(
            &grant,
            &changes,
            &mut steps,
            |_| active(folders, id),
            || fs::remove_file(&pending).map_err(|_| SNAPSHOT),
        ) {
            if !info.pending && error != INTERRUPTED {
                let _ = fs::rename(&pending, &saved);
            }
            return Err(error);
        }
        parents.retained = true;
        update(folders, id, &mut info, &changes);
    } else {
        fs::remove_file(&pending).map_err(|_| SNAPSHOT)?;
    }
    // Remove only empty directories originally created for this set of files.
    for name in journal.created_directories.iter().rev() {
        if changes
            .iter()
            .any(|c| c.path.starts_with(&format!("{name}/")))
        {
            if let Ok(path) = grant.resolve(name, false) {
                if metadata(&path).is_ok_and(|m| m.is_dir()) {
                    let _ = fs::remove_dir(path);
                }
            }
        }
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    #[test]
    fn explicit_nulls_only_for_create_or_delete() {
        assert!(serde_json::from_str::<Edit>(r#"{"path":"a","expectedSha256":null}"#).is_err());
        assert!(serde_json::from_str::<Edit>(r#"{"path":"a","content":"new"}"#).is_err());
        assert!(serde_json::from_str::<Edit>(
            r#"{"path":"a","expectedSha256":null,"content":"new"}"#
        )
        .is_ok());
    }
    struct Fixture {
        folders: Folders,
        id: String,
        root: TempDir,
        snap: TempDir,
    }
    impl Fixture {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            fs::write(root.path().join("a.txt"), "\u{feff}旧文本\r\nsecond").unwrap();
            fs::write(root.path().join("b.txt"), "B\n").unwrap();
            let folders = Folders::default();
            let id = folders.grant_mode(root.path(), true).unwrap().id;
            Self {
                folders,
                id,
                root,
                snap: tempfile::tempdir().unwrap(),
            }
        }
        fn edit(&self, name: &str, after: Option<&str>) -> Edit {
            Edit {
                path: name.into(),
                expected_sha256: fs::read_to_string(self.root.path().join(name))
                    .ok()
                    .as_deref()
                    .map(digest),
                content: after.map(String::from),
            }
        }
        fn apply(&self, edits: Vec<Edit>) -> Result<SnapshotInfo> {
            apply(&self.folders, &self.id, self.snap.path(), edits)
        }
        fn rollback(&self, key: &str) -> Result<SnapshotInfo> {
            rollback(&self.folders, &self.id, self.snap.path(), key)
        }
        fn grant(&self) -> Grant {
            self.folders.workspace(&self.id).unwrap()
        }
    }
    #[test]
    fn non_git_apply_restore_exact_bytes_create_and_delete_after_regrant() {
        let mut f = Fixture::new();
        let old = fs::read(f.root.path().join("a.txt")).unwrap();
        let info = f
            .apply(vec![
                f.edit("a.txt", Some("new\n")),
                f.edit("nested/new/task.md", Some("x")),
                f.edit("b.txt", None),
            ])
            .unwrap();
        assert_eq!(f.grant().read("a.txt").unwrap(), "new\n");
        assert_eq!(f.grant().read("nested/new/task.md").unwrap(), "x");
        assert!(!f.root.path().join("b.txt").exists());
        f.folders = Folders::default();
        f.id = f.folders.grant_mode(f.root.path(), true).unwrap().id;
        assert_eq!(
            list(&f.grant(), f.snap.path()).unwrap()[0].snapshot_id,
            info.snapshot_id
        );
        f.rollback(&info.snapshot_id).unwrap();
        assert_eq!(fs::read(f.root.path().join("a.txt")).unwrap(), old);
        assert_eq!(f.grant().read("b.txt").unwrap(), "B\n");
        assert!(!f.root.path().join("nested").exists());
        assert!(f.rollback(&info.snapshot_id).is_err());
        assert!(list(&f.grant(), f.snap.path()).unwrap().is_empty());
    }
    #[test]
    fn one_stale_preimage_or_postimage_aborts_entire_transaction() {
        let f = Fixture::new();
        let changes = vec![f.edit("a.txt", Some("new")), f.edit("b.txt", Some("new"))];
        fs::write(f.root.path().join("b.txt"), "modified").unwrap();
        assert_eq!(f.apply(changes).err(), Some(STALE));
        assert!(f.grant().read("a.txt").unwrap().contains("旧文本"));
        let info = f
            .apply(vec![
                f.edit("a.txt", Some("new")),
                f.edit("b.txt", Some("new")),
            ])
            .unwrap();
        fs::write(f.root.path().join("b.txt"), "new manual edit").unwrap();
        assert_eq!(f.rollback(&info.snapshot_id).err(), Some(STALE));
        assert_eq!(f.grant().read("a.txt").unwrap(), "new");
        assert_eq!(f.grant().read("b.txt").unwrap(), "new manual edit");
    }
    #[test]
    fn compensates_mid_commit_failures_in_reverse_and_protects_stages() {
        let f = Fixture::new();
        let grant = f.grant();
        let changes = ["a.txt", "b.txt"].map(|name| Change {
            path: name.into(),
            before: Some(grant.read(name).unwrap()),
            after: Some("after".into()),
        });
        let mut steps = stage_all(&grant, &changes).unwrap();
        let err = commit(
            &grant,
            &changes,
            &mut steps,
            |idx| {
                if idx == 1 {
                    assert_eq!(grant.read("a.txt").unwrap(), "after");
                    Err(STALE)
                } else {
                    Ok(())
                }
            },
            || Ok(()),
        );
        assert_eq!(err, Err(STALE));
        for c in &changes {
            assert_eq!(&Some(grant.read(&c.path).unwrap()), &c.before);
        }
        let mut steps = stage_all(&grant, &changes).unwrap();
        let alias = f.root.path().join("alias");
        fs::hard_link(steps[0].forward.as_ref().unwrap().path(), &alias).unwrap();
        assert!(commit(&grant, &changes, &mut steps, |_| Ok(()), || Ok(())).is_err());
        assert_eq!(Some(grant.read("a.txt").unwrap()), changes[0].before);
    }
    #[test]
    fn rejects_new_reparse_points_and_sensitive_picker_roots() {
        let f = Fixture::new();
        let external = tempfile::tempdir().unwrap();
        let secret = f.root.path().join(".ssh");
        fs::create_dir_all(&secret).unwrap();
        assert!(f.folders.grant_mode(&secret, true).is_err());
        let link = f.root.path().join("nested");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
            let status=std::process::Command::new(powershell)
                .creation_flags(0x08000000)
                .args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:ASTELUME_TEST_LINK -Target $env:ASTELUME_TEST_TARGET | Out-Null"])
                .env("ASTELUME_TEST_LINK",&link).env("ASTELUME_TEST_TARGET",external.path()).status().unwrap();
            assert!(status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(external.path(), &link).unwrap();
        assert!(link.is_dir());
        assert!(f
            .apply(vec![f.edit("nested/new.txt", Some("outside"))])
            .is_err());
        assert!(f.folders.grant_mode(&link, true).is_err());
        assert!(!external.path().join("new.txt").exists());
    }
    #[test]
    fn denies_traversal_aliases_ignored_files_duplicate_targets_and_hardlinks() {
        let f = Fixture::new();
        fs::write(f.root.path().join(".gitignore"), "ignored/\n*.log\n").unwrap();
        for name in [
            "../outside",
            "/a",
            "~/../b",
            "a/./b",
            "a//b",
            "a.txt:ads",
            "C:/file",
            "nul.txt",
            "COM1",
            "X. ",
            "b\\c",
            "ignored/new",
            "nested/x.log",
            ".git/config",
            "node_modules/x",
            ".env.dev",
            ".gitignore",
            "token.key",
            "nested/id_rsa",
        ] {
            let edit = Edit {
                path: name.into(),
                expected_sha256: None,
                content: Some("fail".into()),
            };
            assert!(f.apply(vec![edit]).is_err(), "{name}");
        }
        assert!(f
            .apply(vec![f.edit("new", Some("1")), f.edit("NEW", Some("2"))])
            .is_err());
        fs::hard_link(f.root.path().join("b.txt"), f.root.path().join("alias")).unwrap();
        assert!(f.apply(vec![f.edit("b.txt", Some("new"))]).is_err());
        assert!(f.rollback("../../bad").is_err());
        assert!(f.apply(vec![f.edit("a.txt", Some("\0"))]).is_err());
        assert!(f
            .apply(vec![f.edit("a.txt", Some(&"x".repeat(512 * 1024 + 1)))])
            .is_err());
    }
    #[test]
    fn interrupted_journal_can_recover_one_applied_file_and_one_unmodified_file() {
        let f = Fixture::new();
        let info = f
            .apply(vec![
                f.edit("a.txt", Some("new")),
                f.edit("b.txt", Some("new")),
            ])
            .unwrap();
        let (dir, _hold) = directory(f.snap.path(), &f.grant()).unwrap();
        let key = info.snapshot_id;
        fs::rename(
            dir.join(format!("{key}.json")),
            dir.join(format!("{key}.pending")),
        )
        .unwrap();
        fs::write(f.root.path().join("b.txt"), "B\n").unwrap();
        assert!(list(&f.grant(), f.snap.path()).unwrap()[0].pending);
        f.rollback(&key).unwrap();
        assert!(f.grant().read("a.txt").unwrap().contains("旧文本"));
        assert_eq!(f.grant().read("b.txt").unwrap(), "B\n");
    }
    #[test]
    fn scopes_to_root_and_rejects_modified_snapshots() {
        let f = Fixture::new();
        let other = Fixture::new();
        let key = f
            .apply(vec![f.edit("a.txt", Some("new"))])
            .unwrap()
            .snapshot_id;
        assert!(rollback(&other.folders, &other.id, f.snap.path(), &key).is_err());
        let (dir, _hold) = directory(f.snap.path(), &f.grant()).unwrap();
        fs::write(dir.join(format!("{key}.json")), "{}").unwrap();
        assert!(f.rollback(&key).is_err());
        assert_eq!(f.grant().read("a.txt").unwrap(), "new");
    }
}
