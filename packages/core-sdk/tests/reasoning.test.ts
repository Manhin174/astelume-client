import { expect, it } from 'vitest'
import {
  defaultLane,
  inferenceBody,
  reasoningCapability,
  type ChatProtocol,
  type ReasoningIntent,
  type GatewayCapabilities,
} from '../src'
const body = (
  model: string,
  protocol: ChatProtocol,
  reasoning: ReasoningIntent,
  gateway?: GatewayCapabilities,
) =>
  inferenceBody(
    { ...defaultLane(model), protocol, reasoning, systemPrompt: 'sys', messages: [] },
    gateway,
  )
const messages = 'anthropic-messages',
  chat = 'openai-chat',
  responses = 'openai-responses'
it('omits default fields, separates explicit none from minimal, and respects gateway constraints', () => {
  for (const protocol of [chat, responses, messages] as const) {
    const response = body('private', protocol, { mode: 'default' })
    expect(response.temperature).toBe(0.7)
    for (const k of ['thinking', 'reasoning', 'reasoning_effort', 'output_config'])
      expect(response).not.toHaveProperty(k)
  }
  expect(body('gpt-5.2', chat, { mode: 'off' })).toMatchObject({
    reasoning_effort: 'none',
    temperature: 0.7,
  })
  expect(body('gpt-5.2', responses, { mode: 'off' })).toMatchObject({
    reasoning: { effort: 'none' },
  })
  expect(body('claude-sonnet-4-5', messages, { mode: 'off' })).toMatchObject({
    thinking: { type: 'disabled' },
  })
  expect(body('gpt-5', chat, { mode: 'effort', effort: 'minimal' }).reasoning_effort).toBe(
    'minimal',
  )
  expect(() => body('gpt-5', chat, { mode: 'off' })).toThrow()
  expect(() =>
    body('gpt-5.2', chat, { mode: 'effort', effort: 'high' }, { efforts: ['low'] }),
  ).toThrow()
  expect(() => body('gpt-5.2', chat, { mode: 'default' }, { protocols: [responses] })).toThrow()
})
it('uses independent temperatures and explicit OpenAI fields for each protocol', () => {
  const a = body('gpt-5.2', chat, { mode: 'effort', effort: 'xhigh' })
  const b = body('gpt-6.3-astra', responses, { mode: 'effort', effort: 'max' })
  expect(a.reasoning_effort).toBe('xhigh')
  expect(a).not.toHaveProperty('temperature')
  expect(b.reasoning).toEqual({ effort: 'max', summary: 'auto' })
  expect(b).not.toHaveProperty('reasoning_effort')
  expect(
    body('private', chat, { mode: 'effort', effort: 'high' }, { efforts: ['high'] }).temperature,
  ).toBe(0.7)
  expect(() => body('private', chat, { mode: 'effort', effort: 'high' })).toThrow()
  expect(
    body('private', chat, { mode: 'default' }, { temperaturePolicy: 'omit' }),
  ).not.toHaveProperty('temperature')
  expect(body('o3', responses, { mode: 'default' })).not.toHaveProperty('temperature')
})
it('separates Claude adaptive/output effort and integer legacy budgets with headroom', () => {
  expect(body('claude-opus-4-6', messages, { mode: 'adaptive', effort: 'max' })).toMatchObject({
    thinking: { type: 'adaptive' },
    output_config: { effort: 'max' },
  })
  expect(body('claude-opus-4-6', messages, { mode: 'adaptive' })).not.toHaveProperty(
    'output_config',
  )
  expect(body('claude-sonnet-4-5', messages, { mode: 'budget', tokens: 2048 })).toMatchObject({
    thinking: { type: 'enabled', budget_tokens: 2048 },
    max_tokens: 8192,
  })
  expect(body('claude-sonnet-4-5', messages, { mode: 'budget', tokens: 8192 }).max_tokens).toBe(
    10240,
  )
  for (const tokens of [0, 1023, 1025.5, 50000, NaN])
    expect(() => body('claude-sonnet-4-5', messages, { mode: 'budget', tokens })).toThrow()
  expect(() => body('claude-opus-4-7', messages, { mode: 'budget', tokens: 2048 })).toThrow()
  expect(() => body('claude-sonnet-4-5', messages, { mode: 'adaptive' })).toThrow()
  expect(() =>
    body(
      'claude-sonnet-4-5',
      messages,
      { mode: 'budget', tokens: 2048 },
      { maxOutputTokens: 3000 },
    ),
  ).toThrow()
})
it('labels only explicit Gemini Chat compatibility and blocks native fallthrough', () => {
  expect(reasoningCapability('gemini-3', 'gemini').supported).toBe(false)
  expect(reasoningCapability('gemini-3', chat).label).toContain('兼容')
  expect(() => body('gemini-3', chat, { mode: 'default' }, { protocols: ['gemini'] })).toThrow()
  expect(() => body('gemini-3', 'gemini' as ChatProtocol, { mode: 'default' })).toThrow()
})
it('limits unverified extensions to the protocol slot, never dispatches persistent', () => {
  for (const field of [
    'model',
    'messages',
    'tools',
    'authorization',
    'x-api-key',
    'headers',
    'reasoning.effort',
    '__proto__',
    'constructor',
    'stream',
    'background',
  ])
    expect(() => body('gpt-5', chat, { mode: 'custom', field, value: 'ultra' })).toThrow()
  const custom = { mode: 'custom' as const, field: 'reasoning_effort', value: 'ultra' }
  expect(body('private', chat, custom).reasoning_effort).toBe('ultra')
  expect(() => body('private', chat, custom, { allowExtensions: false })).toThrow()
  for (const effort of ['ultra', 'persistent', 'MAX'])
    expect(() => body('gpt-6.3-astra', responses, { mode: 'effort', effort })).toThrow()
  expect(() => body('private', chat, { ...custom, value: 'persistent' })).toThrow()
})

it.each(['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-terra', 'gpt-6.3-astra'])(
  'gates %s persistent by protocol and blocks streaming pseudo-efforts',
  (model) => {
    expect(reasoningCapability(model, responses).persistent).toBe(true)
    expect(reasoningCapability(model, responses, { protocols: [chat] }).supported).toBe(false)
    expect(body(model, chat, { mode: 'effort', effort: 'max' })).toMatchObject({
      reasoning_effort: 'max',
    })
    expect(() =>
      body(model, responses, { mode: 'custom', field: 'reasoning.effort', value: 'persistent' }),
    ).toThrow()
  },
)
it('supports 5.6 effort presets, Fable and Mythos adaptive output without temperature', () => {
  expect(body('gpt-5.6-codex', responses, { mode: 'effort', effort: 'xhigh' })).toMatchObject({
    reasoning: { effort: 'xhigh' },
  })
  for (const model of ['claude-mythos-5-1', 'claude-fable-5.2']) {
    const result = body(model, messages, { mode: 'adaptive', effort: 'max' })
    expect(result).toMatchObject({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'max' },
    })
    expect(result).not.toHaveProperty('temperature')
    expect(() => body(model, messages, { mode: 'off' })).toThrow()
  }
})
it.each(['neon', 'carbon', 'argon', 'hydrogen'])(
  'serializes Gemini 4 %s reasoning only in supported dialects',
  (family) => {
    const model = 'gemini-4-' + family
    const intent = { mode: 'effort', effort: 'high' } as const
    expect(body(model, chat, intent)).toMatchObject({ reasoning_effort: 'high' })
    const native = (reasoning: ReasoningIntent) =>
      inferenceBody(
        { ...defaultLane(model), protocol: 'gemini', reasoning, systemPrompt: '', messages: [] },
        { protocols: ['gemini'] },
      )
    expect(native(intent)).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } },
    })
    expect(() => native({ mode: 'effort', effort: 'persistent' })).toThrow()
    expect(() => native({ mode: 'custom', field: 'reasoning_effort', value: 'max' })).toThrow()
  },
)
