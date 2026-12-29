//! One approved argv per invocation. No command-line interpreter, PATH lookup
//! in the repository or inherited provider environment. Build/test runners can
//! execute project code, so the main window must approve each run separately.
use super::{Grant, Result, APPROVAL, FAILED};
use crate::job::Job;
use serde::{Deserialize, Serialize};
use std::{
    env,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, LazyLock},
    thread,
    time::{Duration, Instant},
};

const CAP: usize = 128 * 1024;
const REJECTED: &str = "只支持单条验证命令及受限参数，最长 60 秒";
const MISSING: &str = "未找到可信的验证程序，请检查系统 PATH";
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckRequest {
    pub(super) run_id: String,
    argv: Vec<String>,
    timeout_seconds: u32,
    approved: bool,
}
#[derive(Serialize)]
pub struct CheckLine {
    stream: &'static str,
    text: String,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CheckOutcome {
    exit_code: Option<i32>,
    timed_out: bool,
    cancelled: bool,
    truncated: bool,
    elapsed_ms: u64,
}

pub(super) fn sensitive(line: &str, private: &mut bool) -> bool {
    static SENSITIVE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(concat!(
        r#"(?i)authorization|bearer\s|basic\s+\S|cookie|(?:api[-_ ]?)?key["']?\s*[:=]|token["']?\s*[:=]|secret|pass(?:word|wd)|"#,
        r#"astsync_|sk-[\w-]{3,}|gh[pousr]_|github_pat_|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.|https?://\S*[?@]|"#,
        r#"x-auth-session|(?:token|password)\s+\S+|BEGIN [A-Z ]*PRIVATE KEY|[A-Za-z0-9+/=_-]{48,}"#
    )).expect("valid credential pattern")
    });
    let before = *private;
    if line.contains("BEGIN ") && line.contains("PRIVATE KEY") {
        *private = true;
    }
    if line.contains("END ") && line.contains("PRIVATE KEY") {
        *private = false;
    }
    before || *private || SENSITIVE.is_match(line)
}
fn validate(request: &CheckRequest) -> Result<()> {
    if !request.approved {
        return Err(APPROVAL);
    }
    if !(1..=60).contains(&request.timeout_seconds)
        || request.argv.len() > 16
        || request.argv.iter().any(|a| {
            a.is_empty()
                || a.len() > 128
                || !a
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_:./".contains(&b))
        })
    {
        return Err(REJECTED);
    }
    let words: Vec<_> = request.argv.iter().map(String::as_str).collect();
    let ok = match words.as_slice() {
        ["node" | "npm" | "rustc" | "cargo" | "python" | "python3" | "git" | "dotnet", "--version"] => {
            true
        }
        ["node", "--test"] | ["npm", "test"] | ["git", "diff", "--check"] => true,
        ["npm", "run", name] => {
            name.split(':').next().is_some_and(|s| {
                matches!(
                    s,
                    "test" | "lint" | "typecheck" | "check" | "build" | "verify" | "format"
                )
            }) && !name.contains(['/', '.'])
        }
        ["cargo", "test" | "check" | "clippy", flags @ ..] => flags.iter().all(|f| {
            matches!(
                *f,
                "--offline"
                    | "--locked"
                    | "--workspace"
                    | "--lib"
                    | "--all-targets"
                    | "--all-features"
                    | "--quiet"
            )
        }),
        ["cargo", "fmt", "--", "--check"] | ["cargo", "fmt", "--check"] => true,
        ["go", "test" | "vet"] | ["go", "test" | "vet", "./..."] | ["go", "version"] => true,
        ["python" | "python3", "-m", "pytest" | "unittest"]
        | ["python" | "python3", "-m", "pytest", "-q"] => true,
        ["dotnet", "test" | "build"] => true,
        _ => false,
    };
    if !ok {
        return Err(REJECTED);
    }
    Ok(())
}
fn executable(root: &Path, name: &str) -> Result<PathBuf> {
    let exe = format!("{name}{}", env::consts::EXE_SUFFIX);
    let path = env::var_os("PATH").ok_or(MISSING)?;
    for dir in env::split_paths(&path).filter(|d| d.is_absolute()) {
        #[cfg(windows)]
        if !matches!(dir.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::VerbatimDisk(_)|std::path::Prefix::Disk(_)))
        {
            continue;
        }
        let Ok(candidate) = dir.join(&exe).canonicalize() else {
            continue;
        };
        if candidate.starts_with(root) || !candidate.is_file() {
            continue;
        }
        #[cfg(windows)]
        if candidate
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("exe"))
        {
            continue;
        }
        return Ok(candidate);
    }
    Err(MISSING)
}
fn command(grant: &Grant, request: &CheckRequest) -> Result<Command> {
    validate(request)?;
    grant.verify()?;
    let name = request.argv[0].as_str();
    // On Windows npm is a .cmd shim. Invoke the trusted Node runtime directly.
    let npm = cfg!(windows) && name == "npm";
    let program = executable(&grant.root, if npm { "node" } else { name })?;
    let mut cmd = Command::new(&program);
    if npm {
        let cli = program
            .parent()
            .ok_or(MISSING)?
            .join("node_modules/npm/bin/npm-cli.js")
            .canonicalize()
            .map_err(|_| MISSING)?;
        if !cli.is_file() || cli.starts_with(&grant.root) {
            return Err(MISSING);
        }
        cmd.arg(cli);
    }
    cmd.args(&request.argv[1..])
        .current_dir(&grant.root)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for key in [
        "SystemRoot",
        "WINDIR",
        "PATH",
        "PATHEXT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "ProgramFiles",
        "LANG",
        "CARGO_HOME",
        "RUSTUP_HOME",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd.env("CI", "true")
        .env("NO_COLOR", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("npm_config_update_notifier", "false")
        .env("npm_config_audit", "false")
        .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }
    Ok(cmd)
}

#[cfg(windows)]
fn resume(pid: u32) -> Result<()> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Diagnostics::ToolHelp::*,
            Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
        },
    };
    // SAFETY: the child was created suspended and has exactly one primary
    // thread. The snapshot and thread handles are released by OwnedHandle.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(FAILED);
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut info = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut ok = Thread32First(snapshot.as_raw_handle(), &mut info);
        while ok != 0 {
            if info.th32OwnerProcessID == pid {
                let raw = OpenThread(THREAD_SUSPEND_RESUME, 0, info.th32ThreadID);
                if raw.is_null() {
                    return Err(FAILED);
                }
                let handle = OwnedHandle::from_raw_handle(raw);
                if ResumeThread(handle.as_raw_handle()) == 1 {
                    return Ok(());
                }
                return Err(FAILED);
            }
            ok = Thread32Next(snapshot.as_raw_handle(), &mut info);
        }
    }
    Err(FAILED)
}

struct Event {
    line: CheckLine,
    bytes: usize,
}
fn pump(pipe: impl Read + Send + 'static, stream: &'static str, send: mpsc::SyncSender<Event>) {
    thread::spawn(move || {
        let mut input = BufReader::new(pipe.take((CAP + 1) as u64));
        let mut private = false;
        let mut line = Vec::new();
        while let Ok(bytes) = input.read_until(b'\n', &mut line) {
            if bytes == 0 {
                break;
            }
            let clean: String = String::from_utf8_lossy(&line)
                .chars()
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
                .collect();
            let text = if sensitive(&clean, &mut private) {
                "[已脱敏]\n".to_owned()
            } else {
                clean
            };
            if send
                .send(Event {
                    line: CheckLine { stream, text },
                    bytes,
                })
                .is_err()
            {
                break;
            }
            line.clear();
        }
    });
}
pub(super) fn run(
    grant: &Grant,
    request: CheckRequest,
    cancelled: impl Fn() -> bool,
    mut output: impl FnMut(CheckLine) -> bool,
) -> Result<CheckOutcome> {
    let mut command = command(grant, &request)?;
    let start = Instant::now();
    let deadline = Duration::from_secs(request.timeout_seconds as u64);
    let mut outcome = CheckOutcome::default();
    if cancelled() {
        return Ok(CheckOutcome {
            cancelled: true,
            ..outcome
        });
    }
    grant.verify()?;
    let mut child = command.spawn().map_err(|_| MISSING)?;
    let attached = Job::attach(&child).map_err(|_| FAILED).and_then(|job| {
        #[cfg(windows)]
        resume(child.id())?;
        Ok(job)
    });
    let mut job = Some(attached.inspect_err(|_| {
        let _ = child.kill();
        let _ = child.wait();
    })?);
    let (tx, rx) = mpsc::sync_channel(32);
    pump(child.stdout.take().ok_or(FAILED)?, "stdout", tx.clone());
    pump(child.stderr.take().ok_or(FAILED)?, "stderr", tx);
    let mut bytes = 0;
    let mut finished = None;
    loop {
        outcome.cancelled = cancelled();
        outcome.timed_out = start.elapsed() >= deadline;
        if outcome.cancelled || outcome.timed_out {
            break;
        }
        if finished.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    outcome.exit_code = status.code();
                    finished = Some(Instant::now());
                    job.take();
                }
                Ok(None) => (),
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(FAILED);
                }
            }
        }
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(event) => {
                bytes += event.bytes.max(event.line.text.len());
                if bytes > CAP {
                    outcome.truncated = true;
                    break;
                }
                if !output(event.line) {
                    outcome.cancelled = true;
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) if finished.is_some() => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => thread::sleep(Duration::from_millis(15)),
            Err(mpsc::RecvTimeoutError::Timeout)
                if finished.is_some_and(|t| t.elapsed() > Duration::from_millis(500)) =>
            {
                outcome.truncated = true;
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => (),
        }
    }
    if finished.is_none() {
        job.take();
        let _ = child.kill();
        let _ = child.wait();
    }
    outcome.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::Folders;
    fn request(line: &str) -> CheckRequest {
        CheckRequest {
            argv: line.split_whitespace().map(str::to_owned).collect(),
            timeout_seconds: 10,
            approved: true,
            run_id: uuid::Uuid::new_v4().to_string(),
        }
    }
    #[test]
    fn exact_program_and_arguments_only_no_shell_chains_or_env_injection() {
        for cmd in [
            "cmd /C dir",
            "powershell -Command dir",
            "bash -c cat",
            "cargo run",
            "cargo test --config x",
            "npm exec tool",
            "node -e 1",
            "npm test && dir",
            "npm.cmd test",
            "git -c alias.test=x",
            "python -m os",
            "..\\node --version",
            "npm run test:a/../b",
            "node --test|whoami",
            "cargo test;dir",
        ] {
            assert!(validate(&request(cmd)).is_err(), "{cmd}");
        }
        for cmd in [
            "cargo test --locked --offline",
            "npm run typecheck",
            "python -m pytest",
            "git diff --check",
            "node --test",
            "go test ./...",
        ] {
            assert!(validate(&request(cmd)).is_ok());
        }
        let mut unapproved = request("npm test");
        unapproved.approved = false;
        assert_eq!(validate(&unapproved), Err(APPROVAL));
        unapproved.approved = true;
        unapproved.timeout_seconds = 61;
        assert_eq!(validate(&unapproved), Err(REJECTED));
    }
    #[test]
    fn redacts_multiline_and_scoped_credentials_before_output() {
        let (tx, rx) = mpsc::sync_channel(32);
        pump(&b"safe\nAuthorization: Bearer abc\nastsync_fake\npassword=example\n-----BEGIN OPENSSH PRIVATE KEY-----\nprivate\n-----END OPENSSH PRIVATE KEY-----\nOK\n"[..],"stderr",tx);
        let output: String = rx.iter().map(|e| e.line.text).collect();
        assert!(output.starts_with("safe\n") && output.ends_with("OK\n"));
        assert_eq!(output.matches("[已脱敏]").count(), 6);
    }
    fn fixture(source: &str) -> (tempfile::TempDir, Grant) {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("verify.test.cjs"), source).unwrap();
        std::fs::write(root.path().join("marker"), "local").unwrap();
        let folders = Folders::default();
        let id = folders.grant_mode(root.path(), true).unwrap().id;
        let grant = folders.workspace(&id).unwrap();
        (root, grant)
    }
    #[test]
    fn executes_single_pinned_local_check_and_streams_filtered_output() {
        let (_root,grant)=fixture("console.log(require('fs').readFileSync('marker','utf8')); console.error('api_key=private-data');");
        let mut stream = String::new();
        let out = run(
            &grant,
            request("node --test"),
            || false,
            |line| {
                stream.push_str(&line.text);
                true
            },
        )
        .unwrap();
        assert_eq!(out.exit_code, Some(0), "{stream}");
        assert!(
            stream.contains("local")
                && stream.contains("[已脱敏]")
                && !stream.contains("private-data"),
            "{stream}"
        );
    }
    #[test]
    fn enforces_shared_output_cap_across_pipes() {
        let (_root,grant)=fixture("for (let i=0;i<4000;i++) {console.log('text '.repeat(20));console.error('more '.repeat(20));}");
        let mut bytes = 0;
        let out = run(
            &grant,
            request("node --test"),
            || false,
            |line| {
                bytes += line.text.len();
                true
            },
        )
        .unwrap();
        assert!(out.truncated && bytes <= CAP);
    }
    #[test]
    fn cancels_active_process_and_respects_deadline() {
        let (_root, grant) = fixture("setTimeout(()=>{},15000)");
        let start = Instant::now();
        let out = run(
            &grant,
            request("node --test"),
            || start.elapsed() > Duration::from_millis(150),
            |_| true,
        )
        .unwrap();
        assert!(out.cancelled);
        let mut short = request("node --test");
        short.timeout_seconds = 1;
        let out = run(&grant, short, || false, |_| true).unwrap();
        assert!(out.timed_out && out.elapsed_ms < 5000);
    }
}
