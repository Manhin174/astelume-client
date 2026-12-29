import { it, expect } from 'vitest'
import { parsePricing, type SessionSnapshot } from '@astelume/core-sdk'
import {
  all,
  cardColumns,
  filterRows,
  prepareRows,
  quote,
  scenario,
  type Filter,
} from '../src/models/prices'

const { models } = parsePricing(
  {
    group_ratio: { beta: 1, base: 2, risk: 5 },
    data: [
      {
        model_name: 'a1',
        enable_groups: ['beta', 'base', 'risk'],
        quota_type: 0,
        tags: '推理,文件,1.1M',
        vendor_name: 'A',
        description: '工具推理',
        model_ratio: 4,
        completion_ratio: 2,
        cache_ratio: 0.25,
        supported_endpoint_types: ['anthropic'],
      },
      {
        model_name: 'b2',
        enable_groups: ['beta', 'base'],
        quota_type: 0,
        tags: '工具,256K',
        vendor_name: 'B',
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("base", p * 4 + c * 8)',
      },
      {
        model_name: 'c3',
        enable_groups: ['beta'],
        quota_type: 1,
        model_price: 0.2,
        billing_usage_examples: [{ label: '480p 8s', facts: { seconds: 8 } }],
      },
      { model_name: 'd4', enable_groups: ['beta'], tags: '已弃用' },
      { model_name: 'e5', enable_groups: ['risk'] },
    ],
  },
  { price: 3, usd_exchange_rate: 6 },
)
const account = {
  user: { group: 'beta' },
  groups: [{ name: 'beta', desc: '通用', ratio: 0.5 }],
  models: ['a1'],
} as SessionSnapshot
const ids = (params: Partial<Filter>) =>
  filterRows(models, { ...all, ...params }, ['b2'], account).map((r) => r.model.id)
it('reuses sorted rows and groups for each query across 93 models, without mixing account scopes', () => {
  const catalog = Array.from({ length: 93 }, (_, i) => ({ ...models[0]!, id: 'row-' + (93 - i) }))
  const find = prepareRows(catalog, all, ['row-93'])
  const rows = find('')
  expect(rows).toHaveLength(93)
  expect(rows.slice(0, 4).map((r) => r.model.id)).toEqual(['row-93', 'row-1', 'row-2', 'row-3'])
  expect(find('  ROW-2 ')).toHaveLength(11)
  for (const term of ['beta', '工具推理', 'row-2', 'ROW-93', '推理']) {
    const matches = find(term)
    expect(matches.length).toBeGreaterThan(0)
    for (const row of matches) expect(rows.includes(row)).toBe(true)
  }
  const limited = prepareRows(catalog, { ...all, accountOnly: true }, [], {
    ...account,
    models: ['row-2'],
  })
  expect(limited('').map((r) => r.model.id)).toEqual(['row-2'])
  expect(limited('row-93')).toEqual([])
  expect(find('row-93')[0]).toBe(rows[0])
})
it('keeps result order, column identities and one card per model across changing queries', () => {
  const catalog = Array.from({ length: 93 }, (_, i) => ({ ...models[0]!, id: 'row-' + (i + 1) }))
  const rows = prepareRows(catalog, all, [])('')
  const trimmed = cardColumns(rows, rows.slice(1), false)
  expect(trimmed.map((c) => c.id)).toEqual([1, 0])
  expect(trimmed[0]!.rows[0]!.row).toBe(rows[1])
  expect(trimmed[1]!.rows[0]!.hidden).toBe(true)
  for (const narrow of [true, false]) {
    for (const selected of [
      rows,
      rows.slice(1),
      rows.filter((_, i) => i % 3 === 2),
      rows.slice(8, 9),
      [],
    ]) {
      const cols = cardColumns(rows, selected, narrow)
      expect(cols.length).toBe(narrow ? 1 : 2)
      const allSlots = cols.flatMap((c) => c.rows)
      expect(allSlots).toHaveLength(rows.length)
      expect(new Set(allSlots.map((s) => s.row)).size).toBe(rows.length)
      cols.forEach(({ rows: slots }, side) => {
        const actual = slots.filter((s) => !s.hidden).map((s) => s.row.model.id)
        expect(actual).toEqual(
          selected.filter((_, i) => narrow || i % 2 === side).map((r) => r.model.id),
        )
      })
    }
  }
})
it('drops unmatched rows for larger catalogues instead of retaining unbounded hidden DOM', () => {
  const catalog = Array.from({ length: 129 }, (_, i) => ({ ...models[0]!, id: 'row-' + (i + 1) }))
  const rows = prepareRows(catalog, all, [])('')
  const cols = cardColumns(rows, rows.slice(4, 5), false)
  expect(cols.flatMap((c) => c.rows)).toEqual([{ row: rows[4], hidden: false }])
})
it('matches every pricing dimension, excludes retired and warning-only routes, and applies the account filter', () => {
  expect(ids({})).toEqual(['b2', 'a1', 'c3'])
  expect(
    ids({
      query: '工具推理',
      provider: 'A',
      protocol: 'Anthropic',
      ability: '1M+',
      accountOnly: true,
    }),
  ).toEqual(['a1'])
  expect(ids({ query: '256K', mode: 'tiered_expr', favorites: true })).toEqual(['b2'])
  expect(ids({ query: 'base' })).toEqual(['b2', 'a1'])
  expect(ids({ group: 'base', accountOnly: true })).toEqual([])
  expect(ids({ showWarnings: true, group: 'risk' })).toEqual(['a1', 'e5'])
  expect(ids({ showWarnings: true })).toHaveLength(5)
  expect(ids({ order: 'context' })).toEqual(['a1', 'b2', 'c3'])
  expect(ids({ order: 'inputAsc' })).toEqual(['b2', 'a1', 'c3'])
  expect(ids({ order: 'outputDesc' })).toEqual(['a1', 'b2', 'c3'])
  expect(ids({ order: 'requestDesc' })[0]).toBe('c3')
})
it('converts selected token prices and distinguishes task references from settled example prices', () => {
  const result = filterRows(models, { ...all, group: 'base' }, [])[0]!
  const view = { unit: '1K', recharge: true } as const
  expect(quote(result.model, result.quote, 'cr', view)).toBe('$0.002')
  const task = filterRows(models, { ...all, mode: 'request' }, [])[0]!
  expect(scenario(task.model, task.quote, view)).toBe('480p 8s · 按次参考 $0.1')
})
