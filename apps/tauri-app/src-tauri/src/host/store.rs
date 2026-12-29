use crate::wire::*;
use ring::aead;
use rusqlite::{params, Connection, OptionalExtension};
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::path::Path;
const DB: &str = "主机状态不可用";
pub struct Store {
    conn: Connection,
    key: aead::LessSafeKey,
}
impl Store {
    pub fn open(path: &Path, secret: &[u8]) -> Result<Self> {
        let conn = Connection::open(path).map_err(|_| DB)?;
        conn.execute_batch("PRAGMA busy_timeout=5000;
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(kind,id));
            CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,source TEXT NOT NULL UNIQUE,data BLOB NOT NULL);").map_err(|_|DB)?;
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, secret).map_err(|_| DB)?;
        let store = Self {
            conn,
            key: aead::LessSafeKey::new(key),
        };
        match store.get::<String>("meta", "schema")? {
            None => store.put("meta", "schema", &"1")?,
            Some(s) if s == "1" => (),
            _ => return Err(DB),
        }
        Ok(store)
    }
    fn seal<T: Serialize>(&self, kind: &str, id: &str, value: &T) -> Result<Vec<u8>> {
        let nonce = random::<12>()?;
        let mut data = payload(value)?;
        let aad = aead::Aad::from(payload(&(kind, id))?);
        self.key
            .seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aad, &mut data)
            .map_err(|_| DB)?;
        Ok([nonce.as_slice(), &data].concat())
    }
    fn unseal<T: DeserializeOwned>(&self, kind: &str, id: &str, mut data: Vec<u8>) -> Result<T> {
        let nonce = data.get(..12).ok_or(DB)?.try_into().map_err(|_| DB)?;
        let aad = aead::Aad::from(payload(&(kind, id))?);
        let bytes = self
            .key
            .open_in_place(
                aead::Nonce::assume_unique_for_key(nonce),
                aad,
                &mut data[12..],
            )
            .map_err(|_| DB)?;
        serde_json::from_slice(bytes).map_err(|_| DB)
    }
    pub fn put<T: Serialize>(&self, kind: &str, id: &str, value: &T) -> Result<()> {
        let data = self.seal(kind, id, value)?;
        self.conn
            .execute(
                "INSERT INTO records(kind,id,data) VALUES (?1,?2,?3)
            ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data",
                params![kind, id, data],
            )
            .map_err(|_| DB)?;
        Ok(())
    }
    pub fn get<T: DeserializeOwned>(&self, kind: &str, id: &str) -> Result<Option<T>> {
        let data: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT data FROM records WHERE kind=?1 AND id=?2",
                params![kind, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| DB)?;
        data.map(|data| self.unseal(kind, id, data)).transpose()
    }
    pub fn list<T: DeserializeOwned>(&self, kind: &str) -> Result<Vec<T>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id,data FROM records WHERE kind=?1 ORDER BY rowid DESC")
            .map_err(|_| DB)?;
        let mut rows = stmt.query([kind]).map_err(|_| DB)?;
        let mut items = Vec::new();
        while let Some(row) = rows.next().map_err(|_| DB)? {
            let id: String = row.get(0).map_err(|_| DB)?;
            items.push(self.unseal(kind, &id, row.get(1).map_err(|_| DB)?)?);
        }
        Ok(items)
    }
    pub fn event(&self, source: &str, session: &str, kind: &str, summary: &str) -> Result<()> {
        let record = Event {
            seq: 0,
            time: now(),
            session_id: session.into(),
            kind: kind.into(),
            summary: super::redact(summary).chars().take(300).collect(),
        };
        let data = self.seal("event", source, &record)?;
        self.conn
            .execute(
                "INSERT OR IGNORE INTO events(source,data) VALUES(?1,?2)",
                params![source, data],
            )
            .map_err(|_| DB)?;
        Ok(())
    }
    pub fn emit(&self, session: &str, kind: &str, summary: &str) -> Result<()> {
        self.event(&uuid::Uuid::new_v4().to_string(), session, kind, summary)
    }
    pub fn audit(&self, device: &str, action: &str) -> Result<()> {
        self.emit(
            "audit",
            "audit",
            &format!("{} · {}", fingerprint(device), action),
        )
    }
    pub fn events(&self, seq: u64) -> Result<Vec<Event>> {
        let mut stmt = self
            .conn
            .prepare("SELECT seq,source,data FROM events WHERE seq>?1 ORDER BY seq LIMIT 128")
            .map_err(|_| DB)?;
        let mut rows = stmt
            .query([i64::try_from(seq).map_err(|_| INVALID)?])
            .map_err(|_| DB)?;
        let mut items = Vec::new();
        while let Some(row) = rows.next().map_err(|_| DB)? {
            let source: String = row.get(1).map_err(|_| DB)?;
            let mut event: Event = self.unseal("event", &source, row.get(2).map_err(|_| DB)?)?;
            event.seq = u64::try_from(row.get::<_, i64>(0).map_err(|_| DB)?).map_err(|_| DB)?;
            items.push(event);
        }
        Ok(items)
    }
}
