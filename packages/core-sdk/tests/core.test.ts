import { describe, expect, it } from 'vitest'
import {
  estimateCost,
  maskKey,
  parseCatalog,
  parseLedger,
  redactDiagnostic,
  serviceHealth,
  sampleCatalog,
  demoConversations,
  demoLedger,
  normalizeBaseUrl,
  type Pricing,
} from '../src'

describe('group pricing', () => {
  const pricing: Pricing = {
    currency: 'CNY',
    inputPerMillion: 10,
    outputPerMillion: 50,
    multipliers: {},
  }
  it.each([undefined, null, NaN, Infinity, -1])('does not assume 1 for %s', (value) => {
    expect(estimateCost({ ...pricing, multipliers: { vip: value } }, 'vip', 'long-doc')).toBeNull()
  })
  it('preserves explicit 0 and unknown groups', () => {
    expect(estimateCost(pricing, 'custom', 'code-task')).toBeNull()
    expect(estimateCost({ ...pricing, multipliers: { custom: 0 } }, 'custom', 'code-task')).toBe(0)
    expect(
      estimateCost({ ...pricing, multipliers: { default: 1 } }, 'default', 'short-chat'),
    ).toBeCloseTo(0.035)
    expect(
      estimateCost(
        { ...pricing, inputPerMillion: null, multipliers: { default: 1 } },
        'default',
        'long-doc',
      ),
    ).toBeNull()
  })
  it('separates public final group quotes from multipliers and verification', () => {
    const dir = {
      models: [
        { name: 'a', brand: 'Supplier' },
        { name: 'b', pricing: { multipliers: { vip: 0, default: null } } },
      ],
    }
    const row = {
      model: 'a',
      groupKey: '标准',
      subject: '输入',
      currency: 'CNY',
      amount: '0.4',
      unit: 'Token',
      denominator: 1000000,
    }
    const [a, b] = parseCatalog(dir, { rows: [row, { ...row, amount: null }] }).models
    expect(a).toMatchObject({
      id: 'a',
      provider: 'Supplier',
      source: 'live',
      verification: 'untested',
      protocols: [],
      quotes: [{ amount: 0.4 }],
    })
    expect(estimateCost(a!.pricing, '标准', 'short-chat')).toBeNull()
    expect(estimateCost(b!.pricing, 'vip', 'short-chat')).toBe(0)
    expect(parseCatalog(dir, { rows: [row], validUntil: '2020-01-01' }).models[0]?.quotes).toEqual(
      [],
    )
    expect(() => parseCatalog({ ...dir, validUntil: '2020-01-01' })).toThrow('目录')
  })
  it('never passes offline fixtures off as live', () => {
    expect(
      [
        sampleCatalog,
        ...sampleCatalog.models,
        ...demoConversations(),
        demoLedger(),
        ...demoLedger().keys,
      ].every((v) => v.source === 'demo'),
    ).toBe(true)
  })
})

describe('health freshness and ledger', () => {
  const now = Date.UTC(2026, 6, 1)
  const health = (minutes: number) =>
    serviceHealth(
      {
        checkedAt: new Date(now - minutes * 60000).toISOString(),
        services: { newapi: 'HEALTHY', sub2api: 'HEALTHY', models: 'NOT_TESTED' },
      },
      now,
    ).status
  it('stales only after 15 minutes', () => {
    expect(health(15)).toBe('healthy')
    expect(health(15.01)).toBe('stale')
    expect(health(-10)).toBe('unknown')
    expect(serviceHealth({ status: 'healthy' }).status).toBe('unknown')
    expect(serviceHealth({ checkedAt: 'x', status: 'healthy' }).status).toBe('unknown')
    expect(
      serviceHealth({ checkedAt: new Date(now).toISOString(), status: 'DEGRADED' }, now).status,
    ).toBe('degraded')
  })
  it('distinguishes zero usage from missing logs across a month boundary', () => {
    const today = new Date(2026, 1, 2, 12)
    const logs = [
      { created_at: today.getTime() / 1000, quota: 0, prompt_tokens: 10, completion_tokens: 1 },
      {
        created_at: new Date(2026, 0, 31).getTime() / 1000,
        quota: 5,
        prompt_tokens: 10,
        completion_tokens: 2,
      },
    ]
    const ledger = parseLedger({ quota: 0 }, [], logs, today)
    expect(ledger.monthlySpend).toBe(0)
    expect(ledger.balance).toBe(0)
    expect(ledger.week[4].spend).toBe(5)
    expect(ledger.week[6].tokens).toBe(11)
    expect(parseLedger({}, [], null, today).week[4].spend).toBeNull()
  })
})
describe('privacy', () => {
  it('masks secret fragments and drops URL credentials and query strings', () => {
    const secret = 'sk-as' + 'sensitive-value9f2a'
    expect(maskKey(secret)).toBe('sk-as...9f2a')
    expect(maskKey('abc')).toBe('••••')
    const message = redactDiagnostic(
      'GET https://user:private@s.example/test?auth=bad#x Authorization: Bearer ' +
        secret +
        ' api_key=exposed',
    )
    expect(message).not.toMatch(/private|sensitive|bad|exposed|user|auth=/)
    expect(message).toContain('https://s.example/test')
  })
  it.each([
    'http://example.org',
    'https://u:p@test',
    'https://example.org/v1?token=xyz',
    'file:///etc',
    'https://example.org/#foo',
    'https://astelume.cc.cd//other.test',
  ])('refuses unsafe base %s', (url) => expect(() => normalizeBaseUrl(url)).toThrow())
})
