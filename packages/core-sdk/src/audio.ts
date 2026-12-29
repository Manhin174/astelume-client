import { speechMimes, maxRecordingBytes, type SpeechOptions, type SpeechFormat } from './api-client'
import { boundedBytes } from './async-tasks'
import { asRecord } from './health'
import { redactCredentials } from './security'

const speechTypes = {
  mp3: /^audio\/(?:mpeg|mp3)(?:;|$)/i,
  wav: /^audio\/(?:x-)?wav(?:;|$)/i,
  opus: /^audio\/(?:ogg|opus)(?:;|$)/i,
}
const recordingTypes = new Map([
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/m4a', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/webm', 'webm'],
])
function audioModel(value: string) {
  if (
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,159}$/.test(value) ||
    value.includes('://') ||
    redactCredentials(value) !== value
  )
    throw new Error('语音模型 ID 无效')
  return value
}

export function prepareRecording(blob: Blob, options: Pick<SpeechOptions, 'model'>) {
  if (!blob.size || blob.size > maxRecordingBytes) throw new Error('录音为空或过长')
  const ext = recordingTypes.get(blob.type.split(';')[0]?.trim().toLowerCase() ?? '')
  if (!ext) throw new Error('录音格式不受支持')
  const model = audioModel(options.model ?? 'whisper-1')
  const form = new FormData()
  form.set('model', model)
  // The source filename can reveal personal details.
  form.set('file', blob, 'recording.' + ext)
  return { model, form }
}

export async function readTranscription(res: Response) {
  const raw = JSON.parse(new TextDecoder().decode(await boundedBytes(res, 256 * 1024)))
  const text = asRecord(raw).text
  if (typeof text !== 'string' || !text.trim()) throw new Error('未识别到语音')
  return redactCredentials(text.trim())
}

export function prepareSpeech(input: string, options: SpeechOptions) {
  if (!input.trim() || Array.from(input).length > 4096) throw new Error('朗读内容为空或过长')
  const { voice = 'alloy', format = 'mp3', speed, fallbacks } = options
  const model = audioModel(options.model ?? 'tts-1')
  if (
    !/^[a-zA-Z0-9_-]{1,48}$/.test(voice) ||
    redactCredentials(voice) !== voice ||
    !Object.hasOwn(speechMimes, format) ||
    (speed !== undefined && (!Number.isFinite(speed) || speed < 0.25 || speed > 4))
  )
    throw new Error('语音参数无效')
  const body = JSON.stringify({
    model,
    voice,
    input: redactCredentials(input),
    response_format: format,
    speed,
  })
  return { model, format, body, fallbacks }
}

export async function readSpeech(res: Response, format: SpeechFormat) {
  if (!speechTypes[format].test(res.headers.get('content-type') ?? '')) {
    void res.body?.cancel().catch(() => undefined)
    throw new Error('网关未返回 ' + format.toUpperCase() + ' 音频')
  }
  const bytes = await boundedBytes(res, 16 * 1024 * 1024)
  if (!bytes.length) throw new Error('网关未返回音频')
  return bytes
}
