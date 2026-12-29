import { asRecord } from './health'
import { redactCredentials } from './security'
import type { ChatRequest, ChatProtocol, StreamEvent, TokenUsage } from './types'
import type { ObserveFrame } from './sse-parser'

type Row = Record<string, unknown>
type Call = { id: string; name: string; raw: string }
type Stream = (body: Row, observer: ObserveFrame) => AsyncIterable<StreamEvent>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(asRecord) : [])
const invalid = () => new Error('工具调用格式错误或超出本次允许范围')

// Protocol framing is separate from authority. Only a completely received,
// validated batch is dispatched, and only to exact, locally mounted names.
class Batch {
  calls = new Map<string, Call>()
  geminiParts: Row[] = []
  responseItems: Row[] = []
  thinking: Row[] = []
  text = ''
  constructor(readonly protocol: ChatProtocol) {}
  private add(key: string, id: unknown, name: unknown, part: unknown, replace = false) {
    const c = this.calls.get(key) ?? { id: '', name: '', raw: '' }
    if (c.id && id && c.id !== id) throw invalid()
    c.id = str(id) || c.id
    c.name = replace ? str(name) || c.name : c.name + str(name)
    c.raw = replace ? str(part) : c.raw + str(part)
    if (c.raw.length > 32768 || c.name.length > 64 || c.id.length > 256 || this.calls.size > 12)
      throw invalid()
    this.calls.set(key, c)
  }
  observe: ObserveFrame = (frame, type) => {
    if (this.protocol === 'openai-chat') {
      const choice = rows(frame.choices)[0]
      const delta = asRecord(choice?.delta ?? choice?.message)
      for (const [i, call] of rows(delta.tool_calls).entries()) {
        const fn = asRecord(call.function)
        this.add(String(call.index ?? i), call.id, fn.name, fn.arguments)
      }
      if (choice?.finish_reason && !['stop', 'tool_calls'].includes(str(choice.finish_reason)))
        throw invalid()
    } else if (this.protocol === 'anthropic-messages') {
      const block = asRecord(frame.content_block)
      const delta = asRecord(frame.delta)
      if (type === 'content_block_start' && block.type === 'tool_use')
        this.add(
          String(frame.index),
          block.id,
          block.name,
          Object.keys(asRecord(block.input)).length ? JSON.stringify(block.input) : '',
        )
      if (
        type === 'content_block_start' &&
        ['thinking', 'redacted_thinking'].includes(str(block.type))
      )
        this.thinking.push({ ...block })
      const current = this.thinking.at(-1)
      if (current && delta.type === 'thinking_delta')
        current.thinking = str(current.thinking) + str(delta.thinking)
      if (current && delta.type === 'signature_delta')
        current.signature = str(current.signature) + str(delta.signature)
      if (delta.type === 'input_json_delta')
        this.add(String(frame.index), '', '', delta.partial_json)
      if (type === 'message')
        for (const [i, b] of rows(frame.content).entries()) {
          if (b.type === 'tool_use') this.add(String(i), b.id, b.name, JSON.stringify(b.input))
          if (b.type === 'thinking' || b.type === 'redacted_thinking') this.thinking.push(b)
        }
      if (delta.stop_reason === 'max_tokens' || frame.stop_reason === 'max_tokens') throw invalid()
    } else if (this.protocol === 'gemini') {
      const candidate = rows(frame.candidates)[0]
      for (const part of rows(asRecord(candidate?.content).parts)) {
        this.geminiParts.push(part)
        if (part.functionCall) {
          const fn = asRecord(part.functionCall)
          this.add(String(this.calls.size), fn.id, fn.name, JSON.stringify(fn.args ?? {}))
        }
      }
    } else {
      const item = asRecord(frame.item)
      if (item.type === 'function_call' && type === 'response.output_item.added')
        this.add(str(item.id), item.call_id, item.name, item.arguments)
      if (type === 'response.function_call_arguments.delta')
        this.add(str(frame.item_id), '', '', frame.delta)
      if (item.type === 'function_call' && type === 'response.output_item.done')
        this.add(str(item.id), item.call_id, item.name, item.arguments, true)
      const output = rows(asRecord(frame.response).output ?? frame.output)
      if (output.length) {
        this.responseItems = output.filter((i) => i.type === 'reasoning')
        for (const i of output.filter((i) => i.type === 'function_call'))
          this.add(str(i.id) || str(i.call_id), i.call_id, i.name, i.arguments, true)
      }
    }
  }
  feedback(body: Row, calls: (Call & { args: Row; text: string; failed: boolean })[]) {
    const content = this.text ? [{ type: 'text', text: this.text }] : []
    switch (this.protocol) {
      case 'openai-chat':
        body.messages = [
          ...rows(body.messages),
          {
            role: 'assistant',
            content: this.text || null,
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
          ...calls.map((c) => ({ role: 'tool', tool_call_id: c.id, content: c.text })),
        ]
        break
      case 'openai-responses':
        body.input = [
          ...rows(body.input),
          ...this.responseItems,
          ...calls.map((c) => ({
            type: 'function_call',
            call_id: c.id,
            name: c.name,
            arguments: JSON.stringify(c.args),
          })),
          ...calls.map((c) => ({ type: 'function_call_output', call_id: c.id, output: c.text })),
        ]
        break
      case 'anthropic-messages':
        body.messages = [
          ...rows(body.messages),
          {
            role: 'assistant',
            content: [
              ...this.thinking,
              ...content,
              ...calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args })),
            ],
          },
          {
            role: 'user',
            content: calls.map((c) => ({
              type: 'tool_result',
              tool_use_id: c.id,
              content: c.text,
              is_error: c.failed,
            })),
          },
        ]
        break
      case 'gemini':
        body.contents = [
          ...rows(body.contents),
          { role: 'model', parts: this.geminiParts },
          {
            role: 'user',
            parts: calls.map((c) => ({
              functionResponse: {
                name: c.name,
                ...(c.id ? { id: c.id } : {}),
                response: c.failed ? { error: c.text } : { result: c.text },
              },
            })),
          },
        ]
    }
  }
}

export async function* toolLoop(
  req: ChatRequest,
  body: Row,
  stream: Stream,
): AsyncGenerator<StreamEvent> {
  const tools = req.tools ?? []
  const { protocol, signal } = req
  const allowed = new Map(tools.map((t) => [t.name, t]))
  if (
    !tools.length ||
    tools.length > 32 ||
    allowed.size !== tools.length ||
    tools.some((t) => !/^[\w-]{1,64}$/.test(t.name))
  )
    throw invalid()
  const declarations = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }))
  const extra =
    protocol === 'gemini'
      ? [{ functionDeclarations: declarations }]
      : declarations.map((d) =>
          protocol === 'anthropic-messages'
            ? { name: d.name, description: d.description, input_schema: d.parameters }
            : protocol === 'openai-responses'
              ? { type: 'function', ...d, strict: false }
              : { type: 'function', function: d },
        )
  body.tools = [...rows(body.tools), ...extra]
  const total: TokenUsage = {}
  const seen = new Set<string>()
  let count = 0
  for (let round = 0; round <= 5; round++) {
    signal?.throwIfAborted()
    const batch = new Batch(protocol)
    let done = false
    const usage: TokenUsage = {}
    for await (const event of stream(body, batch.observe)) {
      if (event.type === 'done') {
        done = true
        break
      }
      if (event.type === 'error') {
        yield event
        return
      }
      if (event.type === 'text') batch.text += event.text
      if (event.type === 'usage') {
        Object.assign(usage, event.usage)
        continue
      }
      if (event.type !== 'step' || event.kind !== 'tool') yield event
    }
    if (!done) throw new Error('工具请求未完整接收，已取消执行')
    for (const k of Object.keys(usage) as (keyof TokenUsage)[])
      if (usage[k] !== undefined) total[k] = (total[k] ?? 0) + usage[k]
    if (Object.keys(total).length) yield { type: 'usage', usage: { ...total } }
    if (!batch.calls.size) {
      yield { type: 'done' }
      return
    }
    count += batch.calls.size
    if (round === 5 || count > 12) throw new Error('已达到工具循环上限，请检查调用记录')
    const calls = [...batch.calls.values()].map((c) => {
      const tool = allowed.get(c.name)
      if (!tool || (!c.id && protocol !== 'gemini') || (c.id && seen.has(c.id))) throw invalid()
      if (c.id) seen.add(c.id)
      let args: unknown
      try {
        args = JSON.parse(c.raw || '{}')
      } catch {
        throw invalid()
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid()
      return { ...c, args: args as Row, tool, text: '', failed: false }
    })
    for (const [i, c] of calls.entries()) {
      signal?.throwIfAborted()
      const key = 'mcp-' + round + '-' + i
      const step = { type: 'step', kind: 'tool', title: c.name, key } as const
      yield {
        ...step,
        state: 'running',
        text: '参数\n' + redactCredentials(JSON.stringify(c.args, null, 2)),
      }
      const start = performance.now()
      const result = await c.tool.execute(c.args, signal)
      signal?.throwIfAborted()
      c.text = redactCredentials(result.text).slice(0, 12000)
      c.failed = result.failed
      const elapsedMs = Math.round(performance.now() - start)
      yield {
        ...step,
        state: c.failed ? 'failed' : 'complete',
        elapsedMs,
        text:
          '\n\n' +
          (c.failed ? '未执行或失败' : '结果') +
          ' · ' +
          elapsedMs +
          ' ms\n' +
          c.text.slice(0, 1000),
      }
    }
    batch.feedback(body, calls)
  }
}
