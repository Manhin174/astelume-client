import { describe, expect, it, vi } from 'vitest'
import {
  ApiClient,
  SSEParser,
  InferenceError,
  compactConversation,
  conciseTitle,
  failureKind,
  nextGroup,
  conversationSpend,
  healthMetrics,
  defaultLane,
  selectVersion,
  laneOf,
  citationUrl,
  collectCitations,
  supportsSearch,
  inferenceBody,
  parseCatalog,
  normalizeBaseUrl,
  type ChatRequest,
  type Conversation,
  type Transport,
  type ChatMessage,
} from '../src'

const createdAt = '2026-12-27T16:00:00.000Z'
const req: ChatRequest = {
  ...defaultLane('gpt-5.2'),
  protocol: 'openai-responses',
  messages: [{ role: 'user', content: 'Fixture' }],
  systemPrompt: 'Respond concisely.',
}
const cost = { currency: 'USD' as const, total: 0.125, minimum: false }
const question: ChatMessage = {
  id: 'q',
  createdAt,
  role: 'user',
  content: '请帮我设计数据库索引。举例说明。',
}
const answer: ChatMessage = {
  id: 'a',
  createdAt,
  role: 'assistant',
  state: 'complete',
  content: '采用联合索引',
  reasoningContent: 'never export',
  cost,
  route: { ...defaultLane('gpt-5.2'), webSearch: true, group: 'safe' },
}
const c: Conversation = {
  ...defaultLane('gpt-5.2'),
  source: 'demo',
  schemaVersion: 2,
  revision: 7,
  title: '索引',
  projectId: 'p',
  systemPrompt: 'Brief',
  includeMemory: false,
  updatedAt: createdAt,
  id: 'old',
  messages: [question, answer],
}

describe('local continuation, title and accounting', () => {
  it('projects only completed answers and preserves project, original and opt out', () => {
    const source = {
      ...c,
      messages: [
        question,
        { ...answer, comparisonId: 'run' },
        { ...answer, id: 'b', comparisonId: 'run', content: '已采纳结果', adopted: true },
        { ...answer, id: 'c', state: 'error' as const, content: 'failed' },
      ],
    }
    const previous = structuredClone(source)
    const next = compactConversation(source, 'continuation', 'note', createdAt, 8192)
    expect(next).toMatchObject({
      id: 'continuation',
      revision: 0,
      parentId: 'old',
      includeMemory: false,
      systemPrompt: 'Brief',
      projectId: 'p',
    })
    expect(next.messages).toHaveLength(1)
    expect(next.messages[0]?.content).toContain('设计数据库索引')
    expect(next.messages[0]?.content).toContain('已采纳结果')
    expect(JSON.stringify(next)).not.toMatch(/never export|failed|采用联合索引/)
    expect(source).toEqual(previous)
  })
  it('limits very long histories and does not duplicate image payloads or hidden reasoning', () => {
    const messages: ChatMessage[] = [
      {
        ...question,
        attachments: [
          { kind: 'image', name: 'chart.png', dataUrl: 'data:image/png;base64,rawpixels' },
        ],
      },
      ...Array.from({ length: 500 }, (_, i) => ({
        ...answer,
        id: 'a' + i,
        content: 'row' + i + ' A'.repeat(2000),
      })),
    ]
    const next = compactConversation({ ...c, messages }, 'new', 'note', createdAt, 4096)
    const note = next.messages[0]!.content
    expect(note.length).toBeLessThanOrEqual(1024)
    expect(note).toContain('chart.png')
    expect(note).toContain('row499')
    expect(note).not.toMatch(/rawpixels|never export/)
    expect(() => compactConversation({ ...c, messages: [] }, 'n', 'm', createdAt)).toThrow()
  })
  it('derives a stable concise local title, with attachment and masking fallbacks', () => {
    expect(conciseTitle(question)).toBe('设计数据库索引')
    expect(conciseTitle({ content: 'Please explain streams! Next.' })).toBe('explain streams')
    expect(
      conciseTitle({
        content: '',
        attachments: [{ kind: 'text', name: 'brief.md', text: 'body' }],
      }),
    ).toBe('brief.md')
    expect([...conciseTitle({ content: 'a'.repeat(99) })]).toHaveLength(32)
    expect(conciseTitle({ content: 'sk-synthetic-long' })).not.toContain('synthetic')
  })
  it('keeps historical price snapshots through version changes and never adds unlike currencies', () => {
    const row = {
      ...answer,
      versions: [{ ...answer, cost: { currency: 'CNY' as const, total: 0.4, minimum: true } }],
    }
    const price = () => undefined
    const unknown = { ...answer, id: 'unquoted', cost: undefined }
    const total = { USD: 0.125, CNY: 0.4, minimum: true, unknown: true }
    expect(conversationSpend([question, row, unknown], price)).toEqual(total)
    expect(conversationSpend([question, selectVersion(row, 0), unknown], price)).toEqual(total)
    expect(healthMetrics([])).toBeUndefined()
    expect(healthMetrics([{ ok: true, ttft: 75 }, { ok: true, ttft: 25 }, { ok: false }])).toEqual({
      count: 3,
      rate: 67,
      ttft: 50,
      tone: 'fair',
    })
  })
})
describe('group failure and stream safety', () => {
  it.each([
    [429, 'limited'],
    [500, 'server'],
    [599, 'server'],
    [408, 'timeout'],
    [401, 'auth'],
    [402, 'quota'],
    [405, 'protocol'],
    [504, 'timeout'],
    [422, undefined],
  ] as const)(
    'classifies HTTP %i without echoing response bodies or replaying',
    async (status, failure) => {
      const transport = vi.fn<Transport>(
        async () => new Response('private failure body', { status }),
      )
      const client = new ApiClient({ transport, apiKey: 'fake' })
      const event = client.stream(req).next()
      await expect(event).rejects.toBeInstanceOf(InferenceError)
      await expect(event).rejects.toMatchObject({ failure })
      await expect(event).rejects.not.toThrow('private failure body')
      expect(transport).toHaveBeenCalledOnce()
    },
  )
  it('distinguishes idle timeout from an intentional stop and never reports 403 as rate limiting', async () => {
    vi.useFakeTimers()
    try {
      const client = new ApiClient({
        apiKey: 'fixture',
        transport: async (_, init) =>
          new Promise<Response>((_, reject) =>
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
          ),
      })
      const expected = expect(client.stream(req).next()).rejects.toMatchObject({
        failure: 'timeout',
      })
      await vi.advanceTimersByTimeAsync(120000)
      await expected
      const controller = new AbortController()
      const stopped = client.stream({ ...req, signal: controller.signal }).next()
      controller.abort()
      await expect(stopped).rejects.toThrow('已停止')
    } finally {
      vi.useRealTimers()
    }
    expect(failureKind(403)).toBe('auth')
  })
  it('classifies SSE errors and presents only another explicitly allowed group', () => {
    const parser = new SSEParser()
    expect(
      parser.feed(
        'event: error\ndata: {"error":{"type":"overloaded_error","message":"private"}}\n\n',
      )[0],
    ).toMatchObject({ type: 'error', failure: 'server' })
    expect(nextGroup(['auto', 'one', 'two'], 'two')).toBe('one')
    expect(nextGroup(['auto', 'one', 'two'], 'auto')).toBe('one')
    expect(nextGroup(['auto', 'one'], 'one')).toBeUndefined()
    expect(nextGroup(['auto'], 'auto')).toBeUndefined()
  })
})
it('honors explicit catalog window sizes without making up a percentage for unknown limits', () => {
  const models = [
    { id: 'a', context_window: '200000' },
    { id: 'b', contextLength: 64000 },
    { id: 'c', context_length: 32000 },
    { id: 'd', contextWindow: -4 },
    { id: 'e', contextWindow: 'unknown' },
  ]
  expect(parseCatalog({ models }).models.map((m) => m.contextWindow)).toEqual([
    200000,
    64000,
    32000,
    null,
    null,
  ])
})
describe('grounding', () => {
  it('gates on protocol, capability and authoritative flags and sends no default search', () => {
    expect(supportsSearch({ id: 'gpt-5.2', capabilities: [] }, 'openai-responses')).toBe(true)
    expect(supportsSearch({ id: 'gpt-5.2', capabilities: [] }, 'openai-chat')).toBe(false)
    expect(
      supportsSearch({ id: 'gpt-5.2', search: false, capabilities: [] }, 'openai-responses'),
    ).toBe(false)
    expect(
      supportsSearch({ id: 'claude-sonnet-4-5', capabilities: [] }, 'anthropic-messages'),
    ).toBe(true)
    const entry = parseCatalog({ models: [{ name: 'other', web_search: true }] }).models[0]
    expect(entry?.search).toBe(true)
    expect(inferenceBody(req)).not.toHaveProperty('tools')
    expect(inferenceBody({ ...req, webSearch: true })).toMatchObject({
      tools: [{ type: 'web_search' }],
    })
    expect(
      inferenceBody({
        ...req,
        webSearch: true,
        protocol: 'anthropic-messages',
        model: 'claude-sonnet-4-5',
      }),
    ).toMatchObject({ tools: [{ name: 'web_search', max_uses: 5 }] })
    expect(
      inferenceBody({
        ...req,
        webSearch: true,
        protocol: 'openai-chat',
        model: 'gpt-4o-search-preview',
      }),
    ).toMatchObject({ web_search_options: {} })
    expect(laneOf(answer.route!).webSearch).toBe(true)
  })
  it('reads Responses, Chat, Anthropic and grounding chunks and rejects unsafe sources before persisting', () => {
    const citation = {
      url: 'https://reference.example/guide?lang=zh',
      title: 'Guide',
      end_index: 3,
    }
    const frame = { type: 'response.output_text.annotation.added', annotation: citation }
    const expected = {
      type: 'citation',
      citation: { url: citation.url, title: 'Guide', endIndex: 3 },
    }
    expect(new SSEParser().feed('data: ' + JSON.stringify(frame) + '\n\n')).toContainEqual(expected)
    for (const obj of [
      { choices: [{ delta: { annotations: [{ url_citation: citation }] } }] },
      { delta: { citation } },
      {
        response: {
          output: [
            { content: [{ annotations: [citation, citation, { url: 'javascript:alert(1)' }] }] },
          ],
        },
      },
    ]) {
      expect(collectCitations(obj)).toEqual([expected])
    }
    expect(
      collectCitations({
        candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: citation.url } }] } }],
      }),
    ).toEqual([{ type: 'citation', citation: { title: 'reference.example', url: citation.url } }])
  })
  it.each([
    'https:///example.org',
    'https://@example.org',
    'https://example.org/%252573k-bad',
    'https://example.org/a%0Ab',
    'https://example.org/x#token=secret',
    'https://example.org/a?X-Amz-Signature=fixture',
    'https://example.org/x%2523access%255Ftoken%253Dsecret',
  ])(
    'blocks nested credentials, invalid authorities and encoded control characters in case %#',
    (url) => {
      expect(citationUrl(url)).toBeUndefined()
      expect(() => normalizeBaseUrl(url)).toThrow()
    },
  )
  it.each([
    'javascript:alert(1)',
    'data:text/html,ok',
    'file:///a',
    '//fake.example',
    'https:/example.com',
    'http://alice:pwd@host',
    'https://example.com?token=123',
    'https://example.com?%61ccess%5ftoken=a',
    'https://example.com/sk-secrets',
    'https://example.com/%2573k-secret',
    'https://ex ample.com',
    'https:\\example.com',
  ])('rejects %s', (url) => expect(citationUrl(url)).toBeUndefined())
})
describe('audio dispatch', () => {
  const signal = new AbortController().signal
  it('uses the inference profile, authenticated multipart, per-model dispatch and bounded audio', async () => {
    const calls: string[] = []
    const transport = vi.fn<Transport>(async (url) =>
      url.endsWith('/speech')
        ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } })
        : Response.json({ text: 'transcribed text' }),
    )
    const blocked = new ApiClient({ sessionKey: () => 'fixture', transport })
    await expect(blocked.speech('hello', 'one', signal)).rejects.toThrow('同源会话')
    expect(transport).not.toHaveBeenCalled()
    const client = new ApiClient({
      sessionKey: () => 'fixture',
      transport: Object.assign(transport, { supportsSession: true }),
      dispatch: (target, send) => {
        calls.push(target.model)
        return send()
      },
    })
    expect(
      await client.transcribe(new Blob(['abc'], { type: 'audio/webm;codecs=opus' }), 'one', signal),
    ).toBe('transcribed text')
    expect([...(await client.speech('hello', 'one', signal))]).toEqual([1, 2, 3])
    expect(calls).toEqual(['whisper-1', 'tts-1'])
    for (const [url, init, policy] of transport.mock.calls) {
      expect(url).toMatch(/\/v1\/audio\/(speech|transcriptions)$/)
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', method: 'POST' })
      expect(policy.purpose).toBe('gateway-inference')
      const headers = new Headers(init.headers)
      expect(headers.get('authorization')).toBe('Bearer fixture')
      expect(headers.get('x-astelume-group')).toBe('one')
      if (init.body instanceof FormData) {
        expect(headers.has('content-type')).toBe(false)
        expect(init.body.get('model')).toBe('whisper-1')
        expect((init.body.get('file') as File).name).toBe('recording.webm')
      } else
        expect(JSON.parse(String(init.body))).toMatchObject({
          model: 'tts-1',
          input: 'hello',
          response_format: 'mp3',
        })
    }
  })
  it('rejects non-audio and oversize utterances without submitting or playing them', async () => {
    const transport = vi.fn<Transport>(async () => Response.json({ secret: 'private' }))
    const client = new ApiClient({ apiKey: 'fixture', transport })
    await expect(
      client.transcribe(new Blob(['image'], { type: 'image/png' }), undefined, signal),
    ).rejects.toThrow()
    await expect(client.speech('a'.repeat(4097), undefined, signal)).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
    await expect(client.speech('hello', undefined, signal)).rejects.toThrow('MP3')
  })
})

it.each([
  ['insufficient_quota', 'quota'],
  ['group_not_allowed', 'group'],
  ['protocol_mismatch', 'protocol'],
  ['gateway_timeout', 'timeout'],
])('classifies safe SSE failure %s without leaking raw details', (code, kind) => {
  const parser = new SSEParser()
  const failure = parser.feed(
    'event: error\ndata: ' +
      JSON.stringify({ error: { status: 403, code, message: 'private' } }) +
      '\n\n',
  )
  expect(failure[0]).toMatchObject({ type: 'error', failure: kind })
  expect(JSON.stringify(failure)).not.toContain('private')
})
