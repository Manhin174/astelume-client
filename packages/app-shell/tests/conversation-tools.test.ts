import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@astelume/core-sdk'
import { queueOutcome, type Waiting } from '../src/workbench/queue'
import { findHits } from '../src/workbench/TranscriptSearch'
import { messageStart } from '../src/workbench/TranscriptTools'

const reply = {
  role: 'assistant',
  id: 'answer',
  content: 'A * b * a',
  state: 'complete',
} as ChatMessage
const input = { role: 'user', id: 'user', content: '本地 AAA' } as ChatMessage
describe('预排队', () => {
  const ctrl = new AbortController()
  const job: Waiting = {
    draft: { text: 'next', attachments: [] },
    signal: ctrl.signal,
    route: 'same',
    targets: ['answer'],
    paused: false,
  }
  it('releases exactly the completed target', () => {
    expect(queueOutcome(job, [input, reply], 'same')).toBe('send')
    expect(queueOutcome(job, [input, reply], 'changed')).toBe('pause')
    expect(queueOutcome({ ...job, editing: true }, [reply], 'same')).toBe('pause')
    expect(queueOutcome({ ...job, paused: true }, [reply], 'same')).toBe('pause')
    expect(queueOutcome({ ...job, targets: ['answer', 'missing'] }, [reply], 'same')).toBe('pause')
    expect(queueOutcome({ ...job, signal: AbortSignal.abort() }, [reply], 'same')).toBe('pause')
  })
  it.each(['error', 'queued', 'stopped', 'streaming'] as const)('never releases on %s', (state) => {
    expect(queueOutcome(job, [input, { ...reply, state }], 'same')).toBe('pause')
  })
})
it('searches literal non-overlapping hits, excludes system messages and loads just the necessary window', () => {
  const hits = findHits([input, reply], '*')
  expect(Array.from({ length: hits.length }, (_, i) => hits.at(i)?.offset)).toEqual([2, 6])
  expect(findHits([input, reply, { ...input, role: 'system' }], 'a')).toHaveLength(5)
  expect(findHits([input, reply], '本地').at(0)).toMatchObject({ id: 'user', index: 0, ordinal: 0 })
  expect(findHits([reply], '   ')).toHaveLength(0)
  expect(messageStart(24, 24)).toBe(0)
  expect(messageStart(70, 24)).toBe(46)
  expect(messageStart(70, 48)).toBe(22)
  expect(messageStart(70, 24, 8)).toBe(8)
  expect(messageStart(70, Infinity)).toBe(0)
})
it('keeps dense searches exact across bookmarks, message boundaries and the last occurrence', () => {
  const hits = findHits(
    [
      { ...reply, content: 'aB.'.repeat(200_000) },
      { ...input, content: 'xABaB' },
    ],
    'ab',
  )
  expect(hits.length).toBe(200_002)
  for (const n of [0, 255, 256, 257, 511, 512, 199_999])
    expect(hits.at(n)).toEqual({ id: 'answer', index: 0, offset: n * 3, ordinal: n })
  expect(hits.at(200_001)).toEqual({ id: 'user', index: 1, offset: 3, ordinal: 1 })
  expect(hits.at(-1)).toBeUndefined()
  expect(hits.at(hits.length)).toBeUndefined()
})
