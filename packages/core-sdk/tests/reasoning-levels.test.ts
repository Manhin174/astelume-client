import { expect, it } from 'vitest'
import {
  availableLevels,
  defaultLane,
  gatewayExtensionsAllowed,
  inferenceBody,
  levelIntent,
  reasoningCapability,
  reasoningLevels,
  reasoningValue,
  restoreReasoningIntent,
  safeReasoningWord,
  standardLevels,
  usageDetails,
  type Protocol,
  type ReasoningPreset,
} from '../src'

const ccs: ReasoningPreset = {
  unlocked: true,
  enabled: [...reasoningLevels, 'none', 'turbo-2'],
  custom: ['none', 'turbo-2'],
}
it('revalidates historical lanes and releases expired manual budgets without mutating their history', () => {
  const manual = { mode: 'budget', tokens: 8192 } as const
  const cap = reasoningCapability('claude-sonnet-4-5', 'anthropic-messages')
  const adaptive = reasoningCapability('claude-opus-5-5', 'anthropic-messages')
  const chat = reasoningCapability('gpt-5.2', 'openai-chat')
  const locked = { ...ccs, unlocked: false }
  expect(restoreReasoningIntent(cap, manual, locked)).toBe(manual)
  for (const invalid of [adaptive, chat, { ...cap, maxBudget: 6144 }]) {
    expect(restoreReasoningIntent(invalid, manual, locked)).toEqual({ mode: 'default' })
  }
  expect(manual.tokens).toBe(8192)
  expect(restoreReasoningIntent(adaptive, { mode: 'adaptive' }, locked)).toEqual({
    mode: 'adaptive',
  })
  expect(restoreReasoningIntent(chat, { mode: 'adaptive' }, locked)).toEqual({ mode: 'default' })
  const custom = { mode: 'custom', field: 'reasoning.effort', value: 'ultra' } as const
  expect(restoreReasoningIntent(chat, custom, ccs)).toEqual({
    ...custom,
    field: 'reasoning_effort',
  })
  expect(restoreReasoningIntent(chat, custom, locked)).toEqual({ mode: 'default' })
})
const protocolCases = [
  ['gpt-6-3-astra', 'openai-chat', ['default', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-6.3-astra', 'openai-responses', ['default', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['claude-opus-5-5', 'anthropic-messages', ['default', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['gemini-4-neon', 'gemini', ['default', 'minimal', 'low', 'medium', 'high']],
  ['gemini-4-neon', 'openai-chat', ['default', 'low', 'medium', 'high']],
  ['claude-sonnet-4-5', 'anthropic-messages', ['off', 'default']],
  ['gpt-4o', 'openai-chat', ['default']],
  ['private', 'openai-chat', ['default']],
] as const

it.each(protocolCases)(
  'uses only confirmed stops for %s on %s, even after a gateway switch',
  (model, protocol, expected) => {
    const cap = reasoningCapability(model, protocol, { protocols: [protocol] })
    expect(standardLevels(cap)).toEqual(expected)
    expect(availableLevels(cap, { ...ccs, unlocked: false })).toEqual(expected)
    expect(availableLevels({ ...cap, customField: undefined }, ccs)).toEqual(expected)
    expect(availableLevels(cap, ccs)).toEqual([...reasoningLevels, 'none', 'turbo-2'])
    expect(availableLevels(cap, { ...ccs, enabled: ['ultra', 'default', 'none', 'high'] })).toEqual(
      ['default', 'high', 'ultra', 'none'],
    )
    expect(levelIntent(cap, 'ultra', { ...ccs, unlocked: false })).toEqual({ mode: 'default' })
    for (const value of expected) {
      const intent = levelIntent(cap, value, ccs)
      expect(intent.mode).not.toBe('custom')
      expect(reasoningValue(intent)).toBe(value)
    }
  },
)

function request(model: string, protocol: Protocol, level: string) {
  const caps = { protocols: [protocol] }
  const cap = reasoningCapability(model, protocol, caps)
  const reasoning = levelIntent(cap, level, ccs)
  return inferenceBody(
    { ...defaultLane(model), protocol, reasoning, systemPrompt: '', messages: [] },
    caps,
  )
}
it('binds remembered extensions only to the active wire dialect and omits default', () => {
  expect(request('gpt-6-3-astra', 'openai-chat', 'ultra')).toMatchObject({
    reasoning_effort: 'ultra',
  })
  expect(request('gpt-6-3-astra', 'openai-responses', 'ultra')).toMatchObject({
    reasoning: { effort: 'ultra', summary: 'auto' },
  })
  expect(request('gpt-6-3-astra', 'openai-responses', 'none')).toMatchObject({
    reasoning: { effort: 'none', summary: 'auto' },
  })
  expect(request('gpt-6-3-astra', 'openai-responses', 'off')).toMatchObject({
    reasoning: { effort: 'none' },
  })
  expect(request('gpt-6-3-astra', 'openai-responses', 'default')).not.toHaveProperty('reasoning')
  expect(request('claude-opus-5-5', 'anthropic-messages', 'max')).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'max' },
  })
  expect(request('claude-opus-5-5', 'anthropic-messages', 'turbo-2')).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'turbo-2' },
  })
  expect(request('claude-opus-5-5', 'anthropic-messages', 'off')).toMatchObject({
    thinking: { type: 'disabled' },
  })
  expect(request('gemini-4-neon', 'gemini', 'ultra')).toMatchObject({
    generationConfig: { thinkingConfig: { thinkingLevel: 'ULTRA' } },
  })
  expect(request('gemini-4-neon', 'gemini', 'default')).not.toHaveProperty(
    'generationConfig.thinkingConfig',
  )
  expect(request('gemini-4-neon', 'openai-chat', 'high')).toMatchObject({
    reasoning_effort: 'high',
  })
})

it('filters unsafe words, controls, reserved values and credentials on input and replay', () => {
  expect(safeReasoningWord('none')).toBe(true)
  expect(safeReasoningWord('u'.repeat(32))).toBe(true)
  for (const value of [
    undefined,
    null,
    1,
    ['high'],
    '',
    'u'.repeat(33),
    'high high',
    ' high',
    'x\0y',
    'x\u200by',
    'x\ty',
    'x\ny',
    'persistent',
    'Persistent',
    'DEFAULT',
    'budget',
    '__proto__',
    'sk-not-a-token',
    'sk_live_123',
    'ghp_redact',
    'xoxb-testing',
    'AIza1234',
    'api_key-test',
    'token-test',
    'bearer-token',
  ]) {
    expect(safeReasoningWord(value)).toBe(false)
    const lane = defaultLane('gpt-6-3-astra')
    expect(() =>
      inferenceBody({
        ...lane,
        reasoning: { mode: 'custom', field: 'reasoning_effort', value: value as string },
        messages: [],
        systemPrompt: '',
      }),
    ).toThrow()
  }
  for (const host of [
    'api.openai.com.',
    'api.anthropic.com',
    'generativelanguage.googleapis.com',
  ]) {
    expect(gatewayExtensionsAllowed('https://' + host)).toBe(false)
  }
  expect(gatewayExtensionsAllowed('https://fixture.test')).toBe(true)
  for (const url of [
    'broken',
    'file:///bad',
    'https://user@fixture.test',
    'https://api.openai.com..',
  ])
    expect(gatewayExtensionsAllowed(url)).toBe(false)
})
it('bounds manual Claude budgets by the model and by reported output capacity', () => {
  const capacity = (id: string, maxOutputTokens?: number) =>
    reasoningCapability(id, 'anthropic-messages', { maxOutputTokens })
  expect(capacity('vendor/claude-3.7-sonnet')).toMatchObject({ budget: true, maxBudget: 6144 })
  expect(capacity('claude-sonnet-4-20250514')).toMatchObject({ budget: true, maxBudget: 30720 })
  expect(capacity('claude-sonnet-4-6', 4096)).toMatchObject({ budget: true, maxBudget: 2048 })
  expect(capacity('claude-sonnet-4-6', 3071).budget).toBe(false)
  for (const id of ['claude-opus-4-8', 'claude-opus-4-9', 'claude-opus-5-5', 'unknown'])
    expect(capacity(id).budget).toBe(false)
})
it('uses split cache windows only when no aggregate was supplied and rejects unsafe totals', () => {
  const extra = {
    cache_creation_5m_tokens: '20',
    cache_creation_1h_tokens: 3,
    cache_creation_12h_tokens: 4,
  }
  expect(usageDetails({ other: extra }).cacheWrite).toBe(27)
  expect(usageDetails({ other: extra, cache_write_tokens: 0 }).cacheWrite).toBe(0)
  expect(
    usageDetails({ other: { ...extra, cache_creation_1h_tokens: Number.MAX_SAFE_INTEGER } })
      .cacheWrite,
  ).toBeNull()
  expect(
    usageDetails({
      cache_creation: { ephemeral_5m_input_tokens: 0 },
      input_tokens_details: { cached_tokens: 9 },
    }),
  ).toMatchObject({ cacheRead: 9, cacheWrite: 0 })
})

it('projects only safe numeric log details from string and object metadata with unknown and zero kept distinct', () => {
  const extra = {
    cache_tokens: 32,
    cache_creation_tokens: 0,
    status_code: 200,
    ip: 'private',
    token_name: 'private',
    content: 'private',
  }
  for (const other of [extra, JSON.stringify(extra)]) {
    const details = usageDetails({ prompt_tokens: 34, completion_tokens: 12, use_time: 1.5, other })
    expect(details).toEqual({
      input: 34,
      output: 12,
      seconds: 1.5,
      httpStatus: 200,
      status: '成功',
      cacheRead: 32,
      cacheWrite: 0,
      cautionGroup: false,
    })
    expect(JSON.stringify(details)).not.toContain('private')
  }
  expect(
    usageDetails({ other: '{', type: 5, cache_tokens: -1, cache_write_tokens: 0.5 }),
  ).toMatchObject({ status: '失败', cacheRead: null, cacheWrite: null, input: null })
  expect(
    usageDetails({ other: { group_ratio: 5, cache_read_input_tokens: 5 }, status_code: 429 }),
  ).toMatchObject({ cautionGroup: true, cacheRead: 5, status: '失败', httpStatus: 429 })
  expect(
    usageDetails({ prompt_tokens_details: { cached_tokens: 0 }, other: 'x'.repeat(65537) })
      .cacheRead,
  ).toBe(0)
})
