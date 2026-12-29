use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::Path,
    sync::{LazyLock, Mutex},
};

pub const SCHEMA_VERSION: i64 = 5;
const DB_ERROR: &str = "无法读取或保存本地会话";
const CONFLICT: &str = "revision_conflict";
type DbResult<T> = Result<T, &'static str>;
const V1: &str = "
    CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS recent ON conversations(updated_at DESC);
    CREATE TABLE IF NOT EXISTS messages (
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(conversation_id, message_id), UNIQUE(conversation_id, position)
    );";

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone)]
pub struct Scope {
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    gateway: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    id: String,
    updated_at: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    #[serde(flatten)]
    cursor: Cursor,
    #[serde(flatten)]
    scope: Scope,
    title: String,
    model: String,
    revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch_root_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pinned: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    starred: Option<bool>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    items: Vec<Summary>,
    next_cursor: Option<Cursor>,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
enum Intent {
    Default,
    Off,
    Effort {
        effort: String,
    },
    Adaptive {
        #[serde(skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
    },
    Budget {
        tokens: u32,
    },
    Custom {
        field: String,
        value: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Protocol {
    OpenaiChat,
    OpenaiResponses,
    AnthropicMessages,
    Gemini,
}
#[derive(Serialize, Deserialize)]
struct Lane {
    #[serde(rename = "webSearch", skip_serializing_if = "Option::is_none")]
    web_search: Option<bool>,
    model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    protocol: Protocol,
    temperature: f64,
    reasoning: Intent,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    name: String,
    system_prompt: String,
    #[serde(flatten)]
    lane: Lane,
}
#[derive(Serialize, Deserialize)]
struct Pipeline {
    id: String,
    name: String,
    nodes: Vec<Agent>,
}
#[derive(Serialize, Deserialize)]
struct Stage {
    run: String,
    index: usize,
    agent: Agent,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    include_memory: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    web_search: Option<bool>,
    #[serde(flatten)]
    summary: Summary,
    schema_version: u8,
    protocol: Protocol,
    temperature: f64,
    reasoning: Intent,
    system_prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    comparison: Option<Lane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extra_lanes: Option<Vec<Lane>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    judge: Option<Lane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pipeline: Option<Pipeline>,
}
#[derive(Serialize, Deserialize)]
pub struct Conversation {
    #[serde(flatten)]
    metadata: Metadata,
    messages: Vec<Message>,
}
#[derive(Deserialize)]
pub struct Change {
    id: String,
    revision: i64,
    metadata: Option<Metadata>,
    upserts: Vec<Message>,
    removed: Vec<String>,
    #[serde(default, rename = "replaceMessages")]
    replace_messages: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sibling_branch_ids: Option<Vec<String>>,
    role: String,
    #[serde(flatten)]
    reply: Reply,
    #[serde(skip_serializing_if = "Option::is_none")]
    attachments: Option<Vec<Attachment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    versions: Option<Vec<Reply>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    channel: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    judge: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    adopted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage: Option<Stage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    comparison_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lane: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Attachment {
    Text {
        #[serde(skip_serializing_if = "Option::is_none")]
        pages: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sheets: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        rows: Option<u32>,
        name: String,
        text: String,
    },
    Image {
        name: String,
        #[serde(rename = "dataUrl")]
        data_url: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Citation {
    url: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_index: Option<usize>,
}
#[derive(Serialize, Deserialize)]
struct Cost {
    total: f64,
    minimum: bool,
    currency: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Passage {
    project_id: String,
    document_id: String,
    title: String,
    start: usize,
    end: usize,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StageUsage {
    model: String,
    usage: Usage,
    usage_estimated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<Cost>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    prior_stages: Option<Vec<StageUsage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    passages: Option<Vec<Passage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<Cost>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    citations: Option<Vec<Citation>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    continued_from: Option<usize>,
    content: String,
    created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reasoning_content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<Usage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage_estimated: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    route: Option<Lane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ttft_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thinking_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    steps: Option<Vec<Step>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<StepState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    elapsed_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    kind: String,
    title: String,
    content: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum StepState {
    Running,
    Complete,
    Failed,
    Stopped,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    #[serde(skip_serializing_if = "Option::is_none")]
    input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_read_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_1h_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_12h_tokens: Option<u64>,
}

pub struct Database(Mutex<Connection>);

// A local-only side table. These rows are absent from conversation exports
// and the portable sync projection. Attachment bytes are never inserted.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IndexedDocument {
    id: String,
    name: String,
    text: String,
    chunks: Vec<IndexedChunk>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vectors: Option<Vec<Vec<f32>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vector_model: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexedChunk {
    start: usize,
    end: usize,
    length: usize,
    terms: Vec<(String, usize)>,
}

impl Database {
    fn kb_save(&self, scope: &str, project: &str, document: &IndexedDocument) -> DbResult<()> {
        let len = document.text.encode_utf16().count();
        if ![scope, project, &document.id, &document.name]
            .into_iter()
            .all(valid_id)
            || document.text.len() > 512 * 1024
            || SECRETS.is_match(&document.text)
            || document.chunks.is_empty()
            || document.chunks.len() > 4096
            || document
                .chunks
                .iter()
                .any(|c| c.end <= c.start || c.end > len)
            || document.vectors.as_ref().is_some_and(|v| {
                v.len() != document.chunks.len()
                    || v.iter().any(|row| {
                        row.is_empty() || row.len() > 8192 || !row.iter().all(|n| n.is_finite())
                    })
            })
        {
            return Err(DB_ERROR);
        }
        let body = serde_json::to_string(document).map_err(|_| DB_ERROR)?;
        if body.len() > 24 * 1024 * 1024 {
            return Err(DB_ERROR);
        }
        self.0.lock().map_err(|_|DB_ERROR)?.execute("INSERT OR REPLACE INTO project_documents(scope,project,id,body) VALUES(?1,?2,?3,?4)",params![scope,project,document.id,body]).map_err(|_|DB_ERROR)?;
        Ok(())
    }
    fn kb_list(&self, scope: &str, project: &str) -> DbResult<Vec<IndexedDocument>> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        let mut statement = db
            .prepare("SELECT body FROM project_documents WHERE scope=?1 AND project=?2 ORDER BY id")
            .map_err(|_| DB_ERROR)?;
        let rows = statement
            .query_map(params![scope, project], |r| r.get::<_, String>(0))
            .map_err(|_| DB_ERROR)?;
        rows.map(|s| serde_json::from_str(&s.map_err(|_| DB_ERROR)?).map_err(|_| DB_ERROR))
            .collect()
    }
    fn kb_delete(&self, scope: &str, project: &str, id: Option<String>) -> DbResult<()> {
        self.0.lock().map_err(|_|DB_ERROR)?.execute("DELETE FROM project_documents WHERE scope=?1 AND project=?2 AND (?3 IS NULL OR id=?3)",params![scope,project,id]).map_err(|_|DB_ERROR)?;
        Ok(())
    }
}
#[tauri::command]
pub async fn astelume_kb_save(
    state: tauri::State<'_, Database>,
    scope: String,
    project: String,
    document: IndexedDocument,
) -> DbResult<()> {
    state.kb_save(&scope, &project, &document)
}
#[tauri::command]
pub async fn astelume_kb_list(
    state: tauri::State<'_, Database>,
    scope: String,
    project: String,
) -> DbResult<Vec<IndexedDocument>> {
    state.kb_list(&scope, &project)
}
#[tauri::command]
pub async fn astelume_kb_delete(
    state: tauri::State<'_, Database>,
    scope: String,
    project: String,
    id: Option<String>,
) -> DbResult<()> {
    state.kb_delete(&scope, &project, id)
}
static SECRETS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)astsync_[a-z0-9_-]+|\bsk-[\w.-]+|bearer\s+[^\s,;]+|\?[^\s#]*?(?:token|api_key|auth|key)=[^\s]+|(?:x-api-key|api[_-]?key|access[_-]?token|auth[_-]?token|password)["']?\s*[:=]\s*["']?[^"',\s}]+|access[_-]token"#)
        .expect("constant pattern")
});
fn valid_id(id: &str) -> bool {
    !id.is_empty() && !SECRETS.is_match(id)
}
fn clean_payload<T: Serialize>(value: &T) -> DbResult<String> {
    fn scrub(value: &mut Value) {
        match value {
            Value::String(text) => *text = SECRETS.replace_all(text, "[已隐藏密钥]").into_owned(),
            Value::Object(obj) => obj.values_mut().for_each(scrub),
            Value::Array(values) => values.iter_mut().for_each(scrub),
            _ => {}
        }
    }
    let mut json = serde_json::to_value(value).map_err(|_| DB_ERROR)?;
    scrub(&mut json);
    Ok(json.to_string())
}
impl Metadata {
    fn valid(&self, id: &str, revision: i64) -> bool {
        (2..=4).contains(&self.schema_version)
            && self.summary.revision == revision
            && self.summary.cursor.id == id
            && valid_id(id)
            && valid_id(&self.summary.cursor.updated_at)
            && matches!(self.summary.scope.source.as_str(), "live" | "demo")
            && [
                &self.summary.project_id,
                &self.summary.parent_id,
                &self.summary.parent_message_id,
                &self.summary.branch_root_id,
                &self.group,
            ]
            .into_iter()
            .all(|item| item.as_deref().is_none_or(valid_id))
            && self
                .extra_lanes
                .as_ref()
                .is_none_or(|lanes| lanes.len() <= 2)
            && self
                .pipeline
                .as_ref()
                .is_none_or(|pipeline| valid_id(&pipeline.id) && !pipeline.nodes.is_empty())
            && self
                .summary
                .scope
                .gateway
                .as_ref()
                .is_none_or(|g| !SECRETS.is_match(g))
    }
}
impl Cost {
    fn valid(&self) -> bool {
        self.total.is_finite()
            && self.total >= 0.
            && matches!(self.currency.as_str(), "CNY" | "USD")
    }
}
impl Reply {
    fn valid(&self) -> bool {
        self.prior_stages.as_ref().is_none_or(|rows| {
            rows.len() <= 4
                && rows
                    .iter()
                    .all(|s| !s.model.is_empty() && s.cost.as_ref().is_none_or(Cost::valid))
        }) && self.passages.as_ref().is_none_or(|rows| {
            rows.len() <= 8
                && rows
                    .iter()
                    .all(|p| valid_id(&p.project_id) && valid_id(&p.document_id) && p.end > p.start)
        }) && self.cost.as_ref().is_none_or(Cost::valid)
            && self.failure.as_deref().is_none_or(|k| {
                matches!(
                    k,
                    "limited" | "server" | "timeout" | "quota" | "group" | "protocol" | "auth"
                )
            })
            && self.citations.as_ref().is_none_or(|list| {
                list.len() <= 32
                    && list
                        .iter()
                        .all(|item| crate::desktop::valid_citation(&item.url))
            })
            && [self.ttft_ms, self.elapsed_ms, self.thinking_ms]
                .into_iter()
                .flatten()
                .all(|ms| ms.is_finite() && ms >= 0.0)
            && self.steps.as_ref().is_none_or(|steps| {
                steps.iter().all(|step| {
                    matches!(step.kind.as_str(), "tool" | "diff")
                        && [step.started_ms, step.elapsed_ms]
                            .into_iter()
                            .flatten()
                            .all(|ms| ms.is_finite() && ms >= 0.0)
                })
            })
            && self.state.as_deref().is_none_or(|state| {
                matches!(
                    state,
                    "queued" | "streaming" | "complete" | "stopped" | "error"
                )
            })
            && self
                .route
                .as_ref()
                .and_then(|r| r.group.as_deref())
                .is_none_or(valid_id)
    }
}
impl Attachment {
    fn valid(&self) -> bool {
        let Self::Image { data_url, .. } = self else {
            return true;
        };
        const LIMIT: usize = 5 * 1024 * 1024;
        let Some((mime, encoded)) = data_url.split_once(";base64,") else {
            return false;
        };
        if encoded.len() > LIMIT.div_ceil(3) * 4 {
            return false;
        }
        let Ok(bytes) = STANDARD.decode(encoded) else {
            return false;
        };
        if bytes.len() > LIMIT {
            return false;
        }
        match mime {
            "data:image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "data:image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "data:image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            "data:image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        }
    }
}
impl Message {
    fn valid(&self) -> bool {
        valid_id(&self.id)
            && self
                .parent_id
                .as_deref()
                .is_none_or(|p| valid_id(p) && p != self.id)
            && self.branch_id.as_deref().is_none_or(valid_id)
            && self.sibling_branch_ids.as_ref().is_none_or(|links| {
                links.len() <= 256
                    && links.iter().collect::<HashSet<_>>().len() == links.len()
                    && links
                        .iter()
                        .all(|s| valid_id(s) && self.branch_id.as_ref() != Some(s))
            })
            && matches!(self.role.as_str(), "user" | "system" | "assistant")
            && self.reply.valid()
            && self
                .attachments
                .as_ref()
                .is_none_or(|items| self.role == "user" && items.iter().all(Attachment::valid))
            && self.channel.is_none_or(|channel| channel < 4)
            && self.stage.as_ref().is_none_or(|stage| valid_id(&stage.run))
            && self.comparison_id.as_deref().is_none_or(valid_id)
            && self
                .lane
                .as_deref()
                .is_none_or(|lane| matches!(lane, "primary" | "secondary"))
            && self
                .versions
                .as_ref()
                .is_none_or(|versions| versions.iter().all(Reply::valid))
            && self.version.is_none_or(|index| {
                self.versions
                    .as_ref()
                    .is_some_and(|versions| index <= versions.len())
            })
    }
}
fn decode(raw: &str, id: &str, revision: i64) -> Option<Metadata> {
    let meta: Metadata = serde_json::from_str(raw).ok()?;
    meta.valid(id, revision).then_some(meta)
}

fn upgrade_v1(id: &str, raw: &str) -> Option<(String, Scope)> {
    let mut data: Value = serde_json::from_str(raw).ok()?;
    let map = data.as_object_mut()?;
    let enabled = map.remove("thinking")?.as_bool()?;
    let intent = if !enabled {
        json!({"mode":"default"})
    } else if map.get("protocol")?.as_str()? == "anthropic-messages" {
        json!({"mode":"budget","tokens":2048})
    } else {
        json!({"mode":"effort","effort":"high"})
    };
    map.insert("reasoning".into(), intent);
    map.insert("schemaVersion".into(), json!(2));
    map.insert("revision".into(), json!(1));
    // v1 stored messages in their own table. Do not deserialize/rewrite those rows.
    let upgraded = data.to_string();
    let meta = decode(&upgraded, id, 1)?;
    Some((upgraded, meta.summary.scope))
}
fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if !(0..=SCHEMA_VERSION).contains(&version) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if version == 0 {
        tx.execute_batch(V1)?;
    }
    if version < 2 {
        tx.execute_batch(
            "ALTER TABLE conversations ADD COLUMN source TEXT;
            ALTER TABLE conversations ADD COLUMN gateway TEXT;
            ALTER TABLE conversations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
            CREATE INDEX scoped_recent ON conversations(source,gateway,updated_at DESC,id DESC);",
        )?;
        let mut query = tx.prepare("SELECT id,metadata FROM conversations")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let (Ok(id), Ok(raw)) = (row.get::<_, String>(0), row.get::<_, String>(1)) else {
                continue;
            };
            // Null source quarantines malformed metadata in place, including its FK children.
            if let Some((updated, scope)) = upgrade_v1(&id, &raw) {
                tx.execute(
                    "UPDATE conversations SET metadata=?2, source=?3,gateway=?4 WHERE id=?1",
                    params![id, updated, scope.source, scope.gateway],
                )?;
            }
        }
        tx.pragma_update(None, "user_version", 2)?;
    }
    if version < 3 {
        tx.execute_batch(
            "CREATE TABLE async_jobs (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, updated_at INTEGER NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>0), payload TEXT NOT NULL
        );
        CREATE INDEX jobs_state ON async_jobs(status,updated_at DESC,id);",
        )?;
    }
    // v5 stores optional branch edges inside existing JSON. Never reserialize
    // old messages, quarantined rows, attachments or async jobs on upgrade.
    if version < SCHEMA_VERSION {
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    tx.commit()
}

impl Database {
    // Quick Ask can only insert a fresh, single-turn chat. It cannot address an existing row.
    pub fn import_question(
        &self,
        p: crate::quick::Prompt,
        answer: String,
        reasoning: String,
        stopped: bool,
    ) -> DbResult<String> {
        let new_id = || uuid::Uuid::new_v4().to_string();
        let id = new_id();
        let date = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let source = if p.gateway.is_some() { "live" } else { "demo" };
        let change = json!({"id":id,"revision":0,"metadata":{
            "schemaVersion":2,"revision":0,"id":id,"source":source,"gateway":p.gateway,
            "title":p.question.chars().take(30).collect::<String>(),"updatedAt":date,"model":p.model,
            "protocol":p.protocol,"temperature":0.7,"reasoning":p.reasoning,"systemPrompt":""
        },"removed":[],"upserts":[
            {"id":new_id(),"source":source,"createdAt":date,"role":"user","content":p.question},
            {"id":new_id(),"source":source,"createdAt":date,"role":"assistant","model":p.model,
             "content":answer,"reasoningContent":reasoning,"state":if stopped{"stopped"}else{"complete"}}
        ]});
        self.apply(serde_json::from_value(change).map_err(|_| DB_ERROR)?)?;
        Ok(id)
    }
    pub fn open(dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(dir)?;
        let mut db = Connection::open(dir.join("astelume.sqlite3"))?;
        db.execute_batch(
            "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout=5000;",
        )?;
        migrate(&mut db)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS project_documents(
          scope TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
          PRIMARY KEY(scope,project,id)
        )",
        )?;
        Ok(Self(Mutex::new(db)))
    }

    fn apply(&self, change: Change) -> DbResult<i64> {
        let Change {
            id,
            revision,
            metadata,
            upserts,
            removed,
            replace_messages,
        } = change;
        let mut ids = HashSet::new();
        if !valid_id(&id)
            || revision < 0
            || !upserts.iter().all(|m| m.valid() && ids.insert(&m.id))
            || !removed.iter().all(|key| valid_id(key) && ids.insert(key))
        {
            return Err(DB_ERROR);
        }
        let mut db = self.0.lock().map_err(|_| DB_ERROR)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| DB_ERROR)?;
        let prior = tx
            .query_row(
                "SELECT metadata,revision FROM conversations WHERE id=?1",
                [&id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|_| DB_ERROR)?;
        if prior.as_ref().map_or(0, |p| p.1) != revision {
            return Err(CONFLICT);
        }
        let next = revision.checked_add(1).ok_or(DB_ERROR)?;
        let mut meta = match (metadata, prior) {
            (None, None) => return Err(CONFLICT),
            (Some(m), None) => m,
            (new, Some((raw, _))) => {
                let mut old = decode(&raw, &id, revision).ok_or(DB_ERROR)?;
                if let Some(m) = new {
                    if old.summary.scope != m.summary.scope {
                        return Err(DB_ERROR);
                    }
                    m
                } else {
                    old.summary.cursor.updated_at =
                        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
                    old
                }
            }
        };
        if !meta.valid(&id, revision) {
            return Err(DB_ERROR);
        }
        meta.summary.revision = next;
        let updated = &meta.summary.cursor.updated_at;
        let payload = clean_payload(&meta)?;
        if revision==0 {
            tx.execute("INSERT INTO conversations(id,updated_at,metadata,source,gateway,revision) VALUES(?1,?2,?3,?4,?5,1)",
                params![id,updated,payload,meta.summary.scope.source,meta.summary.scope.gateway]).map_err(|_|DB_ERROR)?;
        }else if tx.execute("UPDATE conversations SET updated_at=?2,metadata=?3,revision=revision+1 WHERE id=?1 AND revision=?4",params![id,updated,payload,revision]).map_err(|_|DB_ERROR)?!=1{
            return Err(CONFLICT)
        }
        // A reviewed incoming transcript must preserve its exact order,
        // even if it contains a subset of existing message IDs. Same CAS transaction.
        if replace_messages {
            tx.execute("DELETE FROM messages WHERE conversation_id=?1", [&id])
                .map_err(|_| DB_ERROR)?;
        }
        for key in removed {
            tx.execute(
                "DELETE FROM messages WHERE conversation_id=?1 AND message_id=?2",
                params![id, key],
            )
            .map_err(|_| DB_ERROR)?;
        }
        for message in upserts {
            tx.execute("INSERT INTO messages(conversation_id,message_id,position,payload)
                VALUES(?1,?2,(SELECT COALESCE(MAX(position)+1,0) FROM messages WHERE conversation_id=?1),?3)
                ON CONFLICT(conversation_id,message_id) DO UPDATE SET payload=excluded.payload WHERE messages.payload<>excluded.payload",
                params![id,message.id,clean_payload(&message)?]).map_err(|_|DB_ERROR)?;
        }
        tx.commit().map_err(|_| DB_ERROR)?;
        Ok(next)
    }

    fn scopes(&self) -> DbResult<Vec<Scope>> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        let mut query = db
            .prepare(
                "SELECT DISTINCT source,gateway FROM conversations WHERE source IN ('demo','live')",
            )
            .map_err(|_| DB_ERROR)?;
        let rows = query
            .query_map([], |row| {
                Ok(Scope {
                    source: row.get(0)?,
                    gateway: row.get(1)?,
                })
            })
            .map_err(|_| DB_ERROR)?;
        let mut scopes = Vec::new();
        for row in rows {
            let scope = row.map_err(|_| DB_ERROR)?;
            if scope.gateway.as_ref().is_none_or(|g| !SECRETS.is_match(g)) {
                scopes.push(scope)
            }
        }
        Ok(scopes)
    }

    fn summaries(&self, scope: Scope, cursor: Option<Cursor>, limit: usize) -> DbResult<Page> {
        if !(1..=100).contains(&limit) {
            return Err(DB_ERROR);
        }
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        let mut query = db
            .prepare(
                "SELECT id,metadata,revision,updated_at FROM conversations
            WHERE source=?1 AND gateway IS ?2 AND (?3 IS NULL OR (updated_at,id)<(?3,?4))
            ORDER BY updated_at DESC,id DESC",
            )
            .map_err(|_| DB_ERROR)?;
        let mut rows = query
            .query(params![
                scope.source,
                scope.gateway,
                cursor.as_ref().map(|c| &c.updated_at),
                cursor.as_ref().map(|c| &c.id)
            ])
            .map_err(|_| DB_ERROR)?;
        let mut items: Vec<Summary> = Vec::new();
        let mut next_cursor = None;
        while let Some(row) = rows.next().map_err(|_| DB_ERROR)? {
            let Some(meta) = read_meta(row) else { continue };
            if meta.summary.scope != scope {
                continue;
            }
            if items.len() == limit {
                let last = &items[limit - 1].cursor;
                next_cursor = Some(Cursor {
                    id: last.id.clone(),
                    updated_at: last.updated_at.clone(),
                });
                break;
            }
            items.push(meta.summary);
        }
        Ok(Page { items, next_cursor })
    }
    fn count(&self) -> DbResult<i64> {
        self.0
            .lock()
            .map_err(|_| DB_ERROR)?
            .query_row(
                "SELECT count(*) FROM conversations WHERE source IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .map_err(|_| DB_ERROR)
    }
    // One ordered join for the selected conversation, or the whole database only on explicit export.
    fn load(&self, selected: Option<&str>) -> DbResult<Vec<Conversation>> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        let filter = if selected.is_some() {
            "AND c.id=?1"
        } else {
            ""
        };
        let mut query = db
            .prepare(&format!(
                "SELECT c.id,c.metadata,c.revision,c.updated_at,m.message_id,m.payload
            FROM conversations c LEFT JOIN messages m ON c.id=m.conversation_id
            WHERE c.source IS NOT NULL {filter} ORDER BY c.updated_at DESC,c.id DESC,m.position"
            ))
            .map_err(|_| DB_ERROR)?;
        let mut rows = query
            .query(rusqlite::params_from_iter(selected))
            .map_err(|_| DB_ERROR)?;
        let mut result: Vec<Conversation> = Vec::new();
        let mut last = None;
        let mut valid = false;
        while let Some(row) = rows.next().map_err(|_| DB_ERROR)? {
            let Ok(id) = row.get::<_, String>(0) else {
                continue;
            };
            if last.as_ref() != Some(&id) {
                last = Some(id);
                let Some(metadata) = read_meta(row) else {
                    valid = false;
                    continue;
                };
                valid = true;
                result.push(Conversation {
                    metadata,
                    messages: vec![],
                });
            }
            if !valid {
                continue;
            }
            let (Ok(key), Ok(payload)) = (row.get::<_, String>(4), row.get::<_, String>(5)) else {
                continue;
            };
            if let Ok(m) = serde_json::from_str::<Message>(&payload) {
                if m.id == key && m.valid() {
                    result.last_mut().ok_or(DB_ERROR)?.messages.push(m);
                }
            }
        }
        Ok(result)
    }
    fn delete(&self, id: &str, revision: i64) -> DbResult<()> {
        let db = self.0.lock().map_err(|_| DB_ERROR)?;
        if db
            .execute(
                "DELETE FROM conversations WHERE id=?1 AND revision=?2 AND source IS NOT NULL",
                params![id, revision],
            )
            .map_err(|_| DB_ERROR)?
            != 1
        {
            return Err(CONFLICT);
        }
        Ok(())
    }
}
fn read_meta(row: &rusqlite::Row<'_>) -> Option<Metadata> {
    let metadata = decode(
        &row.get::<_, String>(1).ok()?,
        &row.get::<_, String>(0).ok()?,
        row.get(2).ok()?,
    )?;
    (metadata.summary.cursor.updated_at == row.get::<_, String>(3).ok()?).then_some(metadata)
}

#[tauri::command]
pub async fn astelume_db_scopes(db: tauri::State<'_, Database>) -> DbResult<Vec<Scope>> {
    db.scopes()
}
#[tauri::command]
pub async fn astelume_db_summaries(
    db: tauri::State<'_, Database>,
    scope: Scope,
    cursor: Option<Cursor>,
    limit: usize,
) -> DbResult<Page> {
    db.summaries(scope, cursor, limit)
}
#[tauri::command]
pub async fn astelume_db_count(db: tauri::State<'_, Database>) -> DbResult<i64> {
    db.count()
}
#[tauri::command]
pub async fn astelume_db_get(
    db: tauri::State<'_, Database>,
    id: String,
) -> DbResult<Option<Conversation>> {
    Ok(db.load(Some(&id))?.pop())
}
#[tauri::command]
pub async fn astelume_db_list_conversations(
    db: tauri::State<'_, Database>,
) -> DbResult<Vec<Conversation>> {
    db.load(None)
}
#[tauri::command]
pub async fn astelume_db_apply(db: tauri::State<'_, Database>, change: Change) -> DbResult<i64> {
    db.apply(change)
}
#[tauri::command]
pub async fn astelume_db_delete_conversation(
    db: tauri::State<'_, Database>,
    id: String,
    revision: i64,
) -> DbResult<()> {
    db.delete(&id, revision)
}

mod jobs;
use jobs::Job;
#[tauri::command]
pub async fn astelume_db_jobs(db: tauri::State<'_, Database>) -> DbResult<Vec<Job>> {
    db.jobs()
}
#[tauri::command]
pub async fn astelume_db_save_job(db: tauri::State<'_, Database>, task: Job) -> DbResult<()> {
    db.save_job(task)
}
#[tauri::command]
pub async fn astelume_db_remove_job(
    db: tauri::State<'_, Database>,
    id: String,
    revision: i64,
) -> DbResult<()> {
    db.remove_job(id, revision)
}

#[cfg(test)]
#[path = "db_tests.rs"]
mod tests;
