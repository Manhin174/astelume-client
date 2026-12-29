import { describe, expect, it, vi } from 'vitest'
import {
  ApiClient,
  mediaKind,
  maxRecordingBytes,
  type Transport,
  type SpeechFormat,
  type SpeechOptions,
} from '../src'
const signal = new AbortController().signal
describe('media model classification', () => {
  it.each([
    ['gpt-image-2.6-flare', 'image'],
    ['gemini-3.1-flash-image-preview', 'image'],
    ['gemini-nano-banana-2.1', 'image'],
    ['grok-imagine-image-quality', 'image'],
    ['grok-video-1.5', 'video'],
    ['grok-imagine-video-1.5', 'video'],
    ['gpt-4o-mini-transcribe', 'stt'],
    ['whisper-1', 'stt'],
    ['gpt-4o-mini-tts', 'tts'],
    ['tts-1', 'tts'],
    ['gemini-4-flash', undefined],
  ])('recognizes %s', (model, kind) => expect(mediaKind(model!)).toBe(kind))
})
describe('confirmed TTS and STT', () => {
  it.each([
    ['mp3', 'audio/mpeg'],
    ['wav', 'audio/wav'],
    ['opus', 'audio/ogg'],
  ] as const)('builds %s speech for the selected route', async (format, mime) => {
    const transport = vi.fn<Transport>(
      async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': mime } }),
    )
    const client = new ApiClient({
      apiKey: 'fixture',
      transport,
      dispatch: (target, send) => {
        expect(target).toMatchObject({
          model: 'gpt-4o-mini-tts',
          group: 'fast',
          fallbacks: ['fast', 'saving'],
        })
        return send()
      },
    })
    await client.speech('你好', 'fast', signal, {
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
      format,
      speed: 1.25,
      fallbacks: ['fast', 'saving'],
    })
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, init, policy] = transport.mock.calls[0]!
    expect(url).toMatch(/\/v1\/audio\/speech$/)
    expect(policy.purpose).toBe('gateway-inference')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(new Headers(init.headers).get('accept')).toBe(mime)
    expect(new Headers(init.headers).get('x-astelume-group')).toBe('fast')
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
      input: '你好',
      speed: 1.25,
      response_format: format,
    })
  })
  it.each([
    ['audio/mpeg', 'mp3'],
    ['audio/x-wav', 'wav'],
    ['audio/mp4', 'm4a'],
    ['audio/x-m4a', 'm4a'],
    ['audio/webm;codecs=opus', 'webm'],
    ['audio/ogg', 'ogg'],
  ])('builds sanitized multipart files for %s', async (type, ext) => {
    const transport = vi.fn<Transport>(async () => Response.json({ text: ' 已识别 ' }))
    const client = new ApiClient({ apiKey: 'fixture', transport })
    await expect(
      client.transcribe(new File(['test'], 'private-name.' + ext, { type }), 'saving', signal, {
        model: 'gpt-4o-transcribe',
      }),
    ).resolves.toBe('已识别')
    const [url, init] = transport.mock.calls[0]!
    expect(url).toMatch(/\/v1\/audio\/transcriptions$/)
    const data = init.body as FormData
    expect(data.get('model')).toBe('gpt-4o-transcribe')
    expect((data.get('file') as File).name).toBe('recording.' + ext)
    expect(new Headers(init.headers).has('content-type')).toBe(false)
  })
  it('refuses invalid parameters, empty and oversized recordings and aborted calls before any transport', async () => {
    const transport = vi.fn<Transport>()
    const client = new ApiClient({ apiKey: 'fixture', transport })
    const invalid: SpeechOptions[] = [
      { speed: NaN },
      { speed: 0.1 },
      { speed: 5 },
      { model: 'https://example.test/' },
      { voice: 'invalid\nname' },
      { format: 'unknown' as SpeechFormat },
    ]
    for (const options of invalid)
      await expect(client.speech('hi', 'auto', signal, options)).rejects.toThrow()
    for (const blob of [
      new Blob([]),
      new Blob([new Uint8Array(maxRecordingBytes + 1)], { type: 'audio/ogg' }),
      new Blob(['abc'], { type: 'text/html' }),
    ]) {
      await expect(client.transcribe(blob, 'auto', signal)).rejects.toThrow()
    }
    await expect(client.speech('test', 'auto', AbortSignal.abort())).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
  })
  it.each([401, 429, 503])('never repeats paid audio POSTs after %s', async (status) => {
    const transport = vi.fn<Transport>(async () => new Response('private body', { status }))
    const client = new ApiClient({ apiKey: 'fixture', transport })
    await expect(client.speech('test', 'auto', signal)).rejects.toThrow('HTTP ' + status)
    expect(transport).toHaveBeenCalledTimes(1)
    await expect(
      client.transcribe(new Blob(['a'], { type: 'audio/ogg' }), 'auto', signal),
    ).rejects.toThrow('HTTP ' + status)
    expect(transport).toHaveBeenCalledTimes(2)
  })
})
