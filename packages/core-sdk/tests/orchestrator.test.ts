import { it, expect, vi } from 'vitest'
import {
  conversationSpend,
  selectVersion,
  newReply,
  defaultLane,
  studioWorkflows,
  estimateWorkflow,
  validateWorkflow,
  orchestrate,
  researchDemo,
  type ModelGroup,
  type StageReport,
  type ChatRequest,
  type StreamEvent,
} from '../src'
const lanes = ['a', 'b', 'c'].map((model) => ({ ...defaultLane(model), group: 'plus' }))
const workflows = studioWorkflows(lanes)
const flow = workflows[0]!
const groups = (model: string): ModelGroup[] => [
  {
    name: 'plus',
    currency: model === 'b' ? 'CNY' : 'USD',
    input: 10,
    output: 20,
    ratio: 1,
    description: 'test',
  },
]
const base = {
  flow,
  task: 'verify this',
  groups,
  sanitize: (s: string) => s.replaceAll('secret', '***'),
  signal: new AbortController().signal,
}
it('exposes four workflows and checks 2–4 custom stages and per-route budget including projected handoffs', () => {
  expect(workflows.map((w) => w.name)).toEqual([
    '深度研究',
    '代码架构评审',
    '多模型辩论',
    '文档精炼',
  ])
  expect(flow.stages.map((s) => s.length)).toEqual([1, 2, 1])
  for (const plan of workflows) validateWorkflow(plan)
  for (const count of [0, 1, 2, 3, 4, 5]) {
    const plan = { id: 'custom', name: 'test', stages: Array(count).fill(flow.stages[0]) }
    if (count >= 2 && count <= 4) validateWorkflow(plan)
    else expect(() => validateWorkflow(plan)).toThrow()
  }
  const cost = estimateWorkflow(flow, 'task', groups, { tokens: 1, USD: 0, CNY: 0 })
  expect(cost.confirm).toBe(true)
  expect(cost.spend.USD).toBeGreaterThan(0)
  expect(cost.spend.CNY).toBeGreaterThan(0)
  expect(cost.tokens).toBeGreaterThan(4096)
  expect(cost.rows[3]!.inputTokens).toBeGreaterThan(3072)
  expect(estimateWorkflow(flow, 'task', () => [], { tokens: 0, USD: 0, CNY: 0 })).toMatchObject({
    confirm: true,
    exceeded: false,
    spend: { unknown: true },
  })
  expect(estimateWorkflow(flow, 'task', groups, { tokens: 0, USD: 0.001, CNY: 0 })).toMatchObject({
    exceeded: true,
  })
})
it('fans out researchers and joins only sanitized text and citations before synthesis', async () => {
  const events: StageReport[] = []
  const requests: ChatRequest[] = []
  let waiting = 0
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const final = await orchestrate({
    ...base,
    onUpdate: (r) => events.push(r),
    stream: async function* (req, node, stage) {
      requests.push(req)
      if (stage === 1) {
        if (++waiting === 2) release()
        await barrier
        yield { type: 'citation', citation: { title: 'secret', url: 'https://example.org/source' } }
        yield { type: 'citation', citation: { title: 'unsafe', url: 'javascript:bad' } }
      }
      yield { type: 'reasoning', text: 'private thoughts' }
      yield { type: 'text', text: node.name + ' secret' }
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 8 } }
    },
  })
  expect(requests).toHaveLength(4)
  expect(requests[1]!.messages).toEqual(requests[2]!.messages)
  expect(requests[3]!.messages[0]!.content).toContain('资料研究员 ***')
  expect(requests[3]!.messages[0]!.content).toContain('交叉验证员 ***')
  expect(JSON.stringify(requests[3])).not.toMatch(/secret|private thoughts|javascript:/)
  expect(final).toMatchObject({
    status: 'complete',
    content: '综合撰稿人 ***',
    estimated: false,
    usage: { totalTokens: 28 },
  })
  expect(final.priorStages).toHaveLength(3)
  expect(JSON.stringify(final.priorStages)).not.toMatch(
    /content|systemPrompt|secret|private thoughts/,
  )
  const message = {
    id: 'result',
    role: 'assistant' as const,
    createdAt: 'now',
    content: final.content,
    usage: final.usage,
    cost: final.cost,
    priorStages: final.priorStages,
  }
  const collect = vi.fn()
  const spent = conversationSpend([message], () => undefined, collect)
  expect(collect).toHaveBeenCalledTimes(4)
  expect(spent.USD).toBeGreaterThan(0)
  expect(spent.CNY).toBeGreaterThan(0)
  const revised = newReply(message, { createdAt: 'later', content: 'revision' })
  expect(revised.priorStages).toBeUndefined()
  expect(conversationSpend([selectVersion(revised, 0)], () => undefined)).toEqual(spent)
  expect(events.filter((r) => r.status === 'complete')).toHaveLength(4)
  expect(events.filter((r) => r.status === 'running').map((r) => r.index)).toContain(3)
})
it('propagates cancellation to both researchers and never starts a judge after failure', async () => {
  for (const mode of ['abort', 'fail']) {
    const controller = new AbortController()
    const seen: StageReport[] = []
    const stream = vi.fn(async function* (
      req: ChatRequest,
      _node: unknown,
      stage: number,
    ): AsyncGenerator<StreamEvent> {
      if (stage === 1) {
        await Promise.resolve()
        if (req.model === 'b') {
          if (mode === 'abort') controller.abort()
          else yield { type: 'error', message: 'untrusted' }
        } else if (!req.signal?.aborted)
          await new Promise<void>((resolve) =>
            req.signal!.addEventListener('abort', () => resolve(), { once: true }),
          )
      }
      yield { type: 'text', text: 'ok' }
    })
    await expect(
      orchestrate({ ...base, signal: controller.signal, stream, onUpdate: (r) => seen.push(r) }),
    ).rejects.toThrow()
    expect(stream).toHaveBeenCalledTimes(3)
    expect(seen.at(-1)).toMatchObject({ index: 3, status: 'cancelled' })
    if (mode === 'fail') expect(seen.some((r) => r.status === 'failed')).toBe(true)
  }
})
it('produces deterministic local previews without transport', async () => {
  const preview = () =>
    orchestrate({
      ...base,
      onUpdate: () => {},
      stream: (req, agent, i) => researchDemo('sample', agent, i, i === 2, req.signal!),
    })
  expect((await preview()).content).toEqual((await preview()).content)
})
