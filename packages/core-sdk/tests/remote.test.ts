import { it, expect } from 'vitest'
import {
  approvalReceipt,
  validateTask,
  appendEvents,
  type RemoteOverview,
  type Approval,
  type TaskSubmission,
} from '../src'

const view: RemoteOverview = {
  workspaces: ['local'],
  agents: ['local', 'codex'],
  sessions: [],
  tasks: [],
  devices: [],
}
const submission: TaskSubmission = {
  agent: 'local',
  mode: 'read-only',
  task_id: 'test',
  workspace: 'local',
  path: 'docs/main.md',
  description: 'Test',
  replacement: null,
}
const event = (seq: number) => ({
  seq,
  time: 13,
  kind: 'status',
  session_id: 'test',
  summary: 'Test',
})

it('resumes from the last contiguous seq and refuses to skip gaps', () => {
  const first = appendEvents([], [event(1), event(2)])
  const replay = appendEvents(first, [event(1), event(2), event(3)])
  expect(replay.map((e) => e.seq)).toEqual([1, 2, 3])
  expect(() => appendEvents(first, [event(4)])).toThrow()
  expect(() => appendEvents(first, [event(NaN)])).toThrow()
  expect(first).toHaveLength(2)
})
it('blocks out-of-scope task paths, agents and writes before IPC', () => {
  validateTask(submission, view)
  for (const path of [
    '../foo.md',
    'C:/tmp/foo.md',
    'a\\b.txt',
    'x/./file.txt',
    '.git/hooks/x.txt',
    'foo.txt:stream',
    'a%2Fb.txt',
    '//share',
    'src. /x.js',
  ]) {
    expect(() => validateTask({ ...submission, path }, view)).toThrow()
  }
  for (const request of [
    { agent: 'claude' },
    { workspace: 'other' },
    { replacement: 'unsafe' },
    { mode: 'workspace-write' },
    { description: ' ' },
  ] as Partial<TaskSubmission>[]) {
    expect(() => validateTask({ ...submission, ...request }, view)).toThrow()
  }
  validateTask({ ...submission, mode: 'workspace-write', replacement: 'proposal' }, view)
  validateTask({ ...submission, agent: 'codex', mode: 'workspace-write' }, view)
})
it('requests a signature only for a live pending approval and its exact digest', () => {
  const a: Approval = {
    approval_id: 'a',
    status: 'pending',
    action: 'inspect',
    intent_hash: 'a'.repeat(64),
    summary: 'text',
    result: null,
    diff: null,
    expires_at: 30,
  }
  expect(approvalReceipt(a, 'approve', 29000)).toEqual({
    approvalId: 'a',
    intentHash: a.intent_hash,
    decision: 'approve',
  })
  expect(() => approvalReceipt(a, 'approve', 30000)).toThrow()
  for (const change of [
    { intent_hash: 'x' },
    { expires_at: NaN },
    { approval_id: '' },
    { status: 'completed' },
    { status: 'approved_running' },
    { status: 'expired' },
    { status: 'rejected' },
  ] as Partial<Approval>[])
    expect(() => approvalReceipt({ ...a, ...change }, 'reject', 1)).toThrow()
})
