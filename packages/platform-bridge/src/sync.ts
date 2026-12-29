import {
  boundedBytes,
  decryptSync,
  encryptSync,
  maxEnvelopeBytes,
  mergeSync,
  networkPolicy,
  portableData,
  recordKey,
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
import type { LocalDb } from './types'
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
  scope: ConversationScope
  appearance: () => PortableAppearance
  setAppearance: (appearance: PortableAppearance) => boolean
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
async function scopePrefix(scope: ConversationScope) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scopeKey(scope)))
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('') + ':'
}
function remember(storage: Storage, prefix: string, rows: SyncRecord[]) {
  const markers = ledger(storage)
  for (const { kind, id, revision, updatedAt, contentHash } of rows) {
    const key = (kind === 'conversation' ? prefix : '') + recordKey({ kind, id })
    markers[key] = { kind, id, revision, updatedAt, contentHash }
  }
  storage.setItem(stampKey, JSON.stringify(markers))
}
export function preferenceCopies(storage: Storage) {
  return Object.keys(storage)
    .filter((k) => k.startsWith(copyPrefix))
    .sort()
    .map((key) => {
      const [, kind, id] = key.split(':')
      if (!id || (kind !== 'appearance' && kind !== 'model' && kind !== 'instructions'))
        throw new Error(stale)
      const data = portableData(kind, JSON.parse(storage.getItem(key) ?? 'null'))
      return { kind, id, data }
    })
}
export async function captureWorkspace(ws: SyncWorkspace, history: boolean): Promise<SyncSnapshot> {
  const prefix = await scopePrefix(ws.scope)
  const markers = ledger(ws.storage)
  const records: SyncRecord[] = []
  const present = new Set<string>()
  async function add(kind: SyncKind, id: string, input: unknown, date?: number, revision = 1) {
    const key = (kind === 'conversation' ? prefix : '') + recordKey({ kind, id })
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
  const model = ws.storage.getItem(modelPreferenceKey)
  if (model) await add('model', 'default', JSON.parse(model))
  for (const copy of preferenceCopies(ws.storage))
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
        (stamp.kind === 'appearance' && stamp.id !== 'default')) &&
        key === recordKey(stamp)) ||
      (history && stamp.kind === 'conversation' && key === prefix + recordKey(stamp))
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
    scope: scopeKey(ws.scope),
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
  if (id !== 'default') {
    if (data) ws.storage.setItem(copyPrefix + recordKey(row), JSON.stringify(data))
    else ws.storage.removeItem(copyPrefix + recordKey(row))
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
  if (review.scope !== scopeKey(ws.scope)) throw new Error(stale)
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
    remember(ws.storage, await scopePrefix(ws.scope), result.records)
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
      /^sk-/i.test(bearer)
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
