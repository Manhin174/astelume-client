import {
  InferenceError,
  redactPrivate,
  conciseTitle,
  adoptAnswer,
  type ModelGroup,
  agentRequest,
  runPipeline,
  estimateTokens,
  withTextFiles,
  type ChatMessage,
  type ChatRequest,
  type Conversation,
  type StreamEvent,
} from '@astelume/core-sdk'
import type { Gateway } from '../gateway'
import { now, type HistoryState, type Thread } from './useHistory'
import { streamUsage } from './streamUsage'
import { requestTokens } from './review'

export type Plan = { answer: ChatMessage; request: ChatRequest; continuation?: string }
export type RunOptions = {
  conversation: Conversation
  plans: Plan[]
  controller: AbortController
  inserted?: ChatMessage[]
  previous?: string
  replace?: boolean
  groups: (id: string) => ModelGroup[]
  autoTitle: boolean
  measure: (answer: ChatMessage) => void
}

/** In-memory simulation. It never opens a connection or invents live metrics. */
export async function* demonstration(req: ChatRequest): AsyncGenerator<StreamEvent> {
  const last = req.messages.at(-1)
  const question = last ? withTextFiles(last.content, last.attachments) : ''
  let example =
    '~~~typescript\nconst stream = ' +
    JSON.stringify({ model: req.model, reasoning: req.reasoning, source: 'demo' }, null, 2) +
    '\n~~~'
  if (req.systemPrompt.includes('独立裁判'))
    example =
      '### 对比点评\n各路示例均为本地输出，可逐一核查模型及参数。\n\n### 综合最优最终答案\n采纳符合任务约束的一路，继续追问关键细节。'
  else if (/html|原型|artifacts/i.test(question))
    example =
      '~~~html\n<style>body{font:18px system-ui;padding:2rem;color:#1e63d5}button{padding:1em;border-radius:16px}</style>\n<h1>光学实验室</h1><p id="count">0</p><button id="add">增加一次</button>\n<script>var n=0;document.getElementById("add").onclick=function(){document.getElementById("count").textContent=++n}</script>\n~~~'
  else if (/mermaid|架构|流程图/i.test(question))
    example =
      '~~~mermaid\nflowchart LR\n  A[提问] --> B[路由]\n  B --> C[生成]\n  C --> D[审查]\n~~~'
  else if (/svg/i.test(question))
    example =
      '~~~svg\n<svg viewBox="0 0 240 160" xmlns="http://www.w3.org/2000/svg"><circle cx="120" cy="80" r="64" fill="#1E63D5"/></svg>\n~~~'
  else if (/公式|数学|katex/i.test(question))
    example =
      '行内 $E=mc^2$ 与 \\(a+b\\)。\n\n$$\n\\sum_{i=1}^n i=\\frac{n(n+1)}2\n$$\n\n| 项目 | 数值 |\n| --- | --- |\n| 示例 | 2 |'
  else if (/diff|debug/i.test(question))
    example =
      '~~~diff\n-const total = first + second\n+const total = Number(first) + Number(second)\n~~~'
  const answer =
    '**' +
    req.model +
    '** · 本地示例\n\n已收到你的问题。此回答由本地模板分段生成，未向网关发送请求。\n\n' +
    example
  const thought =
    req.reasoning.mode === 'off'
      ? ''
      : '这是本地演示。先分离推理与正文，再逐段更新界面，最后合并示例用量。'
  for (const [type, text] of [
    ['reasoning', thought],
    ['text', answer],
  ] as const) {
    for (let i = 0; i < text.length; i += 8) {
      await new Promise((resolve) => setTimeout(resolve, 32))
      if (req.signal?.aborted) return
      yield { type, text: text.slice(i, i + 8) }
    }
  }
  const inputTokens = requestTokens(req)
  const outputTokens = estimateTokens(answer + thought)
  yield {
    type: 'usage',
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
  }
  yield { type: 'done' }
}

export function applyEvent(m: ChatMessage, event: StreamEvent, ms: number) {
  if (event.type === 'text' && event.text) {
    m.ttftMs ??= ms
    m.content += event.text
  }
  if (event.type === 'reasoning' && event.text) {
    m.reasoningContent = (m.reasoningContent ?? '') + event.text
    m.thinkingMs = ms
  }
  if (event.type === 'step') {
    const steps = [...(m.steps ?? [])]
    const i = steps.findIndex((s) => s.key === event.key)
    const old = steps[i]
    const startedMs = old?.startedMs ?? ms
    const next = {
      key: event.key,
      startedMs,
      elapsedMs: event.elapsedMs ?? (ms > startedMs ? ms - startedMs : undefined),
      state: event.state ?? old?.state,
      kind: event.kind,
      title: event.title || old?.title || '工具调用',
      content: (old?.content ?? '') + event.text,
    }
    if (i < 0) steps.push(next)
    else steps[i] = next
    m.steps = steps
  }
  if (
    event.type === 'citation' &&
    (m.citations?.length ?? 0) < 32 &&
    !m.citations?.some((c) => c.url === event.citation.url)
  )
    m.citations = [
      ...(m.citations ?? []),
      {
        ...event.citation,
        endIndex: event.citation.endIndex
          ? event.citation.endIndex + (m.continuedFrom ?? 0)
          : undefined,
      },
    ]
  if (event.type === 'usage') {
    const usage = { ...m.usage, ...event.usage }
    if (
      event.usage.totalTokens === undefined &&
      usage.inputTokens !== undefined &&
      usage.outputTokens !== undefined
    )
      usage.totalTokens = usage.inputTokens + usage.outputTokens
    m.usage = usage
  }
}

function clean(m: ChatMessage, gateway: Gateway): ChatMessage {
  return {
    ...m,
    content: gateway.redact(redactPrivate(m.content)),
    reasoningContent: m.reasoningContent && gateway.redact(redactPrivate(m.reasoningContent)),
    citations: m.citations
      ?.filter((c) => !gateway.containsSecret(c.url))
      .map((c) => ({ ...c, title: gateway.redact(c.title) })),
    steps: m.steps?.map((s) => ({
      ...s,
      key: s.key && gateway.redact(s.key),
      title: gateway.redact(s.title),
      content: gateway.redact(redactPrivate(s.content)),
    })),
  }
}

export async function runTurn(
  store: HistoryState,
  gateway: Gateway,
  notify: (text: string) => void,
  options: RunOptions,
) {
  const { conversation, plans, controller, inserted = [], replace = false } = options
  const { id } = conversation
  const pipeline = plans[0]?.answer.stage
  const buffered = plans.map((p) => ({ ...p.answer }))
  // Only mutable buffers receive events. Publish immutable, redacted snapshots
  // so idle Arena lanes keep their identity between ticks and checkpoints.
  const dirty = new Set(buffered)
  const snapshots = new Map<string, ChatMessage>()
  const meters = new Map<string, ReturnType<typeof streamUsage>>()
  const thread: Thread = {
    conversation,
    controller,
    targets: buffered.map((m) => m.id),
    label: pipeline
      ? '流水线'
      : plans[0]?.answer.judge
        ? '裁判'
        : plans.length > 1
          ? 'Arena'
          : '对话',
    phase: '排队',
  }
  const own = () => store.active.current.get(id) === thread
  const stops = new Map<string, AbortController>()
  let winner: string | undefined
  if (!pipeline && plans.length > 1) {
    for (const m of buffered) stops.set(m.id, new AbortController())
    thread.stopLane = (id) => stops.get(id)?.abort()
    thread.adopt = (id) => {
      const selected = snapshots.get(id)
      if (!own() || winner || selected?.state !== 'complete' || !selected.content.trim())
        return false
      winner = id
      // An early win also pauses an explicitly queued follow-up. The final
      // atomic write uses the most recent (including partial) peer snapshots.
      controller.abort()
      return true
    }
  }
  store.active.current.set(id, thread)
  store.signal()
  let timer: ReturnType<typeof setTimeout> | undefined
  let checkpoint = Date.now()
  function flush(final = false) {
    clearTimeout(timer)
    timer = undefined
    if (!own()) return
    for (const m of dirty) {
      const meter = meters.get(m.id)
      snapshots.set(m.id, clean(meter ? meter.snapshot(m) : m, gateway))
    }
    dirty.clear()
    const current = thread.conversation
    const next = {
      ...current,
      messages: current.messages.map((m) => snapshots.get(m.id) ?? m),
    }
    if (final) {
      thread.adopt = undefined
      const selected = winner && snapshots.get(winner)
      if (selected && selected.route) {
        const patch = adoptAnswer(next, selected, selected.route)
        if (patch) {
          Object.assign(next, patch)
          for (const m of patch.messages) if (snapshots.has(m.id)) snapshots.set(m.id, m)
        }
      }
    }
    if (
      final &&
      options.autoTitle &&
      next.title === '新对话' &&
      buffered.some((m) => m.state === 'complete' && m.content.trim())
    ) {
      const completed = conversation.messages.some(
        (m) =>
          m.role === 'assistant' &&
          [m, ...(m.versions ?? [])].some((r) => r.state === 'complete' && r.content.trim()),
      )
      const prompt = next.messages.findLast((m) => m.role === 'user')
      if (!completed && prompt) next.title = gateway.redact(conciseTitle(prompt))
    }
    if (final || Date.now() - checkpoint >= 2000) {
      checkpoint = Date.now()
      return store.persist(next, [...snapshots.values()])
    }
    store.publish(next)
  }
  async function stream(req: ChatRequest, index: number) {
    const answer = buffered[index]!
    const lane = stops.get(answer.id)
    const signal = lane ? AbortSignal.any([controller.signal, lane.signal]) : controller.signal
    if (signal.aborted) {
      answer.state = 'stopped'
      dirty.add(answer)
      flush()
      return
    }
    req = { ...req, signal }
    const previous = plans[index]!.continuation
    if (previous)
      req = {
        ...req,
        messages: [
          ...req.messages,
          { role: 'assistant', content: previous },
          { role: 'user', content: '请接着上一条回答继续生成，只输出后续内容。' },
        ],
      }
    const meter = streamUsage(req, options.groups(req.model))
    meters.set(answer.id, meter)
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    answer.createdAt = now()
    answer.state = 'streaming'
    dirty.add(answer)
    const phase = (text: string) => {
      const next = (answer.stage ? answer.stage.agent.name + ' · ' : '') + text
      if (thread.phase !== next) {
        thread.phase = next
        store.signal()
      }
    }
    phase('思考中')
    flush()
    try {
      const events = gateway.demo ? demonstration(req) : gateway.client.stream(req)
      for await (const event of events) {
        if (signal.aborted || !own()) break
        if (event.type === 'error') throw new InferenceError(event.message, event.failure)
        const ms = elapsed()
        meter.observe(event)
        applyEvent(answer, event, ms)
        dirty.add(answer)
        if (event.type === 'text') phase('输出中')
        answer.elapsedMs = ms
        timer ??= setTimeout(() => flush(), 45)
      }
      answer.state = signal.aborted ? 'stopped' : 'complete'
      if (answer.stage && answer.state === 'complete' && !answer.content.trim())
        answer.state = 'error'
    } catch (error) {
      answer.state = signal.aborted ? 'stopped' : 'error'
      if (answer.state === 'error' && error instanceof InferenceError)
        answer.failure = error.failure
      if (!answer.failure && own() && !signal.aborted)
        notify(error instanceof Error ? gateway.redact(error.message) : '本次请求未完成')
    }
    answer.elapsedMs = elapsed()
    if (own()) options.measure(meter.snapshot(answer))
    if (answer.reasoningContent && !answer.steps?.length)
      answer.thinkingMs = answer.ttftMs ?? answer.elapsedMs
    if (answer.steps)
      for (const step of answer.steps) {
        if (step.state === 'running') {
          step.state = answer.state === 'stopped' ? 'stopped' : 'failed'
          if (step.startedMs !== undefined)
            step.elapsedMs = Math.max(0, answer.elapsedMs - step.startedMs)
        }
      }
    dirty.add(answer)
    flush()
    return answer.state === 'complete' ? gateway.redact(redactPrivate(answer.content)) : undefined
  }
  try {
    const saved = await store.persist(
      conversation,
      [...inserted, ...plans.map((p) => p.answer)],
      [],
      replace,
    )
    if (!own()) return
    if (saved && !controller.signal.aborted) {
      if (pipeline) {
        const nodes = plans.map((p) => p.answer.stage!.agent)
        await runPipeline(
          nodes,
          controller.signal,
          (agent, i, previous) => stream(agentRequest(plans[i]!.request, agent, previous), i),
          options.previous,
        )
      } else await Promise.all(plans.map((plan, i) => stream(plan.request, i)))
    }
    for (const m of buffered)
      if (m.state === 'queued' || m.state === 'streaming') {
        m.state = 'stopped'
        dirty.add(m)
      }
    await flush(saved)
  } finally {
    clearTimeout(timer)
    if (own()) {
      store.finish(thread)
      if (gateway.account && !gateway.demo && !store.active.current.size)
        void gateway.refreshSession()
    }
  }
}
