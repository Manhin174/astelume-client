import { expect, it, vi } from 'vitest'
import {
  ApiClient,
  defaultLane,
  privacyScan,
  redactPrivate,
  budgetLevel,
  needsReview,
  type ChatProtocol,
  type ChatRequest,
} from '../src'

it('redacts whole private containers, keys, JWT, database URLs and mainland PII without keeping the originals', () => {
  const scan = privacyScan()
  const original = [
    '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
    'postgresql://bob:sensitive@db.example:5432/dev',
    'ghp_12345abc',
    'AKIA1234567890ABCDEF',
    'sk-project-key',
    'sk-abc123',
    'eyJhbGci.eyJyb2xl.signature',
    '13800138000',
    '11010519491231002X',
    '6222 8888 9999 0000',
    'auth=abC89Y734sjKLpQrst1UVW23',
  ]
  const text = scan.redact(original.join('\n'))
  expect([...scan.hits.keys()].sort()).toEqual(
    ['KEY', 'GITHUB', 'AWS', 'PEM', 'JWT', 'DATABASE', 'PHONE', 'ID', 'CARD', 'SECRET'].sort(),
  )
  expect(text).toContain('[REDACTED_KEY_2]')
  expect(
    scan.attachments([{ kind: 'text', name: 'notes', text: 'sk-another' }])?.[0],
  ).toMatchObject({ text: '[REDACTED_KEY_3]' })
  for (const value of original) expect(text).not.toContain(value)
  expect(redactPrivate(text)).toBe(text)
  expect(redactPrivate('电话 123456，今日价格 $1.20')).toBe('电话 123456，今日价格 $1.20')
  expect(redactPrivate('-----BEGIN PRIVATE KEY-----\ntruncated')).toBe('[REDACTED_PEM_1]')
})
it('does not confuse a real zero or a disabled threshold with a missing budget', () => {
  const s = { turnLimit: 0.2, contextLimit: 80000 }
  expect(needsReview(80000, 0.2, s)).toBe(false)
  expect(needsReview(80001, 0, s)).toBe(true)
  expect(needsReview(10, 0.201, s)).toBe(true)
  expect(needsReview(90000, 900, { turnLimit: 0, contextLimit: 0 })).toBe(false)
  expect([0, 79, 80, 99, 100, 101].map((v) => budgetLevel(v, 100))).toEqual([
    0, 0, 80, 80, 100, 100,
  ])
  expect(budgetLevel(200, 0)).toBe(0)
})
async function collect<T>(stream: AsyncIterable<T>) {
  const out: T[] = []
  for await (const event of stream) out.push(event)
  return out
}
const data = (...frames: unknown[]) =>
  new Response(
    frames.map((f) => 'data: ' + (typeof f === 'string' ? f : JSON.stringify(f)) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
const chat = (name = 'lookup') => [
  {
    choices: [
      { delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: '{"a":' } }] } },
    ],
  },
  {
    choices: [
      {
        delta: { tool_calls: [{ index: 0, function: { arguments: '2}' } }] },
        finish_reason: 'tool_calls',
      },
    ],
  },
]
const fixtures: [ChatProtocol, unknown[], unknown[], string, string][] = [
  [
    'openai-chat',
    [...chat(), '[DONE]'],
    [{ choices: [{ delta: { content: 'done' } }] }, '[DONE]'],
    'tool_call_id',
    '/v1/chat/completions',
  ],
  [
    'openai-responses',
    [
      {
        type: 'response.output_item.added',
        item: { type: 'function_call', name: 'lookup', id: 'fn1', call_id: 'c1' },
      },
      { type: 'response.function_call_arguments.delta', item_id: 'fn1', delta: '{"a":2}' },
      { type: 'response.completed' },
    ],
    [{ type: 'response.output_text.delta', delta: 'done' }, { type: 'response.completed' }],
    'function_call_output',
    '/v1/responses',
  ],
  [
    'anthropic-messages',
    [
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'c1', name: 'lookup', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{"a":2}' },
      },
      { type: 'message_stop' },
    ],
    [
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } },
      { type: 'message_stop' },
    ],
    'tool_result',
    '/v1/messages',
  ],
  [
    'gemini',
    [
      {
        candidates: [
          {
            content: {
              parts: [
                { functionCall: { name: 'lookup', args: { a: 2 } }, thoughtSignature: 'signed' },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      },
    ],
    [
      {
        candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 3 },
      },
    ],
    'functionResponse',
    '/v1beta/models/demo:streamGenerateContent?alt=sse',
  ],
]
const execute = () => vi.fn(async () => ({ text: 'result-42', failed: false }))
function request(protocol: ChatProtocol, run = execute()): ChatRequest {
  return {
    ...defaultLane('demo'),
    protocol,
    systemPrompt: 'role',
    messages: [{ role: 'user', content: 'question' }],
    tools: [
      { name: 'lookup', description: 'fixture', parameters: { type: 'object' }, execute: run },
    ],
  }
}
it.each(fixtures)(
  'completes %s calls in bounded rounds with provider-specific feedback',
  async (protocol, first, second, field, path) => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(data(...first))
      .mockResolvedValueOnce(data(...second))
    const run = execute()
    const client = new ApiClient({
      transport: send,
      apiKey: 'fixture-only',
      baseUrl: 'https://inference.test',
    })
    const events = await collect(client.stream(request(protocol, run)))
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(events.some((e) => e.type === 'text' && e.text === 'done')).toBe(true)
    expect(events.filter((e) => e.type === 'step')).toHaveLength(2)
    expect(run).toHaveBeenCalledExactlyOnceWith({ a: 2 }, undefined)
    expect(send).toHaveBeenCalledTimes(2)
    const [url, init] = send.mock.calls[1]!
    expect(url).toBe('https://inference.test' + path)
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
    expect(init.body).toContain(field)
    expect(init.body).toContain('result-42')
    expect(init.body).not.toContain('fixture-only')
    if (protocol === 'gemini') {
      expect(init.headers['x-goog-api-key']).toBe('fixture-only')
      expect(init.body).toContain('signed')
      expect(events).toContainEqual({
        type: 'usage',
        usage: { inputTokens: 17, outputTokens: 3, totalTokens: 20 },
      })
    }
  },
)
it('refuses unmounted names, malformed batches, incomplete streams and repeated IDs', async () => {
  for (const frames of [[...chat('other'), '[DONE]'], chat(), [chat()[0], '[DONE]']]) {
    const run = execute()
    await expect(
      collect(
        new ApiClient({ apiKey: 'fixture', transport: async () => data(...frames) }).stream(
          request('openai-chat', run),
        ),
      ),
    ).rejects.toThrow()
    expect(run).not.toHaveBeenCalled()
  }
  const run = execute()
  await expect(
    collect(
      new ApiClient({ apiKey: 'fixture', transport: async () => data(...chat(), '[DONE]') }).stream(
        request('openai-chat', run),
      ),
    ),
  ).rejects.toThrow()
  expect(run).toHaveBeenCalledTimes(1)
})
it('never permits keyless remote inference and rejects corrupt or unaligned embeddings', async () => {
  const transport = vi.fn(async () => data('[DONE]'))
  const req = request('openai-chat')
  await expect(
    collect(new ApiClient({ transport, localAnonymous: true }).stream(req)),
  ).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  const local = new ApiClient({
    baseUrl: 'http://127.0.0.1:11434/v1',
    localAnonymous: true,
    transport,
  })
  await collect(local.stream(req))
  expect(transport).toHaveBeenCalledWith(
    'http://127.0.0.1:11434/v1/chat/completions',
    expect.objectContaining({
      headers: expect.not.objectContaining({ Authorization: expect.anything() }),
    }),
    expect.anything(),
  )
  const client = new ApiClient({
    apiKey: 'fixture',
    transport: async () =>
      Response.json({
        data: [
          { index: 1, embedding: [1, 2] },
          { index: 0, embedding: [2, 1] },
        ],
      }),
  })
  expect(await client.embed('vectors', ['a', 'b'])).toEqual([
    [2, 1],
    [1, 2],
  ])
  await expect(client.embed('vectors', ['a'])).rejects.toThrow()
})
