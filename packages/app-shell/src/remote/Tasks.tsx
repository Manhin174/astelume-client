import { useState } from 'react'
import { FileCheck2, Play, Square } from 'lucide-react'
import {
  validateTask,
  type RemoteOverview,
  type AgentKind,
  type TaskMode,
  type TaskSubmission,
  type RemoteTask,
  type Approval,
  type ApprovalDecision,
} from '@astelume/core-sdk'
import { CodeFrame, ModalDrawer, OpticalButton, SegmentedPill, StatusPill } from '@astelume/ui-kit'
import { SectionTitle, SelectField } from '../shared'
import { useShell } from '../context'
export const agents = { local: '本机文本工具', codex: 'Codex', claude: 'Claude Code' }
const statuses = {
  pending: '待审批',
  approved_running: '已批准 · 执行中',
  completed: '已结束',
  rejected: '已拒绝',
  expired: '已过期',
}
interface Actions {
  busy: boolean
  submit: (task: TaskSubmission) => Promise<boolean>
  cancel: (id: string) => void
  decide: (approval: Approval, decision: ApprovalDecision) => void
  reconcile: (id: string) => void
  uncertain: string
}
export function TaskComposer({
  view,
  busy,
  submit,
}: { view: RemoteOverview } & Pick<Actions, 'busy' | 'submit'>) {
  const { notify } = useShell()
  const [mode, setMode] = useState<TaskMode>('read-only')
  const [agent, setAgent] = useState<AgentKind>('local')
  const [workspace, setWorkspace] = useState(view.workspaces[0] ?? '')
  const [path, setPath] = useState('')
  const [description, setDescription] = useState('')
  const [next, setNext] = useState('')
  const replacement = mode === 'workspace-write' && agent === 'local'
  return (
    <form
      className="panel padded stack"
      onSubmit={async (e) => {
        e.preventDefault()
        const task: TaskSubmission = {
          task_id: crypto.randomUUID(),
          agent,
          mode,
          workspace,
          path,
          description,
          replacement: replacement ? next : null,
        }
        try {
          validateTask(task, view)
          if (await submit(task)) {
            setDescription('')
            setNext('')
          }
        } catch {
          notify('请检查任务说明、白名单和相对文件路径')
        }
      }}
    >
      <SectionTitle icon={Play} title="提交受控任务" />
      <div className="utility-pair">
        <div className="field">
          <span>工作区</span>
          <SelectField
            label="允许的工作区"
            options={view.workspaces.map((value) => ({ value, label: value }))}
            value={workspace}
            onChange={setWorkspace}
          />
        </div>
        <div className="field">
          <span>执行方式</span>
          <SelectField
            label="执行方式"
            options={view.agents.map((value) => ({ value, label: agents[value] }))}
            value={agent}
            onChange={setAgent}
          />
        </div>
      </div>
      <SegmentedPill
        label="任务模式"
        value={mode}
        onChange={setMode}
        options={[
          { label: '只读观察', value: 'read-only' },
          { label: '工作区写入', value: 'workspace-write' },
        ]}
      />
      <label className="field">
        相对文件路径
        <input
          required
          autoComplete="off"
          className="input mono"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="src/main.ts"
        />
      </label>
      <label className="field">
        任务说明
        <textarea
          className="input"
          required
          rows={3}
          maxLength={2048}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={
            agent === 'local' && !replacement ? '输入要统计的关键词' : '描述本次操作的目标'
          }
        />
      </label>
      {replacement && (
        <label className="field">
          提议的完整文本
          <textarea
            className="input mono"
            rows={5}
            required
            maxLength={32768}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
      )}
      <small>
        仅限白名单内现有的 UTF-8 文本文件，最大 32 KiB。提交后需核对具体动作并单次批准。
      </small>
      {agent !== 'local' && (
        <p className="remote-warning">
          批准运行后将向你的 Agent 提供任务和所选文件内容，可能产生费用。写入提案还需单独审批。
        </p>
      )}
      <div>
        <OpticalButton
          variant="primary"
          type="submit"
          disabled={busy || !workspace || !path || !description.trim()}
        >
          生成审批单
        </OpticalButton>
      </div>
    </form>
  )
}
function ApprovalDetails({ approval: a }: { approval: Approval }) {
  const { adapter } = useShell()
  return (
    <div className="stack">
      <p>{a.summary}</p>
      <div className="utility-result">
        <span>审批 ID</span>
        <code>{a.approval_id}</code>
        <span>意图摘要 · SHA-256</span>
        <code>{a.intent_hash}</code>
        <span>截止时间</span>
        <time className="mono">{new Date(a.expires_at * 1000).toLocaleString('zh-CN')}</time>
      </div>
      {a.diff && <CodeFrame language="diff" code={a.diff} copy={adapter.shell.copyText} />}
      {a.result && <pre className="utility-result">{a.result}</pre>}
    </div>
  )
}

export function TaskList({
  tasks,
  busy,
  uncertain,
  cancel,
  decide,
  reconcile,
}: { tasks: RemoteTask[] } & Omit<Actions, 'submit'>) {
  const [review, setReview] = useState<Approval>()
  const current = tasks.find((t) => t.approvals.at(-1)?.approval_id === review?.approval_id)
  return (
    <section className="panel padded stack">
      <SectionTitle title="单次审批与对账" icon={FileCheck2} />
      {uncertain && (
        <div role="alert" className="utility-result">
          <p>审批结果待核对，已暂停提交。重连后只查询原审批单。</p>
          <code>{uncertain}</code>
          <OpticalButton disabled={busy} onClick={() => reconcile(uncertain)}>
            立即对账
          </OpticalButton>
        </div>
      )}
      {!tasks.length && (
        <p className="subtle">暂无本设备提交的任务。授权只对指定工作区、操作和内容有效。</p>
      )}
      {tasks.map((t) => {
        const a = t.approvals.at(-1)
        if (!a)
          return (
            <p className="signal" key={t.task_id}>
              审批记录不完整，请刷新主机状态。
            </p>
          )
        const pending = a.status === 'pending'
        return (
          <article
            className="remote-task stack"
            key={t.task_id}
            id={'task-' + t.task_id}
            tabIndex={-1}
          >
            <div className="spread wrap">
              <strong>
                {agents[t.agent]} · {t.mode}
              </strong>
              <StatusPill tone={pending ? 'caution' : 'neutral'}>{statuses[a.status]}</StatusPill>
            </div>
            <code>
              {t.workspace} / {t.path}
            </code>
            <p>{t.description}</p>
            {t.approvals.slice(0, -1).map((done) => (
              <details key={done.approval_id}>
                <summary>查看前一步 · {statuses[done.status]}</summary>
                <ApprovalDetails approval={done} />
              </details>
            ))}
            <ApprovalDetails approval={a} />
            <div className="row wrap">
              {pending && (
                <>
                  <OpticalButton
                    variant="primary"
                    disabled={busy || !!uncertain || a.expires_at * 1000 <= Date.now()}
                    onClick={() => setReview(a)}
                  >
                    核对并批准
                  </OpticalButton>
                  <OpticalButton
                    disabled={busy || !!uncertain || a.expires_at * 1000 <= Date.now()}
                    onClick={() => decide(a, 'reject')}
                  >
                    拒绝
                  </OpticalButton>
                </>
              )}
              {(pending || a.status === 'approved_running') && (
                <OpticalButton disabled={busy} onClick={() => cancel(t.task_id)}>
                  <Square size={14} />
                  停止
                </OpticalButton>
              )}
              <OpticalButton
                variant="ghost"
                disabled={busy}
                onClick={() => reconcile(a.approval_id)}
              >
                查询状态
              </OpticalButton>
            </div>
          </article>
        )
      })}
      {review && current && (
        <ModalDrawer
          title="确认这一次操作"
          mode="modal"
          onClose={() => setReview(undefined)}
          footer={
            <>
              <OpticalButton onClick={() => setReview(undefined)}>取消</OpticalButton>
              <OpticalButton
                variant="primary"
                disabled={
                  busy ||
                  !!uncertain ||
                  review.expires_at * 1000 <= Date.now() ||
                  current.approvals.at(-1)?.status !== 'pending' ||
                  current.approvals.at(-1)?.intent_hash !== review.intent_hash
                }
                onClick={() => {
                  setReview(undefined)
                  decide(review, 'approve')
                }}
              >
                签署一次授权
              </OpticalButton>
            </>
          }
        >
          <div className="stack remote-review">
            <code>
              {current.workspace} / {current.path}
            </code>
            <p>{current.description}</p>
            <ApprovalDetails approval={review} />
          </div>
        </ModalDrawer>
      )}
    </section>
  )
}
