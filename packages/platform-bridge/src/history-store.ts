import type {
  ChatMessage,
  Conversation,
  ConversationMetadata,
  ConversationSummary,
  ConversationScope,
} from '@astelume/core-sdk'
import type { ConversationStore } from './types'
import {
  CONFLICT,
  checkChange,
  historyPage,
  scopeKey,
  schemaVersion,
  summary,
  upgradeRecord,
  validMessage,
  validMetadata,
} from './local-db'

type Header = ConversationMetadata & { scope: string; nextPosition: number }
type Row = { conversationId: string; id: string; position: number; payload: ChatMessage }
function header(value: unknown): value is Header {
  return (
    validMetadata(value) &&
    'scope' in value &&
    value.scope === scopeKey(value) &&
    'nextPosition' in value &&
    Number.isSafeInteger(value.nextPosition)
  )
}
function metadata({ scope: _scope, nextPosition: _position, ...data }: Header) {
  return data
}
function row(conversationId: string, payload: ChatMessage, position: number): Row {
  return { conversationId, id: payload.id, position, payload }
}
const range = (id: string) => IDBKeyRange.bound([id], [id, []])
const byRecent = (a: ConversationSummary, b: ConversationSummary) =>
  a.updatedAt === b.updatedAt
    ? a.id === b.id
      ? 0
      : a.id > b.id
        ? -1
        : 1
    : a.updatedAt > b.updatedAt
      ? -1
      : 1

export function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('astelume.client.v1', schemaVersion)
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result
      if (oldVersion === 0) {
        db.createObjectStore('vault')
        db.createObjectStore('conversations', { keyPath: 'id' })
      }
      // Versionchange is a single transaction, including the v1 cursor
      // migration. A v2 upgrade must not rewrite messages, vault or indexes.
      if (oldVersion < 3) {
        const jobs = db.createObjectStore('async_jobs', { keyPath: 'id' })
        jobs.createIndex('by_status', ['status', 'updatedAt', 'id'])
      }
      if (oldVersion >= 2) return
      const headers = request.transaction!.objectStore('conversations')
      headers.createIndex('recent', ['scope', 'updatedAt', 'id'], { unique: true })
      const messages = db.createObjectStore('messages', { keyPath: ['conversationId', 'id'] })
      messages.createIndex('sequence', ['conversationId', 'position'], { unique: true })
      const quarantine = db.createObjectStore('quarantine')
      const scan = headers.openCursor()
      scan.onsuccess = () => {
        const cursor = scan.result
        if (!cursor) return
        const data = upgradeRecord(cursor.value)
        // Keep the original bytes for recovery when a single row is malformed.
        if (!data || data.messages.length !== cursor.value.messages.length)
          quarantine.put(cursor.value, cursor.primaryKey)
        if (data) {
          const { messages: items, ...meta } = data
          cursor.update({ ...meta, scope: scopeKey(meta), nextPosition: items.length })
          items.forEach((item, i) => messages.add(row(meta.id, item, i)))
        } else cursor.delete()
        cursor.continue()
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
    // A blocked upgrade or a future version must never create a second, empty history.
    request.onblocked = () => reject(new Error('请先关闭旧版 Astelume 标签页再重试'))
    request.onerror = () =>
      request.error?.name === 'SecurityError'
        ? resolve(null)
        : reject(new Error('本地会话库升级失败，原记录已保留'))
  })
}
function request<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function transaction<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fn: (headers: IDBObjectStore, messages: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(['conversations', 'messages'], mode)
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(new Error('会话事务已回滚'))
  })
  try {
    const result = await fn(tx.objectStore('conversations'), tx.objectStore('messages'))
    await done
    return result
  } catch (err) {
    try {
      tx.abort()
    } catch {
      /* Already aborted by IndexedDB. */
    }
    await done.catch(() => undefined)
    throw err
  }
}
function indexed(db: IDBDatabase): ConversationStore {
  return {
    // Jump to the next scope in the existing compound index. Search never
    // needs to materialize the full archive or transfer inline attachments.
    listSearchScopes: () =>
      transaction(
        db,
        'readonly',
        (headers) =>
          new Promise<ConversationScope[]>((resolve, reject) => {
            const scopes: ConversationScope[] = []
            const scan = headers.index('recent').openCursor()
            scan.onerror = () => reject(scan.error)
            scan.onsuccess = () => {
              const c = scan.result
              if (!c) {
                resolve(scopes)
                return
              }
              if (!header(c.value)) {
                c.continue()
                return
              }
              const { scope, source, gateway } = c.value
              scopes.push({ source, gateway })
              c.continue([scope, []])
            }
          }),
      ),
    listConversationSummaries: (scope, cursor, limit) =>
      transaction(
        db,
        'readonly',
        (headers) =>
          new Promise((resolve, reject) => {
            const key = scopeKey(scope)
            const bounds = IDBKeyRange.bound(
              [key],
              cursor ? [key, cursor.updatedAt, cursor.id] : [key, []],
              false,
              true,
            )
            const scan = headers.index('recent').openCursor(bounds, 'prev')
            const items: ConversationSummary[] = []
            scan.onerror = () => reject(scan.error)
            scan.onsuccess = () => {
              const c = scan.result
              if (c && header(c.value)) items.push(summary(c.value))
              if (c && items.length <= limit) c.continue()
              else resolve(historyPage(items, limit))
            }
          }),
      ),
    countConversations: () => transaction(db, 'readonly', (headers) => request(headers.count())),
    getConversation: (id) =>
      transaction(db, 'readonly', async (headers, messages) => {
        const meta = await request(headers.get(id))
        if (!header(meta)) return
        const items: Row[] = await request(messages.index('sequence').getAll(range(id)))
        return {
          ...metadata(meta),
          messages: items
            .filter((r) => r && validMessage(r.payload) && r.id === r.payload.id)
            .map((r) => r.payload),
        }
      }),
    listConversations: () =>
      transaction(db, 'readonly', async (headers, messages) => {
        const [rows, items] = await Promise.all([
          request(headers.getAll()),
          request<Row[]>(messages.index('sequence').getAll()),
        ])
        const grouped = new Map<string, Conversation>()
        for (const value of rows)
          if (header(value)) grouped.set(value.id, { ...metadata(value), messages: [] })
        for (const item of items)
          if (item && validMessage(item.payload) && item.id === item.payload.id)
            grouped.get(item.conversationId)?.messages.push(item.payload)
        return [...grouped.values()].sort(byRecent)
      }),
    applyChange: (change) =>
      transaction(db, 'readwrite', async (headers, messages) => {
        const { id, removed, upserts } = change
        const old = await request(headers.get(id))
        if (old !== undefined && !header(old)) throw new Error('记录损坏，已保留原始记录')
        const meta = checkChange(change, old ? metadata(old) : undefined)
        if (change.replaceMessages) messages.delete(range(id))
        let nextPosition = change.replaceMessages ? 0 : (old?.nextPosition ?? 0)
        const existing = await Promise.all(
          upserts.map((m) => request<Row | undefined>(messages.get([id, m.id]))),
        )
        for (const key of removed) messages.delete([id, key])
        upserts.forEach((m, i) => messages.put(row(id, m, existing[i]?.position ?? nextPosition++)))
        headers.put({ ...meta, scope: scopeKey(meta), nextPosition })
        return meta.revision
      }),
    deleteConversation: (id, revision) =>
      transaction(db, 'readwrite', async (headers, messages) => {
        const old = await request(headers.get(id))
        if (!header(old) || old.revision !== revision) throw new Error(CONFLICT)
        headers.delete(id)
        messages.delete(range(id))
      }),
  }
}

// No IndexedDB: isolate records by conversation and serialize across tabs when Web Locks exists.
// The v1 key remains untouched. Tombstones prevent deleted imports from resurfacing.
function fallback(): ConversationStore {
  const prefix = 'astelume.conversation.v2:'
  const key = (id: string) => prefix + encodeURIComponent(id)
  function legacy() {
    const raw: unknown = JSON.parse(localStorage.getItem('astelume.conversations.v1') ?? '[]')
    if (!Array.isArray(raw)) throw new Error('历史数据格式无效')
    return raw.map(upgradeRecord).filter((v): v is Conversation => !!v)
  }
  const get = (id: string) => {
    const raw = localStorage.getItem(key(id))
    if (raw === null) return legacy().find((c) => c.id === id)
    try {
      return upgradeRecord(JSON.parse(raw))
    } catch {
      return undefined
    }
  }
  const list = () => {
    const ids = new Set(legacy().map((c) => c.id))
    for (const k of Object.keys(localStorage))
      if (k.startsWith(prefix)) ids.add(decodeURIComponent(k.slice(prefix.length)))
    return [...ids]
      .map(get)
      .filter((v): v is Conversation => !!v)
      .sort(byRecent)
  }
  async function lock<T>(fn: () => T): Promise<T> {
    if (globalThis.navigator?.locks) return navigator.locks.request(prefix, fn)
    return fn()
  }
  return {
    async listSearchScopes() {
      return [
        ...new Map(
          list().map((c) => [scopeKey(c), { source: c.source, gateway: c.gateway }]),
        ).values(),
      ]
    },
    async listConversationSummaries(scope, cursor, limit) {
      const items = list()
        .filter(
          (c) =>
            scopeKey(c) === scopeKey(scope) &&
            (!cursor ||
              c.updatedAt < cursor.updatedAt ||
              (c.updatedAt === cursor.updatedAt && c.id < cursor.id)),
        )
        .map(summary)
      return historyPage(items, limit)
    },
    listConversations: async () => list(),
    countConversations: async () => list().length,
    getConversation: async (id) => get(id),
    applyChange: (change) =>
      lock(() => {
        const prior = get(change.id)
        const meta = checkChange(change, prior)
        const messages = new Map(
          (change.replaceMessages ? [] : prior?.messages)?.map((m) => [m.id, m]),
        )
        for (const id of change.removed) messages.delete(id)
        for (const msg of change.upserts) messages.set(msg.id, msg)
        localStorage.setItem(
          key(change.id),
          JSON.stringify({ ...meta, messages: [...messages.values()] }),
        )
        return meta.revision
      }),
    deleteConversation: (id, revision) =>
      lock(() => {
        if (get(id)?.revision !== revision) throw new Error(CONFLICT)
        if (legacy().some((c) => c.id === id)) localStorage.setItem(key(id), 'null')
        else localStorage.removeItem(key(id))
      }),
  }
}

export function historyStore(database: Promise<IDBDatabase | null>): ConversationStore {
  const open = async () => {
    const db = await database
    return db ? indexed(db) : fallback()
  }
  return {
    listSearchScopes: async () => (await open()).listSearchScopes?.() ?? [],
    listConversationSummaries: async (...args) => (await open()).listConversationSummaries(...args),
    countConversations: async () => (await open()).countConversations(),
    listConversations: async () => (await open()).listConversations(),
    getConversation: async (id) => (await open()).getConversation(id),
    applyChange: async (change) => (await open()).applyChange(change),
    deleteConversation: async (id, revision) => (await open()).deleteConversation(id, revision),
  }
}
