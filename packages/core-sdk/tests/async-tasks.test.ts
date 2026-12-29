import { it, expect, vi } from 'vitest'
import {
  TaskGateway,
  reasoningCapability,
  inferenceBody,
  persistentBody,
  taskLifetime,
  newTask,
  transitionTask,
  validTask,
  parseTaskResponse,
  taskBody,
  type TaskSpec,
  type Transport,
} from '../src'
const spec: TaskSpec = {
  kind: 'persistent',
  model: 'gpt-6-3-astra',
  prompt: '分析样例',
  format: 'gateway',
}
const image: TaskSpec = {
  kind: 'image',
  model: 'image',
  prompt: 'sample',
  quality: 'low',
  size: '1024x1024',
}
const video: TaskSpec = {
  kind: 'video',
  model: 'video',
  prompt: 'sample',
  seconds: 8,
  size: '720x1280',
}
it('separates the official 24 hour clock and gateway effort dialects from SSE', () => {
  expect(reasoningCapability(spec.model, 'openai-responses').persistent).toBe(true)
  expect(reasoningCapability('gpt-6.3-astra', 'openai-chat').persistent).toBe(false)
  expect(
    reasoningCapability('private', 'openai-responses', { protocols: ['openai-responses'] })
      .persistent,
  ).toBe(true)
  expect(
    reasoningCapability('private', 'openai-responses', {
      protocols: ['openai-responses'],
      persistent: false,
    }).persistent,
  ).toBe(false)
  expect(
    reasoningCapability('gpt-6-3-astra', 'openai-responses', { protocols: ['openai-chat'] })
      .persistent,
  ).toBe(false)
  expect(() => persistentBody('gemini-3', 'input')).toThrow()
  expect(taskBody(spec)).toEqual({
    input: spec.prompt,
    model: spec.model,
    background: true,
    reasoning: { effort: 'persistent', summary: 'auto' },
  })
  const official = persistentBody(spec.model, 'input', 'openai')
  expect(official.tools).toEqual([{ type: 'clock' }])
  expect(official.reasoning).toEqual({
    experimental: { persistent: { deadline: '24h' } },
    summary: 'auto',
  })
  expect(official).not.toHaveProperty('stream')
  expect(() =>
    inferenceBody({
      protocol: 'openai-responses',
      model: spec.model,
      reasoning: { mode: 'effort', effort: 'persistent' },
      temperature: 0.5,
      messages: [],
      systemPrompt: '',
    }),
  ).toThrow()
})
it('bounds the clock, does not reopen a terminal job and rejects smuggled credentials', () => {
  const start = newTask(spec, '1'.repeat(64), 123)
  expect(start.expiresAt).toBe(123 + taskLifetime)
  const running = transitionTask(start, { status: 'running' }, 124)
  const polling = transitionTask(running, { status: 'polling', remoteId: 'resp_1' }, 125)
  const done = transitionTask(polling, { status: 'cancelled' }, 126)
  expect(done.timeline.map((s) => s.status)).toEqual(['queued', 'running', 'polling', 'cancelled'])
  expect(() => transitionTask(start, { status: 'completed' })).toThrow()
  expect(() => transitionTask(done, { status: 'running' })).toThrow()
  expect(() => transitionTask(polling, { status: 'polling', remoteId: 'resp_2' })).toThrow()
  expect(validTask({ ...done, bearer: 'bad' })).toBe(false)
  expect(validTask({ ...done, spec: { ...spec, authorization: 'bad' } })).toBe(false)
  expect(validTask({ ...done, spec: { ...spec, prompt: 'password=forbidden' } })).toBe(false)
})
it('uses the original gateway for create, poll and cancel with no account credentials or redirects', async () => {
  const send = vi.fn<Transport>(async (url, init, policy) => {
    expect(policy).toEqual({ purpose: 'gateway-inference', route: 'direct' })
    expect(init).toMatchObject({
      headers: { Authorization: 'Bearer fixture' },
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    return Response.json({
      id: 'resp_1',
      status: url.endsWith('cancel') ? 'cancelled' : 'in_progress',
    })
  })
  const api = new TaskGateway('https://test.example/v1', 'fixture', send)
  expect((await api.run(spec, 'submit')).status).toBe('polling')
  expect((await api.run(spec, 'poll', 'resp_1')).remoteId).toBe('resp_1')
  expect((await api.run(spec, 'cancel', 'resp_1')).status).toBe('cancelled')
  expect(send.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ['https://test.example/v1/responses', 'POST'],
    ['https://test.example/v1/responses/resp_1', 'GET'],
    ['https://test.example/v1/responses/resp_1/cancel', 'POST'],
  ])
  await expect(api.run(spec, 'cancel', '../bad')).rejects.toThrow()
  await expect(api.run(spec, 'poll', 'https://bad.test')).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(3)
})
it('handles Responses message output, rejection, expiry and malformed/mismatched replies', () => {
  const data = {
    id: 'resp_a',
    status: 'completed',
    output: [
      { type: 'reasoning', text: 'ignore' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'output' }] },
    ],
  }
  expect(parseTaskResponse('persistent', data)).toEqual({
    status: 'completed',
    remoteId: 'resp_a',
    result: { type: 'text', text: 'output' },
  })
  expect(() => parseTaskResponse('persistent', data, 'resp_b')).toThrow()
  expect(() => parseTaskResponse('persistent', { ...data, status: 'unexpected' })).toThrow()
  expect(parseTaskResponse('persistent', { ...data, status: 'incomplete' }).status).toBe('failed')
  expect(parseTaskResponse('video', { ...data, status: 'expired' }).status).toBe('expired')
})
it('only accepts inline raster output and does not follow third-party media URLs', async () => {
  const data = 'iVBORw0KGgoAAAAN'
  const send = vi.fn<Transport>(async () => Response.json({ data: [{ b64_json: data }] }))
  const api = new TaskGateway('https://test.example', 'fixture', send)
  const completed = await api.run(image, 'submit')
  expect(completed.result).toMatchObject({ type: 'image', mime: 'image/png' })
  expect(send.mock.calls[0]![0]).toBe('https://test.example/v1/images/generations')
  expect(JSON.parse(String(send.mock.calls[0]![1].body))).toMatchObject({
    size: '1024x1024',
    quality: 'low',
    n: 1,
  })
  expect(() => parseTaskResponse('image', { data: [{ url: 'https://offsite.test/' }] })).toThrow()
  expect(() => parseTaskResponse('image', { data: [{ b64_json: data + 'AB==' }] })).toThrow()
  expect(() =>
    parseTaskResponse('image', { data: [{ b64_json: btoa('<svg onload="test" />') }] }),
  ).toThrow()
  expect(send).toHaveBeenCalledTimes(1)
})
it('uses multipart video parameters, explicit gateway cancellation and pinned MP4 content', async () => {
  const send = vi.fn<Transport>(async (url) => {
    if (url.endsWith('/content'))
      return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]), {
        headers: { 'Content-Type': 'video/mp4' },
      })
    return Response.json({
      id: 'vid_a',
      status: url.endsWith('/cancel') ? 'cancelled' : 'in_progress',
      progress: 29,
    })
  })
  const api = new TaskGateway('https://test.example', 'fixture', send)
  expect((await api.run(video, 'submit')).progress).toBe(29)
  const body = send.mock.calls[0]![1].body as FormData
  expect(body.get('seconds')).toBe('8')
  expect(body.get('size')).toBe('720x1280')
  expect((await api.run(video, 'cancel', 'vid_a')).status).toBe('cancelled')
  expect((await api.video(video, 'vid_a')).length).toBe(12)
  expect(send.mock.calls[2]![0]).toBe('https://test.example/v1/videos/vid_a/content')
  const invalid = new TaskGateway(
    'https://test.example',
    'fixture',
    async () => new Response('bad', { headers: { 'Content-Type': 'video/mp4' } }),
  )
  await expect(invalid.video(video, 'vid_a')).rejects.toThrow()
})
it('refuses a wrong direct dialect, credential echoes, retargeted replies and invalid timeline dates', async () => {
  const send = vi.fn<Transport>(async () =>
    Response.json({ id: 'resp_a', status: 'completed', output_text: 'opaque-fixture' }),
  )
  const gateway = new TaskGateway('https://api.openai.com', 'opaque-fixture', send)
  await expect(gateway.run(spec, 'submit')).rejects.toThrow('官方端点')
  await expect(
    gateway.run({ ...spec, format: 'openai', prompt: 'opaque-fixture' }, 'submit'),
  ).rejects.toThrow('凭据')
  expect(send).not.toHaveBeenCalled()
  const reply = await gateway.run({ ...spec, format: 'openai' }, 'submit')
  expect(JSON.stringify(reply)).not.toContain('opaque-fixture')
  const target = Response.json({ id: 'resp_a', status: 'queued' })
  Object.defineProperty(target, 'url', { value: 'https://elsewhere.example/' })
  send.mockResolvedValueOnce(target)
  await expect(gateway.run(spec, 'poll', 'resp_a')).rejects.toThrow('跳转')
  const job = newTask(spec)
  expect(validTask({ ...job, updatedAt: Number.MAX_SAFE_INTEGER })).toBe(false)
  expect(() => newTask(spec, undefined, Number.MAX_SAFE_INTEGER)).toThrow()
  expect(parseTaskResponse('image', { id: 'i1', data: [], status: 'processing' }).status).toBe(
    'polling',
  )
})
it('uses the selected model group only on explicit async submission, with the same route lock and eligible fallbacks', async () => {
  const send = vi.fn<Transport>(async () => Response.json({ id: 'resp_1', status: 'queued' }))
  const allowed = ['base', 'plus']
  const api = new TaskGateway('https://test.example', 'fixture', send, async (target, submit) => {
    expect(target).toMatchObject({ model: spec.model, group: 'plus', fallbacks: allowed })
    expect(send).not.toHaveBeenCalled()
    return submit()
  }).forGroup('plus', allowed)
  expect((await api.run(spec, 'submit')).status).toBe('polling')
  await api.run(spec, 'poll', 'resp_1')
  expect(
    send.mock.calls.map(([, req]) => new Headers(req.headers).get('X-Astelume-Group')),
  ).toEqual(['plus', null])
  expect(send.mock.calls.every(([, req]) => req.credentials === 'omit')).toBe(true)
})
