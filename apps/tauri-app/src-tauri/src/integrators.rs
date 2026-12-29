use crate::{
    backups::{self, Backup, Result, IO},
    keyring,
    probe::normalize,
};
use jsonc_parser::{
    cst::{CstInputValue, CstRootNode},
    ParseOptions,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use toml_edit::{DocumentMut, Item, Table};

const INVALID: &str = "原配置无效或包含冲突字段，未写入";
const CHANGED: &str = "原配置或选择已更改，请重新预览";

#[derive(Deserialize)]
struct Definition {
    id: String,
    name: String,
    path: String,
    protocol: String,
    credential: String,
    fields: BTreeMap<String, String>,
    #[serde(default, rename = "legacyFields")]
    legacy_fields: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct ToolManifest {
    // Copy-only guides never authorize native filesystem access.
    integrations: Vec<Definition>,
}

// One allowlist supplies both the SDK and native code. No IPC request can supply
// a filesystem path, arbitrary field, command or template.
static TOOLS: LazyLock<Vec<Definition>> = LazyLock::new(|| {
    serde_json::from_str::<ToolManifest>(include_str!(
        "../../../../packages/core-sdk/src/tools.json"
    ))
    .expect("bundled tool definitions")
    .integrations
});
fn definition(id: &str) -> Result<&'static Definition> {
    TOOLS.iter().find(|tool| tool.id == id).ok_or("未知工具")
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    tool: String,
    base_url: String,
    group: String,
    key_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProfile {
    base_url: String,
    key_id: String,
}

#[derive(Serialize)]
pub struct Scan {
    tools: Vec<serde_json::Value>,
    shortcut: Option<String>,
}

#[derive(Serialize)]
pub struct Preview {
    path: String,
    lines: Vec<String>,
    credential: String,
    changed: bool,
    revision: String,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ApplyResult {
    Preview(Preview),
    Applied(Backup),
}

struct Plan {
    path: PathBuf,
    before: Option<Vec<u8>>,
    after: String,
    preview: Preview,
}

#[derive(Clone, Serialize, PartialEq)]
#[serde(untagged)]
enum Field {
    Text(String),
    Args(Vec<String>),
}

type Fields = BTreeMap<String, Field>;

fn diff(lines: &mut Vec<String>, path: &str, before: Option<&Field>, after: &Field) {
    let unchanged = before == Some(after);
    if before.is_some() && !unchanged {
        lines.push(format!("- {path} = [原值已隐藏]"))
    }
    let prefix = if unchanged { "  " } else { "+ " };
    let display = serde_json::to_string(after).expect("strings are serializable");
    lines.push(format!("{prefix}{path} = {display}"));
}

fn patch_toml(original: &str, fields: Fields, lines: &mut Vec<String>) -> Result<String> {
    let mut doc = original.parse::<DocumentMut>().map_err(|_| INVALID)?;
    for (path, value) in fields {
        let mut table = doc.as_table_mut();
        let mut parts = path.split('.').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_some() {
                if !table.contains_key(part) {
                    let mut new = Table::new();
                    new.set_implicit(true);
                    table.insert(part, Item::Table(new));
                }
                table = table
                    .get_mut(part)
                    .and_then(Item::as_table_mut)
                    .ok_or(INVALID)?;
                if part == "astelume"
                    && [
                        "env_key",
                        "experimental_bearer_token",
                        "requires_openai_auth",
                    ]
                    .iter()
                    .any(|k| table.contains_key(k))
                {
                    return Err("已有冲突的鉴权设置，请先在 Codex 中检查");
                }
                continue;
            }
            let current = table.get(part);
            let old = current
                .map(|item| match &value {
                    Field::Text(_) => item
                        .as_str()
                        .map(|s| Field::Text(s.to_owned()))
                        .ok_or(INVALID),
                    Field::Args(_) => item
                        .as_array()
                        .ok_or(INVALID)?
                        .iter()
                        .map(|v| v.as_str().map(str::to_owned).ok_or(INVALID))
                        .collect::<Result<Vec<_>>>()
                        .map(Field::Args),
                })
                .transpose()?;
            diff(lines, &path, old.as_ref(), &value);
            if old.as_ref() != Some(&value) {
                let mut new = match &value {
                    Field::Text(s) => toml_edit::Value::from(s.clone()),
                    Field::Args(items) => {
                        toml_edit::Value::Array(items.iter().map(String::as_str).collect())
                    }
                };
                if let Some(v) = current.and_then(Item::as_value) {
                    *new.decor_mut() = v.decor().clone()
                }
                table.insert(part, Item::Value(new));
            }
        }
    }
    let updated = doc.to_string();
    updated.parse::<DocumentMut>().map_err(|_| INVALID)?;
    Ok(updated)
}

fn parse_json(original: &str) -> Result<CstRootNode> {
    let options = ParseOptions {
        allow_comments: true,
        allow_trailing_commas: true,
        allow_loose_object_property_names: false,
        allow_missing_commas: false,
        allow_single_quoted_strings: false,
        allow_hexadecimal_numbers: false,
        allow_unary_plus_numbers: false,
        allow_bare_decimal_point_numbers: false,
        allow_non_finite_numbers: false,
        allow_extended_string_escapes: false,
    };
    let doc = CstRootNode::parse(
        if original.trim().is_empty() {
            "{}"
        } else {
            original
        },
        &options,
    )
    .map_err(|_| INVALID)?;
    Ok(doc)
}

fn patch_json(doc: CstRootNode, fields: Fields, lines: &mut Vec<String>) -> Result<String> {
    let root = doc.object_value().ok_or(INVALID)?;
    if fields.contains_key("apiKeyHelper")
        && root.object_value("env").is_some_and(|env| {
            env.get("ANTHROPIC_AUTH_TOKEN").is_some() || env.get("ANTHROPIC_API_KEY").is_some()
        })
    {
        return Err(INVALID);
    }
    for (path, value) in fields {
        let mut parent = root.clone();
        let mut parts = path.split('.').peekable();
        while let Some(part) = parts.next() {
            let count = parent
                .properties()
                .into_iter()
                .filter(|p| p.name().and_then(|n| n.decoded_value().ok()).as_deref() == Some(part))
                .count();
            if count > 1 {
                return Err(INVALID);
            }
            if parts.peek().is_some() {
                parent = parent.object_value_or_create(part).ok_or(INVALID)?;
                continue;
            }
            let prop = parent.get(part);
            let old = prop
                .as_ref()
                .map(|p| {
                    let node = p.value().ok_or(INVALID)?;
                    match &value {
                        Field::Text(_) => node
                            .as_string_lit()
                            .ok_or(INVALID)?
                            .decoded_value()
                            .map(Field::Text)
                            .map_err(|_| INVALID),
                        Field::Args(_) => node
                            .as_array()
                            .ok_or(INVALID)?
                            .elements()
                            .iter()
                            .map(|v| {
                                v.as_string_lit()
                                    .ok_or(INVALID)?
                                    .decoded_value()
                                    .map_err(|_| INVALID)
                            })
                            .collect::<Result<Vec<_>>>()
                            .map(Field::Args),
                    }
                })
                .transpose()?;
            diff(lines, &path, old.as_ref(), &value);
            if old.as_ref() != Some(&value) {
                let next = match &value {
                    Field::Text(s) => s.clone().into(),
                    Field::Args(items) => {
                        CstInputValue::Array(items.iter().cloned().map(Into::into).collect())
                    }
                };
                if let Some(p) = prop {
                    p.set_value(next)
                } else {
                    parent.append(part, next);
                }
            }
        }
    }
    let updated = doc.to_string();
    parse_json(&updated)?;
    Ok(updated)
}

const AUTH_FLAG: &str = "--astelume-credential";

fn helper_executable() -> Result<String> {
    let path = std::env::current_exe().map_err(|_| IO)?;
    #[cfg(target_os = "linux")]
    let path = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .unwrap_or(path);
    let name = path.to_str().ok_or(IO)?;
    if name.chars().any(char::is_control) {
        return Err(IO);
    }
    Ok(name.to_owned())
}

// Claude runs a shell command, while Codex and OpenCode accept argv directly.
fn quote_executable(exe: &str) -> Result<String> {
    if cfg!(windows) {
        if exe.contains(['%', '!', '"', '$', '`']) {
            return Err(IO);
        }
        Ok(format!("\"{}\"", exe.replace('\\', "/")))
    } else {
        Ok(format!("'{}'", exe.replace('\'', "'\\''")))
    }
}

fn binding(config: &Config) -> Result<String> {
    let base = normalize(&config.base_url)?;
    Ok(backups::hash(
        &serde_json::to_vec(&(&config.tool, base, &config.key_id)).map_err(|_| INVALID)?,
    ))
}

fn configure_auth(config: &Config, fields: &mut Fields) -> Result<bool> {
    if !keyring::valid_tool_reference(&config.key_id) {
        return Err(INVALID);
    }
    let mut args = vec![
        AUTH_FLAG.to_owned(),
        config.tool.clone(),
        config.key_id.clone(),
        binding(config)?,
    ];
    match config.tool.as_str() {
        "claude" => {
            let program = quote_executable(&helper_executable()?)?;
            fields.insert(
                "apiKeyHelper".into(),
                Field::Text(format!("{} {}", program, args.join(" "))),
            );
        }
        "codex" => {
            fields.remove("model_providers.astelume.env_key");
            fields.insert(
                "model_providers.astelume.auth.command".into(),
                Field::Text(helper_executable()?),
            );
            fields.insert(
                "model_providers.astelume.auth.args".into(),
                Field::Args(args),
            );
        }
        "opencode" if fields.contains_key("providers.astelume.package") => {
            fields.remove("providers.astelume.settings.apiKey");
            args.insert(0, helper_executable()?);
            fields.insert(
                "providers.astelume.identity".into(),
                Field::Text("astelume".into()),
            );
            fields.insert(
                "identities.astelume.type".into(),
                Field::Text("command".into()),
            );
            fields.insert(
                "identities.astelume.name".into(),
                Field::Text("Astelume".into()),
            );
            fields.insert("identities.astelume.command".into(), Field::Args(args));
        }
        _ => return Ok(false),
    }
    Ok(true)
}

pub struct ToolStore {
    home: PathBuf,
    backups: PathBuf,
    lock: Mutex<()>,
}
impl ToolStore {
    pub fn new(home: PathBuf, backups: PathBuf) -> Self {
        Self {
            home,
            backups,
            lock: Mutex::new(()),
        }
    }

    fn path(&self, t: &Definition) -> Result<PathBuf> {
        let path = self.home.join(t.path.strip_prefix("~/").ok_or(IO)?);
        backups::safe_path(&path)?;
        Ok(path)
    }

    fn plan(&self, config: &Config) -> Result<Plan> {
        let tool = definition(&config.tool)?;
        let path = self.path(tool)?;
        let base = normalize(&config.base_url)?;
        let before = backups::read_config(&path)?;
        let text =
            std::str::from_utf8(before.as_deref().unwrap_or_default()).map_err(|_| INVALID)?;
        let mut lines = vec![];
        let doc = if tool.id == "codex" {
            None
        } else {
            Some(parse_json(text)?)
        };
        if tool.id == "cline" {
            if ["CLINE_DATA_DIR", "CLINE_DIR"]
                .iter()
                .any(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
            {
                return Err("Cline 数据目录已自定义，请在客户端中配置");
            }
            let root = doc
                .as_ref()
                .and_then(CstRootNode::object_value)
                .ok_or(INVALID)?;
            let versions: Vec<_> = root
                .properties()
                .into_iter()
                .filter(|p| {
                    p.name().and_then(|n| n.decoded_value().ok()).as_deref() == Some("version")
                })
                .collect();
            match versions.as_slice() {
                [] => {
                    root.append("version", CstInputValue::Number("1".into()));
                    lines.push("+ version = 1".into());
                }
                [version]
                    if version
                        .value()
                        .and_then(|v| v.as_number_lit())
                        .is_some_and(|v| v.to_string() == "1") =>
                {
                    lines.push("  version = 1".into())
                }
                _ => return Err(INVALID),
            }
        }
        let mut template = &tool.fields;
        if tool.id == "opencode" {
            let root = doc
                .as_ref()
                .and_then(CstRootNode::object_value)
                .ok_or(INVALID)?;
            if root.get("provider").is_some() {
                if root.get("providers").is_some() {
                    return Err(INVALID);
                }
                template = &tool.legacy_fields;
            } else if root
                .object_value("providers")
                .and_then(|p| p.object_value("astelume"))
                .and_then(|p| p.object_value("settings"))
                .is_some_and(|p| p.get("apiKey").is_some())
            {
                return Err("请先检查 OpenCode 的现有鉴权设置");
            }
        }
        let mut fields = template
            .iter()
            .map(|(key, v)| {
                let value = match v.as_str() {
                    "$BASE" => base.clone(),
                    "$V1" => format!("{base}/v1"),
                    "$MODELS" => format!("{base}/v1/models"),
                    _ => v.clone(),
                };
                (key.clone(), Field::Text(value))
            })
            .collect();
        let keyring_auth = configure_auth(config, &mut fields)?;
        let after = match doc {
            None => patch_toml(text, fields, &mut lines)?,
            Some(json) => patch_json(json, fields, &mut lines)?,
        };
        let revision = backups::hash(
            &serde_json::to_vec(&(config, before.is_some(), backups::hash(text.as_bytes())))
                .map_err(|_| INVALID)?,
        );
        let preview = Preview {
            path: tool.path.clone(),
            lines,
            credential: if keyring_auth {
                "keyring".into()
            } else {
                tool.credential.clone()
            },
            changed: text != after,
            revision,
        };
        Ok(Plan {
            path,
            before,
            after,
            preview,
        })
    }

    fn apply(&self, config: &Config, plan: Plan, revision: &str, key: &[u8; 32]) -> Result<Backup> {
        if plan.preview.revision != revision {
            return Err(CHANGED);
        }
        if !plan.preview.changed {
            return Err("配置已是最新");
        }
        let backup = backups::snapshot(&self.backups, &config.tool, plan.before.as_deref(), key)?;
        backups::replace(
            &plan.path,
            plan.before.as_deref(),
            Some(plan.after.as_bytes()),
        )?;
        Ok(backup)
    }

    fn rollback(&self, id: &str, key: &[u8; 32]) -> Result<()> {
        let (backup, bytes) = backups::restore(&self.backups, id, key)?;
        let path = self.path(definition(&backup.tool)?)?;
        let current = backups::read_config(&path)?;
        let original = backup.existed.then_some(bytes.as_slice());
        if current.as_deref() == original {
            return Ok(());
        }
        backups::snapshot(&self.backups, &backup.tool, current.as_deref(), key)?;
        backups::replace(&path, current.as_deref(), original)
    }

    #[cfg(desktop)]
    fn verify_binding(&self, config: &Config, id: &str) -> Result<()> {
        if binding(config)? != id {
            return Err(CHANGED);
        }
        let plan = self.plan(config)?;
        if plan.preview.changed || plan.preview.credential != "keyring" {
            return Err(CHANGED);
        }
        Ok(())
    }

    fn status(&self, tool: &Definition, profile: &ScanProfile) -> &'static str {
        let config = Config {
            tool: tool.id.clone(),
            base_url: profile.base_url.clone(),
            key_id: profile.key_id.clone(),
            group: String::new(),
        };
        match self.plan(&config) {
            Err(_) => "invalid",
            Ok(plan) if !plan.preview.changed => "configured",
            Ok(plan)
                if plan.before.is_some()
                    || plan.path.parent().is_some_and(Path::is_dir)
                    || installed(&self.home, &tool.id) =>
            {
                "detected"
            }
            _ => "missing",
        }
    }
}

fn installed(home: &Path, id: &str) -> bool {
    let names: &[&str] = match id {
        "cursor" => &["cursor", "Cursor"],
        "cline" => &["cline"],
        "cherry" => &["cherry-studio", "Cherry Studio"],
        "claude" => &["claude"],
        "codex" => &["codex"],
        "opencode" => &["opencode"],
        _ => &[],
    };
    let known = match id {
        "cline" => vec![".cline"],
        "cursor" => vec![
            ".cursor",
            "AppData/Roaming/Cursor",
            "Library/Application Support/Cursor",
        ],
        "cherry" => vec![
            "AppData/Roaming/CherryStudio",
            "Library/Application Support/CherryStudio",
            ".config/CherryStudio",
        ],
        _ => vec![],
    };
    known.iter().any(|dir| home.join(dir).is_dir())
        || std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).any(|dir| {
            names.iter().any(|name| {
                ["", ".exe", ".cmd"]
                    .iter()
                    .any(|ext| dir.join(format!("{name}{ext}")).is_file())
            })
        })
}

fn desktop() -> Result<()> {
    if cfg!(desktop) {
        Ok(())
    } else {
        Err("移动端请复制配置脚本")
    }
}

#[tauri::command]
pub async fn astelume_tools_scan(
    store: tauri::State<'_, ToolStore>,
    app: tauri::AppHandle,
    profile: Option<ScanProfile>,
    shortcut_only: Option<bool>,
) -> Result<Scan> {
    desktop()?;
    #[cfg(desktop)]
    let shortcut = {
        use tauri::Manager;
        app.state::<crate::quick_ask::ShortcutHint>().0.clone()
    };
    #[cfg(not(desktop))]
    let shortcut = {
        let _ = app;
        None
    };
    if shortcut_only == Some(true) {
        return Ok(Scan {
            tools: vec![],
            shortcut,
        });
    }
    let profile = profile.unwrap_or_else(|| ScanProfile {
        base_url: "https://astelume.cc.cd".into(),
        key_id: "gateway.primary".into(),
    });
    let tools = TOOLS
        .iter()
        .map(|t| {
            serde_json::json!({
                "id": t.id, "name": t.name, "path": t.path, "protocol": t.protocol,
                "credential": t.credential, "state": store.status(t, &profile)
            })
        })
        .collect();
    Ok(Scan { tools, shortcut })
}

#[tauri::command]
pub async fn astelume_tools_apply(
    store: tauri::State<'_, ToolStore>,
    config: Config,
    preview_only: bool,
    revision: Option<String>,
) -> Result<ApplyResult> {
    desktop()?;
    let _guard = store.lock.lock().map_err(|_| IO)?;
    let plan = store.plan(&config)?;
    if preview_only {
        return Ok(ApplyResult::Preview(plan.preview));
    }
    if revision.as_deref() != Some(&plan.preview.revision) || !plan.preview.changed {
        return Err(CHANGED);
    }
    if plan.preview.credential == "keyring" {
        if keyring::tool_secret(&config.key_id)?.0 != normalize(&config.base_url)? {
            return Err("网关地址与所选密钥不匹配");
        }
        keyring::authorize_binding(&binding(&config)?, true)?;
    }
    let key = keyring::backup_key(backups::list(&store.backups)?.is_empty())?;
    Ok(ApplyResult::Applied(store.apply(
        &config,
        plan,
        revision.as_deref().ok_or(CHANGED)?,
        &key,
    )?))
}

#[tauri::command]
pub async fn astelume_tools_list_backups(
    store: tauri::State<'_, ToolStore>,
) -> Result<Vec<Backup>> {
    desktop()?;
    let entries = backups::list(&store.backups)?;
    if entries.is_empty() {
        return Ok(entries);
    }
    let key = keyring::backup_key(false)?;
    // Authenticate metadata before it reaches the confirmation dialog.
    entries
        .into_iter()
        .map(|entry| {
            let (verified, _) = backups::restore(&store.backups, &entry.id, &key)?;
            definition(&verified.tool)?;
            Ok(verified)
        })
        .collect()
}

#[tauri::command]
pub async fn astelume_tools_rollback(store: tauri::State<'_, ToolStore>, id: String) -> Result<()> {
    desktop()?;
    let _guard = store.lock.lock().map_err(|_| IO)?;
    store.rollback(&id, &keyring::backup_key(false)?)
}

// CLI subprocess captures use pipes (or Unix socket pairs). Do not write
// credentials to an interactive terminal, a regular file or a device.
#[cfg(all(desktop, windows))]
fn is_capture(output: &impl std::os::windows::io::AsHandle) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_PIPE};
    let borrowed = output.as_handle();
    // SAFETY: borrowed keeps the handle valid and GetFileType does not own it.
    unsafe { GetFileType(borrowed.as_raw_handle()) == FILE_TYPE_PIPE }
}

#[cfg(all(desktop, unix))]
fn is_capture(output: &impl std::os::fd::AsFd) -> bool {
    use std::os::unix::fs::FileTypeExt;
    output
        .as_fd()
        .try_clone_to_owned()
        .and_then(|fd| std::fs::File::from(fd).metadata())
        .is_ok_and(|m| m.file_type().is_fifo() || m.file_type().is_socket())
}

#[cfg(desktop)]
fn provide_credential(args: &[std::ffi::OsString]) -> Result<()> {
    use std::io::Write;
    let [tool, key_id, id] = args else {
        return Err(INVALID);
    };
    let tool = tool.to_str().ok_or(INVALID)?;
    let key_id = key_id.to_str().ok_or(INVALID)?;
    let id = id.to_str().ok_or(INVALID)?;
    let mut pipe = std::io::stdout().lock();
    if !is_capture(&pipe)
        || !matches!(tool, "claude" | "codex" | "opencode")
        || !keyring::valid_tool_reference(key_id)
        || id.len() != 64
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(INVALID);
    }
    keyring::authorize_binding(id, false)?;
    let (base_url, secret) = keyring::tool_secret(key_id)?;
    let config = Config {
        base_url,
        tool: tool.into(),
        key_id: key_id.into(),
        group: String::new(),
    };
    // Verify the actual allowlisted profile again. A rollback, gateway switch
    // or changed endpoint immediately disables this credential command.
    let store = ToolStore::new(dirs::home_dir().ok_or(IO)?, PathBuf::new());
    store.verify_binding(&config, id)?;
    if tool == "claude"
        && std::env::var("ANTHROPIC_BASE_URL")
            .is_ok_and(|v| normalize(&v).ok() != Some(config.base_url.clone()))
    {
        return Err(CHANGED);
    }
    writeln!(pipe, "{secret}").map_err(|_| IO)
}

/// Handle only the exact credential-provider invocation. Never start a second
/// WebView or include keyring errors or secrets in a diagnostic on failure.
#[cfg(desktop)]
pub fn handle_tool_request() -> Option<Result<()>> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.to_str() != Some(AUTH_FLAG) {
        return None;
    }
    Some(provide_credential(&args.collect::<Vec<_>>()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn copy_only_guides_cannot_select_a_native_write_target() {
        assert_eq!(TOOLS.len(), 6);
        assert!(definition("dsh").is_err());
        assert!(definition("gemini").is_err());
    }

    fn config(id: &str) -> Config {
        Config {
            tool: id.to_owned(),
            base_url: "https://gateway.test/v1".into(),
            group: "plus".into(),
            key_id: "gateway.primary".into(),
        }
    }
    #[cfg(desktop)]
    #[test]
    fn credential_output_requires_a_process_pipe() {
        let file = tempfile::tempfile().unwrap();
        assert!(!is_capture(&file));
        let (_, writer) = std::io::pipe().unwrap();
        assert!(is_capture(&writer));
    }

    #[test]
    fn scan_matches_the_selected_gateway_and_key_reference() {
        let dir = tempfile::tempdir().unwrap();
        let store = ToolStore::new(dir.path().into(), dir.path().join("backups"));
        let mut c = config("codex");
        c.key_id = "token.901".into();
        let plan = store.plan(&c).unwrap();
        let rev = plan.preview.revision.clone();
        store.apply(&c, plan, &rev, &[3; 32]).unwrap();
        let tool = definition("codex").unwrap();
        let mut profile = ScanProfile {
            base_url: c.base_url.clone(),
            key_id: c.key_id,
        };
        assert_eq!(store.status(tool, &profile), "configured");
        profile.key_id = "gateway.primary".into();
        assert_eq!(store.status(tool, &profile), "detected");
        profile.key_id = "token.901".into();
        profile.base_url = "https://different.test".into();
        assert_eq!(store.status(tool, &profile), "detected");
    }

    #[test]
    fn all_tools_preserve_mcp_and_restore_identical_bytes() {
        for tool in TOOLS.iter() {
            let dir = tempfile::tempdir().unwrap();
            let store = ToolStore::new(dir.path().into(), dir.path().join("backups"));
            let path = store.path(tool).unwrap();
            let before = if tool.id == "codex" {
                "model_provider = 'old' # keep\n[mcp_servers.docs]\ncommand='node'\n[model_providers.astelume]\nname='old'\nextra = true\n"
            } else {
                "{\n // keep\n \"mcpServers\":{\"docs\":{\"command\":\"node\"}},\"plugins\":[1],\"env\":{\"OLD\":\"x\"}\n}"
            };
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, before).unwrap();
            let c = config(&tool.id);
            let plan = store.plan(&c).unwrap();
            let revision = plan.preview.revision.clone();
            assert!(plan.after.contains("docs") && plan.after.contains("keep"));
            assert!(plan.after.contains("https://gateway.test"));
            assert!(!plan.preview.lines.join("").contains("old"));
            let snapshot = store.apply(&c, plan, &revision, &[7; 32]).unwrap();
            assert!(!store.plan(&c).unwrap().preview.changed);
            assert_eq!(backups::list(&store.backups).unwrap().len(), 1);
            store.rollback(&snapshot.id, &[7; 32]).unwrap();
            assert_eq!(fs::read_to_string(path).unwrap(), before);
            assert_eq!(backups::list(&store.backups).unwrap().len(), 2);
        }
    }
    #[cfg(desktop)]
    #[test]
    fn command_bindings_require_the_right_profile_and_current_gateway() {
        for tool in ["claude", "codex", "opencode"] {
            let dir = tempfile::tempdir().unwrap();
            let store = ToolStore::new(dir.path().into(), dir.path().join("backups"));
            let mut c = config(tool);
            let id = binding(&c).unwrap();
            let plan = store.plan(&c).unwrap();
            assert!(plan.after.contains(AUTH_FLAG));
            assert!(!plan.after.contains("ASTELUME_API_KEY"));
            let rev = plan.preview.revision.clone();
            let original = plan.after.clone();
            let path = plan.path.clone();
            assert!(store.verify_binding(&c, &id).is_err());
            let row = store.apply(&c, plan, &rev, &[3; 32]).unwrap();
            assert!(store.verify_binding(&c, &id).is_ok());
            c.base_url = "https://another.test".into();
            assert!(store.verify_binding(&c, &id).is_err());
            c = config(tool);
            c.key_id = "token.20".into();
            assert!(store.verify_binding(&c, &id).is_err());
            c.key_id = "account.token".into();
            assert!(store.plan(&c).is_err());
            c = config(tool);
            fs::write(&path, original.replace("gateway.test", "different.test")).unwrap();
            assert!(store.verify_binding(&c, &id).is_err());
            store.rollback(&row.id, &[3; 32]).unwrap();
            assert!(store.verify_binding(&c, &id).is_err());
        }
    }

    #[test]
    fn legacy_opencode_and_conflicting_auth_are_handled_safely() {
        let dir = tempfile::tempdir().unwrap();
        let store = ToolStore::new(dir.path().into(), dir.path().join("backups"));
        let c = config("opencode");
        let path = store.plan(&c).unwrap().path;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, r#"{"provider":{"existing":{"name":"keep"}}}"#).unwrap();
        let plan = store.plan(&c).unwrap();
        assert!(plan.after.contains("keep") && plan.after.contains("ASTELUME_API_KEY"));
        assert!(!plan.after.contains("providers"));
        fs::write(&path, r#"{"provider":{},"providers":{}}"#).unwrap();
        assert!(store.plan(&c).is_err());
        let c = config("codex");
        let path = store.plan(&c).unwrap().path;
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "[model_providers.astelume]\nenv_key='EXISTING'\n").unwrap();
        assert!(store.plan(&c).is_err());
    }

    #[test]
    fn stale_preview_paths_and_invalid_configs_never_write() {
        let dir = tempfile::tempdir().unwrap();
        let store = ToolStore::new(dir.path().into(), dir.path().join("backups"));
        assert!(store.plan(&config("../bad")).is_err());
        let c = config("claude");
        let plan = store.plan(&c).unwrap();
        let path = plan.path.clone();
        let rev = plan.preview.revision.clone();
        let row = store.apply(&c, plan, &rev, &[3; 32]).unwrap();
        assert!(path.exists());
        store.rollback(&row.id, &[3; 32]).unwrap();
        assert!(!path.exists());
        fs::write(&path, "{}").unwrap();
        let changed = store.plan(&c).unwrap();
        assert!(store.apply(&c, changed, &rev, &[3; 32]).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
        for bad in ["{", "[]", "{\"env\":true}", "{\"env\":{},\"env\":{}}"] {
            fs::write(&path, bad).unwrap();
            assert!(store.plan(&c).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), bad);
        }
    }
}
