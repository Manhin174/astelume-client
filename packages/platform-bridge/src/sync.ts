import {
  DEFAULT_GATEWAY,
  boundedBytes,
  decryptSync,
  encryptSync,
  maxEnvelopeBytes,
  mergeSync,
  networkPolicy,
  portableData,
  recordKey,
  reasoningLevels,
  safePreferenceLabel,
  safeReasoningWord,
  syncRecord,
  verifySyncSnapshot,
  type ConversationScope,
  type PortableAppearance,
  type SyncChoice,
  type SyncRecord,
  type SyncSnapshot,
  type SyncKind,
  type Transport,
} from '@astelume/core-sdk'
import {
  checkedSyncEndpoint,
  modelPreferenceKey,
  memoryPrefix,
  instructionsKey,
} from './sync-policy'
import type { Knowledge } from './capabilities'
import type { LocalDb, NativeHubSync, HubVaultResponse } from './types'
import { scopeKey } from './local-db'

const stale = '当前工作区已变化，请重新导入或拉取后核对'
const conflict = '同步端点版本冲突，请先拉取、合并后再推送'
const tooLarge = '本地存储不足，未完成全部导入。请保留同步包，释放空间后重试。'
const copyPrefix = 'astelume.sync.copy.v1:'
const stampKey = 'astelume.sync.index.v1'
const deviceKey = 'astelume.sync.device.v1'
type Stamp = Pick<SyncRecord, 'kind' | 'id' | 'revision' | 'updatedAt' | 'contentHash'>
type Ledger = Record<string, Stamp>
export interface SyncWorkspace {
  db: LocalDb
  knowledge: Knowledge
  storage: Storage
  account?: string | number
  scope: ConversationScope
  appearance: () => PortableAppearance
  setAppearance: (appearance: PortableAppearance) => boolean
}
const reasoningKey = 'astelume.reasoning.memory.v1'
function favoritesKey(ws: Pick<SyncWorkspace, 'scope' | 'account'>) {
  return (
    'astelume.workbench.v4.' +
    (ws.scope.source === 'demo' ? 'demo' : ws.scope.gateway + '#' + (ws.account ?? 'manual')) +
    '.stars'
  )
}
const standardLevels: ReadonlySet<string> = new Set(reasoningLevels)
function readPortablePreference(ws: SyncWorkspace, kind: 'favorites' | 'reasoning') {
  const raw = ws.storage.getItem(kind === 'favorites' ? favoritesKey(ws) : reasoningKey)
  if (raw === null) return null
  const value = JSON.parse(raw)
  if (kind === 'favorites') return { models: value }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(stale)
  const values = Object.entries(value)
    .flatMap(([model, level]) => {
      if (typeof level !== 'number' && (typeof level !== 'string' || !standardLevels.has(level)))
        return []
      return [{ model, level }]
    })
    .sort((a, b) => (a.model < b.model ? -1 : 1))
  return values.length ? { values } : null
}
export function applyPreference(
  ws: Pick<SyncWorkspace, 'scope' | 'account' | 'storage'>,
  kind: 'favorites' | 'reasoning',
  data: unknown,
) {
  const key = kind === 'favorites' ? favoritesKey(ws) : reasoningKey
  const safe = data === null ? null : portableData(kind, data)
  if (kind === 'favorites') {
    if (!safe) ws.storage.removeItem(key)
    else if ('models' in safe) ws.storage.setItem(key, JSON.stringify(safe.models))
    else throw new Error(stale)
    return
  }
  // Never transmit extension settings or erase those for unrelated local models.
  const local = JSON.parse(ws.storage.getItem(key) ?? '{}')
  if (!local || typeof local !== 'object' || Array.isArray(local)) throw new Error(stale)
  const preserved = Object.entries(local).filter(
    ([model, level]) =>
      safePreferenceLabel(model) && safeReasoningWord(level) && !standardLevels.has(level),
  )
  if (safe && !('values' in safe)) throw new Error(stale)
  const entries = [...preserved, ...(safe?.values ?? []).map(({ model, level }) => [model, level])]
  if (entries.length) ws.storage.setItem(key, JSON.stringify(Object.fromEntries(entries)))
  else ws.storage.removeItem(key)
}
export function syncDevice(storage: Storage) {
  const saved = storage.getItem(deviceKey)
  if (saved && /^[a-f0-9-]{36}$/.test(saved)) return saved
  const id = crypto.randomUUID()
  storage.setItem(deviceKey, id)
  return id
}
function ledger(storage: Storage): Ledger {
  const entries = JSON.parse(storage.getItem(stampKey) ?? '{}') as Ledger
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error(stale)
  return entries
}
type PreferenceScope = Pick<SyncWorkspace, 'scope' | 'account'>
function reviewScope(ws: PreferenceScope) {
  return JSON.stringify([scopeKey(ws.scope), favoritesKey(ws)])
}
async function scopePrefix(ws: PreferenceScope) {
  const prefix = async (input: string) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
    return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('') + ':'
  }
  return {
    conversation: await prefix(scopeKey(ws.scope)),
    favorites: await prefix(favoritesKey(ws)),
  }
}
function remember(
  storage: Storage,
  prefix: Awaited<ReturnType<typeof scopePrefix>>,
  rows: SyncRecord[],
) {
  const markers = ledger(storage)
  for (const { kind, id, revision, updatedAt, contentHash } of rows) {
    const key =
      (kind === 'conversation' || kind === 'favorites' ? prefix[kind] : '') +
      recordKey({ kind, id })
    markers[key] = { kind, id, revision, updatedAt, contentHash }
  }
  storage.setItem(stampKey, JSON.stringify(markers))
}
function favoriteCopies(ws: PreferenceScope) {
  return favoritesKey(ws) + '.sync.copy:'
}
export function preferenceCopies(storage: Storage, ws?: PreferenceScope) {
  const scoped = ws && favoriteCopies(ws)
  return Object.keys(storage)
    .filter((k) => k.startsWith(copyPrefix) || (scoped && k.startsWith(scoped)))
    .sort()
    .map((key) => {
      const local = !!scoped && key.startsWith(scoped)
      const [kind, id] = key.slice(local ? scoped.length : copyPrefix.length).split(':')
      if ((kind === 'favorites') !== local) throw new Error(stale)
      if (
        !id ||
        (kind !== 'appearance' &&
          kind !== 'model' &&
          kind !== 'favorites' &&
          kind !== 'reasoning' &&
          kind !== 'instructions')
      )
        throw new Error(stale)
      const data = portableData(kind, JSON.parse(storage.getItem(key) ?? 'null'))
      return { kind, id, data }
    })
}
export async function captureWorkspace(ws: SyncWorkspace, history: boolean): Promise<SyncSnapshot> {
  const prefix = await scopePrefix(ws)
  const markers = ledger(ws.storage)
  const records: SyncRecord[] = []
  const present = new Set<string>()
  async function add(kind: SyncKind, id: string, input: unknown, date?: number, revision = 1) {
    const key =
      (kind === 'conversation' || kind === 'favorites' ? prefix[kind] : '') +
      recordKey({ kind, id })
    const old = markers[key]
    const current = await syncRecord(kind, id, input)
    if (present.has(key)) throw new Error(stale)
    present.add(key)
    const unchanged = old?.contentHash === current.contentHash
    current.revision = unchanged ? old.revision : Math.max(revision, (old?.revision ?? 0) + 1)
    current.updatedAt = unchanged
      ? old.updatedAt
      : Math.max((old?.updatedAt ?? 0) + 1, date || Date.now())
    records.push(current)
  }
  const instructions = ws.storage.getItem(instructionsKey)
  if (instructions) await add('instructions', 'default', JSON.parse(instructions))
  for (const key of Object.keys(ws.storage)
    .filter((k) => k.startsWith(memoryPrefix))
    .sort()) {
    await add(
      'memory',
      key.slice(memoryPrefix.length),
      JSON.parse(ws.storage.getItem(key) ?? 'null'),
    )
  }
  const notes = ws.knowledge.list()
  const noteKeys = new Set(notes.map((n) => 'astelume.knowledge.v1:' + n.id))
  if (
    Object.keys(ws.storage).some(
      (key) => key.startsWith('astelume.knowledge.v1:') && !noteKeys.has(key),
    )
  )
    throw new Error('本地条目损坏，请先备份并修复后再同步')
  for (const item of notes) await add('knowledge', item.id, item)
  await add('appearance', 'default', ws.appearance())
  for (const kind of ['favorites', 'reasoning'] as const) {
    const value = readPortablePreference(ws, kind)
    if (value) await add(kind, 'default', value)
  }
  const model = ws.storage.getItem(modelPreferenceKey)
  if (model) await add('model', 'default', JSON.parse(model))
  for (const copy of preferenceCopies(ws.storage, ws))
    await add(copy.kind as SyncKind, copy.id, copy.data)
  if (history) {
    for (const c of await ws.db.listConversations()) {
      if (scopeKey(c) === scopeKey(ws.scope))
        await add('conversation', c.id, c, Date.parse(c.updatedAt), c.revision)
    }
  }
  // Only previously seen records in this scope can become tombstones. An
  // unchecked history box never produces deletions for skipped conversations.
  for (const [key, stamp] of Object.entries(markers)) {
    if (present.has(key)) continue
    if (
      ((stamp.kind === 'memory' ||
        stamp.kind === 'instructions' ||
        stamp.kind === 'knowledge' ||
        stamp.kind === 'model' ||
        stamp.kind === 'reasoning' ||
        (stamp.kind === 'appearance' && stamp.id !== 'default')) &&
        key === recordKey(stamp)) ||
      (stamp.kind === 'favorites' && key === prefix.favorites + recordKey(stamp)) ||
      (history && stamp.kind === 'conversation' && key === prefix.conversation + recordKey(stamp))
    ) {
      await add(stamp.kind, stamp.id, null)
    }
  }
  remember(ws.storage, prefix, records)
  return { records }
}
export interface SyncReview {
  local: SyncSnapshot
  incoming: SyncSnapshot
  history: boolean
  scope: string
}
export async function reviewSync(
  ws: SyncWorkspace,
  snapshot: SyncSnapshot,
  history: boolean,
): Promise<SyncReview> {
  const checked = await verifySyncSnapshot(snapshot)
  return {
    local: await captureWorkspace(ws, history),
    incoming: { records: checked.records.filter((r) => history || r.kind !== 'conversation') },
    history,
    scope: reviewScope(ws),
  }
}
async function applyRow(ws: SyncWorkspace, row: SyncRecord, prior?: SyncRecord) {
  const { id, kind, data } = row
  if (kind === 'memory' || (kind === 'instructions' && id === 'default')) {
    const key = kind === 'memory' ? memoryPrefix + id : instructionsKey
    const stored = ws.storage.getItem(key)
    if (stored !== null) {
      const local = await syncRecord(kind, id, JSON.parse(stored))
      if (local.contentHash !== prior?.contentHash || ws.storage.getItem(key) !== stored)
        throw new Error(stale)
    } else if (prior?.data) throw new Error(stale)
    if (data) ws.storage.setItem(key, JSON.stringify(data))
    else ws.storage.removeItem(key)
    return
  }
  if (kind === 'knowledge') {
    const current = ws.knowledge.list().find((n) => n.id === id)
    if (current) {
      if ((await syncRecord(kind, id, current)).contentHash !== prior?.contentHash)
        throw new Error(stale)
    } else if (prior?.data) throw new Error(stale)
    if (data) ws.knowledge.save({ id, ...data })
    else if (current) ws.knowledge.remove(id)
    return
  }
  if (kind === 'conversation') {
    const old = await ws.db.getConversation(id)
    if (old) {
      if (
        scopeKey(old) !== scopeKey(ws.scope) ||
        (await syncRecord(kind, id, old)).contentHash !== prior?.contentHash
      )
        throw new Error(stale)
    } else if (prior?.data) throw new Error(stale)
    if (!data) {
      if (old) await ws.db.deleteConversation(id, old.revision)
      return
    }
    const { messages, ...portable } = data
    const revision = old?.revision ?? 0
    await ws.db.applyChange({
      id,
      revision,
      replaceMessages: true,
      removed: [],
      metadata: {
        ...portable,
        ...ws.scope,
        id,
        revision,
        schemaVersion: 2,
        updatedAt: new Date(row.updatedAt).toISOString(),
      },
      upserts: messages.map((m) => ({ ...m, source: ws.scope.source })),
    })
    return
  }
  if (id === 'default' && (kind === 'reasoning' || kind === 'favorites')) {
    const local = readPortablePreference(ws, kind)
    if (local) {
      if ((await syncRecord(kind, id, local)).contentHash !== prior?.contentHash)
        throw new Error(stale)
    } else if (prior?.data) throw new Error(stale)
    applyPreference(ws, kind, data)
    return
  }
  if (id !== 'default') {
    const prefix = kind === 'favorites' ? favoriteCopies(ws) : copyPrefix
    if (data) ws.storage.setItem(prefix + recordKey(row), JSON.stringify(data))
    else ws.storage.removeItem(prefix + recordKey(row))
  } else if (kind === 'model') {
    if (data) ws.storage.setItem(modelPreferenceKey, JSON.stringify(data))
    else ws.storage.removeItem(modelPreferenceKey)
  } else if (kind === 'appearance' && data && !ws.setAppearance(data)) throw new Error(tooLarge)
}
export async function applySync(
  ws: SyncWorkspace,
  review: SyncReview,
  decisions: ReadonlyMap<string, SyncChoice>,
) {
  if (review.scope !== reviewScope(ws)) throw new Error(stale)
  const incoming = await verifySyncSnapshot(review.incoming)
  if (!review.history && incoming.records.some((r) => r.kind === 'conversation'))
    throw new Error(stale)
  const local = await verifySyncSnapshot(review.local)
  const result = mergeSync(local.records, incoming.records, decisions)
  if (result.conflicts.length) throw new Error('请逐条确认冲突')
  const current = await captureWorkspace(ws, review.history)
  const old = new Map(local.records.map((r) => [recordKey(r), r]))
  if (
    current.records.length !== old.size ||
    current.records.some((r) => {
      const reviewed = old.get(recordKey(r))
      return (
        reviewed?.contentHash !== r.contentHash ||
        reviewed.revision !== r.revision ||
        reviewed.updatedAt !== r.updatedAt
      )
    })
  )
    throw new Error(stale)
  // A globally unique history ID may belong to another local workspace.
  // Check before applying any unrelated preference or document.
  const changes = result.records.filter(
    (row) => row.contentHash !== old.get(recordKey(row))?.contentHash,
  )
  if (changes.some((row) => row.kind === 'conversation')) {
    const foreign = new Set(
      (await ws.db.listConversations())
        .filter((c) => scopeKey(c) !== scopeKey(ws.scope))
        .map((c) => c.id),
    )
    if (changes.some((row) => row.kind === 'conversation' && foreign.has(row.id)))
      throw new Error(stale)
  }
  let changed = 0
  try {
    for (const row of changes) {
      await applyRow(ws, row, old.get(recordKey(row)))
      changed++
    }
    remember(ws.storage, await scopePrefix(ws), result.records)
    return changed
  } catch (e) {
    if (changed)
      throw new Error(
        '已合并部分记录（' + changed + ' 项），其余写入或版本记录未完成。请保留同步包并重新核对。',
      )
    throw e
  }
}

function strongTag(response: Response) {
  const tag = response.headers.get('etag')
  if (!tag || !/^"[!#-~]{1,180}"$/.test(tag))
    throw new Error('同步端点未返回可读取的强 ETag，请检查 CORS 与并发控制')
  return tag
}
/** One user-entered endpoint and its independent session-only authorization.
 * An unknown snapshot is never overwritten. No URL or bearer persists. */
export class HttpsSync {
  private readonly endpoint: string
  private version?: string
  private seen = new Set<string>()
  constructor(
    endpoint: string,
    private readonly bearer: string,
    private send: Transport,
  ) {
    this.endpoint = checkedSyncEndpoint(endpoint)
    if (
      bearer.length > 2048 ||
      (bearer && !/^[A-Za-z0-9_~+./=-]+$/.test(bearer)) ||
      /^sk-|astsync_/i.test(bearer)
    )
      throw new Error('请提供专用同步授权值')
  }
  private async exchange(body?: string) {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (this.bearer) headers.Authorization = 'Bearer ' + this.bearer
    if (body) {
      headers['Content-Type'] = 'application/json'
      if (this.version) headers['If-Match'] = this.version
      else headers['If-None-Match'] = '*'
    }
    const res = await this.send(
      this.endpoint,
      {
        method: body ? 'PUT' : 'GET',
        headers,
        body,
        signal: AbortSignal.timeout(30000),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
      },
      networkPolicy('workspace-sync'),
    ).catch(() => {
      throw new Error('无法连接到自托管同步端点，请核对地址、TLS 与跨域授权')
    })
    if (!res.ok || res.redirected || (res.url && res.url !== this.endpoint)) {
      await res.body?.cancel().catch(() => undefined)
      if (res.status === 409 || res.status === 412) throw new Error(conflict)
      throw new Error('同步端点未接受请求 · HTTP ' + res.status)
    }
    return res
  }
  async pull(passphrase: string) {
    const res = await this.exchange()
    let tag: string
    try {
      tag = strongTag(res)
    } catch (e) {
      await res.body?.cancel().catch(() => undefined)
      throw e
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      await boundedBytes(res, maxEnvelopeBytes),
    )
    const snapshot = await decryptSync(text, passphrase)
    this.version = tag
    this.seen = new Set(snapshot.records.map(recordKey))
    return snapshot
  }
  async push(snapshot: SyncSnapshot, passphrase: string, deviceId: string) {
    const keys = new Set(snapshot.records.map(recordKey))
    if ([...this.seen].some((k) => !keys.has(k)))
      throw new Error('远端包含本次范围以外的数据，请勾选相同范围再拉取合并')
    const body = await encryptSync(snapshot, passphrase, deviceId)
    const response = await this.exchange(body)
    await response.body?.cancel().catch(() => undefined)
    this.version = strongTag(response)
    this.seen = keys
  }
}

export const scopedSyncToken = /^astsync_[A-Za-z0-9_-]{43}$/
const accountVault = '/hub-api/account/sync/vault'
const badCloud = '云端加密金库响应无效，请重新拉取'
const verifiedTag = /^"[a-f0-9]{64}"$/
export function hubWebAvailable() {
  return (
    typeof location !== 'undefined' &&
    location.origin === DEFAULT_GATEWAY &&
    location.pathname.startsWith('/client/')
  )
}
/** Dedicated fixed-origin transport. Web uses Hub cookies on the actual
 * first-party page only. Native credentials never return to JS. */
export class HubVault {
  private version?: string
  private seen = new Set<string>()
  constructor(private readonly native?: NativeHubSync) {}
  private async web(path: string, init: RequestInit) {
    if (!hubWebAvailable()) throw new Error('云端加密金库仅在官方同源工作台可用')
    const url = DEFAULT_GATEWAY + path
    const response = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      mode: 'same-origin',
      referrerPolicy: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    if (response.redirected || (response.url && response.url !== url)) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(badCloud)
    }
    return response
  }
  private async exchange(body?: string, remove = false): Promise<HubVaultResponse> {
    if (remove && (this.native || !this.version))
      throw new Error('云端加密金库需要先在网页验证当前版本')
    if (body && (body.length > maxEnvelopeBytes || !/^[\x20-\x7e]+$/.test(body)))
      throw new Error('同步数据过大或格式无效')
    if (this.native) return this.native.vault(body, body ? this.version : undefined)
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body || remove) {
      const session = await this.web('/hub-api/auth/session', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!session.ok) {
        await session.body?.cancel().catch(() => undefined)
        throw new Error('云端加密金库需要有效的统一账户登录')
      }
      const auth = JSON.parse(new TextDecoder().decode(await boundedBytes(session, 256 * 1024)))
      if (!auth?.user || typeof auth.csrf !== 'string' || !/^[\x21-\x7e]{1,1024}$/.test(auth.csrf))
        throw new Error('云端加密金库需要有效的统一账户登录')
      headers['Idempotency-Key'] = crypto.randomUUID()
      headers['X-CSRF-Token'] = auth.csrf
      if (body) headers['Content-Type'] = 'application/json'
      if (this.version) headers['If-Match'] = this.version
      else headers['If-None-Match'] = '*'
    }
    const response = await this.web(accountVault, {
      method: remove ? 'DELETE' : body ? 'PUT' : 'GET',
      body,
      headers,
    })
    const result: HubVaultResponse = { status: response.status, etag: response.headers.get('etag') }
    if (remove && response.status === 200) {
      const receipt = JSON.parse(new TextDecoder().decode(await boundedBytes(response, 4096)))
      if (receipt?.ok !== true) throw new Error(badCloud)
    } else if (!body && response.status === 200) {
      result.body = new TextDecoder('utf-8', { fatal: true }).decode(
        await boundedBytes(response, maxEnvelopeBytes),
      )
    } else await response.body?.cancel().catch(() => undefined)
    return result
  }
  async remove(confirmed: boolean) {
    if (!confirmed) throw new Error('云端加密金库删除操作需要明确确认')
    const result = await this.exchange(undefined, true)
    if (result.status === 412 || result.status === 409) throw new Error(conflict)
    if (result.status !== 200) throw new Error('云端加密金库未能确认删除，请重新拉取')
    this.version = undefined
    this.seen.clear()
  }
  private async check(result: HubVaultResponse, body?: string | null) {
    if (result.status === 412 || result.status === 409) throw new Error(conflict)
    if (result.status === 401 || result.status === 403)
      throw new Error('云端加密金库授权已失效，请重新登录或更新专用令牌')
    if (
      result.status !== 200 ||
      !result.etag ||
      !verifiedTag.test(result.etag) ||
      !body ||
      body.length > maxEnvelopeBytes
    )
      throw new Error(badCloud)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
    const tag =
      '"' +
      Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('') +
      '"'
    if (tag !== result.etag) throw new Error(badCloud)
    return tag
  }
  async pull(passphrase: string) {
    this.version = undefined
    const result = await this.exchange()
    if (result.status === 404) {
      this.seen.clear()
      return null
    }
    const tag = await this.check(result, result.body)
    const snapshot = await decryptSync(result.body!, passphrase)
    this.seen = new Set(snapshot.records.map(recordKey))
    this.version = tag
    return snapshot
  }
  async push(snapshot: SyncSnapshot, passphrase: string, deviceId: string) {
    const keys = new Set(snapshot.records.map(recordKey))
    if ([...this.seen].some((k) => !keys.has(k)))
      throw new Error('远端包含本次范围以外的数据，请勾选相同范围再拉取合并')
    const body = await encryptSync(snapshot, passphrase, deviceId)
    const result = await this.exchange(body)
    this.version = await this.check(result, body)
    this.seen = keys
  }
}
