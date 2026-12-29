import {
  safeGroup,
  safeFallbacks,
  laneOf,
  redactPrivate,
  type ChatMessage,
  type ChatRequest,
  type ModelGroup,
} from '@astelume/core-sdk'
import type { Gateway } from '../gateway'
import { applyEvent, demonstration, type Plan } from './run'
import { streamUsage } from './streamUsage'

export function planFor(request: ChatRequest): Plan {
  return {
    request,
    answer: {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      route: laneOf(request),
      model: request.model,
    },
  }
}

// Canvas and Eval send standalone requests. They never inherit chat history,
// long-term memory, tool grants, attachments, or implicit fallback routes.
export async function oneShot(
  plan: Plan,
  gateway: Gateway,
  groups: ModelGroup[],
  signal: AbortSignal,
  record: (message: ChatMessage) => void,
) {
  const req = { ...plan.request, webSearch: false, signal, fallbacks: safeFallbacks(groups) }
  const message: ChatMessage = { ...plan.answer, state: 'streaming' }
  if (
    !groups.some((g) => g.name === (req.group ?? 'auto') && safeGroup(g)) ||
    ((!req.group || req.group === 'auto') && groups.some((g) => !safeGroup(g))) ||
    gateway.catalog.models.some((m) => m.id === req.model && m.deprecated) ||
    (gateway.sessionModels && !gateway.sessionModels.some((m) => m.id === req.model)) ||
    gateway.hasCredential(JSON.stringify(req)) ||
    (!gateway.hasKey && !gateway.demo)
  )
    throw new Error('请检查模型、分组与凭据')
  const meter = streamUsage(req, groups)
  const start = performance.now()
  let done = false
  try {
    const events = gateway.demo ? demonstration(req) : gateway.client.stream(req)
    for await (const e of events) {
      if (signal.aborted || e.type === 'error') throw new Error('未完成')
      if (e.type === 'done') done = true
      meter.observe(e)
      if (e.type === 'text' || e.type === 'usage')
        applyEvent(message, e, Math.round(performance.now() - start))
      if (message.content.length > 512000) throw new Error('结果过大')
    }
    if (!done || !message.content.trim() || signal.aborted) throw new Error('响应不完整')
    message.state = 'complete'
    return message
  } finally {
    if (message.state !== 'complete') message.state = signal.aborted ? 'stopped' : 'error'
    message.elapsedMs = Math.round(performance.now() - start)
    Object.assign(message, meter.snapshot(message))
    message.content = gateway.redact(redactPrivate(message.content))
    if (!gateway.demo) record(message)
  }
}
