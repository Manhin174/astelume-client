import { Channel } from '@tauri-apps/api/core'
import {
  approvalReceipt,
  type Approval,
  type ApprovalDecision,
  type HostEvent,
  type RemoteHost,
  type RemoteOverview,
  type RemoteTask,
  type TaskSubmission,
} from '@astelume/core-sdk'
import type { Invoke } from './network'

export interface RemoteService {
  hosts(): Promise<RemoteHost[]>
  pair(address: string, label: string, code: string): Promise<RemoteHost>
  forget(hostId: string): Promise<void>
  overview(hostId: string): Promise<RemoteOverview>
  revoke(hostId: string, deviceId: string): Promise<void>
  submit(hostId: string, task: TaskSubmission): Promise<RemoteTask>
  cancel(hostId: string, taskId: string): Promise<RemoteTask>
  reconcile(hostId: string, approvalId: string): Promise<RemoteTask>
  decide(hostId: string, approval: Approval, decision: ApprovalDecision): Promise<RemoteTask>
  watch(
    hostId: string,
    lastEventId: number,
    onEvents: (items: HostEvent[]) => void,
  ): { done: Promise<void>; stop: () => void }
}
export function nativeRemote(call: Invoke): RemoteService {
  return {
    hosts: () => call('astelume_remote_hosts'),
    pair: (address, label, code) => call('astelume_remote_pair', { address, label, code }),
    forget: (hostId) => call('astelume_remote_forget', { hostId }),
    overview: (hostId) => call('astelume_remote_overview', { hostId }),
    revoke: (hostId, deviceId) => call('astelume_remote_revoke', { hostId, deviceId }),
    submit: (hostId, task) => call('astelume_remote_submit', { hostId, task }),
    cancel: (hostId, taskId) => call('astelume_remote_cancel', { hostId, taskId }),
    reconcile: (hostId, approvalId) => call('astelume_remote_reconcile', { hostId, approvalId }),
    async decide(hostId, approval, decision) {
      const request = approvalReceipt(approval, decision)
      try {
        return await call<RemoteTask>('astelume_remote_decide', { hostId, ...request })
      } catch {
        // No automatic resubmission, even when the server still reports pending.
        return call('astelume_remote_reconcile', { hostId, approvalId: request.approvalId })
      }
    },
    watch(hostId, lastEventId, onEvents) {
      const streamId = crypto.randomUUID()
      const channel = new Channel<HostEvent[]>()
      channel.onmessage = onEvents
      const done = call<void>('astelume_remote_watch', { hostId, lastEventId, streamId, channel })
      return {
        done,
        stop: () => {
          void call('astelume_remote_unwatch', { streamId }).catch(() => undefined)
        },
      }
    },
  }
}
