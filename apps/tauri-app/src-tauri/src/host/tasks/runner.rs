//! No command, environment, script, cwd or flags come from the device.
//! Only stdin carries the task and the single reviewed source file.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    process::{Command, Stdio},
    thread,
    time::Instant,
};
const FAILED: &str = "受限 Agent 执行失败，请核对主机上的程序版本和授权";
pub fn arguments(agent: &Agent) -> Result<Vec<String>> {
    let args: &[&str] = match agent {
        Agent::Codex => &[
            "--disable",
            "shell_tool",
            "--disable",
            "multi_agent",
            "exec",
            "--sandbox",
            "read-only",
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "--skip-git-repo-check",
            "--json",
            "-",
        ],
        Agent::Claude => &[
            "--bare",
            "--strict-mcp-config",
            "--tools",
            "",
            "--no-session-persistence",
            "--output-format",
            "json",
            "-p",
        ],
        Agent::Local => return Err(DENIED),
    };
    Ok(args.iter().map(|s| s.to_string()).collect())
}
fn verify(program: &Program) -> Result<File> {
    workspace::safe(&program.path)?;
    if !program.path.is_file() {
        return Err(DENIED);
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        if !program
            .path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        {
            return Err(DENIED);
        }
        options.share_mode(1);
    }
    let mut file = options.open(&program.path).map_err(|_| DENIED)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest).map_err(|_| DENIED)?;
    if !format!("{:x}", digest.finalize()).eq_ignore_ascii_case(&program.sha256) {
        return Err(DENIED);
    }
    Ok(file)
}
pub(super) fn verify_program(intent: &Intent, config: &Config) -> Result<()> {
    let program = match intent.agent {
        Agent::Codex => config.codex.as_ref(),
        Agent::Claude => config.claude.as_ref(),
        Agent::Local => None,
    }
    .ok_or(DENIED)?;
    if payload(&program)? != payload(&intent.program)?
        || arguments(&intent.agent)? != intent.arguments
    {
        return Err(STALE);
    }
    verify(program).map(drop)
}

fn answer(agent: &Agent, raw: &[u8]) -> Result<String> {
    let text = std::str::from_utf8(raw).map_err(|_| FAILED)?;
    let result = match agent {
        Agent::Codex => text
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find_map(|value| {
                if value["type"] != "item.completed" || value["item"]["type"] != "agent_message" {
                    return None;
                }
                value["item"]["text"].as_str().map(str::to_owned)
            }),
        Agent::Claude => serde_json::from_str::<serde_json::Value>(text)
            .ok()
            .and_then(|v| {
                if v["is_error"] == true {
                    return None;
                }
                v["result"].as_str().map(str::to_owned)
            }),
        _ => None,
    };
    result.filter(|s| s.len() <= 65536).ok_or(FAILED)
}

pub(super) fn stdin_payload(intent: &Intent, text: &str) -> Result<Vec<u8>> {
    let output = if intent.mode == Mode::WorkspaceWrite {
        r#"Respond ONLY with JSON {"replacement":"...full updated UTF-8 file..."}."#
    } else {
        "Respond with a short read-only analysis."
    };
    payload(&serde_json::json!({
        "instruction":format!("Do not use tools. Only use the supplied text as input. {output}"),
        "task":intent.description,"file":intent.path,"content":text
    }))
}

pub(super) fn run(intent: &Intent, text: &str, cancel: Arc<AtomicBool>) -> Result<String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已停止");
    }
    let program = intent.program.as_ref().ok_or(DENIED)?;
    let _lock = verify(program)?;
    let input = stdin_payload(intent, text)?;
    if workspace::read(&intent.canonical_root, &intent.path)? != text
        || intent.stdin_sha256.as_deref() != Some(hash(&input).as_str())
    {
        return Err(STALE);
    }
    // Keep discovery of project-local hooks, config, binaries and credentials out
    // of the agent's working directory. Only this one approved text enters stdin.
    let scratch = tempfile::Builder::new()
        .prefix("astelume-agent-")
        .tempdir()
        .map_err(|_| FAILED)?;
    workspace::safe(scratch.path())?;
    let mut command = Command::new(&program.path);
    command
        .env_clear()
        .args(&intent.arguments)
        .current_dir(scratch.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "LANG",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    // Only explicitly scoped host credentials can enter the corresponding
    // approved CLI. Never forward a gateway profile or arbitrary parent secrets.
    let (source, target) = match intent.agent {
        Agent::Claude => ("ASTELUME_REMOTE_CLAUDE_API_KEY", "ANTHROPIC_API_KEY"),
        Agent::Codex => ("ASTELUME_REMOTE_CODEX_API_KEY", "CODEX_API_KEY"),
        Agent::Local => return Err(DENIED),
    };
    if let Some(value) = (!cfg!(test))
        .then(|| std::env::var_os(source))
        .flatten()
        .filter(|v| !v.is_empty())
    {
        command.env(target, value);
    } else if intent.agent == Agent::Claude {
        return Err("Claude Code 受限模式需要在主机上提供专用授权");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("已停止");
    }
    let mut child = command.spawn().map_err(|_| FAILED)?;
    let job = crate::job::Job::attach(&child).map_err(|_| {
        let _ = child.kill();
        let _ = child.wait();
        FAILED
    })?;
    let mut stdin = child.stdin.take().ok_or(FAILED)?;
    let stdout = child.stdout.take().ok_or(FAILED)?;
    thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if stdout.take(1024 * 1024 + 1).read_to_end(&mut bytes).is_ok()
            && bytes.len() <= 1024 * 1024
        {
            let _ = tx.send(bytes);
        }
    });
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if cancel.load(Ordering::SeqCst) || Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("任务已停止或超时");
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err(FAILED),
            Ok(None) => thread::sleep(Duration::from_millis(70)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED);
            }
        }
    }
    drop(job);
    answer(
        &intent.agent,
        &rx.recv_timeout(Duration::from_secs(2))
            .map_err(|_| FAILED)?,
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accepts_final_structured_results() {
        let stdout =
            br#"{"type":"item.completed","item":{"type":"command_execution","text":"private"}}
{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}
{"type":"turn.completed"}"#;
        assert_eq!(answer(&Agent::Codex, stdout).unwrap(), "answer");
        assert_eq!(
            answer(
                &Agent::Claude,
                br#"{"type":"result","result":"reply","is_error":false}"#
            )
            .unwrap(),
            "reply"
        );
        assert!(answer(&Agent::Claude, br#"{"result":"secret","is_error":true}"#).is_err());
        assert!(arguments(&Agent::Codex)
            .unwrap()
            .contains(&"read-only".to_string()));
        assert!(arguments(&Agent::Claude)
            .unwrap()
            .windows(2)
            .any(|a| a == ["--tools", ""]));
    }
}
