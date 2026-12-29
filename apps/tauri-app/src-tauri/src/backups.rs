use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, &'static str>;
pub const IO: &str = "无法安全读取或写入文件";
const CORRUPT: &str = "备份校验失败，未修改配置";
const LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub id: String,
    pub tool: String,
    pub created_at: String,
    pub checksum: String,
    pub existed: bool,
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    metadata: Backup,
    nonce: [u8; 12],
    encrypted: String,
}

pub fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

pub fn safe_path(path: &Path) -> Result<()> {
    for component in path.ancestors() {
        match fs::symlink_metadata(component) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(IO);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err(IO);
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(IO),
        }
    }
    Ok(())
}

fn read_limit(path: &Path, limit: u64) -> Result<Option<Vec<u8>>> {
    safe_path(path)?;
    if !path.try_exists().map_err(|_| IO)? {
        return Ok(None);
    }
    if !path.is_file() {
        return Err(IO);
    }
    let mut buf = Vec::new();
    File::open(path)
        .map_err(|_| IO)?
        .take(limit + 1)
        .read_to_end(&mut buf)
        .map_err(|_| IO)?;
    if buf.len() as u64 > limit {
        return Err(IO);
    }
    Ok(Some(buf))
}

pub fn read_config(path: &Path) -> Result<Option<Vec<u8>>> {
    read_limit(path, LIMIT)
}

// tempfile::persist performs an atomic same-directory replacement on Windows and Unix.
// Re-read the destination after staging to reject an external edit during the preview.
pub fn replace(path: &Path, expected: Option<&[u8]>, next: Option<&[u8]>) -> Result<()> {
    let changed = "配置已更改，请重新预览";
    safe_path(path)?;
    if let Some(bytes) = next {
        if bytes.len() as u64 > LIMIT {
            return Err(IO);
        }
        let dir = path.parent().ok_or(IO)?;
        fs::create_dir_all(dir).map_err(|_| IO)?;
        let mut file = NamedTempFile::new_in(dir).map_err(|_| IO)?;
        file.write_all(bytes).map_err(|_| IO)?;
        file.as_file().sync_all().map_err(|_| IO)?;
        if read_config(path)?.as_deref() != expected {
            return Err(changed);
        }
        if expected.is_none() {
            file.persist_noclobber(path).map_err(|_| IO)?;
        } else {
            file.persist(path).map_err(|_| IO)?;
        }
        #[cfg(unix)]
        File::open(dir).and_then(|d| d.sync_all()).map_err(|_| IO)?;
    } else if expected.is_some() {
        if read_config(path)?.as_deref() != expected {
            return Err(changed);
        }
        fs::remove_file(path).map_err(|_| IO)?;
    }
    Ok(())
}

fn cipher(key: &[u8; 32]) -> Result<LessSafeKey> {
    Ok(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, key).map_err(|_| CORRUPT)?,
    ))
}

fn aad(metadata: &Backup) -> Result<Aad<Vec<u8>>> {
    Ok(Aad::from(
        serde_json::to_vec(metadata).map_err(|_| CORRUPT)?,
    ))
}

fn load(dir: &Path, id: &str) -> Result<Envelope> {
    if Uuid::parse_str(id).map_err(|_| CORRUPT)?.to_string() != id {
        return Err(CORRUPT);
    }
    let data = read_limit(&dir.join(format!("{id}.json")), LIMIT * 2)?.ok_or(CORRUPT)?;
    let envelope: Envelope = serde_json::from_slice(&data).map_err(|_| CORRUPT)?;
    if envelope.metadata.id != id {
        return Err(CORRUPT);
    }
    Ok(envelope)
}

pub fn restore(dir: &Path, id: &str, key: &[u8; 32]) -> Result<(Backup, Vec<u8>)> {
    let envelope = load(dir, id)?;
    let mut buf = STANDARD.decode(envelope.encrypted).map_err(|_| CORRUPT)?;
    let bytes = cipher(key)?
        .open_in_place(
            Nonce::assume_unique_for_key(envelope.nonce),
            aad(&envelope.metadata)?,
            &mut buf,
        )
        .map_err(|_| CORRUPT)?;
    if hash(bytes) != envelope.metadata.checksum {
        return Err(CORRUPT);
    }
    Ok((envelope.metadata, bytes.to_vec()))
}

pub fn snapshot(dir: &Path, tool: &str, original: Option<&[u8]>, key: &[u8; 32]) -> Result<Backup> {
    let bytes = original.unwrap_or_default();
    let metadata = Backup {
        id: Uuid::new_v4().to_string(),
        tool: tool.to_string(),
        created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        checksum: hash(bytes),
        existed: original.is_some(),
    };
    let mut nonce = [0; 12];
    SystemRandom::new().fill(&mut nonce).map_err(|_| IO)?;
    let mut encrypted = bytes.to_vec();
    cipher(key)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            aad(&metadata)?,
            &mut encrypted,
        )
        .map_err(|_| IO)?;
    let envelope = Envelope {
        nonce,
        metadata: metadata.clone(),
        encrypted: STANDARD.encode(encrypted),
    };
    safe_path(dir)?;
    fs::create_dir_all(dir).map_err(|_| IO)?;
    let file = NamedTempFile::new_in(dir).map_err(|_| IO)?;
    serde_json::to_writer(&file, &envelope).map_err(|_| IO)?;
    file.as_file().sync_all().map_err(|_| IO)?;
    file.persist_noclobber(dir.join(format!("{}.json", metadata.id)))
        .map_err(|_| IO)?;
    #[cfg(unix)]
    File::open(dir).and_then(|d| d.sync_all()).map_err(|_| IO)?;
    let (verified, saved) = restore(dir, &metadata.id, key)?;
    if saved != bytes {
        return Err(CORRUPT);
    }
    Ok(verified)
}

pub fn list(dir: &Path) -> Result<Vec<Backup>> {
    safe_path(dir)?;
    if !dir.try_exists().map_err(|_| IO)? {
        return Ok(vec![]);
    }
    let mut rows = Vec::new();
    for entry in fs::read_dir(dir).map_err(|_| IO)? {
        let path = entry.map_err(|_| IO)?.path();
        if path.extension().is_some_and(|s| s == "json") {
            let id = path.file_stem().and_then(|s| s.to_str()).ok_or(CORRUPT)?;
            rows.push(load(dir, id)?.metadata);
        }
    }
    rows.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backup_is_authenticated_and_does_not_disclose_existing_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let data = b"confidential";
        let backup = snapshot(dir.path(), "cherry", Some(data), &[7; 32]).unwrap();
        let path = dir.path().join(format!("{}.json", backup.id));
        assert!(!fs::read_to_string(&path).unwrap().contains("confidential"));
        assert!(restore(dir.path(), &backup.id, &[8; 32]).is_err());
        let mut record = load(dir.path(), &backup.id).unwrap();
        record.metadata.tool = "codex".to_owned();
        fs::write(path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(restore(dir.path(), &backup.id, &[7; 32]).is_err());
        assert!(restore(dir.path(), "../other", &[7; 32]).is_err());
    }
}
