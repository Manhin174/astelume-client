import { InferenceError, inferenceFailure } from './turns'
import { boundedBytes } from './async-tasks'
import { parseSSE, decodeEvent, type ObserveFrame } from './sse-parser'
import type { ChatRequest, StreamEvent } from './types'
import type { InferenceDispatch } from './api-client'

const paths = {
  'openai-chat': '/v1/chat/completions',
  'openai-responses': '/v1/responses',
  'anthropic-messages': '/v1/messages',
} as const

async function* readStream(body: NonNullable<Response['body']>) {
  const reader = body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      yield value
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function* streamResponse(
  req: ChatRequest,
  body: Record<string, unknown>,
  request: (path: string, init: RequestInit) => Promise<Response>,
  dispatch?: InferenceDispatch,
  observe?: ObserveFrame,
): AsyncGenerator<StreamEvent> {
  // An abort while importing the decoder or waiting for an account route
  // must not touch the network or surface a raw platform exception.
  const checkSignal = () => {
    if (!req.signal?.aborted) return
    if (req.signal.reason?.name === 'TimeoutError')
      throw new InferenceError('推理请求超时', 'timeout')
    throw new Error('请求已停止')
  }
  checkSignal()
  const idle = new AbortController()
  const signal = req.signal ? AbortSignal.any([req.signal, idle.signal]) : idle.signal
  const init = {
    method: 'POST',
    signal,
    body: JSON.stringify(body),
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  function reset() {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new DOMException('Timeout', 'TimeoutError')), 120000)
  }
  const send = () => {
    checkSignal()
    reset()
    const path =
      req.protocol === 'gemini'
        ? '/v1beta/models/' + encodeURIComponent(req.model) + ':streamGenerateContent?alt=sse'
        : paths[req.protocol]
    return request(path, init)
  }
  try {
    const response = await (dispatch ? dispatch(req, send) : send())
    if (!response.ok || !response.body) {
      let data: unknown
      if (response.headers.get('content-type')?.includes('json')) {
        try {
          data = JSON.parse(new TextDecoder().decode(await boundedBytes(response, 16 * 1024)))
        } catch {
          /* Classify malformed errors by HTTP status. */
        }
      } else void response.body?.cancel().catch(() => undefined)
      throw new InferenceError(
        '推理请求失败 · HTTP ' + response.status,
        inferenceFailure(data, response.status),
      )
    }
    let complete = false
    try {
      if (response.headers.get('content-type')?.includes('application/json')) {
        const events = decodeEvent(
          '',
          new TextDecoder().decode(await boundedBytes(response, 8 * 1024 * 1024)),
          observe,
        )
        yield* events
        if (!events.some((e) => e.type === 'error' || e.type === 'done')) yield { type: 'done' }
        return
      }
      for await (const event of parseSSE(readStream(response.body), observe)) {
        reset()
        if (event.type === 'done' || event.type === 'error') complete = true
        yield event
      }
    } catch (e) {
      if (idle.signal.aborted || (e instanceof Error && e.name === 'TimeoutError'))
        throw new InferenceError('推理请求超时', 'timeout')
      throw new Error(req.signal?.aborted ? '请求已停止' : '推理连接中断')
    }
    if (idle.signal.aborted) throw new InferenceError('推理请求超时', 'timeout')
    if (!complete && !req.signal?.aborted) throw new Error('数据流提前结束，已保留部分回答')
  } finally {
    clearTimeout(timer)
  }
}
