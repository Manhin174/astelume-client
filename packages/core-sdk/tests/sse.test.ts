import { describe, expect, it } from 'vitest'
import { SSEParser, parseSSE, type StreamEvent } from '../src'

const event = (data: unknown) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
function parse(input: string) {
  const parser = new SSEParser()
  return [...new TextEncoder().encode(input)]
    .flatMap((byte) => parser.feed(Uint8Array.of(byte)))
    .concat(parser.finish())
}
describe('streaming protocols, one byte per read', () => {
  it('chat separates reasoning, visible output, usage and terminal event', () => {
    const input =
      ': heartbeat\r\n\r\n' +
      event({ choices: [{ delta: { reasoning_content: '思考', content: '回答' } }] }) +
      event({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 } }) +
      'data: [DONE]\n\n' +
      event({ choices: [{ delta: { content: 'late' } }] })
    expect(parse(input)).toEqual([
      { type: 'reasoning', text: '思考' },
      { type: 'text', text: '回答' },
      { type: 'usage', usage: { inputTokens: 8, outputTokens: 3, totalTokens: 11 } },
      { type: 'done' },
    ])
  })
  it('responses handles named events, multiline data and final frame without newline', () => {
    const input =
      'event: response.reasoning_summary_text.delta\ndata: {"delta":"计划"}\n\n' +
      'event: response.output_text.delta\ndata: {\ndata: "delta":"你好"}\n\n' +
      'data: {"type":"response.completed","response":{"usage":{"input_tokens":2,"output_tokens":4}}}'
    expect(parse(input)).toEqual([
      { type: 'reasoning', text: '计划' },
      { type: 'text', text: '你好' },
      { type: 'usage', usage: { inputTokens: 2, outputTokens: 4, totalTokens: 6 } },
      { type: 'done' },
    ])
  })
  it('anthropic preserves separate counts and ignores signatures and pings', () => {
    const input = [
      { type: 'message_start', message: { usage: { input_tokens: 2 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '计划' } },
      { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'abc' } },
      { type: 'ping' },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '你好' } },
      { type: 'message_delta', usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]
      .map(event)
      .join('')
    expect(parse(input)).toEqual([
      { type: 'usage', usage: { inputTokens: 2 } },
      { type: 'reasoning', text: '计划' },
      { type: 'text', text: '你好' },
      { type: 'usage', usage: { outputTokens: 5 } },
      { type: 'done' },
    ])
  })
  it('terminates an async iterator at DONE and rejects corrupted data', async () => {
    async function* input() {
      yield 'data: [DO'
      yield 'NE]\n\n'
      throw Error('read beyond end')
    }
    const out: StreamEvent[] = []
    for await (const e of parseSSE(input())) out.push(e)
    expect(out).toEqual([{ type: 'done' }])
    expect(parse('data: invalid\n\n')[0]?.type).toBe('error')
    expect(JSON.stringify(parse(event({ error: { message: 'secret' } })))).not.toContain('secret')
  })
})
