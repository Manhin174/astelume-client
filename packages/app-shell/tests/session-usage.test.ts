// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultLane,
  newReply,
  selectVersion,
  type ChatRequest,
  type ChatMessage,
  type ModelGroup,
} from '@astelume/core-sdk'
import { options } from '../src/personal'
import { useMetrics } from '../src/workbench/metrics'
import { applyEvent } from '../src/workbench/run'
import { budgetRows, sessionUsage } from '../src/workbench/sessionUsage'
import { breakdown } from '../src/workbench/TelemetryPopover'
import { streamUsage } from '../src/workbench/streamUsage'
import { amount } from '../src/workbench/Usage'

const req: ChatRequest = {
  ...defaultLane('alpha'),
  group: 'standard',
  systemPrompt: 'Role',
  messages: [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: 'word' },
    { role: 'user', content: 'last' },
  ],
}
const group: ModelGroup = {
  name: 'standard',
  description: '',
  currency: 'USD',
  input: 2,
  output: 10,
  cacheRead: 0.5,
  cacheWrite: 4,
  ratio: 1,
}
const reply = (patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'a',
  createdAt: '2026-12-28T12:00:00Z',
  role: 'assistant',
  model: 'alpha',
  source: 'live',
  state: 'complete',
  content: 'reply',
  route: req,
  usage: { inputTokens: 80, outputTokens: 20, cacheReadTokens: 8, cacheWriteTokens: 3 },
  cost: { total: 0.25, minimum: false, currency: 'USD' },
  ...patch,
})
beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('progressive token and cost snapshots', () => {
  it('adds sub-token chunks, reasoning, history and system text without recounting a continued prefix', () => {
    const meter = streamUsage(req, [group])
    const m = reply({
      cost: undefined,
      usage: undefined,
      state: 'streaming',
      content: 'previous answer',
    })
    const events = [
      { type: 'reasoning', text: 'a' },
      { type: 'text', text: 'b' },
      { type: 'text', text: 'cd' },
      { type: 'text', text: '答' },
    ] as const
    for (const e of events) {
      meter.observe(e)
      applyEvent(m, e, 120)
    }
    const live = meter.snapshot(m)
    expect(live).toMatchObject({
      ttftMs: 120,
      usageEstimated: true,
      usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
    })
    expect(live.cost?.total).toBe(30 / 1e6)
    expect(m.usage).toBeUndefined()
    applyEvent(m, { type: 'usage', usage: { inputTokens: 100, cacheReadTokens: 40 } }, 130)
    applyEvent(m, { type: 'usage', usage: { outputTokens: 0 } }, 140)
    m.state = 'complete'
    const final = meter.snapshot(m)
    expect(final.usageEstimated).toBeUndefined()
    expect(final.usage).toEqual({
      inputTokens: 100,
      outputTokens: 0,
      totalTokens: 100,
      cacheReadTokens: 40,
    })
    expect(final.cost?.total).toBe(140 / 1e6)
    expect(live.usage?.outputTokens).toBe(2)
  })
  it('makes a partial terminal frame consistent with its total and honors explicit zero', () => {
    const meter = streamUsage(req, [group])
    meter.observe({ type: 'text', text: 'still writing' })
    expect(meter.snapshot(reply({ usage: { totalTokens: 18, outputTokens: 8 } })).usage).toEqual({
      totalTokens: 18,
      outputTokens: 8,
      inputTokens: 10,
    })
    expect(meter.snapshot(reply({ usage: { totalTokens: 0 } }))).toMatchObject({
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      usageEstimated: true,
      cost: { total: 0 },
    })
  })
  it('leaves an unstarted request uncharged and keeps unknown pricing explicit on partial output', () => {
    const meter = streamUsage(req, [])
    const stopped = reply({ cost: undefined, usage: undefined, state: 'stopped', content: '' })
    expect(meter.snapshot(stopped)).toBe(stopped)
    meter.observe({ type: 'text', text: '答' })
    const partial = meter.snapshot(stopped)
    expect(partial.cost).toBeUndefined()
    expect(partial.usageEstimated).toBe(true)
    expect(amount(sessionUsage([partial], () => undefined, {}, {}).session)).toBe('待确认')
  })
})

describe('session, model and period totals', () => {
  it('counts the winner, references and previous generations exactly once even after a version change', () => {
    const a = reply({ comparisonId: 'q', adopted: true })
    const b = reply({
      id: 'b',
      model: 'beta',
      comparisonId: 'q',
      adopted: false,
      state: 'stopped',
      usage: { inputTokens: 2, outputTokens: 1, cacheReadTokens: 0 },
      usageEstimated: true,
      cost: { total: 0.5, currency: 'CNY', minimum: true },
    })
    const retry = newReply(a, {
      ...a,
      usage: { inputTokens: 6, outputTokens: 4, cacheWriteTokens: 2 },
    })
    for (const selected of [retry, selectVersion(retry, 0)]) {
      const messages = [reply({ role: 'user' }), selected, b]
      const price = vi.fn(() => undefined)
      const result = sessionUsage(messages, price, { USD: 0.25 }, { CNY: 0.5 })
      expect(result.tokens).toBe(113)
      expect(result.estimated).toBe(true)
      expect(result.session).toEqual({ USD: 0.5, CNY: 0.5, minimum: true })
      expect(result.today).toEqual({ USD: 0.25 })
      expect(result.monthly).toEqual({ CNY: 0.5 })
      const details = breakdown(messages, price)
      expect(details).toMatchObject({ input: 88, output: 25, read: 8, write: 5 })
      expect(details.models.get('alpha')).toMatchObject({ tokens: 110, spend: { USD: 0.5 } })
      expect(details.models.get('beta')).toMatchObject({ tokens: 3, spend: { CNY: 0.5 } })
      expect(price).not.toHaveBeenCalled()
    }
  })
  it('overlays streams only until the terminal ledger record arrives', () => {
    const a = reply({ state: 'streaming' })
    const b = reply({ id: 'b', state: 'complete' })
    const during = sessionUsage([a, b], () => undefined, { USD: 0.25 }, { USD: 1.75 })
    const after = sessionUsage(
      [{ ...a, state: 'complete' }, b],
      () => undefined,
      { USD: 0.5, minimum: false },
      { USD: 2, minimum: false },
    )
    expect(during.today.USD).toBe(0.5)
    expect(during.monthly.USD).toBe(2)
    expect(after).toEqual(during)
  })
  it('reports a partial subtotal without inventing cache counters or a missing quote', () => {
    const messages = [
      reply({ usage: undefined, cost: undefined }),
      reply({
        id: 'free',
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: { currency: 'USD', total: 0, minimum: false },
      }),
    ]
    expect(amount(sessionUsage(messages, () => undefined, {}, {}).session)).toBe('$0 *')
    expect(breakdown(messages, () => undefined).read).toBeUndefined()
    expect(breakdown(messages, () => undefined).write).toBeUndefined()
  })
})

describe('local budget and period boundaries', () => {
  it('disables new soft budgets for missing, malformed and old settings', () => {
    const sample = sessionUsage([reply()], () => undefined, { USD: 20 }, { USD: 30 })
    expect(budgetRows(sample, options())).toEqual([])
    localStorage.setItem(
      'astelume.options.v1',
      JSON.stringify({
        sessionBudget: -1,
        dailyBudgetCny: '0.5',
        monthlyBudget: 0,
        dailyBudget: 10,
      }),
    )
    expect(budgetRows(sample, options())).toEqual([
      { label: '今日', currency: 'USD', used: 20, limit: 10, level: 100 },
    ])
  })
  it('uses independent currencies, exact session limits and existing 80 and 100 percent period alerts', () => {
    const sample = sessionUsage([reply()], () => undefined, { USD: 8, CNY: 6 }, { USD: 20 })
    const rows = budgetRows(sample, {
      ...options(),
      sessionBudget: 0.25,
      sessionBudgetCny: 0.1,
      dailyBudget: 10,
      dailyBudgetCny: 6,
      monthlyBudget: 30,
    })
    expect(rows.map((r) => [r.label, r.currency, r.level])).toEqual([
      ['本会话', 'USD', 100],
      ['本会话', 'CNY', 0],
      ['今日', 'USD', 80],
      ['今日', 'CNY', 100],
      ['本月', 'USD', 0],
    ])
  })
  it('triggers exactly at a decimal threshold summed across routes', () => {
    const session = { USD: 0.00112 + 0.00028 }
    const usage = { tokens: 240, estimated: false, session, today: {}, monthly: {} }
    expect(budgetRows(usage, { ...options(), sessionBudget: 0.0014 })[0]?.level).toBe(100)
    expect(budgetRows(usage, { ...options(), sessionBudget: 0.00140001 })[0]?.level).toBe(80)
  })
  it('never mixes demo and gateway spend or uses demo output for live health', () => {
    const { result, rerender } = renderHook((scope: string) => useMetrics(scope), {
      initialProps: 'demo',
    })
    act(() => {
      result.current.record(reply())
      result.current.record(reply({ source: 'demo', content: 'confidential prompt' }))
    })
    expect(result.current.today.USD).toBe(0.25)
    expect(result.current.stats.size).toBe(0)
    expect(localStorage.getItem('astelume.metrics.v1.demo')).not.toContain('confidential')
    rerender('local.test#1')
    act(() => {
      result.current.record(reply({ source: 'demo' }))
      result.current.record(reply({ state: 'streaming' }))
    })
    expect(result.current.today.USD).toBeUndefined()
    act(() => result.current.record(reply()))
    expect(result.current.today.USD).toBe(0.25)
    expect(result.current.stats.size).toBe(1)
    rerender('local.test#2')
    expect(result.current.monthly.USD).toBeUndefined()
  })
  it('resets daily spend at local midnight while retaining the month until it also rolls over', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59, 30))
    const { result } = renderHook(() => useMetrics('demo'))
    const add = () => act(() => result.current.record(reply({ source: 'demo' })))
    add()
    act(() => vi.advanceTimersByTime(60000))
    expect(result.current.today.USD).toBeUndefined()
    expect(result.current.monthly.USD).toBe(0.25)
    add()
    expect(result.current.monthly.USD).toBe(0.5)
    vi.setSystemTime(new Date(2027, 0, 1))
    act(() => vi.advanceTimersByTime(60000))
    expect(result.current.today.USD).toBeUndefined()
    expect(result.current.monthly.USD).toBeUndefined()
  })
})
