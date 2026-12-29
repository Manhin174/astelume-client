import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  branch,
  defaultLane,
  demoConversations,
  newReply,
  pipelineTemplates,
  selectVersion,
  type ChatMessage,
  type Conversation,
} from '@astelume/core-sdk'
import { WebPlatformAdapter } from '../src/web'

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
const open = (version?: number) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const op = indexedDB.open('astelume.client.v1', version)
    op.onupgradeneeded = () => {
      op.result.createObjectStore('conversations', { keyPath: 'id' })
      op.result.createObjectStore('vault')
    }
    op.onsuccess = () => resolve(op.result)
    op.onerror = () => reject(op.error)
  })
const scope = { source: 'demo' as const }
it('upgrades v1 without losing valid messages, history, or vault and quarantines bad records', async () => {
  const db = await open(1)
  const tx = db.transaction(['conversations', 'vault'], 'readwrite')
  const {
    schemaVersion: _schema,
    reasoning: _reasoning,
    revision: _revision,
    ...legacy
  } = demoConversations()[0]!
  const store = tx.objectStore('conversations')
  for (const [id, protocol] of [
    'openai-chat',
    'openai-responses',
    'anthropic-messages',
    'openai-chat',
  ].entries()) {
    store.put({
      ...legacy,
      id: String(id),
      protocol,
      thinking: id !== 3,
      messages: [{ id: 'broken' }, ...legacy.messages],
    })
  }
  store.put({ id: 'bad', messages: 42 })
  tx.objectStore('vault').put('preserve', 'marker')
  db.close()
  const a = new WebPlatformAdapter().localDb
  const page = await a.listConversationSummaries(scope, null, 2)
  expect(page.items.map((c) => c.id)).toEqual(['3', '2'])
  expect(page.items[0]).not.toHaveProperty('messages')
  expect(page.items[0]).not.toHaveProperty('systemPrompt')
  const second = await a.listConversationSummaries(scope, page.nextCursor, 2)
  expect(second.items.map((c) => c.id)).toEqual(['1', '0'])
  expect(second.nextCursor).toBeNull()
  expect(await a.getConversation('2')).toMatchObject({
    schemaVersion: 2,
    revision: 1,
    messages: legacy.messages,
    reasoning: { mode: 'budget', tokens: 2048 },
  })
  expect((await a.getConversation('3'))?.reasoning).toEqual({ mode: 'default' })
  for (const id of ['0', '1'])
    expect((await a.getConversation(id))?.reasoning).toEqual({ mode: 'effort', effort: 'high' })
  const check = await open()
  expect(check.version).toBe(5)
  expect(check.objectStoreNames.contains('async_jobs')).toBe(true)
  const inspect = async (name: string, id: string) =>
    new Promise<unknown>((resolve) => {
      const req = check.transaction(name).objectStore(name).get(id)
      req.onsuccess = () => resolve(req.result)
    })
  expect(await inspect('vault', 'marker')).toBe('preserve')
  expect(await inspect('quarantine', 'bad')).toMatchObject({ messages: 42 })
  expect(await inspect('quarantine', '2')).toHaveProperty('thinking', true)
  expect(await inspect('conversations', '1')).not.toHaveProperty('messages')
  check.close()
})
it('checks revisions inside the write transaction, preserves order and scopes during racing writes', async () => {
  const a = new WebPlatformAdapter().localDb
  const b = new WebPlatformAdapter().localDb
  const c = demoConversations()[0]!
  const m = c.messages[0]!
  expect(await a.saveConversation(c)).toBe(1)
  const tab = (await b.getConversation(c.id)) as Conversation
  const result = await Promise.allSettled([
    a.saveMessage(c.id, { ...m, content: 'new' }, 1),
    b.saveMessage(c.id, { ...m, content: 'other' }, tab.revision),
  ])
  expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(result.find((r) => r.status === 'rejected')).toMatchObject({
    reason: new Error('revision_conflict'),
  })
  await expect(b.deleteConversation(c.id, 1)).rejects.toThrow('revision_conflict')
  await expect(
    a.saveConversation({ ...tab, revision: 2, source: 'live', gateway: 'https://other.test' }, []),
  ).rejects.toThrow()
  await expect(a.saveConversation({ ...tab, revision: 2 }, [m, m])).rejects.toThrow()
  expect(await b.saveMessage(c.id, { ...m, id: 'added' }, 2)).toBe(3)
  const current = (await a.getConversation(c.id))!
  expect(current.messages.map((x) => x.id)).toEqual([m.id, c.messages[1]!.id, 'added'])
  expect(current.messages[1]).toEqual(c.messages[1])
  expect(await b.saveConversation({ ...current, title: 'updated' }, [])).toBe(4)
  expect((await a.getConversation(c.id))?.messages).toEqual(current.messages)
  expect(
    (await a.listConversationSummaries({ source: 'live', gateway: 'https://other.test' }, null, 10))
      .items,
  ).toEqual([])
  await a.deleteConversation(c.id, 4)
  await expect(b.saveConversation(current)).rejects.toThrow('revision_conflict')
  expect(await b.countConversations()).toBe(0)
})
it('rejects an unknown future schema without a parallel downgrade store', async () => {
  const db = await open(6)
  await expect(new WebPlatformAdapter().localDb.countConversations()).rejects.toThrow('升级失败')
  db.close()
})
it('reads existing v2 rows, then reopens a v4 branch with project, versions, pipeline stages and attachments', async () => {
  const old = demoConversations()[0]!
  const { messages, ...metadata } = { ...old, revision: 1 }
  const v2 = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('astelume.client.v1', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('vault')
      db.createObjectStore('quarantine')
      const header = db.createObjectStore('conversations', { keyPath: 'id' })
      header.createIndex('recent', ['scope', 'updatedAt', 'id'], { unique: true })
      header.put({
        ...metadata,
        scope: JSON.stringify(['demo', null]),
        nextPosition: messages.length,
      })
      const rows = db.createObjectStore('messages', { keyPath: ['conversationId', 'id'] })
      rows.createIndex('sequence', ['conversationId', 'position'], { unique: true })
      messages.forEach((payload, position) =>
        rows.put({ id: payload.id, position, conversationId: old.id, payload }),
      )
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  v2.close()
  const db = new WebPlatformAdapter().localDb
  const original = (await db.getConversation(old.id))!
  expect(original).toMatchObject({ ...metadata, messages })
  const fork = branch(original, messages[0]!.id, 'branch', '2026-12-28')
  const route = { ...defaultLane('prism'), group: 'base' }
  const pipeline = pipelineTemplates([route])[0]!
  const step: ChatMessage = {
    role: 'assistant',
    id: 'answer',
    content: 'first',
    createdAt: 'today',
    route,
    stage: { run: 'turn', index: 0, agent: pipeline.nodes[0]! },
  }
  const reply = newReply(step, {
    content: 'second',
    route: { ...route, model: 'atlas', group: 'fast' },
    createdAt: 'later',
    ttftMs: 85,
    elapsedMs: 654,
    state: 'complete',
  })
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  fork.messages.push(
    {
      role: 'user',
      id: 'turn',
      content: '',
      createdAt: 'now',
      attachments: [
        { kind: 'text', text: 'test', name: 'notes.ts' },
        { kind: 'image', name: 'dot.png', dataUrl: image },
      ],
    },
    reply,
  )
  const c = { ...fork, pinned: true, starred: true, projectId: 'project', pipeline, judge: route }
  await db.saveConversation(c)
  const reopened = new WebPlatformAdapter().localDb
  const copy = (await reopened.getConversation(c.id))!
  expect(copy).toEqual(JSON.parse(JSON.stringify({ ...c, revision: 1 })))
  expect(copy.messages.at(-1)?.stage?.agent).toMatchObject({ model: 'atlas', group: 'fast' })
  const previous = selectVersion(copy.messages.at(-1)!, 0)
  expect(previous).toMatchObject({
    content: 'first',
    stage: { agent: { model: 'prism', group: 'base' } },
  })
  await reopened.saveMessage(copy.id, previous, 1)
  expect((await db.getConversation(copy.id))?.messages.at(-1)).toMatchObject({
    version: 0,
    content: 'first',
    versions: [{ content: 'second', ttftMs: 85 }],
  })
  const summary = (await reopened.listConversationSummaries(scope, null, 10)).items.find(
    (row) => row.id === copy.id,
  )
  expect(summary).toMatchObject({
    projectId: 'project',
    starred: true,
    pinned: true,
    parentId: old.id,
    parentMessageId: messages[0]!.id,
  })
  expect(summary).not.toHaveProperty('pipeline')
  expect(await reopened.getConversation(old.id)).toEqual(original)
  expect(await reopened.exportConversations('markdown', c.id)).toMatch(/first[\s\S]*second/)
})
it.each([3, 4] as const)(
  'opens untouched v%s paths and persists optional branch edges',
  async (version) => {
    const c = { ...demoConversations()[0]!, schemaVersion: version, revision: 1 }
    const { messages, ...meta } = c
    const old = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('astelume.client.v1', version)
      req.onupgradeneeded = () => {
        const db = req.result
        db.createObjectStore('vault')
        db.createObjectStore('async_jobs', { keyPath: 'id' })
        const headers = db.createObjectStore('conversations', { keyPath: 'id' })
        headers.createIndex('recent', ['scope', 'updatedAt', 'id'], { unique: true })
        headers.put({
          ...meta,
          scope: JSON.stringify(['demo', null]),
          nextPosition: messages.length,
        })
        const store = db.createObjectStore('messages', { keyPath: ['conversationId', 'id'] })
        store.createIndex('sequence', ['conversationId', 'position'], { unique: true })
        messages.forEach((payload, position) =>
          store.put({ conversationId: c.id, id: payload.id, position, payload }),
        )
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    old.close()
    const db = new WebPlatformAdapter().localDb
    expect(await db.getConversation(c.id)).toEqual(c)
    const copy = branch(c, messages[1]!.id, 'new', '2026')
    await db.saveConversation(copy)
    const loaded = await new WebPlatformAdapter().localDb.getConversation('new')
    expect(loaded?.messages[1]).toMatchObject({
      parentId: messages[0]!.id,
      branchId: 'new',
      siblingBranchIds: [c.id],
    })
    await expect(
      db.saveMessage('new', { ...messages[1]!, parentId: messages[1]!.id }, 1),
    ).rejects.toThrow()
    expect(await db.getConversation(c.id)).toEqual(c)
  },
)
it('rejects malformed v4 payloads without persisting a partial message batch', async () => {
  const db = new WebPlatformAdapter().localDb
  const c = demoConversations()[0]!
  const fixture = { id: 'reply', role: 'assistant', createdAt: 'now', content: 'v4' }
  for (const invalid of [
    { stage: { index: -1, agent: {}, run: 'turn' } },
    { channel: 4 },
    { judge: 1 },
    { adopted: 'yes' },
    { version: 2, versions: [] },
    { versions: [{ ...fixture, versions: [fixture] }] },
    { ttftMs: -1 },
    { state: 'bad' },
    {
      role: 'user',
      attachments: [{ name: 'external', kind: 'image', dataUrl: 'https://external.invalid/path' }],
    },
  ]) {
    await expect(
      db.saveConversation({
        ...c,
        messages: [c.messages[0]!, { ...fixture, ...invalid } as ChatMessage],
      }),
    ).rejects.toThrow()
    expect(await db.getConversation(c.id)).toBeUndefined()
  }
})
