//! Native workspaces are opt-in picker grants, separate from read-only attachments.
//! Never accept a workspace root, snapshot path or command string from the webview.
mod checks;
mod transaction;
use crate::{
    backups::Result,
    folders::{Folders, Grant},
};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
use tokio::task::spawn_blocking;
use transaction::{Edit, SnapshotInfo};

const FAILED: &str = "工作区操作失败，请检查目录授权和文件权限";
const BUSY: &str = "工作区正在执行其他操作";
const APPROVAL: &str = "需要明确批准本次操作";
const STALE: &str = "文件内容或权限已变化，请重新审阅差异";

#[derive(Clone)]
pub struct Workspace {
    snapshots: PathBuf,
    operation: Arc<Mutex<()>>,
    checks: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}
impl Workspace {
    pub fn new(snapshots: PathBuf) -> Self {
        Self {
            snapshots,
            operation: Default::default(),
            checks: Default::default(),
        }
    }
    fn exclusive<T>(&self, action: impl FnOnce() -> Result<T>) -> Result<T> {
        let _guard = self.operation.try_lock().map_err(|_| BUSY)?;
        action()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Search {
    query: String,
    regex: bool,
    case_sensitive: bool,
}
#[derive(Serialize)]
pub struct Hit {
    path: String,
    line: usize,
    column: usize,
    preview: String,
}
#[derive(Serialize)]
pub struct SearchResult {
    hits: Vec<Hit>,
    truncated: bool,
    scanned: usize,
}
fn search(grant: &Grant, query: Search) -> Result<SearchResult> {
    const MAX_MATCHES: usize = 200;
    const MAX_BYTES: usize = 32 * 1024 * 1024;
    const INVALID: &str = "搜索为空、过长或正则表达式无效";
    if query.query.trim().is_empty() || query.query.len() > 512 {
        return Err(INVALID);
    }
    let pattern = if query.regex {
        query.query
    } else {
        regex::escape(&query.query)
    };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!query.case_sensitive)
        .size_limit(1024 * 1024)
        .dfa_size_limit(1024 * 1024)
        .nest_limit(32)
        .build()
        .map_err(|_| INVALID)?;
    let mut result = SearchResult {
        hits: vec![],
        truncated: false,
        scanned: 0,
    };
    let mut bytes = 0;
    let start = Instant::now();
    'files: for path in &grant.files {
        if bytes >= MAX_BYTES || start.elapsed() > Duration::from_secs(8) {
            result.truncated = true;
            break;
        }
        let Ok(text) = grant.read(path) else {
            continue;
        };
        bytes += text.len();
        if bytes > MAX_BYTES {
            result.truncated = true;
            break;
        }
        result.scanned += 1;
        let mut private = false;
        for (idx, line) in text.lines().enumerate() {
            if idx % 100 == 0 && start.elapsed() > Duration::from_secs(8) {
                result.truncated = true;
                break 'files;
            }
            if checks::sensitive(line, &mut private) {
                continue;
            }
            if let Some(found) = re.find(line) {
                let column = line[..found.start()].chars().count();
                let preview = line
                    .chars()
                    .skip(column.saturating_sub(90))
                    .take(320)
                    .collect();
                result.hits.push(Hit {
                    path: path.clone(),
                    line: idx + 1,
                    column: column + 1,
                    preview,
                });
                if result.hits.len() == MAX_MATCHES {
                    result.truncated = true;
                    break 'files;
                }
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn astelume_workspace_search(
    id: String,
    search_options: Search,
    folders: State<'_, Folders>,
) -> Result<SearchResult> {
    let grant = folders.workspace(&id)?;
    spawn_blocking(move || search(&grant, search_options))
        .await
        .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn astelume_workspace_apply_patch(
    id: String,
    edits: Vec<Edit>,
    approved: bool,
    folders: State<'_, Folders>,
    state: State<'_, Workspace>,
) -> Result<SnapshotInfo> {
    if !approved {
        return Err(APPROVAL);
    }
    let state = state.inner().clone();
    let folders = folders.inner().clone();
    spawn_blocking(move || {
        state.exclusive(|| transaction::apply(&folders, &id, &state.snapshots, edits))
    })
    .await
    .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn astelume_workspace_snapshots(
    id: String,
    folders: State<'_, Folders>,
    state: State<'_, Workspace>,
) -> Result<Vec<SnapshotInfo>> {
    let grant = folders.workspace(&id)?;
    let state = state.inner().clone();
    spawn_blocking(move || state.exclusive(|| transaction::list(&grant, &state.snapshots)))
        .await
        .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn astelume_workspace_rollback(
    id: String,
    snapshot_id: String,
    approved: bool,
    folders: State<'_, Folders>,
    state: State<'_, Workspace>,
) -> Result<SnapshotInfo> {
    if !approved {
        return Err(APPROVAL);
    }
    let state = state.inner().clone();
    let folders = folders.inner().clone();
    spawn_blocking(move || {
        state.exclusive(|| transaction::rollback(&folders, &id, &state.snapshots, &snapshot_id))
    })
    .await
    .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn astelume_workspace_run_check(
    id: String,
    request: checks::CheckRequest,
    output: Channel<checks::CheckLine>,
    folders: State<'_, Folders>,
    state: State<'_, Workspace>,
) -> Result<checks::CheckOutcome> {
    let grant = folders.workspace(&id)?;
    let state = state.inner().clone();
    let folders = folders.inner().clone();
    let run_id = request.run_id.clone();
    let cancel = state.reserve(&run_id)?;
    let runner = state.clone();
    let result = spawn_blocking(move || {
        runner.exclusive(|| {
            checks::run(
                &grant,
                request,
                || cancel.load(Ordering::SeqCst) || !folders.active(&id),
                |line| output.send(line).is_ok(),
            )
        })
    })
    .await;
    state.checks.lock().map_err(|_| FAILED)?.remove(&run_id);
    result.map_err(|_| FAILED)?
}

impl Workspace {
    fn reserve(&self, run_id: &str) -> Result<Arc<AtomicBool>> {
        uuid::Uuid::parse_str(run_id).map_err(|_| FAILED)?;
        let mut checks = self.checks.lock().map_err(|_| FAILED)?;
        if !checks.is_empty() {
            return Err(BUSY);
        }
        let flag = Arc::new(AtomicBool::new(false));
        checks.insert(run_id.to_string(), flag.clone());
        Ok(flag)
    }
    fn cancel(&self, run_id: &str) -> Result<()> {
        if let Some(cancel) = self.checks.lock().map_err(|_| FAILED)?.get(run_id) {
            cancel.store(true, Ordering::SeqCst);
        }
        Ok(())
    }
}
#[tauri::command]
pub async fn astelume_workspace_cancel_check(
    run_id: String,
    state: State<'_, Workspace>,
) -> Result<()> {
    state.cancel(&run_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn workspace_requires_explicit_distinct_grant_and_rechecks_ignores() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("foo.txt"), "one\nTest 123\npassword=test\n").unwrap();
        fs::write(dir.path().join(".env"), "Test 654").unwrap();
        fs::write(dir.path().join("other.md"), "Test 987").unwrap();
        let folders = Folders::default();
        assert!(folders
            .workspace(&folders.grant_mode(dir.path(), false).unwrap().id)
            .is_err());
        let id = folders.grant_mode(dir.path(), true).unwrap().id;
        fs::write(dir.path().join(".gitignore"), "other.md\n").unwrap();
        let grant = folders.workspace(&id).unwrap();
        let options = |query: &str, regex| Search {
            query: query.into(),
            regex,
            case_sensitive: false,
        };
        for q in [options(r"test \d+", true), options("test", false)] {
            let result = search(&grant, q).unwrap();
            assert_eq!(result.hits.len(), 1);
            assert_eq!(result.hits[0].line, 2);
            assert_eq!(result.hits[0].path, "foo.txt");
        }
        assert!(search(&grant, options("(", true)).is_err());
        fs::write(dir.path().join("foo.txt"), "test\n".repeat(500)).unwrap();
        let result = search(&grant, options("test", false)).unwrap();
        assert!(result.truncated && result.hits.len() == 200);
    }
    #[test]
    fn cancellation_is_bound_to_a_single_active_run() {
        let state = Workspace::new(PathBuf::new());
        let key = uuid::Uuid::new_v4().to_string();
        let stop = state.reserve(&key).unwrap();
        assert!(state.reserve(&key).is_err());
        state.cancel("other").unwrap();
        assert!(!stop.load(Ordering::SeqCst));
        state.cancel(&key).unwrap();
        assert!(stop.load(Ordering::SeqCst));
    }
}
