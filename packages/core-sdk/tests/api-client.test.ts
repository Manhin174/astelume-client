import { describe, expect, it, vi } from 'vitest'
import {
  ApiClient,
  DEFAULT_GATEWAY,
  type ChatRequest,
  type StreamEvent,
  type Transport,
} from '../src'

const apiKey = 'test-credential'
const account = { userId: '12', token: 'test-account' }
const request: ChatRequest = {
  model: 'm',
  messages: [{ role: 'user', content: 'hello' }],
  temperature: 0.5,
  systemPrompt: 'system',
  protocol: 'openai-chat',
  reasoning: { mode: 'default' },
}

describe('API contracts', () => {
  it('uses exactly two non-billable GET endpoints and isolates auth', async () => {
    const transport = vi.fn<Transport>(async (url) =>
      Response.json(url.endsWith('/models') ? { data: [] } : { success: true }),
    )
    expect(await new ApiClient({ transport, apiKey }).probe()).toMatchObject({
      authenticated: true,
      statusCode: 200,
      modelsCode: 200,
    })
    const calls = transport.mock.calls
    expect(calls.map(([url]) => url)).toEqual(
      ['/api/status', '/v1/models'].map((path) => DEFAULT_GATEWAY + path),
    )
    expect(calls[0]?.[1].headers).not.toHaveProperty('Authorization')
    expect(calls[1]?.[1].headers).toHaveProperty('Authorization', 'Bearer ' + apiKey)
    for (const [, init] of calls) {
      expect(init.method ?? 'GET').toBe('GET')
      expect(init.redirect).toBe('error')
      expect(init.body).toBeUndefined()
    }
    expect((await new ApiClient({ transport }).probe()).authenticated).toBeNull()
    expect(transport).toHaveBeenCalledTimes(3)
  })
  it('fetches complete pricing and status concurrently without credentials or slow quote requests', async () => {
    let release!: (res: Response) => void
    const pendingPricing = new Promise<Response>((resolve) => {
      release = resolve
    })
    const transport = vi.fn<Transport>(async (url) =>
      url.endsWith('/pricing')
        ? pendingPricing
        : Response.json({ data: { price: 4, usd_exchange_rate: 7 } }),
    )
    const onDirectory = vi.fn()
    const pending = new ApiClient({ transport, apiKey, account }).catalog(onDirectory)
    expect(transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/pricing',
      '/api/status',
    ])
    release(
      Response.json({
        data: [{ model_name: 'm', quota_type: 0, model_ratio: 2, enable_groups: ['zero'] }],
        group_ratio: { zero: 0 },
      }),
    )
    const result = await pending
    expect(onDirectory).toHaveBeenCalledExactlyOnceWith(result)
    expect(result.models[0]?.pricing).toMatchObject({
      inputPerMillion: 4,
      multipliers: { zero: 0 },
      status: { price: 4, usdExchangeRate: 7 },
    })
    for (const [, init] of transport.mock.calls) {
      expect(init.headers).toEqual({ Accept: 'application/json' })
      expect(init.credentials).toBe('omit')
    }
  })
  it('falls back to the configured third-party models endpoint only, without inferring prices', async () => {
    const transport = vi.fn<Transport>(async (url) =>
      url.endsWith('/v1/models')
        ? Response.json({ data: [{ id: 'custom', owned_by: 'local' }] })
        : new Response(null, { status: 404 }),
    )
    const result = await new ApiClient({
      transport,
      apiKey,
      baseUrl: 'https://example.test',
    }).catalog()
    expect(result.models[0]).toMatchObject({
      id: 'custom',
      provider: 'local',
      pricing: { inputPerMillion: null },
    })
    expect(
      transport.mock.calls
        .filter(([, i]) => new Headers(i.headers).has('Authorization'))
        .map(([url]) => url),
    ).toEqual(['https://example.test/v1/models'])
    await expect(new ApiClient({ transport, apiKey }).catalog()).rejects.toThrow('目录')
    expect(transport.mock.calls.filter(([url]) => url.startsWith(DEFAULT_GATEWAY))).toHaveLength(2)
  })
  it('never calls an HTML fallback authenticated', async () => {
    const transport = async () => new Response('<html></html>')
    expect(await new ApiClient({ transport, apiKey }).probe()).toMatchObject({
      authenticated: false,
      statusCode: null,
      modelsCode: null,
    })
  })
  it.each([
    ['openai-chat', '/v1/chat/completions'],
    ['openai-responses', '/v1/responses'],
    ['anthropic-messages', '/v1/messages'],
  ] as const)(
    'routes %s correctly and cancels after the terminal frame',
    async (protocol, path) => {
      const cancel = vi.fn()
      const transport = vi.fn<Transport>(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
              },
              cancel,
            }),
          ),
      )
      const output: StreamEvent[] = []
      for await (const event of new ApiClient({
        transport,
        apiKey,
        baseUrl: DEFAULT_GATEWAY + '/v1',
      }).stream({ ...request, protocol }))
        output.push(event)
      expect(output).toEqual([{ type: 'done' }])
      expect(cancel).toHaveBeenCalledOnce()
      const [url, init] = transport.mock.calls[0]!
      expect(url).toBe(DEFAULT_GATEWAY + path)
      expect(init.method).toBe('POST')
      expect(init.headers).toMatchObject(
        protocol === 'anthropic-messages'
          ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
          : { Authorization: 'Bearer ' + apiKey },
      )
      const body = JSON.parse(String(init.body))
      expect(body).toMatchObject({ model: 'm', stream: true })
      expect(JSON.stringify(body)).toContain('system')
      expect(JSON.stringify(body)).not.toContain(apiKey)
    },
  )
  it('sanitizes transport errors and stream interruptions', async () => {
    const broken = new ApiClient({
      apiKey,
      transport: async () => {
        throw Error(apiKey)
      },
    })
    await expect(broken.status()).rejects.toThrow('网关未响应')
    const partial = new ApiClient({
      apiKey,
      transport: async () => new Response('data: {"choices":[]}\n\n'),
    })
    await expect(partial.stream(request).next()).rejects.toThrow('提前结束')
  })
  it('reveals keys only from explicit token endpoints and rejects masked data', async () => {
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce(Response.json({ success: true, data: { key: 'example-value' } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { key: 'eg-****-abcd' } }))
    const client = new ApiClient({ account, transport })
    expect(await client.getTokenSecret('10')).toBe('sk-example-value')
    await expect(client.getTokenSecret('11')).rejects.toThrow('不可用')
    await expect(client.getTokenSecret('../other')).rejects.toThrow('编号')
    expect(transport.mock.calls.map(([url, init]) => [new URL(url).pathname, init.method])).toEqual(
      [
        ['/api/token/10/key', 'POST'],
        ['/api/token/11/key', 'POST'],
      ],
    )
  })
  it('requires separate account credentials and never submits a model key to management APIs', async () => {
    const transport = vi.fn<Transport>(async (url) =>
      Response.json({
        success: true,
        data: url.includes('token') ? { items: [], total: 0 } : { quota: 45 },
      }),
    )
    await expect(new ApiClient({ apiKey, transport }).user()).rejects.toThrow('账号')
    expect(transport).not.toHaveBeenCalled()
    const client = new ApiClient({ transport, account, apiKey })
    await client.user()
    await client.tokens()
    await client.createToken({ name: 'name', quota: null, expiresAt: null, group: 'plus' })
    await client.setTokenEnabled('1', false)
    await client.revokeToken('1')
    for (const [url, init] of transport.mock.calls) {
      expect(url).not.toContain(account.token)
      expect(init.headers).toMatchObject({
        'New-Api-User': '12',
        Authorization: 'Bearer ' + account.token,
      })
      expect(JSON.stringify(init)).not.toContain(apiKey)
    }
    expect(transport.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual([
      'GET',
      'GET',
      'POST',
      'PUT',
      'DELETE',
    ])
    expect(transport.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/user/self',
      '/api/token/',
      '/api/token/',
      '/api/token/',
      '/api/token/1',
    ])
  })
})
