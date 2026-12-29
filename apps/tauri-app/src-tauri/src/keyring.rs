#[cfg(desktop)]
use ::keyring::{Entry, Error};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error};

const SERVICE: &str = "cd.cc.astelume.client";
const LOCKED: &str = "无法访问系统密钥链，请先解锁";

pub fn init() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    keyring_core::set_default_store(android_native_keyring_store::Store::new()?);
    Ok(())
}

fn valid_name(name: &str) -> bool {
    extra_profile_id(name).is_some()
        || name == "gateway.profile.v1"
        || valid_tool_reference(name)
        || name.strip_prefix("demo-").is_some_and(|id| {
            matches!(id, "0" | "1" | "2" | "3") || uuid::Uuid::parse_str(id).is_ok()
        })
}

fn entry(name: &str) -> Result<Entry, &'static str> {
    if !valid_name(name) {
        return Err("无效的密钥名称");
    }
    Entry::new(SERVICE, name).map_err(|_| LOCKED)
}

#[tauri::command]
pub async fn astelume_secret_get(name: String) -> Result<Option<String>, &'static str> {
    if !generic_read_allowed(&name) {
        return Err("无法通过通用接口读取此凭据");
    }
    load_password(&name)
}

fn extra_profile_id(name: &str) -> Option<uuid::Uuid> {
    let raw = name.strip_prefix("gateway.extra.v1.")?;
    let id = uuid::Uuid::parse_str(raw).ok()?;
    (id.to_string() == raw).then_some(id)
}
#[tauri::command]
pub async fn astelume_extra_profile(id: String) -> Result<Option<String>, &'static str> {
    let name = format!("gateway.extra.v1.{id}");
    if extra_profile_id(&name).is_none() {
        return Err(LOCKED);
    }
    load_password(&name)
}

fn generic_read_allowed(name: &str) -> bool {
    name.starts_with("demo-") && valid_name(name)
}

// The legacy single primary profile is an atomic endpoint + credentials record.
// The caller cannot select other vault entries or retrieve tool keys.
#[tauri::command]
pub async fn astelume_primary_profile() -> Result<Option<String>, &'static str> {
    load_password("gateway.profile.v1")
}

fn load_password(name: &str) -> Result<Option<String>, &'static str> {
    match entry(name)?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(Error::NoEntry) => Ok(None),
        Err(_) => Err(LOCKED),
    }
}

#[tauri::command]
pub async fn astelume_secret_set(name: String, value: String) -> Result<(), &'static str> {
    if value.is_empty() || value.len() > 2048 || value.contains(['\0', '\n', '\r']) {
        return Err("无效的密钥格式");
    }
    entry(&name)?.set_password(&value).map_err(|_| LOCKED)
}

#[tauri::command]
pub async fn astelume_secret_delete(name: String) -> Result<(), &'static str> {
    match entry(&name)?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(_) => Err(LOCKED),
    }
}

pub fn backup_key(create: bool) -> Result<[u8; 32], &'static str> {
    backup_service("cd.cc.astelume.client.backups", create)
}

pub fn mcp_backup_key(create: bool) -> Result<[u8; 32], &'static str> {
    backup_service("cd.cc.astelume.mcp.backups", create)
}

pub fn network_recovery_key(create: bool) -> Result<[u8; 32], &'static str> {
    backup_service("cd.cc.astelume.network.recovery", create)
}

fn backup_service(service: &'static str, create: bool) -> Result<[u8; 32], &'static str> {
    use ring::rand::{SecureRandom, SystemRandom};
    let vault = Entry::new(service, "v1").map_err(|_| LOCKED)?;
    match vault.get_secret() {
        Ok(bytes) => bytes.try_into().map_err(|_| LOCKED),
        Err(Error::NoEntry) if create => {
            let mut fresh = [0; 32];
            SystemRandom::new().fill(&mut fresh).map_err(|_| LOCKED)?;
            vault.set_secret(&fresh).map_err(|_| LOCKED)?;
            if vault.get_secret().map_err(|_| LOCKED)? != fresh {
                return Err(LOCKED);
            }
            Ok(fresh)
        }
        _ => Err(LOCKED),
    }
}

pub fn valid_tool_reference(name: &str) -> bool {
    name == "gateway.primary"
        || name.strip_prefix("token.").is_some_and(|id| {
            !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit())
        })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    base_url: String,
    user_id: String,
    api_key: String,
}

fn profile(name: &str) -> Result<Profile, &'static str> {
    let data = entry(name)?.get_password().map_err(|_| LOCKED)?;
    serde_json::from_str(&data).map_err(|_| LOCKED)
}

// Only a currently bound inference key is eligible. No command can export the
// management token, the backup master key or credentials for another gateway.
pub fn tool_secret(name: &str) -> Result<(String, String), &'static str> {
    if !valid_tool_reference(name) {
        return Err("请选择已保存的 API Key");
    }
    let primary = profile("gateway.profile.v1")?;
    let selected = if name == "gateway.primary" {
        primary
    } else {
        let other = profile(name)?;
        if other.base_url != primary.base_url
            || other.user_id.is_empty()
            || other.user_id != primary.user_id
        {
            return Err("密钥与当前账号或网关不匹配");
        }
        other
    };
    if selected.api_key.is_empty() || selected.api_key.chars().any(char::is_whitespace) {
        return Err("请选择有效密钥");
    }
    Ok((
        crate::probe::normalize(&selected.base_url)?,
        selected.api_key,
    ))
}

// Separate from the generic IPC service. Only a confirmed native apply can
// authorize a tool/URL/key reference for the command-backed credential provider.
pub fn authorize_binding(id: &str, write: bool) -> Result<(), &'static str> {
    let marker = Entry::new("cd.cc.astelume.client.bindings", id).map_err(|_| LOCKED)?;
    if write {
        return marker.set_password("authorized").map_err(|_| LOCKED);
    }
    if marker.get_password().map_err(|_| LOCKED)? == "authorized" {
        Ok(())
    } else {
        Err(LOCKED)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_and_control_characters_without_touching_the_os_vault() {
        assert!(valid_name("gateway.primary"));
        assert!(generic_read_allowed("demo-0"));
        let extra = format!("gateway.extra.v1.{}", uuid::Uuid::new_v4());
        assert!(valid_name(&extra));
        assert!(!generic_read_allowed(&extra));
        assert!(!valid_name("gateway.extra.v1.gateway.primary"));
        for id in [
            "gateway.primary",
            "gateway.profile.v1",
            "token.42",
            "mcp",
            "gateway.other",
            "demo-no",
        ] {
            assert!(!generic_read_allowed(id))
        }
        for name in [
            "sync",
            "sync.passphrase",
            "sync.bearer",
            "astelume.sync.v1",
            "cd.cc.astelume.sync",
            "cd.cc.astelume.sync.bearer",
            "xboard",
            "xboard.profile",
            "remote",
            "remote.device",
            "cd.cc.astelume.network.landing",
            "mcp",
            "cd.cc.astelume.xboard",
            "subscription.v1",
            "backups",
            "cd.cc.astelume.mcp.backups",
            "cd.cc.astelume.network.recovery",
            "mcp.backups.v1",
            "",
            "../x",
            "key\nsecret",
            "a/b",
        ] {
            assert!(!valid_name(name));
        }
    }
}
