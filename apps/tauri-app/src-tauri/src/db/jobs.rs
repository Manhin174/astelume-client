//! Persist only the job schema. No arbitrary request headers, URL, token,
//! signed links, raw provider response body or playback credentials.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

const BAD_JOB: &str = "异步任务记录无效";
const MAX_DATE: i64 = 8_640_000_000_000_000;
const TRACK_FOR_MS: i64 = 25 * 60 * 60 * 1000;
#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum State {
    Queued,
    Running,
    Polling,
    Completed,
    Failed,
    Cancelled,
    Expired,
}
impl State {
    fn allows(self, next: Self) -> bool {
        use State::*;
        match self {
            Queued => matches!(next, Running | Failed | Cancelled | Expired),
            Running | Polling => matches!(next, Polling | Completed | Failed | Cancelled | Expired),
            _ => false,
        }
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Spec {
    Persistent {
        model: String,
        prompt: String,
        format: String,
        #[serde(rename = "conversationId", skip_serializing_if = "Option::is_none")]
        conversation_id: Option<String>,
    },
    Image {
        model: String,
        prompt: String,
        size: String,
        quality: String,
    },
    Video {
        model: String,
        prompt: String,
        size: String,
        seconds: u8,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ImageCharge {
    value: f64,
    currency: String,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Output {
    Text {
        text: String,
    },
    Preview {
        text: String,
    },
    Image {
        mime: String,
        base64: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        seed: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cost: Option<ImageCharge>,
    },
    Video,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Step {
    status: State,
    at: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Job {
    id: String,
    revision: i64,
    source: String,
    spec: Spec,
    status: State,
    created_at: i64,
    updated_at: i64,
    expires_at: i64,
    timeline: Vec<Step>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binding: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remote_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Output>,
}
fn identifier(s: &str) -> bool {
    s.len() <= 180
        && valid_id(s)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
// Reject malformed payloads at the IPC boundary as well as in the SDK.
// A declared MIME alone must never authorize a persisted binary export.
fn image_matches(mime: &str, data: &str) -> bool {
    if !(16..=16 * 1024 * 1024).contains(&data.len()) {
        return false;
    }
    let Ok(bytes) = STANDARD.decode(data) else {
        return false;
    };
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}
impl Job {
    fn valid(&self) -> bool {
        let (model, prompt) = match &self.spec {
            Spec::Persistent {
                model,
                prompt,
                format,
                conversation_id,
            } if matches!(format.as_str(), "openai" | "gateway")
                && conversation_id.as_deref().is_none_or(identifier) =>
            {
                (model, prompt)
            }
            Spec::Image {
                model,
                prompt,
                size,
                quality,
            } if matches!(size.as_str(), "1024x1024" | "1536x1024" | "1024x1536")
                && matches!(quality.as_str(), "low" | "medium" | "high" | "auto") =>
            {
                (model, prompt)
            }
            Spec::Video {
                model,
                prompt,
                size,
                seconds,
            } if matches!(size.as_str(), "1280x720" | "720x1280")
                && matches!(seconds, 4 | 8 | 12) =>
            {
                (model, prompt)
            }
            _ => return false,
        };
        let live = self.source == "live";
        let output = match &self.result {
            None => self.status != State::Completed,
            Some(r) if self.status == State::Completed => match r {
                Output::Text { text } => {
                    matches!(self.spec, Spec::Persistent { .. })
                        && !text.is_empty()
                        && text.encode_utf16().take(1_000_001).count() <= 1_000_000
                }
                Output::Preview { text } => {
                    !live
                        && !matches!(self.spec, Spec::Persistent { .. })
                        && !text.is_empty()
                        && text.encode_utf16().take(1_000_001).count() <= 1_000_000
                }
                Output::Video => {
                    live && matches!(self.spec, Spec::Video { .. }) && self.remote_id.is_some()
                }
                Output::Image {
                    mime,
                    base64,
                    seed,
                    cost,
                } => {
                    live && matches!(self.spec, Spec::Image { .. })
                        && image_matches(mime, base64)
                        && seed.is_none_or(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
                        && cost.as_ref().is_none_or(|c| {
                            c.value.is_finite()
                                && c.value >= 0.0
                                && matches!(c.currency.as_str(), "USD" | "CNY")
                        })
                }
            },
            _ => false,
        };
        let binding = if live {
            self.binding.as_ref().is_some_and(|v| {
                v.len() == 64
                    && v.bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
        } else {
            self.source == "demo" && self.binding.is_none()
        };
        identifier(&self.id)
            && (1..=9_007_199_254_740_991).contains(&self.revision)
            && self.created_at > 0
            && self.created_at.checked_add(TRACK_FOR_MS) == Some(self.expires_at)
            && self.expires_at <= MAX_DATE
            && self.updated_at <= MAX_DATE
            && (self.remote_id.is_none()
                || (live && !matches!(self.status, State::Queued | State::Running)))
            && (!live || self.status != State::Polling || self.remote_id.is_some())
            && (self.status != State::Completed || self.progress == Some(100))
            && self.updated_at >= self.created_at
            && binding
            && output
            && self.remote_id.as_deref().is_none_or(identifier)
            && model
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
            && !model.contains("://")
            && !SECRETS.is_match(model)
            && model.len() <= 160
            && model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:/-".contains(&b))
            && !prompt.trim().is_empty()
            && !prompt.contains('\0')
            && !SECRETS.is_match(prompt)
            && prompt.encode_utf16().take(128001).count() <= 128000
            && self.progress.is_none_or(|p| p <= 100)
            && self.notice.as_deref().is_none_or(|s| {
                matches!(
                    s,
                    "submission_unknown"
                        | "rejected"
                        | "poll_failed"
                        | "cancel_unknown"
                        | "local_only"
                        | "unavailable"
                )
            })
            && self.timeline.len() <= 4
            && self.timeline.len() as i64 <= self.revision
            && self
                .timeline
                .first()
                .is_some_and(|v| v.status == State::Queued && v.at == self.created_at)
            && self
                .timeline
                .last()
                .is_some_and(|v| v.status == self.status && v.at <= self.updated_at)
            && self.timeline.windows(2).all(|w| {
                w[0].at <= w[1].at && w[0].status != w[1].status && w[0].status.allows(w[1].status)
            })
    }
    fn follows(&self, prior: &Self) -> bool {
        prior.revision.checked_add(1) == Some(self.revision)
            && prior.status.allows(self.status)
            && self.source == prior.source
            && self.binding == prior.binding
            && self.spec == prior.spec
            && self.created_at == prior.created_at
            && self.updated_at >= prior.updated_at
            && (prior.remote_id.is_none() || self.remote_id == prior.remote_id)
            && self.timeline.starts_with(&prior.timeline)
            && self.timeline.len()
                == prior.timeline.len() + usize::from(prior.status != self.status)
    }
}
impl Database {
    pub(super) fn jobs(&self) -> DbResult<Vec<Job>> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        let mut stmt = db
            .prepare("SELECT id,revision,payload FROM async_jobs ORDER BY updated_at DESC,id")
            .map_err(|_| DB_ERROR)?;
        let mut rows = stmt.query([]).map_err(|_| DB_ERROR)?;
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(|_| DB_ERROR)? {
            if let (Ok(id), Ok(rev), Ok(data)) = (
                row.get::<_, String>(0),
                row.get::<_, i64>(1),
                row.get::<_, String>(2),
            ) {
                if let Ok(job) = serde_json::from_str::<Job>(&data) {
                    if job.id == id && job.revision == rev && job.valid() {
                        result.push(job)
                    }
                }
            }
        }
        Ok(result)
    }
    pub(super) fn save_job(&self, task: Job) -> DbResult<()> {
        if !task.valid() {
            return Err(BAD_JOB);
        }
        let payload = clean_payload(&task)?;
        let status = serde_json::to_value(task.status).map_err(|_| BAD_JOB)?;
        let mut db = self.0.lock().map_err(|_| DB_ERROR)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| DB_ERROR)?;
        let prior: Option<(i64, String)> = tx
            .query_row(
                "SELECT revision,payload FROM async_jobs WHERE id=?1",
                [&task.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| DB_ERROR)?;
        if let Some((revision, raw)) = prior {
            let old: Job = serde_json::from_str(&raw).map_err(|_| BAD_JOB)?;
            if revision != old.revision || old.id != task.id || !task.follows(&old) {
                return Err(CONFLICT);
            }
        } else if task.revision != 1 || task.status != State::Queued {
            return Err(CONFLICT);
        }
        tx.execute(
            "INSERT INTO async_jobs (id,status,updated_at,revision,payload) VALUES(?1,?2,?3,?4,?5)
            ON CONFLICT(id) DO UPDATE SET status=?2,updated_at=?3,revision=?4,payload=?5",
            params![
                task.id,
                status.as_str(),
                task.updated_at,
                task.revision,
                payload
            ],
        )
        .map_err(|_| DB_ERROR)?;
        tx.commit().map_err(|_| DB_ERROR)
    }
    pub(super) fn remove_job(&self, id: String, revision: i64) -> DbResult<()> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        if db.execute("DELETE FROM async_jobs WHERE id=?1 AND revision=?2 AND status IN ('completed','failed','cancelled','expired')",params![id,revision]).map_err(|_|DB_ERROR)?!=1{return Err(CONFLICT)}
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn v2_to_v3_preserves_data_and_recovers_pending_jobs_with_revision_checks() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(V1).unwrap();
        c.execute_batch("ALTER TABLE conversations ADD COLUMN source TEXT; ALTER TABLE conversations ADD COLUMN gateway TEXT; ALTER TABLE conversations ADD COLUMN revision INTEGER DEFAULT 1;
            INSERT INTO conversations VALUES('a','2026','unchanged','demo',NULL,7); INSERT INTO messages VALUES('a','m',0,'unchanged'); PRAGMA user_version=2;").unwrap();
        migrate(&mut c).unwrap();
        migrate(&mut c).unwrap();
        assert_eq!(
            c.query_row(
                "SELECT metadata||payload FROM conversations JOIN messages ON id=conversation_id",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "unchangedunchanged"
        );
        assert_eq!(
            c.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(dir.path()).unwrap();
        let mut raw = json!({"id":"job-a","source":"demo","revision":1,"spec":{"kind":"persistent","format":"gateway","model":"m","prompt":"test"},"status":"queued",
            "createdAt":1,"updatedAt":1,"expiresAt":TRACK_FOR_MS+1,"timeline":[{"at":1,"status":"queued"}]});
        let job = |data: &Value| serde_json::from_value(data.clone()).unwrap();
        db.save_job(job(&raw)).unwrap();
        assert_eq!(db.save_job(job(&raw)), Err(CONFLICT));
        raw["status"] = json!("running");
        raw["revision"] = json!(2);
        raw["timeline"]
            .as_array_mut()
            .unwrap()
            .push(json!({"at":1,"status":"running"}));
        db.save_job(job(&raw)).unwrap();
        assert_eq!(db.remove_job("job-a".into(), 2), Err(CONFLICT));
        drop(db);
        let db = Database::open(dir.path()).unwrap();
        assert_eq!(db.jobs().unwrap().len(), 1);
        assert!(db.jobs().unwrap()[0].status == State::Running);
        raw["apiKey"] = json!("denied");
        assert!(serde_json::from_value::<Job>(raw).is_err());
    }
    #[test]
    fn image_history_accepts_legacy_results_and_only_typed_seed_and_cost() {
        let mut raw = json!({
            "id":"image-1","source":"live","binding":"a".repeat(64),"revision":3,
            "spec":{"kind":"image","model":"image-model","size":"1024x1024","quality":"auto","prompt":"fog"},
            "status":"completed","progress":100,"createdAt":10,"updatedAt":12,
            "expiresAt":TRACK_FOR_MS+10,"timeline":[{"at":10,"status":"queued"},{"at":11,"status":"running"},{"at":12,"status":"completed"}],
            "result":{"type":"image","mime":"image/png","base64":"iVBORw0KGgoAAAAN"}
        });
        let parse = |v: &Value| serde_json::from_value::<Job>(v.clone()).unwrap();
        assert!(parse(&raw).valid());
        assert_eq!(
            serde_json::to_value(parse(&raw)).unwrap()["result"],
            raw["result"]
        );
        raw["result"]["cost"] = json!({"currency":"CNY","value":0.12});
        raw["result"]["seed"] = json!(456);
        assert!(parse(&raw).valid());
        assert_eq!(
            serde_json::to_value(parse(&raw)).unwrap()["result"],
            raw["result"]
        );
        for (field, invalid) in [
            ("cost", json!({"currency":"USD","value":-2.4})),
            ("cost", json!({"currency":"untrusted","value":0.2})),
            ("seed", json!(9_007_199_254_740_992_i64)),
        ] {
            let mut invalid_job = raw.clone();
            invalid_job["result"][field] = invalid;
            assert!(!parse(&invalid_job).valid());
        }
        raw["result"]["cost"]["accessToken"] = json!("untrusted");
        assert!(serde_json::from_value::<Job>(raw).is_err());
    }
    #[test]
    fn media_type_header_and_base64_must_agree() {
        for (mime, bytes) in [
            ("image/png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\r".as_slice()),
            ("image/webp", b"RIFF\x04\x00\x00\x00WEBP"),
            ("image/jpeg", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01"),
        ] {
            let encoded = STANDARD.encode(bytes);
            assert!(image_matches(mime, &encoded));
            assert!(!image_matches(mime, &format!("{encoded}AB==")));
            assert!(!image_matches("image/svg+xml", &encoded));
        }
        assert!(!image_matches("image/jpeg", "iVBORw0KGgoAAAAN"));
        assert!(!image_matches(
            "image/png",
            &STANDARD.encode(b"<svg>malformed</svg>")
        ));
    }
    #[test]
    fn migration_failure_rolls_back_version_and_table_creation() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE guard (v TEXT); CREATE INDEX jobs_state ON guard(v); PRAGMA user_version=2;").unwrap();
        assert!(migrate(&mut c).is_err());
        assert_eq!(
            c.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert!(c.prepare("SELECT id FROM async_jobs").is_err());
    }
}
