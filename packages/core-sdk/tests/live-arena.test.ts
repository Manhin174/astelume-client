import { describe, expect, it, vi } from 'vitest'
import {
  ApiClient,
  adoptAnswer,
  arenaLanes,
  decodeEvent,
  defaultLane,
  estimateRouteCost,
  groupCost,
  laneMessages,
  newReply,
  parseBillingExpr,
  replyRate,
  selectVersion,
  type ChatMessage,
  type Conversation,
  type ModelGroup,
} from '../src'

const counters = (data: unknown) =>
  decodeEvent('', JSON.stringify(data)).find((e) => e.type === 'usage')?.usage
const tariff: ModelGroup = {
  name: 'standard',
  ratio: 1,
  description: '',
  currency: 'USD',
  input: 2,
  output: 10,
  cacheRead: 0.1,
  cacheWrite: 3,
}

describe('Arena wire usage', () => {
  it('queues cold readers in lane order while all three responses can finish independently', async () => {
    const models = ['first', 'second', 'third']
    const dispatched: string[] = []
    const finish = new Map<string, () => void>()
    const done: string[] = []
    const client = new ApiClient({
      apiKey: 'fixture',
      dispatch: ({ model }, send) => {
        dispatched.push(model)
        return send()
      },
      transport: (_, init) =>
        new Promise<Response>((resolve) => {
          const { model } = JSON.parse(String(init.body))
          finish.set(model, () => {
            const frame = JSON.stringify({ choices: [{ delta: { content: model } }] })
            resolve(
              new Response('data: ' + frame + '\n\ndata: [DONE]\n\n', {
                headers: { 'content-type': 'text/event-stream' },
              }),
            )
          })
        }),
    })
    const streams = models.map(async (model) => {
      for await (const e of client.stream({
        ...defaultLane(model),
        systemPrompt: '',
        messages: [{ role: 'user', content: 'same' }],
      }))
        if (e.type === 'text') done.push(e.text)
    })
    await vi.waitFor(() => expect(finish.size).toBe(3))
    expect(dispatched).toEqual(models)
    for (const index of [1, 2, 0]) {
      finish.get(models[index]!)!()
      await streams[index]
    }
    expect(done).toEqual(['second', 'third', 'first'])
  })
  it('does not send a request when a lane is stopped before the stream reader is ready', async () => {
    const controller = new AbortController()
    let sent = 0
    const client = new ApiClient({
      apiKey: 'fixture',
      transport: async () => {
        sent++
        return new Response()
      },
    })
    const stream = client.stream({
      ...defaultLane('atlas'),
      messages: [{ role: 'user', content: 'go' }],
      systemPrompt: '',
      signal: controller.signal,
    })
    const response = stream.next()
    controller.abort()
    await expect(response).rejects.toThrow('请求已停止')
    expect(sent).toBe(0)
  })
  it('also checks cancellation after waiting for a dedicated route and before POST', async () => {
    const controller = new AbortController()
    let sent = 0
    const client = new ApiClient({
      apiKey: 'fixture',
      transport: async () => {
        sent++
        return new Response()
      },
      dispatch: async (_, send) => {
        controller.abort()
        return send()
      },
    })
    const stream = client.stream({
      ...defaultLane('atlas'),
      messages: [{ role: 'user', content: 'go' }],
      systemPrompt: '',
      signal: controller.signal,
    })
    await expect(stream.next()).rejects.toThrow('请求已停止')
    expect(sent).toBe(0)
  })
  it('keeps nested Chat cache hits inside prompt tokens', () => {
    const usage = counters({
      choices: [],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 4,
        prompt_tokens_details: { cached_tokens: 60 },
      },
    })
    expect(usage).toEqual({
      inputTokens: 100,
      outputTokens: 4,
      totalTokens: 104,
      cacheReadTokens: 60,
    })
    expect(groupCost(tariff, usage!)).toEqual({ total: 126 / 1e6, currency: 'USD' })
  })
  it('retains explicit zeroes from a completed Responses frame', () => {
    expect(
      counters({
        type: 'response.completed',
        response: {
          usage: {
            input_tokens: 4,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 0,
          },
        },
      }),
    ).toEqual({ inputTokens: 4, outputTokens: 0, totalTokens: 4, cacheReadTokens: 0 })
  })
  it('adds disjoint Messages reads and writes to input exactly once', () => {
    const usage = counters({
      type: 'message_start',
      message: {
        usage: {
          input_tokens: 7,
          output_tokens: 1,
          cache_read_input_tokens: 20,
          cache_creation_input_tokens: 10,
          cache_creation: { ephemeral_5m_input_tokens: 6, ephemeral_1h_input_tokens: 4 },
        },
      },
    })
    expect(usage).toEqual({
      inputTokens: 37,
      outputTokens: 1,
      totalTokens: 38,
      cacheReadTokens: 20,
      cacheWriteTokens: 10,
      cacheWrite1hTokens: 4,
    })
  })
  it('derives missing write totals from duration details and prices each at the selected tier', () => {
    const usage = counters({
      type: 'message',
      usage: {
        input_tokens: 5,
        output_tokens: 3,
        cache_read_input_tokens: 10,
        cache_creation_5m_tokens: 2,
        cache_creation_1h_tokens: 3,
        cache_creation_12h_tokens: 4,
      },
    })!
    expect(usage).toMatchObject({
      inputTokens: 24,
      totalTokens: 27,
      cacheWriteTokens: 9,
      cacheWrite12hTokens: 4,
    })
    const group: ModelGroup = {
      ...tariff,
      ratio: 1.5,
      pricing: {
        currency: 'USD',
        inputPerMillion: null,
        outputPerMillion: null,
        multipliers: {},
        mode: 'tiered_expr',
        expression: parseBillingExpr(
          'hour("UTC") < 9 && len == 24 ? tier("early", p * 2 + c * 10 + cr * 0.1 + cc * 3 + cc1h * 4 + cc12h * 6) : tier("late", p * 2)',
        ),
      },
    }
    expect(
      estimateRouteCost([group], group.name, usage, new Date('2026-08-01T08:59:00Z'))?.total,
    ).toBeCloseTo(((10 + 30 + 1 + 6 + 12 + 24) * 1.5) / 1e6, 12)
    expect(
      estimateRouteCost([group], group.name, usage, new Date('2026-08-01T09:00:00Z')),
    ).toBeNull()
  })
  it('reads Gemini metadata-only frames, including cache and billed reasoning', () => {
    expect(
      counters({
        usageMetadata: {
          promptTokenCount: 60,
          cachedContentTokenCount: 32,
          candidatesTokenCount: 7,
          thoughtsTokenCount: 13,
          totalTokenCount: 80,
        },
      }),
    ).toEqual({ inputTokens: 60, outputTokens: 20, totalTokens: 80, cacheReadTokens: 32 })
  })
  it('ignores malformed wire counters without converting absence to a discount', () => {
    expect(
      counters({
        usage: {
          cached_tokens: -1,
          cache_write_tokens: '22',
          output_tokens: 1.5,
          input_tokens: Number.MAX_SAFE_INTEGER + 1,
        },
      }),
    ).toBeUndefined()
  })
  it('distinguishes unpriced cache, a free hit, and invalid overlap', () => {
    const usage = { inputTokens: 10, cacheReadTokens: 10, outputTokens: 0 }
    expect(groupCost({ ...tariff, cacheRead: null }, usage)).toBeNull()
    expect(groupCost({ ...tariff, cacheRead: 0 }, usage)?.total).toBe(0)
    expect(groupCost(tariff, { ...usage, cacheWriteTokens: 1 })).toBeNull()
    expect(groupCost(tariff, { ...usage, cacheWrite1hTokens: 1 })).toBeNull()
    expect(
      groupCost(tariff, {
        ...usage,
        cacheReadTokens: 0,
        cacheWriteTokens: 2,
        cacheWrite1hTokens: 1,
      }),
    ).toBeNull()
  })
  it('uses only comparable fully priced groups for an automatic lower bound', () => {
    const usage = { inputTokens: 10, cacheReadTokens: 2, outputTokens: 0 }
    expect(
      estimateRouteCost([tariff, { ...tariff, name: 'alt', cacheRead: null }], 'auto', usage),
    ).toEqual({ currency: 'USD', total: 16.2 / 1e6, minimum: true })
    expect(
      estimateRouteCost([tariff, { ...tariff, name: 'alt', currency: 'CNY' }], 'auto', usage),
    ).toBeNull()
  })
  it('excludes TTFT from generation time and avoids infinite rates for a single frame', () => {
    const m = {
      content: 'a',
      createdAt: '',
      ttftMs: 400,
      elapsedMs: 1200,
      usage: { outputTokens: 10 },
    }
    expect(replyRate(m)).toBe('12.5')
    expect(replyRate(m, 400)).toBe('')
    expect(replyRate({ ...m, ttftMs: 0 }, 1000)).toBe('10.0')
  })
})

const createdAt = '2026-12-28T10:00:00Z'
function arena() {
  const routes = ['one', 'two', 'three'].map((model, i) => ({
    ...defaultLane(model),
    group: 'route' + i,
  }))
  const candidates: ChatMessage[] = routes.map((route, i) => ({
    role: 'assistant',
    id: 'reply' + i,
    content: 'answer ' + i,
    createdAt,
    comparisonId: 'q',
    model: route.model,
    route,
    channel: i,
    state: 'complete',
    reasoningContent: 'private notes',
    citations: [{ title: 'reference', url: 'https://example.org/' }],
    usage: { inputTokens: 22, outputTokens: i + 1, cacheReadTokens: 7 },
    cost: { currency: 'USD', minimum: false, total: 0.012 },
    ttftMs: 101,
    elapsedMs: 423,
  }))
  const c: Conversation = {
    ...routes[0]!,
    id: 'chat',
    source: 'demo',
    title: 'arena',
    revision: 1,
    schemaVersion: 2,
    updatedAt: createdAt,
    systemPrompt: '',
    comparison: routes[1],
    extraLanes: [routes[2]!],
    messages: [{ role: 'user', id: 'q', content: 'same question', createdAt }, ...candidates],
  }
  return { c, winner: candidates[1]!, route: routes[1]! }
}

describe('Arena to primary conversation', () => {
  it('selects the original snapshot with route and citations, retaining every other reply', () => {
    const { c, winner, route } = arena()
    const next = { ...c, ...adoptAnswer(c, winner, route) }
    expect(arenaLanes(next)).toEqual([route])
    expect(next.messages[2]).toEqual({ ...winner, adopted: true })
    expect(next.messages.map((m) => m.adopted)).toEqual([undefined, false, true, false])
    expect(c.messages.every((m) => m.adopted === undefined)).toBe(true)
    for (const channel of [0, 1, 2])
      expect(laneMessages(next, channel)).toEqual([
        { role: 'user', content: 'same question' },
        { role: 'assistant', content: winner.content },
      ])
  })
  it('keeps rejected references out of future prompts if the winner is deleted', () => {
    const { c, winner, route } = arena()
    const next = { ...c, ...adoptAnswer(c, winner, route) }
    next.messages = next.messages.filter((m) => !m.adopted)
    expect(laneMessages(next, 0)).toEqual([{ role: 'user', content: 'same question' }])
  })
  it('rejects a stale, blank, unfinished or non-assistant candidate', () => {
    const { c, winner, route } = arena()
    expect(adoptAnswer(c, { ...winner }, route)).toBeUndefined()
    winner.state = 'stopped'
    expect(adoptAnswer(c, winner, route)).toBeUndefined()
    winner.state = 'complete'
    winner.role = 'user'
    expect(adoptAnswer(c, winner, route)).toBeUndefined()
    winner.role = 'assistant'
    winner.content = '  '
    expect(adoptAnswer(c, winner, route)).toBeUndefined()
  })
  it('round-trips local estimate provenance on regeneration and version selection', () => {
    const { winner } = arena()
    const changed = newReply(
      { ...winner, usageEstimated: true },
      { ...winner, content: 'new answer' },
    )
    expect(changed.usageEstimated).toBeUndefined()
    expect(selectVersion(changed, 0)).toMatchObject({
      usageEstimated: true,
      usage: winner.usage,
      content: winner.content,
    })
  })
})
