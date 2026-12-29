import { it, expect, vi } from 'vitest'
import type { Approval } from '@astelume/core-sdk'
import { nativeRemote } from '../src/remote'
import { WebPlatformAdapter } from '../src'
import type { Invoke } from '../src/network'

const step: Approval = {
  approval_id: 'id',
  intent_hash: 'b'.repeat(64),
  action: 'apply_patch',
  status: 'pending',
  summary: 'review',
  diff: null,
  result: null,
  expires_at: Math.floor(Date.now() / 1000) + 150,
}

it.each(['pending', 'approved_running', 'completed', 'expired', 'rejected'])(
  'only reconciles by approval ID on an interrupted decision returning %s',
  async (status) => {
    const response = { approvals: [{ ...step, status }] }
    const call = vi
      .fn()
      .mockRejectedValueOnce(new Error('disconnected'))
      .mockResolvedValueOnce(response)
    const result = await nativeRemote(call as Invoke).decide('host', step, 'approve')
    expect(result).toEqual(response)
    expect(call.mock.calls).toEqual([
      [
        'astelume_remote_decide',
        { hostId: 'host', approvalId: 'id', intentHash: step.intent_hash, decision: 'approve' },
      ],
      ['astelume_remote_reconcile', { hostId: 'host', approvalId: 'id' }],
    ])
  },
)
it('never retries a signed decision after both send and lookup fail', async () => {
  const call = vi.fn().mockRejectedValue(new Error('offline'))
  const service = nativeRemote(call as Invoke)
  await expect(service.decide('host', step, 'reject')).rejects.toThrow()
  await expect(
    service.decide('host', { ...step, status: 'completed' }, 'approve'),
  ).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(2)
})
it('sends pairing material only to the pairing command, keeping the browser out of the key path', async () => {
  const call = vi.fn().mockResolvedValue([])
  const service = nativeRemote(call as Invoke)
  await service.pair('ws://127.0.0.1:8976/astelume/v1', 'device', 'temporary-code')
  await service.hosts()
  await service.revoke('host', 'id')
  await service.forget('host')
  expect(call.mock.calls[0]?.[0]).toBe('astelume_remote_pair')
  expect(JSON.stringify(call.mock.calls.slice(1))).not.toMatch(/temporary-code|secret_get/)
  expect(new WebPlatformAdapter().capabilities.remote.service).toBeUndefined()
})
