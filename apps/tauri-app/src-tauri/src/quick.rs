use crate::{db::Database, keyring};
use serde::{Deserialize, Serialize};
use std::sync::{LazyLock, Mutex};
use tauri::{ipc::Channel, Emitter, Manager};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct QuickState(Mutex<Option<(String, oneshot::Sender<()>)>>);

#[derive(Serialize)]
pub struct Status {
    gateway: Option<String>,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Thinking {
    #[default]
    Default,
    Off,
    Effort {
        effort: String,
    },
    Adaptive {
        effort: String,
    },
    Budget {
        tokens: u32,
    },
    Custom {
        field: String,
        value: String,
    },
}

fn extension_word(value: &str) -> bool {
    static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)^(?:persistent|default|budget|adaptive|constructor|prototype|bearer|api[-_]?key|secret|token|password|[a-f0-9]{32})$|(?:^|[^a-z0-9])(?:sk[-_]|rk[-_]|pk[-_](?:test|live)|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA[A-Z0-9]{16}|AIza|eyJ[\w-]+\.|(?:api[-_]?key|bearer|auth[-_]?token|password|secret|token)[-_: ])").unwrap()
    });
    value.len() <= 32
        && value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        && !SECRET.is_match(value)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Prompt {
    pub id: String,
    pub model: String,
    #[serde(default)]
    pub reasoning: Thinking,
    pub protocol: String,
    pub question: String,
    pub gateway: Option<String>,
}
impl Prompt {
    fn body(&self) -> Result<serde_json::Value, &'static str> {
        use serde_json::json;
        let messages = json!([{"role":"user","content":self.question}]);
        let mut body = json!({"model":self.model,"stream":true});
        let protocol = self.protocol.as_str();
        let slot = match protocol {
            "openai-responses" => {
                body["input"] = messages;
                "reasoning.effort"
            }
            "openai-chat" => {
                body["messages"] = messages;
                "reasoning_effort"
            }
            "anthropic-messages" => {
                body["messages"] = messages;
                body["max_tokens"] = json!(8192);
                "output_config.effort"
            }
            "gemini"
                if !matches!(self.model.as_str(), "" | "." | "..")
                    && self
                        .model
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)) =>
            {
                body = json!({"contents":[{"role":"user","parts":[{"text":self.question}]}]});
                "thinkingConfig.thinkingLevel"
            }
            _ => return Err("协议未接入"),
        };
        let allowed =
            |v: &str| matches!(v, "minimal" | "low" | "medium" | "high" | "xhigh" | "max");
        let effort = match &self.reasoning {
            Thinking::Default => return Ok(body),
            Thinking::Off if protocol != "gemini" => "off",
            Thinking::Effort { effort } if allowed(effort) && protocol != "anthropic-messages" => {
                effort
            }
            Thinking::Adaptive { effort }
                if allowed(effort) && protocol == "anthropic-messages" =>
            {
                effort
            }
            Thinking::Custom { field, value } if field == slot && extension_word(value) => {
                if let Some(base) = &self.gateway {
                    let url = reqwest::Url::parse(base).map_err(|_| "网关地址无效")?;
                    if matches!(
                        url.host_str().unwrap_or_default().trim_end_matches('.'),
                        "api.openai.com"
                            | "api.anthropic.com"
                            | "generativelanguage.googleapis.com"
                    ) {
                        return Err("仅限已解锁的兼容网关");
                    }
                }
                value
            }
            Thinking::Budget { tokens } if protocol == "anthropic-messages" => {
                let name = self
                    .model
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase()
                    .replace('.', "-");
                static CLAUDE_4: LazyLock<regex::Regex> = LazyLock::new(|| {
                    regex::Regex::new(
                        r"^claude-(?:opus|sonnet|haiku)-4(?:$|-(?:[0156]|[0-9]{8}|latest)(?:-|$))",
                    )
                    .unwrap()
                });
                let max = if CLAUDE_4.is_match(&name) {
                    32768
                } else if name == "claude-3-7-sonnet" || name.starts_with("claude-3-7-sonnet-") {
                    8192
                } else {
                    return Err("此模型不支持手动思考预算");
                };
                if !(1024..=max - 2048).contains(tokens) {
                    return Err("请为正文保留至少 2048 Tokens");
                }
                body["thinking"] = json!({"type":"enabled","budget_tokens":tokens});
                body["max_tokens"] = json!(8192.max(tokens + 2048));
                return Ok(body);
            }
            _ => return Err("快速提问不支持该思考设置"),
        };
        let openai = if effort == "off" { "none" } else { effort };
        match protocol {
            "openai-chat" => body["reasoning_effort"] = json!(openai),
            "openai-responses" => body["reasoning"] = json!({"effort":openai,"summary":"auto"}),
            "anthropic-messages" if effort == "off" => {
                body["thinking"] = json!({"type":"disabled"})
            }
            "anthropic-messages" => {
                body["thinking"] = json!({"type":"adaptive"});
                body["output_config"] = json!({"effort":effort});
            }
            "gemini" => {
                body["generationConfig"] =
                    json!({"thinkingConfig":{"thinkingLevel":effort.to_ascii_uppercase()}})
            }
            _ => return Err("协议未接入"),
        }
        Ok(body)
    }
    fn validate(&self) -> Result<(), &'static str> {
        if uuid::Uuid::parse_str(&self.id).is_err()
            || self.model.trim().is_empty()
            || self.model.len() > 256
            || self.question.trim().is_empty()
            || self.question.len() > 64 * 1024
            || !matches!(
                self.protocol.as_str(),
                "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini"
            )
        {
            return Err("无效的快速提问");
        }
        self.body().map(|_| ())
    }
    fn credentials(&self) -> Result<(String, String), &'static str> {
        self.validate()?;
        let (base, key) = keyring::tool_secret("gateway.primary")?;
        if Some(&base) != self.gateway.as_ref() {
            return Err("网关已更换，请重新提问");
        }
        Ok((base, key))
    }
}
#[tauri::command]
pub async fn astelume_quick_status() -> Result<Status, &'static str> {
    Ok(Status {
        gateway: keyring::tool_secret("gateway.primary").ok().map(|p| p.0),
    })
}

async fn stream(prompt: &Prompt, chunks: Channel<Vec<u8>>) -> Result<(), &'static str> {
    let (base, key) = prompt.credentials()?;
    let client = crate::network::routing::direct(
        crate::network::routing::NetworkPurpose::GatewayInference,
        180,
    )?;
    let data = prompt.body()?;
    let request = match prompt.protocol.as_str() {
        "openai-chat" => client
            .post(format!("{base}/v1/chat/completions"))
            .bearer_auth(key),
        "openai-responses" => client.post(format!("{base}/v1/responses")).bearer_auth(key),
        "anthropic-messages" => client
            .post(format!("{base}/v1/messages"))
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01"),
        "gemini" => client
            .post(format!(
                "{base}/v1beta/models/{}:streamGenerateContent?alt=sse",
                prompt.model
            ))
            .header("x-goog-api-key", key),
        _ => return Err("协议未接入"),
    };
    let mut response = request
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .body(data.to_string())
        .send()
        .await
        .map_err(|_| "快速提问连接失败")?;
    if !response.status().is_success() {
        return Err("网关拒绝了快速提问");
    }
    let mut size = 0;
    while let Some(buf) = response.chunk().await.map_err(|_| "快速提问中断")? {
        size += buf.len();
        if size > 8 * 1024 * 1024 {
            return Err("响应过大，请在主窗口继续");
        }
        chunks
            .send(buf.to_vec())
            .map_err(|_| "快速提问窗口已关闭")?;
    }
    Ok(())
}

#[tauri::command]
pub async fn astelume_quick_stream(
    state: tauri::State<'_, QuickState>,
    prompt: Prompt,
    chunks: Channel<Vec<u8>>,
) -> Result<(), &'static str> {
    let (sender, receiver) = oneshot::channel();
    {
        let mut guard = state.0.lock().map_err(|_| "快速提问不可用")?;
        if guard.is_some() {
            return Err("请先停止上一条提问");
        }
        *guard = Some((prompt.id.clone(), sender));
    }
    let result =
        tokio::select! {result=stream(&prompt,chunks)=>result,_=receiver=>Err("已停止生成")};
    if let Ok(mut guard) = state.0.lock() {
        if guard.as_ref().is_some_and(|p| p.0 == prompt.id) {
            *guard = None;
        }
    }
    result
}
impl QuickState {
    pub fn cancel(&self, id: Option<&str>) {
        if let Ok(mut guard) = self.0.lock() {
            if id.is_none_or(|id| guard.as_ref().is_some_and(|v| v.0 == id)) {
                if let Some((_, tx)) = guard.take() {
                    let _ = tx.send(());
                }
            }
        }
    }
}
#[tauri::command]
pub async fn astelume_quick_cancel(
    state: tauri::State<'_, QuickState>,
    id: String,
) -> Result<(), &'static str> {
    state.cancel(Some(&id));
    Ok(())
}

#[tauri::command]
pub async fn astelume_quick_transfer(
    app: tauri::AppHandle,
    prompt: Prompt,
    answer: String,
    reasoning: String,
    stopped: bool,
) -> Result<(), &'static str> {
    prompt.validate()?;
    if prompt.gateway.is_some() {
        prompt.credentials()?;
    }
    if answer.len() + reasoning.len() > 4 * 1024 * 1024 {
        return Err("会话过大");
    }
    let id = app
        .state::<Database>()
        .import_question(prompt, answer, reasoning, stopped)?;
    #[cfg(desktop)]
    crate::quick_ask::reveal(&app, false);
    // Saving succeeded. Never encourage a duplicate save on a failed UI event.
    let _ = app.emit_to("main", "astelume://open-main", id);
    if let Some(quick) = app.get_webview_window("quick-ask") {
        let _ = quick.hide();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn prompt(protocol: &str, reasoning: Value) -> Prompt {
        serde_json::from_value(json!({"id":uuid::Uuid::new_v4().to_string(),"model":"example","question":"test","gateway":null,"protocol":protocol,"reasoning":reasoning})).unwrap()
    }
    #[test]
    fn quick_effort_maps_to_one_scoped_protocol_field() {
        let effort = json!({"mode":"effort","effort":"high"});
        let chat = prompt("openai-chat", effort.clone()).body().unwrap();
        assert_eq!(chat["reasoning_effort"], "high");
        let responses = prompt("openai-responses", effort).body().unwrap();
        assert_eq!(responses["reasoning"]["effort"], "high");
        assert_eq!(responses["input"].as_array().unwrap().len(), 1);
        let messages = prompt(
            "anthropic-messages",
            json!({"mode":"adaptive","effort":"low"}),
        )
        .body()
        .unwrap();
        assert_eq!(messages["output_config"]["effort"], "low");
        assert_eq!(messages["thinking"]["type"], "adaptive");
    }
    #[test]
    fn quick_inherits_extension_off_budget_and_native_gemini() {
        let ext = |field: &str, value: &str| json!({"mode":"custom", "field":field, "value":value});
        let messages = prompt("anthropic-messages", ext("output_config.effort", "ultra"))
            .body()
            .unwrap();
        assert_eq!(messages["thinking"]["type"], "adaptive");
        assert_eq!(messages["output_config"]["effort"], "ultra");
        let off = prompt("openai-responses", json!({"mode":"off"}))
            .body()
            .unwrap();
        assert_eq!(off["reasoning"], json!({"effort":"none","summary":"auto"}));
        let native = prompt("gemini", ext("thinkingConfig.thinkingLevel", "ultra"))
            .body()
            .unwrap();
        assert_eq!(
            native["generationConfig"]["thinkingConfig"]["thinkingLevel"],
            "ULTRA"
        );
        assert!(native.get("stream").is_none());
        assert_eq!(native["contents"][0]["parts"][0]["text"], "test");
        let mut manual = prompt("anthropic-messages", json!({"mode":"budget","tokens":8192}));
        manual.model = "claude-sonnet-4-5".into();
        assert_eq!(manual.body().unwrap()["max_tokens"], 10240);
        manual.reasoning = Thinking::Budget { tokens: 30721 };
        assert!(manual.validate().is_err());
        manual.model = "vendor/claude-3.7-sonnet".into();
        manual.reasoning = Thinking::Budget { tokens: 6144 };
        assert_eq!(manual.body().unwrap()["max_tokens"], 8192);
        manual.reasoning = Thinking::Budget { tokens: 6145 };
        assert!(manual.validate().is_err());
        manual.model = "claude-opus-4-8".into();
        manual.reasoning = Thinking::Budget { tokens: 2048 };
        assert!(manual.validate().is_err());
        let mut bad = prompt("gemini", json!({"mode":"default"}));
        bad.model = "../wrong?key".into();
        assert!(bad.validate().is_err());
        for word in [
            "Persistent",
            "persistent",
            "sk-not-a-key",
            "a b",
            "a\nb",
            "xoxb-foo",
            "123",
            "verylong".repeat(5).as_str(),
        ] {
            assert!(prompt("openai-chat", ext("reasoning_effort", word))
                .validate()
                .is_err());
        }
        assert!(prompt("openai-chat", ext("headers", "ultra"))
            .validate()
            .is_err());
        let mut direct = prompt("openai-chat", ext("reasoning_effort", "ultra"));
        direct.gateway = Some("https://api.openai.com".into());
        assert!(direct.validate().is_err());
    }
    #[test]
    fn quick_rejects_wrong_protocol_unsafe_extensions_and_out_of_range_budgets() {
        for reasoning in [
            json!({"mode":"effort","effort":"persistent"}),
            json!({"mode":"adaptive","effort":"low"}),
            json!({"mode":"budget","tokens":1024}),
        ] {
            assert!(prompt("openai-chat", reasoning).validate().is_err());
        }
        assert!(
            prompt("anthropic-messages", json!({"mode":"budget","tokens":8000}))
                .validate()
                .is_err()
        );
        assert!(serde_json::from_value::<Thinking>(
            json!({"mode":"effort","effort":"low","system":"no"})
        )
        .is_err());
    }
}
