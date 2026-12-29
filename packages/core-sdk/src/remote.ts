export type AgentKind = 'local' | 'codex' | 'claude'
export type TaskMode = 'read-only' | 'workspace-write'
export type ApprovalState = 'pending' | 'approved_running' | 'completed' | 'rejected' | 'expired'
export type ApprovalDecision = 'approve' | 'reject'
export interface RemoteDevice {
  id: string
  label: string
  paired_at: number
}
export interface RemoteHost {
  id: string
  address: string
  label: string
  device_id: string
}
export interface RemoteSession {
  id: string
  workspace: string
  agent: AgentKind
  updated_at: number
}
export interface HostEvent {
  seq: number
  time: number
  session_id: string
  kind: string
  summary: string
}
export interface TaskSubmission {
  task_id: string
  agent: AgentKind
  workspace: string
  mode: TaskMode
  path: string
  description: string
  replacement: string | null
}
export interface Approval {
  approval_id: string
  intent_hash: string
  action: 'apply_patch' | 'run_agent' | 'inspect'
  summary: string
  expires_at: number
  status: ApprovalState
  result: string | null
  diff: string | null
}
export interface RemoteTask extends Omit<TaskSubmission, 'replacement'> {
  approvals: Approval[]
}
export interface RemoteOverview {
  devices: RemoteDevice[]
  workspaces: string[]
  agents: AgentKind[]
  sessions: RemoteSession[]
  tasks: RemoteTask[]
}

export function appendEvents(history: readonly HostEvent[], incoming: readonly HostEvent[]) {
  let seq = history.at(-1)?.seq ?? 0
  const fresh: HostEvent[] = []
  for (const item of incoming) {
    if (item.seq <= seq) continue
    if (!Number.isSafeInteger(item.seq) || item.seq !== seq + 1)
      throw new Error('远控事件不连续，正在补齐')
    fresh.push(item)
    seq = item.seq
  }
  return [...history, ...fresh]
}

export function validateTask(task: TaskSubmission, view: RemoteOverview) {
  if (
    !view.workspaces.includes(task.workspace) ||
    !view.agents.includes(task.agent) ||
    !task.description.trim() ||
    task.description.length > 2048 ||
    task.path.length > 256 ||
    !['read-only', 'workspace-write'].includes(task.mode) ||
    /[:\\%*?"<>|\u0000-\u001f]/.test(task.path) ||
    task.path.split('/').some((part) => !part || part.startsWith('.') || /[. ]$/.test(part)) ||
    (task.replacement !== null) !== (task.agent === 'local' && task.mode === 'workspace-write') ||
    (task.replacement !== null &&
      (task.replacement.length > 32768 || task.replacement.includes('\0')))
  )
    throw new Error('请核对工作区、任务说明和相对文件路径')
}

export function approvalReceipt(approval: Approval, decision: ApprovalDecision, now = Date.now()) {
  if (
    approval.status !== 'pending' ||
    !Number.isSafeInteger(approval.expires_at) ||
    approval.expires_at * 1000 <= now ||
    !approval.approval_id ||
    !['approve', 'reject'].includes(decision) ||
    !/^[a-f0-9]{64}$/.test(approval.intent_hash)
  )
    throw new Error('审批已变化，请先对账')
  // A signing request only. The native Keyring service never gives JavaScript a signature or key.
  return { approvalId: approval.approval_id, intentHash: approval.intent_hash, decision }
}
