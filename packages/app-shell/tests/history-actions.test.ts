import { expect, it, vi } from 'vitest'
import type { ConversationStore } from '@astelume/platform-bridge'
import type { Conversation, ConversationSummary } from '@astelume/core-sdk'
import { historyMatch, eligibleRows, pendingHistory } from '../src/workbench/historyActions'
const rows = ['stream', 'a', 'b', 'a'].map((id) => ({ id }) as ConversationSummary)
it('identifies prior Arena, pipeline and artifact messages after switching modes', () => {
  const thread = {
    starred: true,
    messages: [
      {
        role: 'assistant',
        content: '~~~ts\nlet ok=true\n~~~',
        state: 'complete',
        comparisonId: 'arena',
      },
      { role: 'assistant', content: 'answer', stage: { run: 'pipeline' } },
    ],
  } as Conversation
  for (const filter of ['全部', '收藏', '流水线', 'Arena', '含产物'] as const)
    expect(historyMatch(thread, filter)).toBe(true)
  expect(eligibleRows(rows, (id) => id === 'stream').map((r) => r.id)).toEqual(['a', 'b'])
})
it('defers physical deletion for 8s and a single undo restores the entire batch', async () => {
  const store = {} as ConversationStore
  const ledger = pendingHistory(store)
  const restore = vi.fn(),
    commit = vi.fn(async () => {})
  const toast = ledger.stage(rows, restore, commit)
  expect(toast.duration).toBe(8000)
  expect(pendingHistory(store).get().size).toBe(3)
  expect(commit).not.toHaveBeenCalled()
  toast.action?.run()
  toast.onDismiss?.()
  expect(restore).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
  expect(ledger.get().size).toBe(0)
  const final = ledger.stage(rows, restore, commit)
  final.onDismiss?.()
  final.onDismiss?.()
  final.action?.run()
  await Promise.resolve()
  expect(restore).toHaveBeenCalledOnce()
  expect(commit).toHaveBeenCalledOnce()
  expect(ledger.get().size).toBe(0)
})
