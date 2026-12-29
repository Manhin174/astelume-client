use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

mod runner;
const STALE: &str = "审批已消费、载荷已变化或状态已过期，请按审批 ID 对账";
const IO_TASK: &str = "工作区文件无效、包含敏感内容或已变化";
const TOO_LARGE: &str = "仅支持不超过 32 KiB 的单个 UTF-8 文本文件";
const UNKNOWN: &str = "主机中断，无法确定动作结果，未重派。请核对本机记录";

#[derive(Serialize, Deserialize, Clone)]
struct Intent {
    version: u8,
    approval_id: String,
    task_id: String,
    device: String,
    workspace: String,
    canonical_root: PathBuf,
    path: String,
    action: String,
    mode: Mode,
    agent: Agent,
    description: String,
    program: Option<Program>,
    arguments: Vec<String>,
    input_sha256: String,
    stdin_sha256: Option<String>,
    replacement: Option<String>,
    expires_at: i64,
}
#[derive(Serialize, Deserialize, Clone)]
struct Step {
    intent: Intent,
    view: Approval,
}
#[derive(Serialize, Deserialize)]
struct Record {
    owner: String,
    submission: Submission,
    steps: Vec<Step>,
}
fn diff(path: &str, text: &str, next: &str) -> String {
    similar::TextDiff::from_lines(text, next)
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{path}"), &format!("b/{path}"))
        .to_string()
}
impl Record {
    fn current(&self) -> Result<&Step> {
        self.steps.last().ok_or(STALE)
    }
    fn current_mut(&mut self) -> Result<&mut Step> {
        self.steps.last_mut().ok_or(STALE)
    }
    fn task(&self) -> Task {
        let s = &self.submission;
        Task {
            task_id: s.task_id.clone(),
            workspace: s.workspace.clone(),
            path: s.path.clone(),
            description: redact(&s.description),
            agent: s.agent.clone(),
            mode: s.mode.clone(),
            approvals: self.steps.iter().map(|step| step.view.clone()).collect(),
        }
    }
    fn save(&self, store: &Store) -> Result<()> {
        let step = self.current()?;
        store.put("approval", &step.view.approval_id, &self.submission.task_id)?;
        store.put("task", &self.submission.task_id, self)
    }
    fn expire(&mut self, store: &Store) -> Result<()> {
        let step = self.current_mut()?;
        if step.view.status == Status::Pending && now() >= step.intent.expires_at {
            step.view.status = Status::Expired;
            self.save(store)?;
            store.audit(&self.owner, "approval-expired")?;
        }
        Ok(())
    }
    fn prepare(&mut self, config: &Config, text: &str, replacement: Option<String>) -> Result<()> {
        let task = &self.submission;
        let root = config
            .allowed_workspaces
            .get(&task.workspace)
            .ok_or(DENIED)?;
        let (action, program) = match (&task.agent, &replacement) {
            (_, Some(_)) if task.mode == Mode::WorkspaceWrite => ("apply_patch", None),
            (Agent::Local, None) if task.mode == Mode::ReadOnly => ("inspect", None),
            (Agent::Codex, None) => ("run_agent", Some(config.codex.clone().ok_or(DENIED)?)),
            (Agent::Claude, None) => ("run_agent", Some(config.claude.clone().ok_or(DENIED)?)),
            _ => return Err(INVALID),
        };
        if let Some(next) = replacement.as_ref() {
            if next.len() > 32 * 1024 {
                return Err(TOO_LARGE);
            }
            if next.contains('\0') || next == text || redact(next) != *next || redact(text) != text
            {
                return Err(IO_TASK);
            }
        }
        let diff = replacement
            .as_ref()
            .map(|next| diff(&task.path, text, next));
        let mut intent = Intent {
            version: 1,
            approval_id: uuid::Uuid::new_v4().to_string(),
            device: self.owner.clone(),
            task_id: task.task_id.clone(),
            workspace: task.workspace.clone(),
            canonical_root: root.clone(),
            path: task.path.clone(),
            action: action.into(),
            mode: task.mode.clone(),
            agent: task.agent.clone(),
            description: task.description.clone(),
            arguments: if program.is_some() {
                runner::arguments(&task.agent)?
            } else {
                Vec::new()
            },
            program,
            input_sha256: hash(text),
            stdin_sha256: None,
            replacement,
            expires_at: now() + 300,
        };
        if intent.program.is_some() {
            intent.stdin_sha256 = Some(hash(runner::stdin_payload(&intent, text)?));
        }
        let summary=match action{
            "apply_patch"=>format!("仅替换 {} / {} · 原文 SHA-256 {}",task.workspace,task.path,intent.input_sha256),
            "inspect"=>format!("本机只读分析 {} / {} · 不启动外部程序",task.workspace,task.path),
            _=>format!("启动 {:?} {} · 程序 SHA-256 {} · 原文 SHA-256 {} · 标准输入 SHA-256 {} · 将发送本文件与任务说明，可能计费",
                task.agent,serde_json::to_string(&intent.arguments).map_err(|_|INVALID)?,intent.program.as_ref().ok_or(DENIED)?.sha256,intent.input_sha256,intent.stdin_sha256.as_ref().ok_or(STALE)?),
        };
        let view = Approval {
            approval_id: intent.approval_id.clone(),
            intent_hash: hash(payload(&intent)?),
            action: action.into(),
            summary,
            expires_at: intent.expires_at,
            status: Status::Pending,
            result: None,
            diff,
        };
        self.steps.push(Step { intent, view });
        Ok(())
    }
}

impl Host {
    pub(super) fn recover_tasks(&mut self) -> Result<()> {
        for mut item in self.store.list::<Record>("task")? {
            if item.current()?.view.status == Status::ApprovedRunning {
                let step = item.current_mut()?;
                let applied = step.intent.replacement.as_ref().is_some_and(|next| {
                    self.config.allowed_workspaces.get(&step.intent.workspace)
                        == Some(&step.intent.canonical_root)
                        && workspace::read(&step.intent.canonical_root, &step.intent.path).as_ref()
                            == Ok(next)
                });
                step.view.status = Status::Completed;
                step.view.result = Some(
                    if applied {
                        "重启后已核对目标内容"
                    } else {
                        UNKNOWN
                    }
                    .into(),
                );
                item.save(&self.store)?;
                self.store
                    .audit(&item.owner, "outcome-reconciled-no-retry")?;
            } else {
                item.expire(&self.store)?;
            }
        }
        Ok(())
    }
    fn load_task(&self, public: &str, id: &str) -> Result<Record> {
        let mut item = self.store.get::<Record>("task", id)?.ok_or(DENIED)?;
        if item.owner != public
            || !self
                .config
                .allowed_workspaces
                .contains_key(&item.submission.workspace)
        {
            return Err(DENIED);
        }
        item.expire(&self.store)?;
        Ok(item)
    }
    fn find(&self, public: &str, id: &str) -> Result<Record> {
        let task = self.store.get::<String>("approval", id)?.ok_or(DENIED)?;
        let record = self.load_task(public, &task)?;
        if !record.steps.iter().any(|s| s.view.approval_id == id) {
            return Err(DENIED);
        }
        Ok(record)
    }
    pub(super) fn reconcile(&self, public: &str, id: &str) -> Result<Task> {
        Ok(self.find(public, id)?.task())
    }
    pub(super) fn tasks(&self, public: &str) -> Result<Vec<Task>> {
        let mut tasks = Vec::new();
        let mut bytes = 0;
        for mut item in self.store.list::<Record>("task")? {
            if item.owner != public
                || !self
                    .config
                    .allowed_workspaces
                    .contains_key(&item.submission.workspace)
            {
                continue;
            }
            item.expire(&self.store)?;
            let task = item.task();
            bytes += payload(&task)?.len();
            if bytes > MAX_FRAME / 2 || tasks.len() >= 24 {
                break;
            }
            tasks.push(task)
        }
        Ok(tasks)
    }
    pub(super) fn submit(&mut self, public: &str, mut submission: Submission) -> Result<Task> {
        let task = &submission;
        if uuid::Uuid::parse_str(&task.task_id)
            .map_err(|_| INVALID)?
            .to_string()
            != task.task_id
            || task.description.trim().is_empty()
            || task.description.len() > 2048
            || task.description.contains('\0')
            || redact(&task.description) != task.description
            || redact(&task.path) != task.path
        {
            return Err(INVALID);
        }
        if self.store.get::<Record>("task", &task.task_id)?.is_some() {
            return Err(STALE);
        }
        if task.replacement.is_some()
            && (task.agent != Agent::Local || task.mode != Mode::WorkspaceWrite)
        {
            return Err(DENIED);
        }
        let root = self
            .config
            .allowed_workspaces
            .get(&task.workspace)
            .ok_or(DENIED)?;
        let text = workspace::read(root, &task.path)?;
        if task.agent != Agent::Local && redact(&text) != text {
            return Err(IO_TASK);
        }
        let next = submission.replacement.take();
        let mut item = Record {
            owner: public.into(),
            submission,
            steps: Vec::new(),
        };
        item.prepare(&self.config, &text, next)?;
        item.save(&self.store)?;
        self.store.audit(public, "task-submitted")?;
        self.store
            .emit(&item.submission.task_id, "status", "等待单次审批")?;
        Ok(item.task())
    }
    pub(super) fn decide(
        &mut self,
        shared: Shared,
        public: &str,
        receipt: Receipt,
    ) -> Result<Task> {
        self.active(public)?;
        receipt.verify(public)?;
        let mut item = self.find(public, &receipt.approval_id)?;
        let submission = &item.submission;
        let step = item.current()?;
        let intent = &step.intent;
        if step.view.status != Status::Pending
            || intent.approval_id != receipt.approval_id
            || step.view.approval_id != receipt.approval_id
            || receipt.intent_hash != step.view.intent_hash
            || hash(payload(intent)?) != receipt.intent_hash
            || now() >= intent.expires_at
            || intent.device != public
            || intent.task_id != submission.task_id
            || intent.workspace != submission.workspace
            || intent.path != submission.path
            || intent.description != submission.description
            || intent.mode != submission.mode
            || intent.agent != submission.agent
            || step.view.action != intent.action
            || step.view.expires_at != intent.expires_at
        {
            return Err(STALE);
        }
        if receipt.decision == Decision::Reject {
            item.current_mut()?.view.status = Status::Rejected;
            item.save(&self.store)?;
            self.store.audit(public, "approval-rejected")?;
            return Ok(item.task());
        }
        let root = self
            .config
            .allowed_workspaces
            .get(&intent.workspace)
            .ok_or(DENIED)?;
        if root != &intent.canonical_root {
            return Err(DENIED);
        }
        let text = workspace::read(root, &intent.path)?;
        if hash(&text) != intent.input_sha256 {
            return Err(STALE);
        }
        let intent = intent.clone();
        if intent.action == "run_agent" {
            runner::verify_program(&intent, &self.config)?
        }
        // Rebuild the presentation using the approved file version. Even a
        // desynchronized cached diff may not authorize a different replacement.
        let displayed = intent
            .replacement
            .as_ref()
            .map(|next| diff(&intent.path, &text, next));
        if step.view.diff != displayed {
            return Err(STALE);
        }
        // Serialized by Host's mutex. A synchronous FULL SQLite commit consumes
        // the one-time approval BEFORE any process launch or filesystem effect.
        item.current_mut()?.view.status = Status::ApprovedRunning;
        item.save(&self.store)?;
        self.store.audit(public, "approval-consumed")?;
        self.store
            .emit(&intent.task_id, "status", "已批准，正在执行")?;
        if intent.action == "run_agent" {
            let stop = Arc::new(AtomicBool::new(false));
            self.running.insert(intent.task_id.clone(), stop.clone());
            std::thread::spawn(move || {
                let result = runner::run(&intent, &text, stop);
                if let Ok(mut host) = lock(&shared) {
                    let _ = host.finish_agent(&intent, &text, result);
                }
            });
        } else {
            let result = match intent.action.as_str() {
                "apply_patch" => workspace::replace(
                    root,
                    &intent.path,
                    &intent.input_sha256,
                    intent.replacement.as_deref().ok_or(STALE)?,
                )
                .map(|_| "文件已原子替换".to_owned()),
                "inspect" => Ok(format!(
                    "{} 行 · {} 字节 · 关键词匹配 {} 行 · SHA-256 {}",
                    text.lines().count(),
                    text.len(),
                    text.lines()
                        .filter(|l| l.contains(&intent.description))
                        .count(),
                    intent.input_sha256
                )),
                _ => Err(DENIED),
            };
            let last = item.current_mut()?;
            last.view.status = Status::Completed;
            last.view.result = Some(result.unwrap_or_else(|e| format!("未执行 · {e}")));
            item.save(&self.store)?;
            self.store.emit(
                &intent.task_id,
                if intent.action == "apply_patch" {
                    "diff"
                } else {
                    "step"
                },
                "动作已结束",
            )?;
        }
        Ok(item.task())
    }
    fn finish_agent(&mut self, intent: &Intent, text: &str, result: Result<String>) -> Result<()> {
        self.running.remove(&intent.task_id);
        self.active(&intent.device)?;
        let mut item = self.load_task(&intent.device, &intent.task_id)?;
        let step = item.current_mut()?;
        if step.view.status != Status::ApprovedRunning
            || step.intent.approval_id != intent.approval_id
        {
            return Err(STALE);
        }
        step.view.status = Status::Completed;
        match result {
            Ok(answer) if intent.mode == Mode::WorkspaceWrite => {
                let replacement = serde_json::from_str::<serde_json::Value>(&answer)
                    .ok()
                    .and_then(|v| v["replacement"].as_str().map(str::to_owned));
                let prepared = replacement
                    .ok_or(INVALID)
                    .and_then(|next| item.prepare(&self.config, text, Some(next)));
                if prepared.is_ok() {
                    item.steps[0].view.result = Some("提案已生成，需单独批准文件变更".into());
                    self.store.emit(&intent.task_id, "diff", "新提案等待审批")?;
                } else {
                    item.current_mut()?.view.result =
                        Some("未收到可用的单文件变更提案，未写入".into());
                }
            }
            Ok(answer) => step.view.result = Some(redact(&answer).chars().take(4000).collect()),
            Err(e) => step.view.result = Some(format!("任务未成功 · {e}")),
        }
        item.save(&self.store)?;
        self.store
            .emit(&intent.task_id, "status", "Agent 进程已结束")
    }
    pub(super) fn cancel(&mut self, public: &str, id: &str) -> Result<Task> {
        let mut item = self.load_task(public, id)?;
        let step = item.current_mut()?;
        match step.view.status {
            Status::Pending => step.view.status = Status::Rejected,
            Status::ApprovedRunning => {
                if let Some(flag) = self.running.get(id) {
                    flag.store(true, Ordering::SeqCst);
                }
                step.view.status = Status::Completed;
            }
            _ => return Ok(item.task()),
        }
        step.view.result = Some("已请求停止，禁止重派".into());
        item.save(&self.store)?;
        self.store.audit(public, "task-stopped")?;
        self.store.emit(id, "status", "已请求停止")?;
        Ok(item.task())
    }
    pub(super) fn revoke_tasks(&mut self, owner: &str) -> Result<()> {
        for item in self.store.list::<Record>("task")? {
            if item.owner == owner
                && matches!(
                    item.current()?.view.status,
                    Status::Pending | Status::ApprovedRunning
                )
            {
                self.cancel(owner, &item.submission.task_id)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::tests::{approve, fixture, patch, restart};
    #[test]
    fn changed_payload_expiration_and_unknown_outcome_never_dispatch() {
        let (tmp, shared, id) = fixture();
        let public = id.public();
        {
            let mut h = lock(&shared).unwrap();
            for case in 0..5 {
                let task = h.submit(&public, patch()).unwrap();
                let receipt = approve(&id, &task);
                let mut record = h.load_task(&public, &task.task_id).unwrap();
                let step = record.current_mut().unwrap();
                match case {
                    0 => step.intent.replacement = Some("different".into()),
                    1 => step.intent.expires_at = now() - 1,
                    2 => step.view.diff = Some("not the actual patch".into()),
                    3 => record.submission.description = "not the reviewed task".into(),
                    _ => step.view.status = Status::ApprovedRunning,
                }
                record.save(&h.store).unwrap();
                assert!(h.decide(shared.clone(), &public, receipt).is_err());
                if case == 1 {
                    assert_eq!(
                        h.load_task(&public, &task.task_id)
                            .unwrap()
                            .current()
                            .unwrap()
                            .view
                            .status,
                        Status::Expired
                    )
                }
            }
        }
        drop(shared);
        let host = restart(tmp.path());
        let view = lock(&host).unwrap().overview(&public).unwrap();
        assert!(view
            .tasks
            .iter()
            .any(|t| t.approvals[0].result.as_deref() == Some(UNKNOWN)));
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("project/note.txt")).unwrap(),
            "before\n"
        );
    }
}
