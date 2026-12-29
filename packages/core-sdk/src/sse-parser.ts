import { collectCitations } from './search'
import { inferenceFailure } from './turns'
import { asRecord } from './health'
import { cacheUsage } from './cache-usage'
import type { StreamEvent, TokenUsage } from './types'

const valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function usageEvent(raw: unknown, messages = false): StreamEvent[] {
  if (!raw) return []
  const r = asRecord(raw)
  const usage: TokenUsage = {}
  const { cacheRead, cacheWrite, hour, long } = cacheUsage(r, (...v) => v.find(valid) ?? null)
  if (cacheRead !== null) usage.cacheReadTokens = cacheRead
  if (cacheWrite !== null) usage.cacheWriteTokens = cacheWrite
  if (hour !== null) usage.cacheWrite1hTokens = hour
  if (long !== null) usage.cacheWrite12hTokens = long
  const rawInput = r.input_tokens ?? r.prompt_tokens
  // Anthropic Messages reports uncached input separately. OpenAI and Gemini
  // report inclusive prompt counts, with the cache hit as a detail.
  const input =
    messages && valid(r.input_tokens)
      ? r.input_tokens + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : rawInput
  const output = r.output_tokens ?? r.completion_tokens
  if (valid(input)) usage.inputTokens = input
  if (valid(output)) usage.outputTokens = output
  if (valid(r.total_tokens)) usage.totalTokens = r.total_tokens
  else if (valid(input) && valid(output) && valid(input + output))
    usage.totalTokens = input + output
  return Object.keys(usage).length ? [{ type: 'usage', usage }] : []
}
const done = { type: 'done' } as const
const failure = { type: 'error', message: '网关返回了无效或中断的数据流' } as const

export type ObserveFrame = (data: Record<string, unknown>, type: string) => void

export function decodeEvent(name: string, payload: string, observe?: ObserveFrame): StreamEvent[] {
  if (payload.trim() === '[DONE]') return [done]
  let data: Record<string, unknown>
  try {
    data = asRecord(JSON.parse(payload))
  } catch {
    return [failure]
  }
  const type = data.type ?? name
  if (
    data.error ||
    type === 'error' ||
    type === 'response.failed' ||
    type === 'response.incomplete'
  ) {
    const reason = inferenceFailure(data)
    return [reason ? { ...failure, failure: reason } : failure]
  }
  observe?.(data, String(type))
  const events: StreamEvent[] = collectCitations(data)
  function push(kind: 'text' | 'reasoning', text: unknown) {
    if (typeof text === 'string' && text) events.push({ type: kind, text })
  }
  function step(key: unknown, title: unknown, body: unknown, kind: 'tool' | 'diff' = 'tool') {
    events.push({
      type: 'step',
      kind,
      key: String(key ?? 0),
      title: typeof title === 'string' ? title : '',
      text: typeof body === 'string' ? body : '',
    })
  }
  // Observation only. A tool frame never authorizes execution.
  if (type === 'response.output_item.added') {
    const item = asRecord(data.item)
    if (item.type === 'function_call') step(item.id, item.name, item.arguments)
  }
  if (type === 'response.function_call_arguments.delta') step(data.item_id, '', data.delta)
  if (type === 'response.apply_patch_call_operation_diff.delta')
    step(data.item_id, 'Diff', data.delta, 'diff')
  if (Array.isArray(data.choices)) {
    const choice = asRecord(data.choices[0])
    const delta = asRecord(choice.delta ?? choice.message)
    if (Array.isArray(delta.tool_calls))
      for (const call of delta.tool_calls) {
        const item = asRecord(call)
        const fn = asRecord(item.function)
        step(item.index, fn.name, fn.arguments)
      }
    push('reasoning', delta.reasoning_content)
    push('text', delta.content)
  }
  if (Array.isArray(data.candidates) || data.usageMetadata) {
    const candidate = asRecord(Array.isArray(data.candidates) ? data.candidates[0] : undefined)
    const parts = asRecord(candidate.content).parts
    if (Array.isArray(parts))
      for (const raw of parts) {
        const part = asRecord(raw)
        push(part.thought ? 'reasoning' : 'text', part.text)
      }
    const usage = asRecord(data.usageMetadata)
    events.push(
      ...usageEvent({
        input_tokens: usage.promptTokenCount,
        output_tokens:
          valid(usage.candidatesTokenCount) && valid(usage.thoughtsTokenCount)
            ? usage.candidatesTokenCount + usage.thoughtsTokenCount
            : usage.candidatesTokenCount,
        cached_tokens: usage.cachedContentTokenCount,
        total_tokens: usage.totalTokenCount,
      }),
    )
    if (candidate.finishReason) events.push(candidate.finishReason === 'STOP' ? done : failure)
  }
  if (type === 'message' && Array.isArray(data.content)) {
    for (const raw of data.content) push('text', asRecord(raw).text)
  }
  if (Array.isArray(data.output)) {
    for (const raw of data.output) {
      const content = asRecord(raw).content
      if (Array.isArray(content)) for (const block of content) push('text', asRecord(block).text)
    }
  }
  if (type === 'response.output_text.delta' || type === 'response.refusal.delta')
    push('text', data.delta)
  if (
    type === 'response.reasoning_summary_text.delta' ||
    type === 'response.reasoning_text.delta' ||
    type === 'response.reasoning.delta'
  )
    push('reasoning', data.delta)
  if (type === 'content_block_delta') {
    const delta = asRecord(data.delta)
    if (delta.type === 'thinking_delta') push('reasoning', delta.thinking)
    if (delta.type === 'input_json_delta') step(data.index, '', delta.partial_json)
    if (delta.type === 'text_delta') push('text', delta.text)
  }
  if (type === 'content_block_start') {
    const block = asRecord(data.content_block)
    if (block.type === 'tool_use')
      step(
        data.index,
        block.name,
        Object.keys(asRecord(block.input)).length ? JSON.stringify(block.input) : '',
      )
    push('reasoning', block.thinking)
    push('text', block.text)
  }
  events.push(
    ...usageEvent(
      data.usage ?? asRecord(data.response).usage ?? asRecord(data.message).usage,
      type === 'message_start' || type === 'message_delta' || type === 'message',
    ),
  )
  if (type === 'response.completed' || type === 'message_stop') events.push(done)
  return events
}

/** Stateful SSE line framer. UTF-8, CRLF and the blank event boundary can all span reads. */
export class SSEParser {
  constructor(private readonly observe?: ObserveFrame) {}
  private readonly decoder = new TextDecoder()
  private pending = ''
  private eventName = ''
  private data: string[] = []
  private ended = false

  feed(chunk: string | Uint8Array): StreamEvent[] {
    if (this.ended) return []
    this.pending += typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true })
    return this.consume(false)
  }

  finish(): StreamEvent[] {
    if (this.ended) return []
    this.pending += this.decoder.decode() + '\n\n'
    return this.consume(true)
  }

  private consume(final: boolean): StreamEvent[] {
    const events: StreamEvent[] = []
    const separator = /\r\n|\r|\n/g
    let start = 0
    for (let match = separator.exec(this.pending); match; match = separator.exec(this.pending)) {
      if (!final && match[0] === '\r' && separator.lastIndex === this.pending.length) break
      const line = this.pending.slice(start, match.index).replace(/^\uFEFF/, '')
      start = separator.lastIndex
      if (!line) {
        const batch = this.data.length
          ? decodeEvent(this.eventName, this.data.join('\n'), this.observe)
          : []
        this.eventName = ''
        this.data = []
        events.push(...batch)
        if (batch.some((e) => e.type === 'done' || e.type === 'error')) {
          this.ended = true
          break
        }
      } else if (line.startsWith('event:')) this.eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''))
    }
    this.pending = this.ended ? '' : this.pending.slice(start)
    return events
  }
}

export async function* parseSSE(
  chunks: AsyncIterable<Uint8Array | string>,
  observe?: ObserveFrame,
): AsyncGenerator<StreamEvent> {
  const parser = new SSEParser(observe)
  for await (const chunk of chunks) {
    for (const event of parser.feed(chunk)) {
      yield event
      if (event.type === 'done' || event.type === 'error') return
    }
  }
  yield* parser.finish()
}
