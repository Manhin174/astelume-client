import { beforeEach, it, expect, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import {
  demoConversations,
  syncRecord,
  networkPolicy,
  type PortableAppearance,
  type Transport,
} from '@astelume/core-sdk'
import {
  applySync,
  applyPreference,
  captureWorkspace,
  HttpsSync,
  modelPreferenceKey,
  memoryPrefix,
  instructionsKey,
  preferenceCopies,
  reviewSync,
  syncDevice,
  WebPlatformAdapter,
  TauriPlatformAdapter,
  type SyncWorkspace,
} from '../src'

class TestStorage implements Storage {
  [key: string]: unknown
  get length() {
    return Object.keys(this).length
  }
  getItem(k: string) {
    return Object.hasOwn(this, k) ? String(this[k]) : null
  }
  removeItem(k: string) {
    delete this[k]
  }
  setItem(k: string, v: string) {
    this[k] = String(v)
  }
  clear() {
    for (const key of Object.keys(this)) this.removeItem(key)
  }
  key(i: number) {
    return Object.keys(this)[i] ?? null
  }
}
function workspace(): SyncWorkspace {
  const platform = new WebPlatformAdapter()
  let prefs: PortableAppearance = {
    theme: 'light',
    density: 'standard',
    reducedTransparency: false,
  }
  return {
    db: platform.localDb,
    knowledge: platform.capabilities.knowledge.service!,
    storage: localStorage,
    scope: { source: 'demo' },
    appearance: () => prefs,
    setAppearance: (v) => {
      prefs = v
      return true
    },
  }
}
const note = { id: 'preset', name: '提示词预设', type: 'prompt' as const, text: '仅限本地的内容' }
beforeEach(() => {
  vi.stubGlobal('localStorage', new TestStorage())
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
it('keeps ledger metadata separate from text, secrets, other origins and opt-in conversations', async () => {
  const ws = workspace()
  const c = demoConversations()[0]!
  await ws.db.saveConversation(c)
  await ws.db.saveConversation({
    ...c,
    id: 'live',
    title: 'excluded-thread',
    source: 'live',
    gateway: 'https://private.example',
  })
  ws.knowledge.save(note)
  ws.storage.setItem(
    modelPreferenceKey,
    JSON.stringify({ model: 'test-model', protocol: 'openai-chat', apiKey: 'excluded-model-key' }),
  )
  ws.storage.setItem(
    'astelume.settings',
    JSON.stringify({ apiKey: 'excluded-key', token: 'excluded-token' }),
  )
  expect(syncDevice(ws.storage)).toBe(syncDevice(ws.storage))
  const first = await captureWorkspace(ws, true)
  expect(first.records.map((r) => r.kind)).toEqual([
    'knowledge',
    'appearance',
    'model',
    'conversation',
  ])
  expect(JSON.stringify(first)).not.toMatch(/excluded|private.example|apiKey/)
  expect(ws.storage.getItem('astelume.sync.index.v1')).not.toContain(note.text)
  expect((await captureWorkspace(ws, false)).records.some((r) => r.kind === 'conversation')).toBe(
    false,
  )
  expect(await captureWorkspace(ws, true)).toEqual(first)
  ws.knowledge.remove(note.id)
  await ws.db.deleteConversation(c.id, 1)
  const next = await captureWorkspace(ws, true)
  for (const kind of ['knowledge', 'conversation'])
    expect(next.records.find((r) => r.kind === kind)).toMatchObject({ data: null, revision: 2 })
  expect(await captureWorkspace(ws, true)).toEqual(next)
  ws.storage.setItem('astelume.knowledge.v1:bad', '{')
  await expect(captureWorkspace(ws, false)).rejects.toThrow('损坏')
})
it('requires decisions before applying, detects stale local edits, keeps both preferences and replaces ordered messages atomically', async () => {
  const ws = workspace()
  const c = demoConversations()[0]!
  await ws.db.saveConversation(c)
  const remote = {
    records: [
      await syncRecord('knowledge', note.id, note),
      await syncRecord('conversation', c.id, {
        ...c,
        title: '来自另一设备',
        messages: [...c.messages].reverse(),
      }),
      await syncRecord('appearance', 'default', { ...ws.appearance(), theme: 'dark' }),
    ],
  }
  const without = await reviewSync(ws, remote, false)
  expect(without.incoming.records.some((r) => r.kind === 'conversation')).toBe(false)
  const review = await reviewSync(ws, remote, true)
  await expect(applySync(ws, review, new Map())).rejects.toThrow('请逐条确认')
  expect(ws.knowledge.list()).toHaveLength(0)
  const decisions = new Map([
    ['appearance:default', 'both'],
    ['conversation:' + c.id, 'remote'],
  ] as const)
  ws.knowledge.save({ ...note, id: 'editor' })
  await expect(applySync(ws, review, decisions)).rejects.toThrow('已变化')
  expect((await ws.db.getConversation(c.id))?.title).toBe(c.title)
  const fresh = await reviewSync(ws, remote, true)
  expect(await applySync(ws, fresh, decisions)).toBe(3)
  expect(ws.knowledge.list()).toContainEqual(note)
  const imported = await ws.db.getConversation(c.id)
  expect(imported?.messages.map((m) => m.id)).toEqual(c.messages.map((m) => m.id).reverse())
  expect(imported?.title).toBe('来自另一设备')
  expect(ws.appearance().theme).toBe('light')
  expect(preferenceCopies(ws.storage)[0]?.data).toMatchObject({ theme: 'dark' })
  expect(
    (await captureWorkspace(ws, false)).records.filter((r) => r.kind === 'appearance'),
  ).toHaveLength(2)
})
it('will not overwrite a conversation in another gateway scope, or trust a changed review', async () => {
  const ws = workspace()
  const c = demoConversations()[0]!
  await ws.db.saveConversation({ ...c, source: 'live', gateway: 'https://other.example' })
  const review = await reviewSync(
    ws,
    { records: [await syncRecord('conversation', c.id, c)] },
    true,
  )
  await expect(applySync(ws, review, new Map())).rejects.toThrow('已变化')
  const altered = await reviewSync(
    ws,
    { records: [await syncRecord('knowledge', 'id', note)] },
    false,
  )
  altered.incoming.records[0]!.contentHash = 'forged'
  await expect(applySync(ws, altered, new Map())).rejects.toThrow()
  expect(ws.knowledge.list()).toEqual([])
})
const password = 'independent fixture secret'
const endpoint = 'https://sync.example/workspaces/x'
it('uses HTTPS direct only and refuses unsafe endpoints or credentials before transport', async () => {
  expect(() => networkPolicy('workspace-sync', 'managed-proxy')).toThrow()
  const send = vi.fn<Transport>()
  for (const url of [
    'http://127.0.0.1/sync',
    'file:///x',
    'https://name:password@example.org',
    'https://example.org/?key=x',
    'https://example.org/#fragment',
    'https://example.org/\\unsafe',
    'https://host/sk-12345678',
    'https://host/%73k-12345678',
    'https://host/%2573k-a',
    'https://host/access%5Ftoken',
  ]) {
    expect(() => new HttpsSync(url, '', send)).toThrow()
    for (const adapter of [
      new WebPlatformAdapter(),
      new TauriPlatformAdapter('tauri-desktop', vi.fn()),
    ]) {
      await expect(async () =>
        adapter.transport(url, {}, networkPolicy('workspace-sync')),
      ).rejects.toThrow()
    }
  }
  for (const value of ['sk-private', 'line\nbreak', 'Bearer x'])
    expect(() => new HttpsSync(endpoint, value, send)).toThrow()
  expect(send).not.toHaveBeenCalled()
})
it('posts only encrypted envelopes with conditional PUT and authenticates pulls before authorizing updates', async () => {
  let blob: string | undefined
  let rev = 0
  const tag = () => '"v' + rev + '"'
  const send = vi.fn<Transport>(async (url, init, policy) => {
    expect(url).toBe(endpoint)
    expect(policy).toEqual({ purpose: 'workspace-sync', route: 'direct' })
    expect(init).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    })
    const headers = new Headers(init.headers)
    expect(headers.get('Authorization')).toBe('Bearer session-fixture')
    if (init.method === 'PUT') {
      if (blob ? headers.get('If-Match') !== tag() : headers.get('If-None-Match') !== '*')
        return new Response('private detail', { status: 412 })
      blob = String(init.body)
      expect(JSON.parse(blob)).toMatchObject({ format: 'astelume.sync.v1' })
      expect(blob).not.toMatch(/仅限本地|session-fixture|independent/)
      rev++
      return new Response(null, { status: 204, headers: { etag: tag() } })
    }
    expect(init.method).toBe('GET')
    return new Response(blob, { headers: { etag: tag() } })
  })
  const snapshot = { records: [await syncRecord('knowledge', 'item', note)] }
  const a = new HttpsSync(endpoint, 'session-fixture', send)
  const b = new HttpsSync(endpoint, 'session-fixture', send)
  await a.push(snapshot, password, 'A')
  await expect(b.push(snapshot, password, 'B')).rejects.toThrow('版本冲突')
  await expect(b.pull(password + '!')).rejects.toThrow('无法验证')
  await expect(b.push(snapshot, password, 'B')).rejects.toThrow('版本冲突')
  expect(await b.pull(password)).toEqual(snapshot)
  await expect(b.push({ records: [] }, password, 'B')).rejects.toThrow('范围')
  await b.push(snapshot, password, 'B')
  await expect(a.push(snapshot, password, 'A')).rejects.toThrow('版本冲突')
  expect(rev).toBe(2)
  expect(JSON.stringify(localStorage)).not.toMatch(/session-fixture|independent|sync.example/)
}, 15000)
it('rejects weak or hidden ETags, redirects, unbounded data and server details', async () => {
  const service = (response: Response) => new HttpsSync(endpoint, '', async () => response)
  for (const etag of ['', 'W/"a"', '*'])
    await expect(service(new Response('x', { headers: { etag } })).pull(password)).rejects.toThrow(
      'ETag',
    )
  for (const status of [409, 412])
    await expect(service(new Response('private', { status })).pull(password)).rejects.toThrow(
      '版本冲突',
    )
  await expect(service(new Response('private', { status: 302 })).pull(password)).rejects.toThrow(
    /HTTP 302$/,
  )
  await expect(
    service(
      new Response('private', { headers: { 'Content-Length': '999999999', etag: '"v1"' } }),
    ).pull(password),
  ).rejects.toThrow()
  await expect(
    new HttpsSync(endpoint, '', async () => {
      throw new Error('private')
    }).pull(password),
  ).rejects.toThrow(/^无法连接/)
})
it('explains partial writes across storage engines and permits safe retry without duplicating applied records', async () => {
  const ws = workspace()
  const incoming = {
    records: [
      await syncRecord('knowledge', 'a', note),
      await syncRecord('knowledge', 'b', { ...note, text: 'second' }),
    ],
  }
  const review = await reviewSync(ws, incoming, false)
  const save = ws.knowledge.save
  ws.knowledge.save = (item) => {
    if (item.id === 'b') throw new Error('quota')
    save(item)
  }
  await expect(applySync(ws, review, new Map())).rejects.toThrow('已合并部分记录（1 项）')
  expect(ws.knowledge.list()).toHaveLength(1)
  ws.knowledge.save = save
  expect(await applySync(ws, await reviewSync(ws, incoming, false), new Map())).toBe(1)
  expect(ws.knowledge.list()).toHaveLength(2)
})

it('applies instruction and memory records independently, keeps conflicts and captures tombstones', async () => {
  const ws = workspace()
  const remote = {
    records: [
      await syncRecord('instructions', 'default', { text: 'Answer briefly' }),
      await syncRecord('memory', 'one', { text: 'Uses Windows' }),
    ],
  }
  expect(await applySync(ws, await reviewSync(ws, remote, false), new Map())).toBe(2)
  expect(JSON.parse(ws.storage.getItem(instructionsKey)!)).toEqual({ text: 'Answer briefly' })
  expect(JSON.parse(ws.storage.getItem(memoryPrefix + 'one')!)).toEqual({ text: 'Uses Windows' })
  const snapshot = await captureWorkspace(ws, false)
  expect(snapshot.records.filter((r) => ['memory', 'instructions'].includes(r.kind))).toHaveLength(
    2,
  )
  expect(ws.storage.getItem('astelume.sync.index.v1')).not.toMatch(/Answer briefly|Uses Windows/)
  ws.storage.setItem(instructionsKey, JSON.stringify({ text: 'Local change' }))
  const edited = {
    records: [await syncRecord('instructions', 'default', { text: 'Remote change' })],
  }
  await applySync(
    ws,
    await reviewSync(ws, edited, false),
    new Map([['instructions:default', 'both']]),
  )
  expect(preferenceCopies(ws.storage)).toContainEqual(
    expect.objectContaining({ kind: 'instructions', data: { text: 'Remote change' } }),
  )
  expect(JSON.parse(ws.storage.getItem(instructionsKey)!)).toEqual({ text: 'Local change' })
  ws.storage.removeItem(memoryPrefix + 'one')
  expect(
    (await captureWorkspace(ws, false)).records.find((r) => r.kind === 'memory'),
  ).toMatchObject({ id: 'one', data: null, revision: 2 })
})
it('rejects unsafe knowledge and memory before sync or storage', async () => {
  const ws = workspace()
  expect(() => ws.knowledge.save({ ...note, text: 'sk-not-a-key' })).toThrow()
  expect(ws.storage.getItem('astelume.knowledge.v1:' + note.id)).toBeNull()
  ws.storage.setItem(memoryPrefix + 'bad', JSON.stringify({ text: 'secret=fixture' }))
  await expect(captureWorkspace(ws, false)).rejects.toThrow()
})

it('transfers complete branch relationships, selected favorites, themes and standard reasoning without extension unlocks', async () => {
  const { branch, encryptSync, decryptSync } = await import('@astelume/core-sdk')
  const ws = workspace()
  const root = demoConversations()[0]!
  const child = branch(root, root.messages[1]!.id, 'fork', new Date().toISOString())
  const key = 'astelume.workbench.v4.demo.stars'
  const prefs = 'astelume.reasoning.memory.v1'
  ws.storage.setItem(key, JSON.stringify(['model-a', 'model-b']))
  ws.storage.setItem(
    prefs,
    JSON.stringify({ 'model-a': 'high', 'model-b': 2048, 'model-c': 'private-extension' }),
  )
  ws.storage.setItem('astelume.workbench.v4.other.stars', JSON.stringify(['unrelated']))
  ws.setAppearance({ ...ws.appearance(), theme: 'parchment', glassBlur: 8, baseFontSize: 17.5 })
  await ws.db.saveConversation(root)
  await ws.db.saveConversation({ ...child, starred: true })
  const content = await captureWorkspace(ws, true)
  expect(JSON.stringify(content)).not.toMatch(/unrelated|private-extension/)
  const encrypted = await encryptSync(content, 'a strong test passphrase', 'here')
  const snapshot = await decryptSync(encrypted, 'a strong test passphrase')
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('localStorage', new TestStorage())
  const target = workspace()
  target.storage.setItem(prefs, JSON.stringify({ 'local-model': 'custom-word' }))
  const review = await reviewSync(target, snapshot, true)
  await applySync(target, review, new Map([['appearance:default', 'remote']]))
  expect(target.appearance()).toMatchObject({
    theme: 'parchment',
    glassBlur: 8,
    baseFontSize: 17.5,
  })
  expect(JSON.parse(target.storage.getItem(key)!)).toEqual(['model-a', 'model-b'])
  expect(JSON.parse(target.storage.getItem(prefs)!)).toEqual({
    'model-a': 'high',
    'model-b': 2048,
    'local-model': 'custom-word',
  })
  applyPreference(target, 'reasoning', null)
  expect(JSON.parse(target.storage.getItem(prefs)!)).toEqual({ 'local-model': 'custom-word' })
  const imported = await target.db.getConversation('fork')
  expect(imported).toMatchObject({ branchRootId: root.id, parentId: root.id, starred: true })
  expect(imported?.messages[1]).toMatchObject({
    branchId: 'fork',
    parentId: root.messages[0]!.id,
    siblingBranchIds: [root.id],
  })
})

it('isolates favorite revisions and pending conflict reviews when an account changes on one gateway', async () => {
  const ws = workspace()
  ws.scope = { source: 'live', gateway: 'https://gateway.test' }
  ws.account = 1
  ws.storage.setItem('astelume.workbench.v4.https://gateway.test#1.stars', JSON.stringify(['one']))
  const first = await captureWorkspace(ws, false)
  expect(first.records.find((r) => r.kind === 'favorites')?.data).toEqual({ models: ['one'] })
  const review = await reviewSync(ws, first, false)
  ws.account = 2
  const other = await captureWorkspace(ws, false)
  expect(other.records.some((r) => r.kind === 'favorites')).toBe(false)
  await expect(applySync(ws, review, new Map())).rejects.toThrow(/工作区已变化/)
  ws.storage.setItem('astelume.workbench.v4.https://gateway.test#2.stars', JSON.stringify(['two']))
  const diff = await reviewSync(ws, first, false)
  await applySync(ws, diff, new Map([['favorites:default', 'both']]))
  expect(preferenceCopies(ws.storage, ws).map((r) => r.data)).toContainEqual({ models: ['one'] })
  ws.account = 1
  expect(preferenceCopies(ws.storage, ws)).toEqual([])
  expect((await captureWorkspace(ws, false)).records.find((r) => r.kind === 'favorites')).toEqual(
    first.records.find((r) => r.kind === 'favorites'),
  )
})
