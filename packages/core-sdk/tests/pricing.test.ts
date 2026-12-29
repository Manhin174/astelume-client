import { readFileSync, existsSync } from 'node:fs'
import { CATALOG_TTL, pricingCache, restorePricing, redactCredentials } from '../src'
import { describe, expect, it } from 'vitest'
import {
  cacheSavings,
  catalogGroups,
  defaultGroup,
  displayPrice,
  estimateCost,
  estimateRouteCost,
  groupCost,
  groupTier,
  hasVision,
  modelGroups,
  nextGroup,
  parseBillingExpr,
  parsePricing,
  safeFallbacks,
  selectBillingTier,
  tagContext,
  tierCost,
} from '../src'

const step =
  'len <= 272000 ? tier("base", p * 2 + c * 10 + cr * 0.1 + cc * 2.5 + cc1h * 4 + cc12h * 6) : tier("large", p * 4 + c * 15 + cr * 0.2)'
const pricing = {
  success: true,
  pricing_version: 'rev-1',
  vendors: [{ id: 9, name: 'Demo', description: '示例', icon: 'A' }],
  group_ratio: { safe: 0.25, 请勿使用: 0.01, 'DO Not Use': 1, 慎用: 0.1, high: 5, free: 0 },
  usable_group: { safe: '普通' },
  auto_groups: ['safe'],
  data: [
    {
      model_name: 'test',
      vendor_id: 9,
      tags: '推理,多模态,工具,文件,音频,开源权重,1.1M',
      supported_endpoint_types: [
        'openai',
        'openai-response',
        'anthropic',
        'gemini',
        'image-generation',
      ],
      enable_groups: ['请勿使用', 'safe', 'high', '慎用', 'DO Not Use'],
      billing_mode: 'tiered_expr',
      billing_expr: step,
    },
    {
      model_name: 'text',
      quota_type: 0,
      model_ratio: 3,
      completion_ratio: 2,
      cache_ratio: 0.1,
      create_cache_ratio: 0.25,
      image_ratio: 3,
      audio_ratio: 2,
      audio_completion_ratio: 4,
      tags: '已弃用,131.1K',
      enable_groups: ['safe', 'free', 'missing'],
    },
    {
      model_name: 'video',
      quota_type: 1,
      model_price: 0.14,
      enable_groups: ['safe'],
      billing_usage_schema: { seconds: { unit: 'second' } },
      billing_usage_examples: [{ label: '480p 8s', facts: { seconds: 8 } }],
    },
  ],
}
it('retains explicit low-ratio warnings for shortcuts and reuse after a directory cache restore', () => {
  const raw = {
    ...pricing,
    usable_group: { safe: { desc: '警示', caution_group: true, privateText: 'never retain' } },
  }
  const original = parsePricing(raw, {}, 1000)
  const cached = pricingCache(raw, original)!
  expect(JSON.stringify(cached)).not.toContain('never retain')
  for (const directory of [original, restorePricing(cached, 1100)!]) {
    expect(catalogGroups(directory).find((g) => g.name === 'safe')?.cautionGroup).toBe(true)
    const options = modelGroups(directory.models.find((m) => m.groups?.includes('safe'))!)
    expect(defaultGroup(options, 'safe', 'auto')).not.toBe('safe')
    expect(defaultGroup(options, 'auto')).not.toBe('auto')
    expect(safeFallbacks(options)).not.toContain('safe')
  }
})

const data = parsePricing(
  pricing,
  { data: { price: 4, usd_exchange_rate: 8, quota_per_unit: 500000, display_in_currency: true } },
  0,
)
const [model, text, video] = data.models
const groups = modelGroups(model)
const safe = groups.find((g) => g.name === 'safe')!
describe('pricing and safe routes', () => {
  it('projects status, provider, capabilities, endpoints, descriptions and five-minute expiration', () => {
    expect(data).toMatchObject({
      pricingVersion: 'rev-1',
      validUntil: '1970-01-01T00:05:00.000Z',
      autoGroups: ['safe'],
      status: { price: 4, usdExchangeRate: 8, quotaPerUnit: 500000, displayInCurrency: true },
    })
    expect(model).toMatchObject({
      provider: 'Demo',
      icon: 'A',
      contextWindow: 1100000,
      protocols: ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini'],
    })
    expect(model!.capabilities).toEqual(
      expect.arrayContaining([
        '视觉',
        '推理',
        '长上下文',
        '生图',
        '工具调用',
        '文件',
        '音频',
        '开源权重',
      ]),
    )
    expect(hasVision(model!)).toBe(true)
    expect(text).toMatchObject({ deprecated: true, contextWindow: 131100 })
    expect(safe).toMatchObject({
      description: '普通',
      ratio: 0.25,
      input: 0.5,
      output: 2.5,
      cacheRead: 0.025,
    })
    expect(
      ['1M', '1.1M', '500K', '256K', '131.1K', '65.5K', '16K', 'a1M', '1KB'].map((t) =>
        tagContext([t]),
      ),
    ).toEqual([1000000, 1100000, 500000, 256000, 131100, 65500, 16000, null, null])
  })
  it('excludes flagged, anomalously expensive and implicitly unsafe routes even from saved defaults and minimum estimates', () => {
    expect(catalogGroups(data).filter((g) => g.cautionGroup)).toHaveLength(4)
    expect(defaultGroup(groups, 'auto', 'high', '请勿使用')).toBe('safe')
    expect(defaultGroup(groups.filter((g) => g !== safe))).toBeUndefined()
    expect(nextGroup(groups, 'safe')).toBeUndefined()
    expect(nextGroup(['DO NOT USE', '慎用', 'ok'])).toBe('ok')
    expect(safeFallbacks(groups)).toEqual(['safe'])
    const retired = modelGroups(text)
    expect(defaultGroup(retired, 'free')).toBeUndefined()
    expect(nextGroup(retired, 'safe')).toBeUndefined()
    expect(safeFallbacks(retired)).toEqual([])
    expect(
      estimateRouteCost(groups, 'auto', { inputTokens: 1000000, outputTokens: 0 })?.total,
    ).toBe(1)
  })
  it('keeps unknown, zero and fixed prices distinct and transforms token units only on token prices', () => {
    expect(text!.pricing.rates).toEqual({
      p: 6,
      c: 12,
      cr: 0.6000000000000001,
      cc: 1.5,
      img: 18,
      ai: 12,
      ao: 48,
    })
    expect(estimateCost(text!.pricing, 'free', 'short-chat')).toBe(0)
    expect(estimateCost(text!.pricing, 'missing', 'short-chat')).toBeNull()
    expect(video!.pricing.usageExamples?.[0]).toMatchObject({
      label: '480p 8s',
      facts: { seconds: 8 },
    })
    expect(
      groupCost(modelGroups(video)[1], { inputTokens: 0, outputTokens: 0 })?.total,
    ).toBeCloseTo(0.035)
    const view = { unit: '1K', recharge: true } as const
    expect(displayPrice(2, data.status, view)).toBe(0.001)
    expect(displayPrice(2, data.status, view, false)).toBe(1)
    expect(displayPrice(2, undefined, view)).toBeNull()
  })
  it('selects the bracket by the full prompt before cache deductions', () => {
    expect(groupTier(safe, 272000)?.name).toBe('base')
    expect(groupTier(safe, 272001)?.name).toBe('large')
    expect(estimateCost(model!.pricing, 'safe', { input: 300000, output: 0 })).toBe(0.3)
    const savings = cacheSavings(safe, 300000, 0, 50)!
    expect(savings.normal).toBe(0.3)
    expect(savings.cached).toBe(0.1575)
    expect(savings.percent).toBeCloseTo(47.5)
    expect(savings.thousand).toBeCloseTo(142.5)
    expect(cacheSavings(safe, 300000, 0, 101)).toBeNull()
  })
})
describe('closed billing grammar', () => {
  it('supports nested conditions, comparisons, precedence, fixed prices, UTC rules and media', () => {
    const parsed = parseBillingExpr(
      'len == 0 || (len > 10 && len < 20) ? tier("image", fixed(0.2)) * image_count : weekday("UTC") >= 1 && hour("UTC") < 9 ? tier("media", p * 0 + img * 2 + img_cr * 1 + img_o * 4 + ai * 8) : tier("other", c * 3)',
    )!
    expect(parsed.tiers).toHaveLength(3)
    expect(tierCost(selectBillingTier(parsed, 11), {}, 3)).toBeCloseTo(0.6)
    expect(tierCost(selectBillingTier(parsed, 0), {}, 129)).toBeNull()
    expect(
      tierCost(selectBillingTier(parsed, 21, new Date('2026-12-28T08:59:00Z')), {
        img: 1,
        img_cr: 1,
        img_o: 1,
        ai: 1,
      }),
    ).toBe(0.000015)
    expect(selectBillingTier(parsed, 21, new Date('2026-12-28T09:00:00Z')).name).toBe('other')
    expect(
      tierCost(selectBillingTier(parseBillingExpr(step)!, 0), { cc: 2, cc1h: 2, cc12h: 2 }),
    ).toBe(25 / 1000000)
  })
  it.each([
    '',
    'tier("a", p * -1)',
    'tier("a", constructor * 2)',
    'tier("a",p * 1e999)',
    'tier("a", p * 1); process.exit()',
    'tier("x", fixed(1)) * unknown',
    'tier("a", p) + 3',
    'len < 4 ? tier("a", p) : unknown()',
    'hour("local") > 1 ? tier("a",p) : tier("b",c)',
    '('.repeat(25) + 'tier("x",p)' + ')'.repeat(25),
    ' '.repeat(2048) + 'tier("x",p)',
  ])('rejects unsupported or unbounded expression %#', (source) => {
    expect(parseBillingExpr(source)).toBeNull()
    const bad = parsePricing({
      data: [
        {
          model_name: 'x',
          quota_type: 0,
          model_ratio: 0,
          billing_mode: 'tiered_expr',
          billing_expr: source,
          enable_groups: ['a'],
        },
      ],
      group_ratio: { a: 1 },
    })
    expect(estimateCost(bad.models[0]!.pricing, 'a', 'short-chat')).toBeNull()
  })
})
it('serializes only public pricing fields and reparses the tariff under its original expiry', () => {
  const raw = {
    ...pricing,
    untrustedMetadata: 'never-cache-me',
    data: pricing.data.map((row) => ({ ...row, serverDiagnostics: 'never-cache-me' })),
  }
  const input = parsePricing(raw, { price: 4, usd_exchange_rate: 8, other: 'never-cache-me' }, 1000)
  const encoded = JSON.stringify(pricingCache(raw, input))
  expect(encoded).not.toContain('never-cache-me')
  expect(encoded).not.toContain('"root"')
  const stored = JSON.parse(encoded)
  expect(restorePricing(stored, 999)).toBeUndefined()
  expect(restorePricing(stored, 1000 + CATALOG_TTL)).toBeUndefined()
  expect(restorePricing(stored, 1000 + CATALOG_TTL - 1)).toEqual(input)
  stored.directory.data[0].billing_expr = 'unknown("payload")'
  stored.directory.data[0].pricing = { expression: { root: { kind: 'tier', tier: { fixed: 1 } } } }
  const altered = restorePricing(stored, 2000)!
  expect(altered.models[0]!.pricing.expression).toBeNull()
  expect(
    groupCost(
      modelGroups(altered.models[0]).find((g) => g.name === 'safe'),
      { inputTokens: 200, outputTokens: 1 },
    ),
  ).toBeNull()
  expect(restorePricing({ ...stored, directory: { data: null } }, 1500)).toBeUndefined()
})

// Optional, read-only local evidence. No snapshot import or copied payload in bundles or git.
const path = (name: string) =>
  new URL('../../../.work/verification/live-' + name + '-snapshot.json', import.meta.url)
const read = (name: string) => JSON.parse(readFileSync(path(name), 'utf8').replace(/^\ufeff/, ''))
it.runIf(existsSync(path('pricing')) && existsSync(path('status')))(
  'validates every published rate in the supplied 93-model snapshot',
  () => {
    const raw = read('pricing')
    const snapshot = parsePricing(raw, read('status'))
    const json = JSON.stringify(pricingCache(raw, snapshot))
    expect(redactCredentials(json) === json).toBe(true)
    const restored = restorePricing(JSON.parse(json))
    expect(restored?.models.length).toBe(93)
    expect(restored?.pricingVersion === snapshot.pricingVersion).toBe(true)
    for (const [i, m] of snapshot.models.entries()) {
      const cached = restored?.models[i]
      expect(cached?.id === m.id).toBe(true)
      expect(JSON.stringify(cached?.pricing) === JSON.stringify(m.pricing), m.id).toBe(true)
      expect(cached?.capabilities).toEqual(m.capabilities)
    }
    expect(snapshot.models).toHaveLength(93)
    expect(snapshot.vendors).toHaveLength(44)
    expect(snapshot.groups).toHaveLength(33)
    expect(snapshot.endpoints).toHaveLength(5)
    const dynamic = snapshot.models.filter((m) => m.pricing.mode === 'tiered_expr')
    expect(dynamic).toHaveLength(81)
    for (const entry of dynamic) {
      expect(entry.pricing.expression, entry.id).not.toBeNull()
      expect(entry.pricing.expression!.tiers.length).toBeGreaterThan(0)
    }
    expect(
      snapshot.models.filter(
        (m) => m.pricing.mode === 'request' && m.pricing.usageExamples?.length,
      ),
    ).toHaveLength(3)
    for (const row of raw.data) {
      const model = snapshot.models.find((m) => m.id === row.model_name)!
      expect(model.groups).toEqual(row.enable_groups)
      expect(model.endpoints).toEqual(row.supported_endpoint_types)
      expect(model.deprecated).toBe(!!row.tags?.includes('已弃用'))
      const options = modelGroups(model)
      if (model.deprecated) expect(defaultGroup(options)).toBeUndefined()
      else expect(defaultGroup(options) ?? '').not.toContain('请勿使用')
      expect(safeFallbacks(options)).not.toContain('请勿使用(10倍扣费)')
    }
  },
)

it('interprets numeric strings identically in live and restored quota rows without coercing missing prices', () => {
  const raw = {
    data: [
      { model_name: 'ratio', quota_type: '0', model_ratio: '3', completion_ratio: '1.5' },
      { model_name: 'task', quota_type: '1', model_price: '0.15' },
      { model_name: 'unknown', quota_type: null, model_ratio: '123' },
    ],
  }
  const live = parsePricing(raw, {}, 1000)
  const fresh = restorePricing(JSON.parse(JSON.stringify(pricingCache(raw, live))), 2000)!
  expect(fresh.models).toEqual(live.models)
  expect(fresh.models.map((m) => [m.pricing.inputPerMillion, m.pricing.requestPrice])).toEqual([
    [6, null],
    [null, 0.15],
    [null, null],
  ])
})
it('syncs New API quota_display_type currency and exchange rate across list, recharge, tiers and cache restore', () => {
  const cnyOne = parsePricing(
    pricing,
    { data: { quota_display_type: 'CNY', price: 1, usd_exchange_rate: 1, quota_per_unit: 500000 } },
    1000,
  )
  const cnyModel = cnyOne.models[0]!
  const cnySafe = modelGroups(cnyModel).find((g) => g.name === 'safe')!
  expect(cnyModel.pricing.currency).toBe('CNY')
  expect(cnySafe).toMatchObject({ currency: 'CNY', input: 0.5, output: 2.5 })
  expect(displayPrice(cnySafe.input, cnyOne.status, { unit: '1M', recharge: false })).toBe(0.5)
  expect(displayPrice(cnySafe.input, cnyOne.status, { unit: '1M', recharge: true })).toBe(0.5)

  const cnyFx = parsePricing(
    pricing,
    { data: { quota_display_type: 'CNY', price: 2, usd_exchange_rate: 7.2, quota_per_unit: 500000 } },
    1000,
  )
  const fxModel = cnyFx.models[0]!
  const fxSafe = modelGroups(fxModel).find((g) => g.name === 'safe')!
  expect(fxSafe.currency).toBe('CNY')
  expect(fxSafe.input).toBeCloseTo(0.5 * 7.2)
  expect(groupTier(fxSafe, 0)?.rates.p).toBeCloseTo(0.5 * 7.2)
  expect(displayPrice(fxSafe.input, cnyFx.status, { unit: '1M', recharge: true })).toBeCloseTo(
    0.5 * 2,
  )
  const restored = restorePricing(JSON.parse(JSON.stringify(pricingCache(pricing, cnyFx))), 2000)!
  expect(restored.models[0]!.pricing.currency).toBe('CNY')
  expect(restored.models[0]!.pricing.inputPerMillion).toBeCloseTo(2 * 7.2)
  expect(restored.status?.quotaDisplayType).toBe('CNY')
})
