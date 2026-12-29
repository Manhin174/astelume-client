use super::{store::Store, workspace};
use crate::wire::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub struct Cursor {
    pub session: Session,
    offset: u64,
    prefix: String,
    #[serde(default)]
    skipping: bool,
}
const MAX_LINE: u64 = 256 * 1024;

// Never echo the original command or its parameters. Labels come only
// from the fixed allowlist, even if a transcript contains secret strings.
fn command_family(input: &Value) -> &'static str {
    let first = input
        .as_str()
        .and_then(|s| s.split_whitespace().next())
        .or_else(|| input.as_array()?.first()?.as_str())
        .unwrap_or("");
    match first {
        "git" => "Git",
        "cargo" | "rustc" => "Rust",
        "node" | "npm" | "pnpm" | "yarn" => "Node.js",
        "python" | "python3" => "Python",
        "bash" | "sh" | "zsh" => "Shell",
        "powershell" | "pwsh" => "PowerShell",
        _ => "本机命令",
    }
}
fn summaries(value: &Value) -> Vec<(&'static str, String)> {
    let tools: Vec<_> = value["message"]["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "tool_use")
        .take(64)
        .map(|tool| match tool["name"].as_str() {
            Some("Edit" | "Write" | "MultiEdit") => ("diff", "Claude Code 提议文件变更".into()),
            Some("Bash") => (
                "command",
                format!(
                    "Claude Code · {} · 参数已隐藏",
                    command_family(&tool["input"]["command"])
                ),
            ),
            Some("Read" | "Grep" | "Glob") => ("step", "Claude Code 读取或检索文件".into()),
            _ => ("step", "Claude Code 工具步骤".into()),
        })
        .collect();
    if !tools.is_empty() {
        tools
    } else {
        summarize(value).into_iter().collect()
    }
}

fn summarize(value: &Value) -> Option<(&'static str, String)> {
    let kind = value["type"].as_str()?;
    let item = match kind {
        "response_item" | "event_msg" => &value["payload"],
        "item.started" | "item.completed" => &value["item"],
        _ => value,
    };
    let name = item["type"].as_str().unwrap_or(kind);
    Some(match name {
        "session_meta" | "thread.started" | "turn.started" | "task_started" | "system" => {
            ("status", "会话或任务已启动".into())
        }
        "turn.completed" | "task_complete" | "result" => ("status", "任务结束".into()),
        "turn.failed" | "error" => ("status", "任务失败".into()),
        "command_execution" | "exec_command_begin" | "exec_command_end" => {
            let code = item["exit_code"]
                .as_i64()
                .map(|c| format!(" · 退出码 {c}"))
                .unwrap_or_default();
            (
                "command",
                format!("{} · 参数已隐藏{code}", command_family(&item["command"])),
            )
        }
        "function_call" if item["name"] == "exec_command" || item["name"] == "shell" => {
            ("command", "命令请求 · 参数已隐藏".into())
        }
        "custom_tool_call" if item["name"] == "apply_patch" => ("diff", "补丁请求".into()),
        "file_change" | "patch_apply_end" | "turn_diff" => {
            let count = item["changes"]
                .as_array()
                .map(Vec::len)
                .or_else(|| item["changes"].as_object().map(|m| m.len()));
            (
                "diff",
                count
                    .map(|c| format!("涉及 {c} 个文件"))
                    .unwrap_or_else(|| "文件差异已更新".into()),
            )
        }
        "assistant" | "agent_message" | "message" => ("step", "助手更新了会话".into()),
        "reasoning"
        | "agent_reasoning"
        | "function_call"
        | "tool_result"
        | "tool_use"
        | "agent_message_delta" => ("step", "进度更新".into()),
        "user" => ("step", "收到用户输入".into()),
        _ => return None,
    })
}
fn inspect(store: &Store, root: &Path, workspace: &str, agent: Agent, path: PathBuf) -> Result<()> {
    let file = workspace::open_under(root, &path)?;
    let len = file.metadata().map_err(|_| DENIED)?.len();
    if len == 0 {
        return Ok(());
    }
    let id = hash(path.to_string_lossy().as_bytes())[..24].to_owned();
    let mut reader = BufReader::new(file);
    let mut first = Vec::new();
    reader
        .by_ref()
        .take(MAX_LINE + 1)
        .read_until(b'\n', &mut first)
        .map_err(|_| DENIED)?;
    if first.len() as u64 <= MAX_LINE && first.last() != Some(&b'\n') {
        return Ok(());
    }
    let prefix = hash(first);
    let mut cursor = match store.get::<Cursor>("session", &id)? {
        Some(c) if c.prefix == prefix && c.offset <= len => c,
        _ => Cursor {
            offset: 0,
            skipping: false,
            prefix,
            session: Session {
                id: id.clone(),
                agent,
                workspace: workspace.into(),
                updated_at: now(),
            },
        },
    };
    if cursor.offset == len {
        return Ok(());
    }
    reader
        .seek(SeekFrom::Start(cursor.offset))
        .map_err(|_| DENIED)?;
    for _ in 0..128 {
        let mut line = Vec::new();
        let size = reader
            .by_ref()
            .take(MAX_LINE + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| DENIED)?;
        let complete = line.last() == Some(&b'\n');
        if size == 0 || (!complete && size as u64 <= MAX_LINE && !cursor.skipping) {
            break;
        }
        let offset = cursor.offset;
        cursor.offset += size as u64;
        if cursor.skipping || size as u64 > MAX_LINE {
            if !cursor.skipping {
                let source = hash(payload(&(&id, &cursor.prefix, offset, "oversized"))?);
                store.event(&source, &id, "status", "已跳过超过 256 KiB 的记录")?;
            }
            cursor.skipping = !complete;
            continue;
        }
        let Ok(value) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(cwd) = value["cwd"]
            .as_str()
            .or_else(|| value["payload"]["cwd"].as_str())
        {
            // Never dereference a path supplied by an imported transcript.
            let cwd = Path::new(cwd);
            let canonical = root.to_string_lossy();
            let plain = Path::new(canonical.strip_prefix(r"\\?\").unwrap_or(&canonical));
            if !(cwd.starts_with(root) || cwd.starts_with(plain))
                || cwd
                    .components()
                    .any(|c| c == std::path::Component::ParentDir)
            {
                return Err(DENIED);
            }
        }
        let digest = hash(&line);
        for (index, (kind, text)) in summaries(&value).into_iter().enumerate() {
            let source = hash(payload(&(&id, &cursor.prefix, offset, &digest, index))?);
            store.event(&source, &id, kind, &text)?;
            cursor.session.updated_at = now();
        }
    }
    if cursor.offset > 0 {
        store.put("session", &id, &cursor)?;
    }
    Ok(())
}
pub fn scan(store: &Store, root: &Path, id: &str) {
    for (agent, relative) in [
        (Agent::Codex, ".codex/sessions"),
        (Agent::Claude, ".claude/projects"),
    ] {
        let mut stack = vec![(root.join(relative), 0)];
        let mut budget = 1024;
        while let Some((folder, depth)) = stack.pop() {
            if budget == 0 {
                break;
            }
            if workspace::safe(&folder).is_err()
                || !folder.canonicalize().is_ok_and(|p| p.starts_with(root))
            {
                continue;
            }
            let Ok(entries) = fs::read_dir(folder) else {
                continue;
            };
            for entry in entries.flatten().take(budget) {
                budget -= 1;
                let path = entry.path();
                if workspace::safe(&path).is_err() {
                    continue;
                }
                if depth < 5 && path.is_dir() {
                    stack.push((path, depth + 1))
                } else if path.extension().is_some_and(|s| s == "jsonl") {
                    let _ = inspect(store, root, id, agent.clone(), path);
                }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn oversized_line_does_not_hide_subsequent_tool_steps_or_replay_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let root = workspace::canonical_root(dir.path()).unwrap();
        let db = root.join("observation.sqlite");
        let store = Store::open(&db, &[5; 32]).unwrap();
        let folder = root.join(".claude/projects");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("session.jsonl");
        fs::write(&path, vec![b'x'; MAX_LINE as usize + 140]).unwrap();
        scan(&store, &root, "w");
        let mut log = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let tools = serde_json::json!({"type":"assistant","message":{"content":[
            {"type":"tool_use","name":"Bash","input":{"command":"git status hidden-argument"}},
            {"type":"tool_use","name":"Edit"}
        ]}});
        writeln!(log, "end\n{tools}").unwrap();
        drop(log);
        drop(store);
        let store = Store::open(&db, &[5; 32]).unwrap();
        scan(&store, &root, "w");
        scan(&store, &root, "w");
        let events = store.events(0).unwrap();
        assert_eq!(events.len(), 3);
        assert!(
            events[1].summary.contains("Git") && !events[1].summary.contains("hidden-argument")
        );
        assert_eq!(events[2].kind, "diff");
    }
    #[test]
    fn two_transcript_formats_resume_after_partial_line_without_replay_or_plaintext() {
        let dir = tempfile::tempdir().unwrap();
        let root = workspace::canonical_root(dir.path()).unwrap();
        let store = Store::open(&root.join("state.sqlite"), &[1; 32]).unwrap();
        let a = root.join(".codex/sessions/2026");
        let b = root.join(".claude/projects/p");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let file = a.join("a.jsonl");
        fs::write(&file,"{\"type\":\"item.completed\",\"item\":{\"type\":\"command_execution\",\"command\":\"fixture-sensitive\"}}\n{\"type\":\"turn.").unwrap();
        fs::write(b.join("c.jsonl"),"{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Edit\"}]}}\n").unwrap();
        scan(&store, &root, "w");
        let first = store.events(0).unwrap();
        assert_eq!(first.len(), 2);
        assert_eq!(first[0].kind, "command");
        assert_eq!(first[1].kind, "diff");
        assert!(!String::from_utf8(payload(&first).unwrap())
            .unwrap()
            .contains("fixture-sensitive"));
        fs::OpenOptions::new()
            .append(true)
            .open(file)
            .unwrap()
            .write_all(b"completed\"}\n")
            .unwrap();
        scan(&store, &root, "w");
        scan(&store, &root, "w");
        let delta = store.events(2).unwrap();
        assert_eq!(delta.len(), 1);
        assert_eq!(delta[0].seq, 3);
        assert_eq!(store.list::<Cursor>("session").unwrap().len(), 2);
    }
}
