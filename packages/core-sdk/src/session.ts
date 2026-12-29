import { activeToken } from './tokenStatus'
export { activeToken } from './tokenStatus'
import { cacheUsage } from './cache-usage'
import type { Transport, InferenceDispatch } from './api-client'
import {
  dedicatedConfig,
  type ToolIssue,
  dedicatedName,
  dedicatedPayload,
  type DedicatedKeyConfig,
} from './dedicated'
import type { ToolId } from './types'
import manifest from './tools.json'
import { isCautionGroup } from './pricing'
import { groupHeader } from './model-groups'
import { DEFAULT_GATEWAY, redactCredentials, redactSecrets, safePreferenceLabel } from './security'
import { asRecord } from './health'
import { networkPolicy } from './network-policy'
import { calendarDay, weekFrom } from './ledger'

export interface LogQuery {
  page?: number
  model?: string
  group?: string
  type?: number
}
export interface UsageLog {
  createdAt: number
  type: number
  model: string
  group: string
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  httpStatus: number | null
  status: '成功' | '失败' | '已计费' | '已退款' | '未提供'
  cautionGroup: boolean
  seconds: number | null
  amount: number | null
}
export interface LogPage {
  page: number
  total: number
  items: UsageLog[]
}

function logNumber(value: unknown) {
  const n = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

/** The gateway may encode "other" as JSON. Project scalar usage only, never return the object. */
export function usageDetails(row: Record<string, unknown>) {
  let metadata = row.other
  if (typeof metadata === 'string' && metadata.length <= 65536) {
    try {
      metadata = JSON.parse(metadata)
    } catch {
      metadata = null
    }
  }
  const extra = asRecord(metadata)
  function count(...values: unknown[]) {
    for (const v of values) {
      const n = logNumber(v)
      if (n !== null && Number.isSafeInteger(n)) return n
    }
    return null
  }
  const { cacheRead, cacheWrite } = cacheUsage(row, count, extra)
  const code = count(
    row.status_code,
    row.http_status,
    extra.status_code,
    extra.http_status,
    row.status,
  )
  const httpStatus = code !== null && code >= 100 && code <= 599 ? code : null
  const state = string(row.status ?? extra.status).toLowerCase()
  const status: UsageLog['status'] =
    row.type === 5 ||
    (httpStatus !== null && httpStatus >= 400) ||
    ['error', 'failed', 'failure'].includes(state)
      ? '失败'
      : row.type === 6
        ? '已退款'
        : (httpStatus !== null && httpStatus >= 200 && httpStatus < 300) ||
            ['success', 'ok', 'completed'].includes(state)
          ? '成功'
          : row.type === 2
            ? '已计费'
            : '未提供'
  return {
    input: count(row.prompt_tokens, row.input_tokens),
    output: count(row.completion_tokens, row.output_tokens),
    cacheRead,
    cacheWrite,
    seconds: logNumber(row.use_time),
    httpStatus,
    status,
    cautionGroup:
      isCautionGroup(string(row.group), logNumber(row.group_ratio)) ||
      isCautionGroup(string(row.group), logNumber(extra.group_ratio)),
  }
}

export interface SessionUser {
  id: number
  username: string
  display_name: string
  role: number
  quota: number
  used_quota: number
  group: string
}
export interface UserGroup {
  name: string
  desc: string
  ratio: number | null
}
export interface UserTokenSummary {
  isDedicated: boolean
  allow_ips: string
  auto_groups_mode: 'inherit' | 'custom'
  auto_groups: string[]
  cross_group_retry: boolean
  id: number
  name: string
  status: number
  group: string
  remain_quota: number
  used_quota: number
  unlimited_quota: boolean
  model_limits_enabled: boolean
  model_limits: string[]
  expired_time: number
  accessed_time: number
}
export interface SessionSnapshot {
  status: 'authenticated'
  user: SessionUser
  groups: UserGroup[]
  autoGroups: string[]
  models: string[]
  tokens: UserTokenSummary[]
  quotaPerUnit: number
}

const string = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const numeric = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0
const validId = (id: number) => Number.isSafeInteger(id) && id > 0
const list = (value: unknown) => [
  ...new Set((Array.isArray(value) ? value : string(value).split(',')).map(string).filter(Boolean)),
]

export function groupTokens(snapshot: SessionSnapshot, group: string) {
  return snapshot.tokens.filter((t) => t.group === group)
}
export function preferredToken(snapshot: SessionSnapshot, id?: number, group?: string) {
  const usable = snapshot.tokens.filter((t) => activeToken(t))
  return (
    usable.find((t) => t.id === id) ??
    usable.find((t) => t.group === group) ??
    usable.find((t) => t.isDedicated) ??
    usable[0]
  )
}
function parseUser(data: unknown): SessionUser {
  const r = asRecord(data)
  const id = numeric(r.id)
  if (!validId(id)) throw new Error('无效账号')
  return {
    id,
    username: string(r.username),
    display_name: string(r.display_name),
    group: string(r.group) || 'default',
    role: numeric(r.role),
    quota: numeric(r.quota),
    used_quota: numeric(r.used_quota),
  }
}
function parseGroups(data: unknown): UserGroup[] {
  const groups = new Map<string, UserGroup>()
  for (const [key, value] of Object.entries(Array.isArray(data) ? data : asRecord(data))) {
    const r = asRecord(value)
    const name = Array.isArray(data) ? string(r.name ?? r.group ?? r.key ?? value) : key
    const ratio = typeof r.ratio === 'number' || string(r.ratio) ? Number(r.ratio) : NaN
    if (name)
      groups.set(name, {
        name,
        desc: string(r.desc ?? r.description),
        ratio: Number.isFinite(ratio) ? ratio : null,
      })
  }
  return [...groups.values()]
}
// Strict projection: never forward a list row's key, user extras or the refresh envelope.
function parseToken(raw: unknown, fallback: string): UserTokenSummary {
  const t = asRecord(raw)
  return {
    isDedicated: false,
    allow_ips: string(t.allow_ips),
    auto_groups_mode: t.auto_groups_mode === 'custom' ? 'custom' : 'inherit',
    auto_groups: list(t.auto_groups),
    cross_group_retry: t.cross_group_retry !== false,
    id: numeric(t.id),
    name: string(t.name),
    status: numeric(t.status),
    group: string(t.group) || fallback,
    remain_quota: numeric(t.remain_quota),
    used_quota: numeric(t.used_quota),
    unlimited_quota: t.unlimited_quota === true,
    model_limits_enabled: t.model_limits_enabled === true,
    model_limits: list(t.model_limits),
    expired_time: numeric(t.expired_time),
    accessed_time: numeric(t.accessed_time),
  }
}
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const failed = () => new Error('中转站会话请求未完成')
const changed = () => new Error('中转站会话已变更')
function readKey(data: unknown) {
  const raw = string(typeof data === 'string' ? data : asRecord(data).key)
  if (!raw || raw.length > 4096 || /[\s*•\x00-\x1f]/.test(raw) || raw.includes('...'))
    throw failed()
  return raw.startsWith('sk-') ? raw : 'sk-' + raw
}
const policy = networkPolicy('gateway-account')
type Binding = number | ((userId: number) => number | undefined)
const refreshPath = '/api/user/auth/refresh'
const logoutPath = '/api/user/auth/logout'
const hubSessionPath = '/hub-api/auth/session'
const hubLogoutPath = '/hub-api/auth/logout'

export class GatewaySessionManager {
  #auth?: { token: string; sid: string; id: number }
  #epoch = 0
  #refresh?: Promise<boolean>
  #refreshController?: AbortController
  #refreshEpoch = 0
  #sync?: Promise<SessionSnapshot | null>
  #keys = new Map<number, string>()
  #issued = new Map<ToolId, { id: number; name: string; group: string; key: string }>()
  #reveals = new Map<number, Promise<string>>()
  #snapshot?: SessionSnapshot
  #selected?: number
  #writing = false
  #redeeming = false
  // A lagging list replica must not restore credentials just removed by a successful write.
  #revoked = new Set<number>()
  #disabling = new Set<number>()
  #signedOut = false
  #routing = Promise.resolve()
  #dispatching = false
  #order = new Map<number, { applied: string[]; preferred: string[] }>()

  constructor(
    private readonly transport: Transport,
    private readonly onClear: (resync: boolean) => void = () => {},
    private readonly lock: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
  ) {
    if (!transport.supportsSession) throw new Error('需要受信任的同源传输')
  }
  containsSecret(value: string) {
    return (
      !!(this.#auth && (value.includes(this.#auth.token) || value.includes(this.#auth.sid))) ||
      [...this.#keys.values()].some((key) => value.includes(key)) ||
      [...this.#issued.values()].some(({ key }) => value.includes(key))
    )
  }
  redact(value: string) {
    for (const secret of [
      this.#auth?.token,
      this.#auth?.sid,
      ...this.#keys.values(),
      ...[...this.#issued.values()].map((t) => t.key),
    ])
      if (secret) value = value.replaceAll(secret, '[已隐藏凭据]')
    return value
  }
  clear() {
    this.#epoch++
    // A late refresh may carry Set-Cookie even if we discard its response body.
    this.#refreshController?.abort()
    this.#refreshController = undefined
    this.#writing = false
    this.#redeeming = false
    this.#dispatching = false
    this.#routing = Promise.resolve()
    this.#order.clear()
    this.#revoked.clear()
    this.#disabling.clear()
    this.#auth = this.#snapshot = this.#selected = this.#sync = undefined
    this.#keys.clear()
    this.#issued.clear()
    this.#reveals.clear()
  }
  private invalidate(resync: boolean) {
    this.clear()
    this.onClear(resync)
  }
  // Browser events are supplied by the host so the SDK remains DOM-free.
  handleSessionEvent(event: unknown) {
    const { kind, sid } = asRecord(event)
    if (kind === 'signed_out') {
      this.#signedOut = true
      this.invalidate(false)
    } else if (kind === 'authenticated') {
      this.#signedOut = false
      if (!this.#auth || sid !== this.#auth.sid) this.invalidate(true)
    }
  }
  /** Both logouts bypass account() and its 401 refresh path. Only New API gets its SID. */
  async logout() {
    if (!this.#auth || this.#signedOut) return
    const response = this.request(logoutPath, { 'X-Auth-Session': this.#auth.sid }, 'POST')
    // Invalidate readers and queued requests before waiting for any network result.
    this.handleSessionEvent({ kind: 'signed_out' })
    // A missing or slow Hub must not hold up local invalidation or the primary result.
    void this.logoutHub(this.#epoch).catch(() => undefined)
    const res = await response
    if (
      !res.ok ||
      (res.status !== 204 && asRecord(await res.json().catch(() => null)).success !== true)
    )
      throw failed()
  }
  private async logoutHub(epoch: number) {
    // Hub uses its own cookie and CSRF challenge. Never forward a New API credential.
    const res = await this.request(hubSessionPath, {}, 'GET')
    if (!res.ok || res.redirected || (res.url && res.url !== DEFAULT_GATEWAY + hubSessionPath))
      return
    const { user, csrf } = asRecord(await res.json())
    const { id } = asRecord(user)
    if (
      !(typeof id === 'number'
        ? validId(id)
        : typeof id === 'string' && /^[a-z\d_-]{1,128}$/i.test(id) && !/^0+$/.test(id)) ||
      typeof csrf !== 'string' ||
      !/^[\x21-\x7e]{1,512}$/.test(csrf)
    )
      return
    // A new authentication signal while the challenge was pending supersedes this logout.
    if (!this.#signedOut || this.#epoch !== epoch) return
    await this.request(
      hubLogoutPath,
      { 'X-CSRF-Token': csrf, 'Idempotency-Key': crypto.randomUUID() },
      'POST',
      '{}',
    )
  }
  private check(epoch: number) {
    if (epoch !== this.#epoch) throw changed()
  }
  private async request(
    path: string,
    headers: Record<string, string>,
    method: string,
    body?: string,
  ) {
    const logout = method === 'POST' && (path === logoutPath || path === hubLogoutPath)
    const timeout = AbortSignal.timeout(
      path === hubLogoutPath || path === hubSessionPath ? 5000 : 15000,
    )
    const refresh =
      path === refreshPath ? (this.#refreshController = new AbortController()) : undefined
    return this.transport(
      DEFAULT_GATEWAY + path,
      {
        method,
        headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        body,
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        credentials: logout
          ? 'include'
          : (path === refreshPath && method === 'POST') ||
              (path === hubSessionPath && method === 'GET')
            ? 'same-origin'
            : 'omit',
        ...(logout && { keepalive: true }),
        signal: refresh ? AbortSignal.any([timeout, refresh.signal]) : timeout,
      },
      policy,
    ).catch(() => {
      throw failed()
    })
  }
  refresh(): Promise<boolean> {
    if (this.#signedOut) return Promise.resolve(false)
    if (this.#refresh) {
      if (this.#refreshEpoch === this.#epoch) return this.#refresh
      const epoch = this.#epoch
      return this.#refresh
        .catch(() => false)
        .then(() => {
          this.check(epoch)
          return this.refresh()
        })
    }
    this.#refreshEpoch = this.#epoch
    const run = this.performRefresh(this.#epoch).finally(() => {
      this.#refreshController = undefined
      this.#refresh = undefined
    })
    this.#refresh = run
    return run
  }
  private async performRefresh(epoch: number) {
    let sid = this.#auth?.sid
    let mismatch = false
    const backoff = [120, 300, 600]
    for (;;) {
      this.check(epoch)
      const res = await this.request(refreshPath, sid ? { 'X-Auth-Session': sid } : {}, 'POST')
      this.check(epoch)
      if (res.status === 401) {
        this.invalidate(false)
        return false
      }
      const body = asRecord(await res.json().catch(() => null))
      this.check(epoch)
      if (res.status === 409 && body.code === 'AUTH_REFRESH_RACE' && backoff.length) {
        await delay(backoff.shift()!)
        continue
      }
      if (res.status === 409 && body.code === 'AUTH_SESSION_MISMATCH' && !mismatch) {
        mismatch = true
        sid = undefined
        if (this.#auth) {
          this.invalidate(true)
          epoch = this.#refreshEpoch = this.#epoch
        }
        continue
      }
      if (!res.ok || body.success !== true) throw failed()
      const data = asRecord(body.data)
      const token = string(data.access_token)
      const nextSid = string(asRecord(data.session).sid)
      const { id } = parseUser(data.user)
      if (!token || !nextSid) throw failed()
      if (this.#auth && (this.#auth.id !== id || nextSid !== this.#auth.sid)) {
        this.invalidate(true)
        this.#refreshEpoch = this.#epoch
      }
      this.#auth = { token, sid: nextSid, id }
      return true
    }
  }
  private async account(
    path: string,
    epoch: number,
    options: { revealId?: number; method?: 'POST' | 'PUT' | 'DELETE'; body?: string } = {},
  ) {
    const { revealId, method, body: payload } = options
    for (let attempt = 0; attempt < 2; attempt++) {
      this.check(epoch)
      const auth = this.#auth
      if (!auth) throw changed()
      if (revealId !== undefined && !this.selected(revealId)) throw changed()
      const res = await this.request(
        path,
        { Authorization: 'Bearer ' + auth.token },
        method ?? 'GET',
        payload,
      )
      this.check(epoch)
      if (res.status === 401) {
        if (auth !== this.#auth) continue
        if (attempt) this.invalidate(false)
        else await this.refresh()
        continue
      }
      if (res.status === 404 && path === '/api/token/auto-groups') return []
      if (!res.ok) throw failed()
      const body = asRecord(await res.json().catch(() => null))
      this.check(epoch)
      if (method && !revealId) {
        if (body.success !== true) throw failed()
        return body.data
      }
      if (path === '/api/token/auto-groups' && body.data == null) return []
      if (body.success === false || body.data == null) throw failed()
      return body.data
    }
    throw failed()
  }
  async usageWeek(today = new Date()) {
    if (!this.#snapshot) throw changed()
    const unit = this.#snapshot.quotaPerUnit
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)
    const query = new URLSearchParams({
      start_timestamp: String(Math.floor(start.getTime() / 1000)),
      end_timestamp: String(Math.floor(today.getTime() / 1000)),
      default_time: 'day',
    })
    const data = await this.account('/api/data/self?' + query, this.#epoch)
    if (!Array.isArray(data)) throw failed()
    const totals = new Map<string, { quota: number; tokens: number }>()
    for (const raw of data) {
      const row = asRecord(raw)
      if (!numeric(row.created_at)) throw failed()
      const day = calendarDay(new Date(numeric(row.created_at) * 1000))
      const point = totals.get(day) ?? { quota: 0, tokens: 0 }
      point.quota += numeric(row.quota)
      point.tokens += numeric(row.token_used)
      totals.set(day, point)
    }
    return weekFrom(today, (day) => ({
      spend: (totals.get(day)?.quota ?? 0) / unit,
      tokens: totals.get(day)?.tokens ?? 0,
    }))
  }
  async usageLogs({ page = 1, model = '', group = '', type = 0 }: LogQuery = {}): Promise<LogPage> {
    if (!this.#snapshot) throw changed()
    const unit = this.#snapshot.quotaPerUnit
    if (!Number.isSafeInteger(page) || page < 1 || ![0, 1, 2, 3, 4, 5, 6].includes(type))
      throw failed()
    const unsafe = (v: string) =>
      this.containsSecret(v) ||
      redactCredentials(v) !== v ||
      /[\x00-\x1f]|(?:sk-|bearer\s)\S+/i.test(v)
    if ([model, group].some((v) => v.length > 256 || unsafe(v))) throw failed()
    const query = new URLSearchParams({
      p: String(page),
      page_size: '20',
      model_name: model.trim(),
      group: group.trim(),
      type: String(type),
    })
    const data = asRecord(await this.account('/api/log/self?' + query, this.#epoch))
    if (!Array.isArray(data.items)) throw failed()
    // Never retain token names, prompts, server text, IPs or arbitrary metadata.
    const label = (v: unknown) => {
      const name = string(v)
      return name && (unsafe(name) || !safePreferenceLabel(name)) ? '已脱敏' : name
    }
    const items = data.items.slice(0, 20).map((raw) => {
      const row = asRecord(raw)
      const quota = logNumber(row.quota)
      return {
        createdAt: numeric(row.created_at) * 1000,
        type: numeric(row.type),
        model: label(row.model_name),
        group: label(row.group),
        ...usageDetails(row),
        amount: quota === null ? null : quota / unit,
      }
    })
    return { page, total: Math.max(0, numeric(data.total)), items }
  }
  async redeem(code: string) {
    const auth = this.#auth
    const epoch = this.#epoch
    if (!auth || !this.#snapshot) throw changed()
    const unit = this.#snapshot.quotaPerUnit
    code = code.trim()
    if (!code || code.length > 256 || this.containsSecret(code) || this.#redeeming) throw failed()
    this.#redeeming = true
    try {
      // A 401, network failure or lost response must never replay a payment.
      const response = this.request(
        '/api/user/topup',
        { Authorization: 'Bearer ' + auth.token },
        'POST',
        JSON.stringify({ key: code }),
      )
      code = ''
      const res = await response
      if (!res.ok) throw failed()
      const body = asRecord(await res.json().catch(() => null))
      this.check(epoch)
      if (body.success !== true) throw failed()
      return typeof body.data === 'number' ? numeric(body.data) / unit : null
    } finally {
      if (epoch === this.#epoch) this.#redeeming = false
    }
  }
  private async tokenRows(epoch: number, forCreation = false) {
    const rows: unknown[] = []
    for (let page = 1; rows.length < 500; page++) {
      const data = await this.account('/api/token/?p=' + page + '&size=100', epoch)
      const { items, total } = asRecord(data)
      const batch = Array.isArray(data) ? data : items
      if (!Array.isArray(batch)) throw failed()
      if (
        forCreation &&
        (rows.length + batch.length > 500 || (rows.length + batch.length === 500 && total !== 500))
      )
        throw failed()
      rows.push(...batch.slice(0, 500 - rows.length))
      if (!batch.length || (typeof total === 'number' ? rows.length >= total : batch.length < 100))
        break
    }
    return rows
  }
  syncAccount(
    dedicatedId: Binding | undefined = this.#snapshot?.tokens.find((t) => t.isDedicated)?.id,
  ): Promise<SessionSnapshot | null> {
    if (this.#writing) return Promise.reject(changed())
    if (this.#dispatching) {
      const epoch = this.#epoch
      return this.#routing.then(() => {
        this.check(epoch)
        return this.syncAccount(dedicatedId)
      })
    }
    if (this.#sync) return this.#sync
    const run = this.load(this.#epoch, dedicatedId).finally(() => {
      if (this.#sync === run) this.#sync = undefined
    })
    this.#sync = run
    return run
  }
  private async load(
    epoch: number,
    binding?: Binding,
    created?: { name: string; group: string; known: Set<number> },
  ): Promise<SessionSnapshot | null> {
    if (!this.#auth && !(await this.refresh())) return null
    this.check(epoch)
    const [status, self, groups, models, rows, auto] = await Promise.all([
      this.account('/api/status', epoch),
      this.account('/api/user/self', epoch),
      this.account('/api/user/self/groups', epoch),
      this.account('/api/user/models', epoch),
      this.tokenRows(epoch),
      this.account('/api/token/auto-groups', epoch),
    ])
    this.check(epoch)
    const user = parseUser(self)
    if (this.#auth?.id !== user.id) {
      this.invalidate(false)
      throw changed()
    }
    const tokens = rows
      .map((r) => parseToken(r, user.group))
      .filter((t) => validId(t.id) && !this.#revoked.has(t.id))
    for (const t of tokens) {
      if (t.status !== 1) this.#disabling.delete(t.id)
      else if (this.#disabling.has(t.id)) t.status = 2
    }
    const dedicatedId = typeof binding === 'function' ? binding(user.id) : binding
    const bound = tokens.find((t) => t.id === dedicatedId)
    if (created) {
      const matches = tokens.filter(
        (t) =>
          !created.known.has(t.id) &&
          t.name === created.name &&
          t.group === created.group &&
          (!dedicatedId || t.id === dedicatedId),
      )
      if (matches.length !== 1) throw new Error('请在控制台核对新增密钥')
      matches[0]!.isDedicated = true
    } else {
      // A disabled or expired dedicated key is still bound. Do not duplicate it.
      const dedicated =
        bound ??
        tokens.find((t) => t.name === dedicatedName && activeToken(t)) ??
        tokens.find((t) => t.name === dedicatedName)
      if (dedicated) dedicated.isDedicated = true
    }
    const allowed = parseGroups(groups)
    const eligible = (g: string) => allowed.some((row) => row.name === g) || g === user.group
    const autoData = asRecord(auto)
    const autoGroups = parseGroups(
      autoData.groups ?? autoData.auto_groups ?? autoData.items ?? auto,
    )
      .map((g) => g.name)
      .filter((name) => name !== 'auto' && eligible(name))
    const unit = numeric(asRecord(status).quota_per_unit)
    for (const id of this.#keys.keys())
      if (!tokens.some((t) => t.id === id && activeToken(t))) this.#keys.delete(id)
    for (const [tool, receipt] of this.#issued) {
      if (
        !tokens.some(
          (t) =>
            activeToken(t) &&
            t.id === receipt.id &&
            t.name === receipt.name &&
            t.group === receipt.group &&
            !t.isDedicated,
        )
      )
        this.#issued.delete(tool)
    }
    // A token row may contain a stale group or an echoed credential. Only
    // account-authorized routes can influence the picker or a subsequent PUT.
    const projection = JSON.stringify({ user, allowed, tokens, models: list(models) })
    if (this.containsSecret(projection) || redactCredentials(projection) !== projection)
      throw failed()
    this.#snapshot = {
      status: 'authenticated',
      user,
      tokens,
      groups: allowed,
      autoGroups,
      models: list(models),
      quotaPerUnit: unit > 0 ? unit : 500000,
    }
    return this.#snapshot
  }

  /** Called under the same origin lock as Workbench writes. Never bind this new
   * credential to the active inference lane or reveal an existing account key. */
  async createToolToken(input: ToolIssue) {
    const account = this.#snapshot,
      epoch = this.#epoch
    const { tool, name, group, quotaUsd, confirmed } = input
    if (
      !account ||
      this.#writing ||
      this.#dispatching ||
      this.#sync ||
      confirmed !== true ||
      !manifest.integrations.some((row) => row.id === tool) ||
      name.trim() === dedicatedName
    )
      throw changed()
    const payload = dedicatedPayload(
      {
        ...dedicatedConfig(account),
        name,
        group,
        unlimitedQuota: !quotaUsd.trim(),
        quotaUsd,
        crossGroupRetry: false,
      },
      account,
    )
    const body = JSON.stringify(payload)
    if (this.containsSecret(body) || redactSecrets(body) !== body) throw failed()
    this.#writing = true
    try {
      const rows = (await this.tokenRows(epoch, true)).map((row) =>
        parseToken(row, account.user.group),
      )
      this.check(epoch)
      // A duplicate name after an ambiguous write must be resolved by the user.
      const previous = [...rows, ...account.tokens]
      if (
        rows.length >= 500 ||
        previous.some((row) => row.name === payload.name || !validId(row.id))
      )
        throw changed()
      const known = new Set(previous.map((t) => t.id))
      const result = await this.account('/api/token/', epoch, { method: 'POST', body })
      const receipt = asRecord(result).id ?? (typeof result === 'number' ? result : undefined)
      if (receipt !== undefined && (!validId(numeric(receipt)) || known.has(numeric(receipt))))
        throw failed()
      const snapshot = await this.load(epoch, account.tokens.find((t) => t.isDedicated)?.id)
      this.check(epoch)
      if (!snapshot) throw changed()
      const candidates = snapshot.tokens.filter(
        (t) => t.name === payload.name && t.group === group && !known.has(t.id),
      )
      const created = candidates[0]
      if (
        candidates.length !== 1 ||
        !created ||
        !activeToken(created) ||
        created.isDedicated ||
        (receipt !== undefined && numeric(receipt) !== created.id) ||
        created.unlimited_quota !== payload.unlimited_quota ||
        (!payload.unlimited_quota && created.remain_quota !== payload.remain_quota)
      )
        throw failed()
      // Only this POST receipt, after verified readback, can authorize this one reveal.
      const data = await this.account('/api/token/' + created.id + '/key', epoch, {
        method: 'POST',
      })
      this.check(epoch)
      const key = readKey(data)
      if (this.containsSecret(key) || JSON.stringify(snapshot).includes(key)) throw failed()
      this.#issued.set(tool, { id: created.id, name: created.name, group, key })
      return snapshot
    } finally {
      if (epoch === this.#epoch) this.#writing = false
    }
  }
  issuedTool(tool: ToolId) {
    const row = this.#issued.get(tool)
    if (!row) return
    const { id, group, name } = row
    const epoch = this.#epoch
    return {
      id,
      group,
      name,
      read: () => {
        const current = this.#issued.get(tool)
        return epoch === this.#epoch && current?.id === id ? current.key : undefined
      },
    }
  }
  createDedicatedToken(config: DedicatedKeyConfig) {
    return this.writeDedicated({ kind: 'create', config })
  }
  updateDedicatedToken(id: number, config: DedicatedKeyConfig) {
    return this.writeDedicated({ kind: 'edit', id, config })
  }
  toggleDedicatedToken(id: number, enabled: boolean) {
    return this.writeDedicated({ kind: 'toggle', id, enabled })
  }
  revokeDedicatedToken(id: number) {
    return this.writeDedicated({ kind: 'revoke', id })
  }
  private async writeDedicated(
    action:
      | { kind: 'create'; config: DedicatedKeyConfig }
      | { kind: 'edit'; id: number; config: DedicatedKeyConfig }
      | { kind: 'toggle'; id: number; enabled: boolean }
      | { kind: 'revoke'; id: number },
  ): Promise<SessionSnapshot> {
    const account = this.#snapshot
    const epoch = this.#epoch
    if (!account || this.#writing || this.#sync || this.#dispatching) throw changed()
    const bound = account.tokens.find((t) => t.isDedicated)
    if (action.kind === 'create' ? !!bound : !bound || bound.id !== action.id) throw changed()
    this.#writing = true
    try {
      let id = bound?.id
      let created
      if (action.kind === 'create' || action.kind === 'edit') {
        const payload = dedicatedPayload(action.config, account, bound)
        if (action.kind === 'create') {
          // The caller holds the cross-tab lock. An intervening creation,
          // including a custom-named key, must be reconciled before another POST.
          const known = new Set(account.tokens.map((t) => t.id))
          const fresh = (await this.tokenRows(epoch, true)).map((row) =>
            parseToken(row, account.user.group),
          )
          this.check(epoch)
          if (
            fresh.some(
              (t) => !this.#revoked.has(t.id) && (!known.has(t.id) || t.name === dedicatedName),
            )
          )
            throw changed()
        }
        const body = JSON.stringify({ ...payload, id })
        if (
          this.containsSecret(body) ||
          redactCredentials(body) !== body ||
          redactSecrets(payload.name) !== payload.name
        )
          throw failed()
        const result = await this.account('/api/token/', epoch, {
          method: action.kind === 'create' ? 'POST' : 'PUT',
          body,
        })
        if (action.kind === 'create') {
          const returned = numeric(asRecord(result).id ?? result)
          id = validId(returned) ? returned : undefined
          created = {
            name: payload.name,
            group: payload.group,
            known: new Set(account.tokens.map((t) => t.id)),
          }
        }
      } else {
        if (action.kind === 'toggle') {
          await this.account('/api/token/?status_only=true', epoch, {
            method: 'PUT',
            body: JSON.stringify({ id, status: action.enabled ? 1 : 2 }),
          })
        } else await this.account('/api/token/' + id + '/', epoch, { method: 'DELETE' })
        this.check(epoch)
        if (action.kind === 'revoke') this.#revoked.add(action.id)
        else if (action.enabled) this.#disabling.delete(action.id)
        else this.#disabling.add(action.id)
        if (action.kind === 'revoke' || !action.enabled) {
          // Remove the secret before the first metadata request, including in-flight reveals.
          this.#keys.delete(action.id)
          this.#reveals.delete(action.id)
          if (this.#selected === action.id) this.#selected = undefined
          this.#snapshot = {
            ...account,
            tokens:
              action.kind === 'revoke'
                ? account.tokens.filter((t) => t.id !== action.id)
                : account.tokens.map((t) => (t.id === action.id ? { ...t, status: 2 } : t)),
          }
          if (action.kind === 'revoke') id = undefined
        }
      }
      this.check(epoch)
      if (bound) this.#order.delete(bound.id)
      const data = await this.load(epoch, id, created)
      if (!data) throw changed()
      return data
    } finally {
      if (epoch === this.#epoch) this.#writing = false
    }
  }
  selectToken(id?: number) {
    this.#selected = id
  }
  /** Bind the dispatcher to this login and selection. Serialize only up to
   * receipt of inference headers, so response bodies can stream in parallel.
   * The host supplies a Web Lock to coordinate separate same-origin tabs. */
  dispatcher(id: number): InferenceDispatch {
    const epoch = this.#epoch
    return (target, send) => {
      const check = () => {
        this.check(epoch)
        target.signal?.throwIfAborted()
        if (this.#writing || !this.currentKey(id)) throw changed()
      }
      const run = async () => {
        check()
        if (this.#sync) await this.#sync
        check()
        const snapshot = this.#snapshot!
        const bound = snapshot.tokens.find((t) => t.id === id)!
        const model = target.model
        const group = target.group ?? (bound.isDedicated ? 'auto' : bound.group)
        groupHeader(group)
        const caution = (g: string) =>
          isCautionGroup(g, snapshot.groups.find((row) => row.name === g)?.ratio)
        if (caution(group)) throw new Error('所选分组有使用警示，请更换分组')
        if (!bound.isDedicated && group === 'auto') {
          const ordered =
            bound.auto_groups_mode === 'custom'
              ? bound.auto_groups
              : snapshot.autoGroups.length
                ? snapshot.autoGroups
                : snapshot.groups.map((g) => g.name)
          if (ordered.some(caution)) throw new Error('普通密钥可能进入警示分组，请检查绑定线路')
        }
        if (bound.model_limits_enabled && !bound.model_limits.includes(model)) throw changed()
        if (!bound.isDedicated) {
          if (group !== bound.group) throw new Error('普通密钥只能使用其绑定分组')
          return send()
        }
        this.#dispatching = true
        try {
          if (
            !snapshot.models.includes(model) ||
            this.containsSecret(group) ||
            redactSecrets(group) !== group
          )
            throw changed()
          const read = async () => {
            const rows = await this.tokenRows(epoch)
            check()
            const token = rows
              .map((row) => parseToken(row, snapshot.user.group))
              .find((t) => t.id === id)
            if (
              !token ||
              !activeToken(token) ||
              (token.model_limits_enabled && !token.model_limits.includes(model))
            )
              throw changed()
            return token
          }
          // Re-read within the lock. Another tab may have routed the key since the last poll.
          let token = await read()
          check()
          const config = dedicatedConfig(snapshot, token)
          const allowed = new Set([snapshot.user.group, ...snapshot.groups.map((g) => g.name)])
          if (group !== 'auto' && !allowed.has(group)) throw new Error('账号无权使用所选分组')
          allowed.delete('auto')
          const last = this.#order.get(id)
          const ordered =
            token.auto_groups_mode === 'custom'
              ? last && JSON.stringify(last.applied) === JSON.stringify(token.auto_groups)
                ? last.preferred
                : token.auto_groups
              : snapshot.autoGroups.length
                ? snapshot.autoGroups
                : [...allowed]
          const safeOrder = ordered.filter(
            (g) =>
              allowed.has(g) && !caution(g) && (!target.fallbacks || target.fallbacks.includes(g)),
          )
          if (group === 'auto') {
            config.group = 'auto'
            const constrain = [...allowed].some(caution)
            if (constrain && !safeOrder.length) throw new Error('没有安全的自动分组，请检查密钥')
            config.autoGroupsMode = constrain ? 'custom' : 'inherit'
            config.autoGroups = constrain ? safeOrder : []
          } else if (token.cross_group_retry) {
            config.group = 'auto'
            config.autoGroupsMode = 'custom'
            config.autoGroups = [group, ...safeOrder.filter((g) => g !== group)]
          } else {
            config.group = group
          }
          const payload = dedicatedPayload(config, snapshot, token)
          const matches = (t: UserTokenSummary) =>
            t.group === payload.group &&
            (payload.group !== 'auto' ||
              (t.auto_groups_mode === payload.auto_groups_mode &&
                (t.auto_groups_mode !== 'custom' ||
                  JSON.stringify(t.auto_groups) === JSON.stringify(payload.auto_groups)) &&
                t.cross_group_retry === payload.cross_group_retry))
          if (!matches(token)) {
            const body = JSON.stringify({
              ...payload,
              id,
              cross_group_retry: token.cross_group_retry,
            })
            if (this.containsSecret(body) || redactCredentials(body) !== body) throw failed()
            await this.account('/api/token/', epoch, { method: 'PUT', body })
            check()
            token = await read()
            if (!matches(token)) throw new Error('未能确认专用密钥分组，已取消本次推理')
          }
          if (config.group === 'auto' && config.autoGroupsMode === 'custom')
            this.#order.set(id, { applied: config.autoGroups, preferred: ordered })
          else this.#order.delete(id)
          this.#snapshot = {
            ...snapshot,
            tokens: snapshot.tokens.map((t) => (t.id === id ? { ...token, isDedicated: true } : t)),
          }
          check()
          return await send()
        } finally {
          if (epoch === this.#epoch) this.#dispatching = false
        }
      }
      const action = this.#routing.then(() => this.lock(run))
      this.#routing = action.then(
        () => undefined,
        () => undefined,
      )
      return action
    }
  }
  private selected(id: number) {
    return (
      this.#selected === id && this.#snapshot?.tokens.some((t) => t.id === id && activeToken(t))
    )
  }
  keyReader(id: number) {
    const epoch = this.#epoch
    return () => (epoch === this.#epoch ? this.currentKey(id) : undefined)
  }
  currentKey(id: number) {
    return this.selected(id) ? this.#keys.get(id) : undefined
  }
  async revealTokenKey(id: number): Promise<string> {
    if (!this.selected(id)) throw changed()
    const cached = this.#keys.get(id)
    if (cached) return cached
    const pending = this.#reveals.get(id)
    if (pending) return pending
    const epoch = this.#epoch
    const run = this.account('/api/token/' + id + '/key', epoch, { method: 'POST', revealId: id })
      .then((data) => {
        this.check(epoch)
        if (!this.selected(id) || this.#reveals.get(id) !== run) throw changed()
        const key = readKey(data)
        this.#keys.set(id, key)
        return key
      })
      .finally(() => {
        if (this.#reveals.get(id) === run) this.#reveals.delete(id)
      })
    this.#reveals.set(id, run)
    return run
  }
}
