// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { Cell } from '../src/eval/bench'
import {
  deleteSuite,
  listSuites,
  saveSuite,
  suiteKey,
  summaries,
  validateSuite,
  type Suite,
} from '../src/eval/suites'
const suite: Suite = {
  name: '示例',
  template: 'translate {{input}}',
  cases: [{ input: '中文' }],
  targets: [{ model: 'atlas', group: 'saving' }],
}
const secret = (s: string) => s.includes('fixture-private')
describe('local named suites', () => {
  beforeEach(() => localStorage.clear())
  it('round-trips only parameters, isolates accounts, and deletes only the requested suite', () => {
    saveSuite('site#1', { ...suite, name: '副本' }, secret)
    saveSuite('site#1', suite, secret)
    saveSuite('site#2', suite, secret)
    expect(listSuites('site#1', secret)).toContainEqual(suite)
    expect(listSuites('site#2', secret)).toEqual([suite])
    expect(() => saveSuite('site#1', suite, secret)).toThrow(/已有/)
    expect(deleteSuite('site#1', '示例', secret)).toEqual([{ ...suite, name: '副本' }])
    expect(listSuites('site#2', secret)).toEqual([suite])
    expect(validateSuite({ ...suite, results: ['discarded'], score: 1 }, secret)).toEqual(suite)
  })
  it('excludes unreadable entries, credentials and unsafe or unbounded imports', () => {
    localStorage.setItem(suiteKey('demo', 'bad'), '[invalid')
    expect(listSuites('demo', secret)).toEqual([])
    for (const patch of [
      { name: '   ' },
      { template: '{{missing}}' },
      { name: 'fixture-private' },
      { cases: [{ input: 'fixture-private' }] },
      { template: '{{input}} fixture-private' },
      { cases: Array(101).fill({ input: 'a' }) },
      { targets: Array(5).fill(suite.targets[0]) },
      { targets: [{ model: 'model', group: 'a\nb' }] },
      { cases: [{ input: 'x'.repeat(30001) }] },
    ]) {
      expect(() => saveSuite('demo', { ...suite, ...patch }, secret)).toThrow()
    }
    saveSuite('demo', suite, secret)
    expect(localStorage.getItem(suiteKey('demo', 'bad'))).toBe('[invalid')
  })
})

function cell(state: Cell['state'], model = 'atlas', ttft = 100, usd = 0.22): Cell {
  return {
    model,
    prompt: '',
    protocol: 'openai-chat',
    group: 'edge',
    state,
    message:
      state === '成功'
        ? {
            id: 'm',
            role: 'assistant',
            createdAt: '2026-12-28',
            content: 'done',
            ttftMs: ttft,
            elapsedMs: ttft + 1000,
            usage: { outputTokens: 40 },
            cost: { currency: 'USD', total: usd, minimum: true },
          }
        : undefined,
  }
}
describe('route summaries', () => {
  it('omits running requests from success denominators and failed requests from mean latencies', () => {
    const cells = [
      cell('成功'),
      cell('已停止', 'lumen'),
      cell('成功', 'atlas', 200, 0.03),
      cell('排队', 'lumen'),
      cell('失败'),
      cell('运行中', 'lumen'),
    ]
    const [a, b] = summaries(cells, 2)
    expect(a).toMatchObject({
      success: 66.7,
      count: 3,
      done: 3,
      ttft: 150,
      throughput: 40,
      minimum: true,
      missing: 0,
    })
    expect(a!.totals.get('USD')).toBeCloseTo(0.25)
    expect(b).toMatchObject({
      success: 0,
      count: 3,
      done: 1,
      ttft: undefined,
      throughput: undefined,
    })
    expect(b!.totals.size).toBe(0)
  })
  it('keeps missing quotes and currencies separate and handles no completed calls', () => {
    const cells = [cell('成功'), cell('成功'), cell('成功')]
    cells[0]!.message!.cost = undefined
    cells[1]!.message!.cost = { currency: 'CNY', total: 1.5, minimum: false }
    const [a] = summaries(cells, 1)
    expect(a!.missing).toBe(1)
    expect(a!.totals).toEqual(
      new Map([
        ['CNY', 1.5],
        ['USD', 0.22],
      ]),
    )
    expect(summaries([cell('排队')], 1)[0]!.success).toBeUndefined()
    expect(summaries(cells, 0)).toEqual([])
  })
})
