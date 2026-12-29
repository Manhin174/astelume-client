import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@astelume/core-sdk'
import { queueOutcome, type Waiting } from '../src/workbench/queue'

function queued(): Waiting {
  return {
    draft: { text: '请继续', attachments: [] },
    signal: new AbortController().signal,
    targets: ['first', 'second'],
    route: 'current thread, key and route',
    paused: false,
  }
}
const answer = (id: string): ChatMessage => ({
  id,
  role: 'assistant',
  content: 'completed response',
  state: 'complete',
  createdAt: new Date(0).toISOString(),
})
const messages = [answer('first'), answer('second')]

describe('next message requires the original turn to finish safely', () => {
  it('waits for all target replies, ignoring unrelated messages', () => {
    const item = queued()
    expect(queueOutcome(item, [...messages, answer('another')], item.route)).toBe('send')
    expect(queueOutcome(item, [answer('first'), answer('another')], item.route)).toBe('pause')
    expect(queueOutcome({ ...item, targets: [] }, messages, item.route)).toBe('pause')
  })
  it.each(['queued', 'streaming', 'error', 'stopped', undefined] as const)(
    'retains a draft when one lane is %s',
    (state) => {
      const item = queued()
      expect(
        queueOutcome(item, [answer('first'), { ...answer('second'), state }], item.route),
      ).toBe('pause')
      expect(item.draft.text).toBe('请继续')
    },
  )
  it('rejects empty and non-assistant replies', () => {
    const item = queued()
    for (const second of [
      { ...answer('second'), content: '  ' },
      { ...answer('second'), role: 'user' as const },
    ])
      expect(queueOutcome(item, [answer('first'), second], item.route)).toBe('pause')
  })
  it('never releases an edited, paused, aborted or rerouted queue on a later completion', () => {
    const item = queued()
    for (const patch of [
      { paused: true },
      { editing: true },
      { signal: AbortSignal.abort() },
      { route: 'a different user or key' },
    ])
      expect(queueOutcome({ ...item, ...patch }, messages, item.route)).toBe('pause')
  })
})
