import { boundedBytes } from './bounded'
import { flow, taskStates, type TaskState } from './task-state'
export { boundedBytes } from './bounded'
export { taskStates, pendingTask, type TaskState } from './task-state'
import { DEFAULT_GATEWAY, normalizeBaseUrl, redactSecrets } from './security'
import { persistentBody, type PersistentFormat } from './reasoning'
import { networkPolicy } from './network-policy'
import type { Transport, InferenceDispatch } from './api-client'
import { groupHeader } from './model-groups'

export type TaskSpec = { model: string; prompt: string } & (
  | { kind: 'persistent'; format: PersistentFormat; conversationId?: string }
  | {
      kind: 'image'
      size: '1024x1024' | '1536x1024' | '1024x1536'
      quality: 'low' | 'medium' | 'high' | 'auto'
    }
  | { kind: 'video'; size: '1280x720' | '720x1280'; seconds: 4 | 8 | 12 }
)
export type ImageCharge = { value: number; currency: 'CNY' | 'USD' }
export type TaskResult =
  | { type: 'text' | 'preview'; text: string }
  | {
      type: 'image'
      mime: 'image/png' | 'image/jpeg' | 'image/webp'
      base64: string
      seed?: number
      cost?: ImageCharge
    }
  | { type: 'video' }
export type TaskNotice =
  | 'submission_unknown'
  | 'rejected'
  | 'poll_failed'
  | 'cancel_unknown'
  | 'local_only'
  | 'unavailable'
export interface AsyncTask {
  id: string
  revision: number
  source: 'demo' | 'live'
  binding?: string
  spec: TaskSpec
  status: TaskState
  createdAt: number
  updatedAt: number
  expiresAt: number
  remoteId?: string
  progress?: number
  notice?: TaskNotice
  result?: TaskResult
  timeline: { status: TaskState; at: number }[]
}
export type TaskUpdate = Pick<AsyncTask, 'status' | 'remoteId' | 'progress' | 'result' | 'notice'>
const validId = (id: string) =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(id) && redactSecrets(id) === id
const exact = (v: object, keys: string[]) => Object.keys(v).every((k) => keys.includes(k))
export function checkSpec(spec: TaskSpec) {
  const keys = ['kind', 'model', 'prompt']
  const valid =
    spec.kind === 'persistent'
      ? exact(spec, [...keys, 'format', 'conversationId']) &&
        ['gateway', 'openai'].includes(spec.format) &&
        (spec.conversationId === undefined || validId(spec.conversationId))
      : spec.kind === 'image'
        ? exact(spec, [...keys, 'size', 'quality']) &&
          ['1024x1024', '1536x1024', '1024x1536'].includes(spec.size) &&
          ['low', 'medium', 'high', 'auto'].includes(spec.quality)
        : spec.kind === 'video' &&
          exact(spec, [...keys, 'size', 'seconds']) &&
          ['1280x720', '720x1280'].includes(spec.size) &&
          [4, 8, 12].includes(spec.seconds)
  if (
    !valid ||
    typeof spec.model !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,159}$/.test(spec.model) ||
    spec.model.includes('://') ||
    typeof spec.prompt !== 'string' ||
    !spec.prompt.trim() ||
    spec.prompt.length > 128000 ||
    spec.prompt.includes('\0') ||
    redactSecrets(spec.model) !== spec.model ||
    redactSecrets(spec.prompt) !== spec.prompt
  )
    throw new Error('请核对任务参数、长度或移除敏感内容')
}
// Leave time to retrieve responses whose provider-side deadline is 24h.
export const taskLifetime = 25 * 60 * 60 * 1000
const validDate = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000
export function newTask(spec: TaskSpec, binding?: string, at = Date.now()): AsyncTask {
  checkSpec(spec)
  if (
    !validDate(at + taskLifetime) ||
    at <= 0 ||
    (binding !== undefined && !/^[0-9a-f]{64}$/.test(binding))
  )
    throw new Error('任务时间或网关绑定无效')
  return {
    id: crypto.randomUUID(),
    revision: 1,
    spec: { ...spec },
    source: binding ? 'live' : 'demo',
    ...(binding ? { binding } : {}),
    status: 'queued',
    createdAt: at,
    updatedAt: at,
    expiresAt: at + taskLifetime,
    timeline: [{ status: 'queued', at }],
  }
}
export function transitionTask(job: AsyncTask, next: TaskUpdate, at = Date.now()): AsyncTask {
  if (
    !flow[job.status].includes(next.status) ||
    (job.remoteId && next.remoteId && job.remoteId !== next.remoteId)
  )
    throw new Error('不允许此任务状态变更')
  const updatedAt = Math.max(job.updatedAt, at)
  const status = next.status
  const step: AsyncTask = {
    ...job,
    status,
    updatedAt,
    revision: job.revision + 1,
    remoteId: job.remoteId ?? next.remoteId,
    progress: status === 'completed' ? 100 : (next.progress ?? job.progress),
    result: next.result,
    notice: next.notice,
    timeline: job.status === status ? job.timeline : [...job.timeline, { status, at: updatedAt }],
  }
  if (!validTask(step)) throw new Error('任务状态或结果无效')
  return step
}
const maxImage = 16 * 1024 * 1024
function validCharge(cost: ImageCharge) {
  return (
    exact(cost, ['currency', 'value']) &&
    (cost.currency === 'CNY' || cost.currency === 'USD') &&
    Number.isFinite(cost.value) &&
    cost.value >= 0
  )
}
function imageResult(data: unknown): Extract<TaskResult, { type: 'image' }> {
  if (
    typeof data !== 'string' ||
    data.length > maxImage ||
    data.length < 16 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
    btoa(atob(data.slice(-4))) !== data.slice(-4)
  )
    throw new Error('无效图像')
  const prefix = atob(data.slice(0, 16))
  const mime = prefix.startsWith('\x89PNG\r\n\x1a\n')
    ? 'image/png'
    : prefix.startsWith('\xff\xd8\xff')
      ? 'image/jpeg'
      : prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP'
        ? 'image/webp'
        : null
  if (!mime) throw new Error('仅支持 PNG、JPEG 和 WebP 图像')
  return { type: 'image', mime, base64: data }
}
export function validTask(input: unknown): input is AsyncTask {
  try {
    const task = input as AsyncTask
    checkSpec(task.spec)
    const { status, result, timeline } = task
    if (
      !exact(task, [
        'id',
        'revision',
        'source',
        'binding',
        'spec',
        'status',
        'createdAt',
        'updatedAt',
        'expiresAt',
        'remoteId',
        'progress',
        'notice',
        'result',
        'timeline',
      ]) ||
      !validId(task.id) ||
      !Number.isSafeInteger(task.revision) ||
      task.revision < 1 ||
      !taskStates.includes(status) ||
      (task.source === 'live'
        ? !/^[0-9a-f]{64}$/.test(task.binding ?? '')
        : task.source !== 'demo' || task.binding !== undefined) ||
      (task.remoteId !== undefined &&
        (!validId(task.remoteId) ||
          task.source !== 'live' ||
          status === 'queued' ||
          status === 'running')) ||
      (task.source === 'live' && status === 'polling' && !task.remoteId) ||
      (status === 'completed' && task.progress !== 100) ||
      (task.progress !== undefined &&
        (!Number.isInteger(task.progress) || task.progress < 0 || task.progress > 100)) ||
      (task.notice !== undefined &&
        ![
          'submission_unknown',
          'rejected',
          'poll_failed',
          'cancel_unknown',
          'local_only',
          'unavailable',
        ].includes(task.notice)) ||
      ![task.createdAt, task.updatedAt, task.expiresAt].every(validDate) ||
      task.expiresAt !== task.createdAt + taskLifetime ||
      !Array.isArray(timeline) ||
      timeline.length > 4 ||
      timeline.length > task.revision ||
      timeline[0]?.at !== task.createdAt ||
      timeline[0]?.status !== 'queued' ||
      timeline.at(-1)?.status !== status ||
      timeline.some(
        (e, i) =>
          !exact(e, ['status', 'at']) ||
          !validDate(e.at) ||
          e.at > task.updatedAt ||
          (i > 0 &&
            (timeline[i - 1]!.status === e.status ||
              timeline[i - 1]!.at > e.at ||
              !flow[timeline[i - 1]!.status].includes(e.status))),
      )
    )
      return false
    if (status !== 'completed') return result === undefined
    if (!result) return false
    if (result.type === 'video')
      return (
        exact(result, ['type']) &&
        task.spec.kind === 'video' &&
        task.source === 'live' &&
        !!task.remoteId
      )
    if (result.type === 'image')
      return (
        exact(result, ['type', 'mime', 'base64', 'seed', 'cost']) &&
        (result.seed === undefined || Number.isSafeInteger(result.seed)) &&
        (result.cost === undefined || validCharge(result.cost)) &&
        task.spec.kind === 'image' &&
        task.source === 'live' &&
        imageResult(result.base64).mime === result.mime
      )
    return (
      exact(result, ['type', 'text']) &&
      typeof result.text === 'string' &&
      result.text.length > 0 &&
      result.text.length <= 1_000_000 &&
      redactSecrets(result.text) === result.text &&
      (result.type === 'preview'
        ? task.source === 'demo' && task.spec.kind !== 'persistent'
        : result.type === 'text' && task.spec.kind === 'persistent')
    )
  } catch {
    return false
  }
}
export function checkTaskWrite(next: AsyncTask, old?: AsyncTask) {
  if (
    !validTask(next) ||
    next.revision !== (old?.revision ?? 0) + 1 ||
    (!old && next.status !== 'queued') ||
    (old &&
      (!validTask(old) ||
        !flow[old.status].includes(next.status) ||
        old.source !== next.source ||
        old.binding !== next.binding ||
        old.createdAt !== next.createdAt ||
        old.updatedAt > next.updatedAt ||
        old.id !== next.id ||
        JSON.stringify(old.spec) !== JSON.stringify(next.spec) ||
        (old.remoteId && old.remoteId !== next.remoteId) ||
        next.timeline.length !== old.timeline.length + Number(next.status !== old.status) ||
        old.timeline.some(
          (s, i) => s.at !== next.timeline[i]?.at || s.status !== next.timeline[i]?.status,
        )))
  )
    throw new Error('revision_conflict')
}

export function taskBody(spec: TaskSpec) {
  checkSpec(spec)
  const { model, prompt } = spec
  if (spec.kind === 'persistent')
    return persistentBody(model, prompt, spec.format, { protocols: ['openai-responses'] })
  if (spec.kind === 'image') return { model, prompt, size: spec.size, quality: spec.quality, n: 1 }
  return { model, prompt, size: spec.size, seconds: String(spec.seconds) }
}
export async function taskBinding(baseUrl: string, key: string) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(['astelume.task.v1', normalizeBaseUrl(baseUrl), key]),
  )
  try {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('')
  } finally {
    bytes.fill(0)
  }
}
export class TaskHttpError extends Error {
  constructor(readonly status: number) {
    super('异步网关请求失败 · HTTP ' + status)
  }
}
const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
function outputText(data: Record<string, unknown>) {
  const items = Array.isArray(data.output) ? data.output.map(asObject) : []
  const parts = items
    .filter((i) => i.type === 'message' && (!i.role || i.role === 'assistant'))
    .flatMap((i) => (Array.isArray(i.content) ? i.content.map(asObject) : []))
  const reply =
    typeof data.output_text === 'string'
      ? data.output_text
      : parts
          .filter((p) => p.type === 'output_text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n')
  if (!reply.trim() || reply.length > 1_000_000) throw new Error('没有可用的回答')
  return redactSecrets(reply)
}
// Persist only the original bytes and explicit numeric provider measurements.
// Do not retain arbitrary response metadata, URLs, headers or estimates.
function generatedImage(envelope: Record<string, unknown>, item = envelope) {
  const image = imageResult(item.b64_json)
  const seed = item.seed ?? envelope.seed
  if (typeof seed === 'number' && Number.isSafeInteger(seed)) image.seed = seed
  for (const source of [item, envelope]) {
    const currency =
      source.cost_cny != null ? 'CNY' : source.cost_usd != null ? 'USD' : source.currency
    const value = source.cost_cny ?? source.cost_usd ?? source.cost
    if (
      (currency === 'USD' || currency === 'CNY') &&
      typeof value === 'number' &&
      validCharge({ value, currency })
    ) {
      image.cost = { currency, value }
      break
    }
  }
  return image
}

export function parseTaskResponse(
  kind: TaskSpec['kind'],
  raw: unknown,
  expected?: string,
): TaskUpdate {
  const v = asObject(raw)
  const id = v.id ?? v.response_id ?? expected
  if (
    (id !== undefined && (typeof id !== 'string' || !validId(id))) ||
    (expected && expected !== id)
  )
    throw new Error('任务编号不匹配')
  const remoteId = typeof id === 'string' ? id : undefined
  if (
    kind === 'image' &&
    Array.isArray(v.data) &&
    (v.status === undefined || v.status === 'completed' || v.status === 'succeeded')
  ) {
    return { status: 'completed', remoteId, result: generatedImage(v, asObject(v.data[0])) }
  }
  if (!remoteId) throw new Error('缺少异步任务编号')
  const progress =
    typeof v.progress === 'number' && v.progress >= 0 && v.progress <= 100
      ? Math.floor(v.progress)
      : undefined
  switch (v.status) {
    case 'queued':
    case 'in_progress':
    case 'running':
    case 'pending':
    case 'processing':
      return { status: 'polling', remoteId, progress }
    case 'cancelled':
    case 'canceled':
      return { status: 'cancelled', remoteId }
    case 'expired':
      return { status: 'expired', remoteId }
    case 'failed':
    case 'incomplete':
      return { status: 'failed', remoteId, notice: 'rejected' }
    case 'completed':
    case 'succeeded':
      return {
        status: 'completed',
        remoteId,
        result:
          kind === 'video'
            ? { type: 'video' }
            : kind === 'persistent'
              ? { type: 'text', text: outputText(v) }
              : generatedImage(v),
      }
    default:
      throw new Error('未知的异步状态')
  }
}
const paths = { persistent: '/v1/responses', image: '/v1/images/generations', video: '/v1/videos' }
export class TaskGateway {
  readonly baseUrl: string
  constructor(
    baseUrl: string,
    private readonly credential: string | (() => string | undefined),
    private readonly send: Transport,
    private readonly dispatch?: InferenceDispatch,
    private readonly group?: string,
    private readonly fallbacks?: string[],
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl)
    if (
      typeof credential === 'function' &&
      (this.baseUrl !== DEFAULT_GATEWAY || !send.supportsSession)
    )
      throw new Error('仅支持同源会话')
    void this.key
  }
  private get key() {
    const key = typeof this.credential === 'function' ? this.credential() : this.credential
    if (!key || /[\s\0]/.test(key)) throw new Error('请先配置当前网关的推理密钥')
    return key
  }
  binding() {
    return taskBinding(this.baseUrl, this.key)
  }
  forGroup(group?: string, fallbacks?: string[]) {
    return new TaskGateway(
      this.baseUrl,
      this.credential,
      this.send,
      this.dispatch,
      group,
      fallbacks,
    )
  }
  checkSubmission(spec: TaskSpec) {
    checkSpec(spec)
    if (this.key.length >= 6 && (spec.model.includes(this.key) || spec.prompt.includes(this.key)))
      throw new Error('请移除消息中的推理凭据')
    if (
      spec.kind === 'persistent' &&
      spec.format !== 'openai' &&
      new URL(this.baseUrl).hostname === 'api.openai.com'
    )
      throw new Error('官方端点须显式使用 OpenAI 格式')
  }
  private async request(
    spec: TaskSpec,
    op: 'submit' | 'poll' | 'cancel' | 'content',
    id?: string,
    signal?: AbortSignal,
  ) {
    if (op === 'submit') this.checkSubmission(spec)
    if (op !== 'submit' && (!id || !validId(id))) throw new Error('任务编号无效')
    const url =
      this.baseUrl +
      paths[spec.kind] +
      (op === 'submit' ? '' : '/' + id) +
      (op === 'cancel' ? '/cancel' : op === 'content' ? '/content' : '')
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + this.key,
      Accept: op === 'content' ? 'video/mp4' : 'application/json',
    }
    let body: string | FormData | undefined
    if (op === 'submit') {
      if (this.group && this.group !== 'auto') headers['X-Astelume-Group'] = groupHeader(this.group)
      const value = taskBody(spec)
      if (spec.kind === 'video') {
        const fields = new FormData()
        for (const [name, v] of Object.entries(value)) fields.set(name, String(v))
        body = fields
      } else {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(value)
      }
    }
    const timeout = AbortSignal.timeout(op === 'submit' || op === 'content' ? 180000 : 30000)
    const send = () =>
      this.send(
        url,
        {
          method: op === 'submit' || op === 'cancel' ? 'POST' : 'GET',
          headers,
          body,
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        },
        networkPolicy('gateway-inference'),
      )
    const response = await (op === 'submit' && this.dispatch
      ? this.dispatch(
          { model: spec.model, group: this.group, fallbacks: this.fallbacks, signal },
          send,
        )
      : send())
    if (response.redirected || (response.url && response.url !== url)) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('拒绝网关跳转')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new TaskHttpError(response.status)
    }
    return response
  }
  async run(spec: TaskSpec, op: 'submit' | 'poll' | 'cancel', id?: string, signal?: AbortSignal) {
    checkSpec(spec)
    const res = await this.request(spec, op, id, signal)
    const raw = JSON.parse(
      new TextDecoder().decode(
        await boundedBytes(res, spec.kind === 'image' ? maxImage + 65536 : 4 * 1024 * 1024),
      ),
    ) as unknown
    const update = parseTaskResponse(spec.kind, raw, op === 'submit' ? undefined : id)
    if (this.key.length >= 6) {
      if (update.remoteId?.includes(this.key)) throw new Error('拒绝不安全的任务编号')
      if (update.result?.type === 'text')
        update.result.text = update.result.text.replaceAll(this.key, '[已隐藏密钥]')
    }
    return update
  }
  async video(spec: TaskSpec, id: string, signal?: AbortSignal) {
    if (spec.kind !== 'video') throw new Error('任务类型无效')
    const res = await this.request(spec, 'content', id, signal)
    if (res.headers.get('content-type')?.split(';')[0] !== 'video/mp4') {
      await res.body?.cancel().catch(() => undefined)
      throw new Error('仅允许 MP4 产物')
    }
    const bytes = await boundedBytes(res, 64 * 1024 * 1024)
    if (bytes.length < 12 || String.fromCharCode(...bytes.slice(4, 8)) !== 'ftyp')
      throw new Error('视频格式无效')
    return bytes
  }
}
