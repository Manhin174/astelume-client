import { asRecord, serviceHealth } from './health'
import { gatewayExtensionsAllowed, inferenceBody } from './reasoning'
import { InferenceError } from './turns'
import { groupHeader } from './model-groups'
import { parsePricing } from './pricing'
import { pricingCache, type PricingCache } from './pricing-cache'
import { parseCatalog } from './catalog'
import { parseLedger } from './ledger'
import { boundedBytes } from './bounded'
import { DEFAULT_GATEWAY, normalizeBaseUrl } from './security'
import { networkPolicy, type NetworkPolicy, type NetworkPurpose } from './network-policy'
import type { ChatRequest, Ledger, NewKey, ProbeResult, StreamEvent } from './types'

export interface Transport {
  (url: string, init: RequestInit, policy: NetworkPolicy): Promise<Response>
  supportsSession?: boolean
}
export type InferenceDispatch = (
  target: Pick<ChatRequest, 'model' | 'group' | 'fallbacks' | 'signal'>,
  send: () => Promise<Response>,
) => Promise<Response>
export const speechMimes = { mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg' } as const
export type SpeechFormat = keyof typeof speechMimes
export type SpeechOptions = {
  model?: string
  voice?: string
  speed?: number
  format?: SpeechFormat
  fallbacks?: string[]
}
export const maxRecordingBytes = 20 * 1024 * 1024
export interface ClientOptions {
  baseUrl?: string
  apiKey?: string
  localAnonymous?: boolean
  active?: () => boolean
  sessionKey?: () => string | undefined
  dispatch?: InferenceDispatch
  accessToken?: () => string | undefined
  account?: { token: string; userId: string }
  transport?: Transport
  inferenceRoute?: Omit<NetworkPolicy, 'purpose'>
}

// A cold import can finish out of order even for identical URLs. Resolve
// concurrent readers from one promise so dispatchers observe the original
// lane order, without waiting for another lane's HTTP response or contents.
function sharedLoader<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined
  return () =>
    (pending ??= load().catch((error) => {
      pending = undefined
      throw error
    }))
}
const loadReader = sharedLoader(() => import('./stream-response'))
const loadTools = sharedLoader(() => import('./tool-loop'))

export class ApiClient {
  readonly baseUrl: string
  private readonly transport: Transport
  constructor(private readonly options: ClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_GATEWAY)
    this.transport =
      options.transport ??
      ((url, init, policy) => {
        if (policy.route !== 'direct') throw new Error('请使用支持指定路由的传输服务')
        return fetch(url, init)
      })
  }

  private async send(
    purpose: NetworkPurpose,
    path: string,
    auth: 'none' | 'key' | 'account',
    init: RequestInit = {},
    group?: string,
    audioFormat: SpeechFormat = 'mp3',
  ) {
    if (this.options.active && !this.options.active()) throw new Error('网关配置已切换')
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (purpose === 'gateway-inference' && group && group !== 'auto')
      headers['X-Astelume-Group'] = groupHeader(group)
    if (typeof init.body === 'string') headers['Content-Type'] = 'application/json'
    if (auth === 'key') {
      const key = (
        this.options.sessionKey ? this.sessionValue(this.options.sessionKey) : this.options.apiKey
      )?.trim()
      const local =
        this.options.localAnonymous &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(this.baseUrl).hostname)
      if (!key && !local) throw new Error('请先配置 API Key')
      if (key && path.startsWith('/v1beta/')) headers['x-goog-api-key'] = key
      else if (key && path === '/v1/messages') {
        headers['x-api-key'] = key
        headers['anthropic-version'] = '2023-06-01'
      } else if (key) headers.Authorization = 'Bearer ' + key
      if (path === '/v1/audio/speech') headers.Accept = speechMimes[audioFormat]
      else if (init.body && !['/v1/audio/transcriptions', '/v1/embeddings'].includes(path))
        headers.Accept = 'text/event-stream'
    }
    if (auth === 'account' && this.options.accessToken) {
      headers.Authorization = 'Bearer ' + this.sessionValue(this.options.accessToken)
    } else if (auth === 'account') {
      const account = this.options.account
      if (!account?.token || !/^\d+$/.test(account.userId))
        throw new Error('需要账号访问令牌与用户 ID')
      headers.Authorization = 'Bearer ' + account.token
      headers['New-Api-User'] = account.userId
    }
    const scoped = /astsync_[a-z0-9_-]{43}/i
    if (
      Object.values(headers).some((value) => /astsync_/i.test(value)) ||
      scoped.test(path) ||
      (typeof init.body === 'string' && scoped.test(init.body)) ||
      (typeof FormData !== 'undefined' &&
        init.body instanceof FormData &&
        Array.from(init.body.values()).some((v) => scoped.test(typeof v === 'string' ? v : v.name)))
    )
      throw new Error('专用同步令牌不能用于推理或账户请求')
    const inference = purpose === 'gateway-inference' ? this.options.inferenceRoute : undefined
    const policy = networkPolicy(purpose, inference?.route, inference?.outboundId)
    try {
      return await this.transport(
        this.baseUrl + path,
        {
          signal: AbortSignal.timeout(20000),
          ...init,
          headers,
          cache: 'no-store',
          redirect: 'error',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        },
        policy,
      )
    } catch (e) {
      if (
        purpose === 'gateway-inference' &&
        (init.signal?.reason?.name === 'TimeoutError' ||
          (e instanceof Error && /timeout|timed out/i.test(e.name + ' ' + e.message)))
      )
        throw new InferenceError('推理请求超时', 'timeout')
      if (init.signal?.aborted) throw new Error('请求已停止')
      throw new Error('网关未响应，请检查地址、网络与跨域设置')
    }
  }

  private sessionValue(read: () => string | undefined) {
    if (this.baseUrl !== DEFAULT_GATEWAY || !this.transport.supportsSession)
      throw new Error('仅支持同源会话')
    const value = read()
    if (!value) throw new Error('会话已失效')
    return value
  }

  private async json(path: string, account = false, init: RequestInit = {}) {
    const res = await this.send('gateway-account', path, account ? 'account' : 'none', init)
    if (!res.ok) throw new Error('网关请求失败 · HTTP ' + res.status)
    const data: unknown = await res.json().catch(() => {
      throw new Error('网关响应格式无效')
    })
    const r = asRecord(data)
    if (r.success === false) throw new Error('网关未接受请求，请检查权限与输入')
    return Object.hasOwn(r, 'data') ? r.data : data
  }

  status() {
    return this.json('/api/status').then(asRecord)
  }
  async pricing() {
    // Read the envelope intact. Group ratios and vendors are siblings of data.
    const res = await this.send('gateway-account', '/api/pricing', 'none')
    if (!res.ok) throw new Error('定价目录请求失败 · HTTP ' + res.status)
    return asRecord(await res.json())
  }
  async catalog(
    onDirectory?: (catalog: ReturnType<typeof parseCatalog>) => void,
    onPricingCache?: (data: PricingCache) => void,
  ) {
    const [raw, status] = await Promise.all([
      this.pricing().catch(() => null),
      this.status().catch(() => null),
    ])
    let catalog: ReturnType<typeof parseCatalog>
    try {
      catalog = parsePricing(raw, status)
    } catch {
      if (this.baseUrl === DEFAULT_GATEWAY) throw new Error('定价目录不可用')
      // Compatibility endpoints are confined to the explicitly chosen gateway.
      try {
        catalog = parseCatalog(await this.json('/astelume/live-model-directory'))
      } catch {
        const response = await this.send(
          'gateway-account',
          '/v1/models',
          this.options.apiKey ? 'key' : 'none',
        )
        if (!response.ok) throw new Error('兼容网关模型目录不可用')
        const rows = asRecord(await response.json()).data
        if (!Array.isArray(rows)) throw new Error('兼容网关模型目录无效')
        catalog = parseCatalog({
          models: rows.map((row) => ({
            id: asRecord(row).id,
            brand: asRecord(row).owned_by,
            protocols: ['openai-chat'],
          })),
        })
      }
    }
    if (onPricingCache) {
      const cache = pricingCache(raw, catalog)
      if (cache) onPricingCache(cache)
    }
    onDirectory?.(catalog)
    return catalog
  }
  async health() {
    return serviceHealth(await this.json('/astelume/service-status.json'))
  }
  async probe(): Promise<ProbeResult> {
    const start = Date.now()
    const check = async (path: string, auth: 'none' | 'key') => {
      try {
        const response = await this.send('diagnostic', path, auth, {
          signal: AbortSignal.timeout(10000),
        })
        const status = response.status
        if (!response.ok) {
          await response.body?.cancel()
          return status
        }
        const data = asRecord(await response.json())
        if (
          path === '/api/status'
            ? data.success === false || !Object.keys(data).length
            : !Array.isArray(data.data)
        )
          return null
        return status
      } catch {
        return null
      }
    }
    const [statusCode, modelsCode] = await Promise.all([
      check('/api/status', 'none'),
      this.options.apiKey ? check('/v1/models', 'key') : null,
    ])
    return {
      statusCode,
      modelsCode,
      latencyMs: Math.max(0, Date.now() - start),
      authenticated: this.options.apiKey
        ? modelsCode !== null && modelsCode >= 200 && modelsCode < 300
        : null,
    }
  }

  async embed(model: string, input: string[], signal?: AbortSignal): Promise<number[][]> {
    if (!model.trim() || input.length < 1 || input.length > 64)
      throw new Error('Embedding 输入无效')
    const stop = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000)
    const send = () =>
      this.send('gateway-inference', '/v1/embeddings', 'key', {
        method: 'POST',
        body: JSON.stringify({ model, input }),
        signal: stop,
      })
    const response = await (this.options.dispatch
      ? this.options.dispatch({ model, signal: stop, group: 'auto' }, send)
      : send())
    if (!response.ok) throw new Error('Embedding 服务不可用')
    const data = asRecord(
      JSON.parse(new TextDecoder().decode(await boundedBytes(response, 12 * 1024 * 1024))),
    ).data
    if (!Array.isArray(data) || data.length !== input.length) throw new Error('Embedding 数量不符')
    const sorted = data.map(asRecord).sort((a, b) => Number(a.index) - Number(b.index))
    let dimensions = 0
    return sorted.map(({ index, embedding }, i) => {
      if (
        index !== i ||
        !Array.isArray(embedding) ||
        !embedding.length ||
        embedding.length > 8192 ||
        !embedding.every(Number.isFinite) ||
        (dimensions && dimensions !== embedding.length)
      )
        throw new Error('Embedding 数据无效')
      dimensions = embedding.length
      return embedding as number[]
    })
  }

  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const body = inferenceBody(req, {
      protocols: [req.protocol],
      allowExtensions: gatewayExtensionsAllowed(this.baseUrl),
    })
    // Resolve the HTTP and SSE readers before a request can incur a charge.
    const { streamResponse } = await loadReader()
    const request = (path: string, init: RequestInit) =>
      this.send('gateway-inference', path, 'key', init, req.group)
    if (req.tools?.length) {
      const { toolLoop } = await loadTools()
      yield* toolLoop(req, body, (next, observer) =>
        streamResponse(req, next, request, this.options.dispatch, observer),
      )
      return
    }
    yield* streamResponse(req, body, request, this.options.dispatch)
  }

  private async audio(
    path: 'transcriptions' | 'speech',
    model: string,
    body: FormData | string,
    group: string | undefined,
    stop: AbortSignal,
    fallbacks?: string[],
    format?: SpeechFormat,
  ) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(90000)])
    signal.throwIfAborted()
    const send = () =>
      this.send(
        'gateway-inference',
        '/v1/audio/' + path,
        'key',
        { method: 'POST', body, signal },
        group,
        format,
      )
    const response = await (this.options.dispatch
      ? this.options.dispatch({ model, group, signal, fallbacks }, send)
      : send())
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error('语音请求失败 · HTTP ' + response.status)
    }
    return response
  }
  async transcribe(
    blob: Blob,
    group: string | undefined,
    signal: AbortSignal,
    options: Pick<SpeechOptions, 'model' | 'fallbacks'> = {},
  ) {
    const { prepareRecording, readTranscription } = await import('./audio')
    const { model, form } = prepareRecording(blob, options)
    return readTranscription(
      await this.audio('transcriptions', model, form, group, signal, options.fallbacks),
    )
  }
  async speech(
    input: string,
    group: string | undefined,
    signal: AbortSignal,
    options: SpeechOptions = {},
  ) {
    if (/astsync_[a-z0-9_-]{43}/i.test(input)) throw new Error('请先移除专用同步令牌')
    const { prepareSpeech, readSpeech } = await import('./audio')
    const { model, format, body, fallbacks } = prepareSpeech(input, options)
    return readSpeech(
      await this.audio('speech', model, body, group, signal, fallbacks, format),
      format,
    )
  }
  user() {
    return this.json('/api/user/self', true).then(asRecord)
  }
  private async pages(path: string) {
    const rows: unknown[] = []
    for (let page = 1; page <= 100; page++) {
      const result = await this.json(
        path + (path.includes('?') ? '&' : '?') + 'p=' + page + '&page_size=100',
        true,
      )
      const { items, total } = asRecord(result)
      const list = Array.isArray(result) ? result : items
      if (!Array.isArray(list)) throw new Error('账号数据格式无效')
      rows.push(...list)
      if (typeof total === 'number' ? rows.length >= total : list.length < 100) return rows
      if (!list.length) break
    }
    throw new Error('账号记录不完整')
  }
  tokens() {
    return this.pages('/api/token/')
  }
  logs(today = new Date()) {
    const start = new Date(today.getFullYear(), today.getMonth(), Math.min(1, today.getDate() - 6))
    return this.pages(
      '/api/log/self?type=2&start_timestamp=' +
        Math.floor(start.getTime() / 1000) +
        '&end_timestamp=' +
        Math.floor(today.getTime() / 1000),
    )
  }
  async ledger(): Promise<Ledger> {
    const today = new Date()
    const [user, keys, logs] = await Promise.all([
      this.user(),
      this.tokens(),
      this.logs(today).catch(() => null),
    ])
    return parseLedger(user, keys, logs, today)
  }
  async createToken(input: NewKey) {
    const data = asRecord(
      await this.json('/api/token/', true, {
        method: 'POST',
        body: JSON.stringify({
          name: input.name,
          group: input.group,
          remain_quota: input.quota ?? 0,
          unlimited_quota: input.quota === null,
          expired_time: input.expiresAt ? Math.floor(Date.parse(input.expiresAt) / 1000) : -1,
        }),
      }),
    )
    return {
      id:
        typeof data.id === 'number' && Number.isSafeInteger(data.id) ? String(data.id) : undefined,
      key:
        typeof data.key === 'string' &&
        data.key &&
        !/[•*\s]/.test(data.key) &&
        !data.key.includes('...')
          ? data.key
          : undefined,
    }
  }
  async getTokenSecret(id: string) {
    if (!/^\d+$/.test(id)) throw new Error('密钥编号无效')
    const { key } = asRecord(await this.json('/api/token/' + id + '/key', true, { method: 'POST' }))
    if (typeof key !== 'string' || !key || /[•*\s]/.test(key) || key.includes('...'))
      throw new Error('完整密钥不可用，请通过官网查看')
    return key.startsWith('sk-') ? key : 'sk-' + key
  }
  async setTokenEnabled(id: string, enabled: boolean) {
    if (!/^\d+$/.test(id)) throw new Error('密钥编号无效')
    await this.json('/api/token/?status_only=true', true, {
      method: 'PUT',
      body: JSON.stringify({ id: Number(id), status: enabled ? 1 : 2 }),
    })
  }
  async revokeToken(id: string) {
    if (!/^\d+$/.test(id)) throw new Error('密钥编号无效')
    await this.json('/api/token/' + id, true, { method: 'DELETE' })
  }
}
