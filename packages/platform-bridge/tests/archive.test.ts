import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { beforeEach, expect, it, vi } from 'vitest'
import { defaultLane, indexDocument, portableData, redactCredentials } from '@astelume/core-sdk'
import { WebPlatformAdapter } from '../src/web'
import { conversationMarkdown, importConversations } from '../src/archive-import'
import { previewArchive, installArchive, exportLibrary } from '../src/archive'

const target = { ...defaultLane('atlas'), source: 'demo' as const }
const guard = (text: string) => text.includes('private-client-fixture')
const password = 'local-only-restore-fixture'
const storage = () => {
  const data: Record<string, string> = {}
  Object.defineProperties(data, {
    getItem: { value: (k: string) => data[k] ?? null },
    setItem: {
      value: (k: string, v: string) => {
        data[k] = v
      },
    },
    removeItem: {
      value: (k: string) => {
        delete data[k]
      },
    },
  })
  return data as unknown as Storage
}
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
it('follows active ChatGPT parents chronologically and drops other branches, metadata, and credential strings', () => {
  const source = [
    {
      title: 'Branch',
      current_node: 'b',
      mapping: {
        b: {
          parent: 'q',
          message: {
            author: { role: 'assistant' },
            content: { parts: ['correct', { text: 'note' }] },
            create_time: 1743557600,
            metadata: { model_slug: 'model-z' },
          },
        },
        a: {
          parent: 'q',
          message: { author: { role: 'assistant' }, content: { parts: ['unused'] } },
        },
        q: {
          parent: 'root',
          message: {
            author: { role: 'user' },
            content: { parts: ['sk-for-test'] },
            create_time: 1700000000,
          },
        },
        root: { message: null, parent: null },
      },
      apiKey: 'private-client-fixture',
    },
  ]
  const [c] = importConversations(JSON.stringify(source), target)
  expect(c?.messages.map((m) => m.content)).toEqual(['[REDACTED_KEY_1]', 'correct\nnote'])
  expect(c?.messages[0]?.createdAt).toBe(new Date(1700000000 * 1000).toISOString())
  expect(c?.messages[1]?.model).toBe('model-z')
  expect(JSON.stringify(c)).not.toContain('private-client-fixture')
  source[0]!.mapping.b.parent = 'b'
  expect(() => importConversations(JSON.stringify(source), target)).toThrow()
})
it('preserves Claude timestamps, supported text blocks, and generic archives with multiple messages', () => {
  const source = [
    {
      name: 'Story',
      chat_messages: [
        { sender: 'human', created_at: '2024-01-02T03:04:05Z', text: 'hello' },
        {
          sender: 'assistant',
          content: [{ type: 'text', text: 'yes' }],
          created_at: '2024-01-02T03:04:07Z',
        },
      ],
    },
  ]
  const c = importConversations(JSON.stringify(source), target)[0]!
  expect(c.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
  expect(c.updatedAt).toBe('2024-01-02T03:04:07.000Z')
  expect(importConversations(JSON.stringify({ conversations: [c, c] }), target)).toHaveLength(2)
  expect(importConversations(JSON.stringify(c.messages), target)[0]!.messages).toHaveLength(2)
  expect(() => importConversations('{"format":"other"}', target)).toThrow()
})
it('round trips clean Markdown without exposing prior versions or thinking, including code that looks like a heading', () => {
  const c = importConversations(
    '# Notes\n\n**User:** Hello\n\n## Assistant\n~~~md\n## User\n~~~\n\nanswer',
    target,
  )[0]!
  expect(c.messages).toHaveLength(2)
  const assistant = c.messages.at(-1)!
  assistant.reasoningContent = 'secret thought'
  assistant.versions = [{ createdAt: assistant.createdAt, content: 'prior' }]
  const text = conversationMarkdown(c)
  expect(text).not.toMatch(/secret thought|prior/)
  const copy = importConversations(text, target)[0]!
  expect(copy.messages.map((m) => [m.role, m.content, m.createdAt])).toEqual(
    c.messages.map((m) => [m.role, m.content, m.createdAt]),
  )
})
it('scrubs legacy Markdown titles, filenames, models and message fields independently', () => {
  const c = importConversations('# First\n## User\nhello\n## Assistant\nanswer', target)[0]!
  c.title = 'title sid=private-a'
  c.model = 'sk-private-b'
  c.messages[0]!.attachments = [{ kind: 'text', name: 'auth_data=private-c', text: 'unused' }]
  c.messages[1]!.model = 'refresh_token=private-d'
  c.messages[1]!.content = 'summary: https://sub.astelume.cc.cd/path/private-e'
  const text = conversationMarkdown(c)
  expect(text).not.toMatch(/private-|unused/)
  expect(text).toContain('summary')
})
it('authenticates a separate local archive, previews without writes and restores independent projects, passages and conversations', async () => {
  const a = new WebPlatformAdapter(),
    s = storage()
  const c = importConversations('# First\n## User\nstart\n## Assistant\nfinish', target)[0]!
  c.projectId = 'project-1'
  const docs = indexDocument('doc', 'facts.md', 'indigo factory manual')
  const m = c.messages[1]!
  m.passages = [
    {
      projectId: c.projectId,
      documentId: 'doc',
      title: docs.name,
      start: 0,
      end: docs.text.length,
    },
  ]
  m.versions = [{ content: 'previous', createdAt: m.createdAt }]
  m.version = 1
  await a.localDb.saveConversation(c)
  await a.projectIndex!.save('demo', 'project-1', docs)
  const key = 'astelume.workbench.v4.demo.projects'
  s.setItem(
    key,
    JSON.stringify([{ id: c.projectId, name: 'project', systemPrompt: 'ready', references: [] }]),
  )
  s.setItem('gateway.secret', 'private-client-fixture')
  const contents = await exportLibrary(a, s, password, guard)
  expect(contents).not.toMatch(/indigo|start|previous|private-client-fixture|local-only-restore/)
  const invalid = JSON.parse(contents)
  invalid.encrypted = (invalid.encrypted[0] === 'A' ? 'B' : 'A') + invalid.encrypted.slice(1)
  const open = (src: string, p = password) =>
    previewArchive(src, p, target, redactCredentials, guard)
  await expect(open(contents, 'wrong-phrase-for-test')).rejects.toThrow()
  await expect(open(JSON.stringify(invalid))).rejects.toThrow()
  const archive = await open(contents)
  expect(archive.projects[0]!.documents[0]!.text).toBe(docs.text)
  expect(archive.conversations[0]?.id).not.toBe(c.id)
  expect(await a.localDb.countConversations()).toBe(1)
  await installArchive(archive, a, s)
  const restored = await a.localDb.getConversation(archive.conversations[0]!.id)
  expect(restored?.messages[1]?.versions?.[0]?.content).toBe('previous')
  const ref = restored!.messages[1]!.passages![0]!
  const saved = await a.projectIndex!.list('demo', ref.projectId)
  expect(saved[0]).toMatchObject({ id: ref.documentId, text: docs.text })
  expect(JSON.parse(s.getItem(key)!)).toHaveLength(2)
  expect((await a.localDb.getConversation(c.id))!.revision).toBe(1)
  expect(await a.localDb.countConversations()).toBe(2)
  const sync = JSON.stringify(portableData('conversation', restored))
  expect(sync).not.toMatch(/indigo|passages|vectors|projectId|previous/)
  const plain = await exportLibrary(a, s, undefined, guard)
  expect(plain).toContain('indigo')
  expect(plain).not.toContain('private-client-fixture')
  expect((await open(plain)).conversations).toHaveLength(2)
})
it('keeps live Arena cache counters, adoption and estimates through backup and IndexedDB restore', async () => {
  const data = importConversations(
    '# Test\n## User\nquestion\n## Assistant\none\n## Assistant\ntwo',
    target,
  )[0]!
  const usage = {
    inputTokens: 70,
    outputTokens: 15,
    totalTokens: 85,
    cacheReadTokens: 20,
    cacheWriteTokens: 16,
    cacheWrite1hTokens: 5,
    cacheWrite12hTokens: 4,
  }
  for (const [i, m] of data.messages.slice(1).entries()) {
    m.comparisonId = data.messages[0]!.id
    m.channel = i
    m.adopted = i === 1
    m.route = defaultLane(i ? 'lumen' : 'atlas')
    m.usage = usage
    m.usageEstimated = !i
    m.cost = { currency: 'USD', minimum: false, total: 0.00008 }
    m.state = i ? 'complete' : 'stopped'
  }
  const raw = JSON.stringify({ format: 'astelume.library.v1', projects: [], conversations: [data] })
  const archive = await previewArchive(raw, '', target, redactCredentials, guard)
  const adapter = new WebPlatformAdapter()
  await installArchive(archive, adapter, storage())
  const result = await adapter.localDb.getConversation(archive.conversations[0]!.id)
  expect(result?.messages.slice(1)).toMatchObject([
    { usage, usageEstimated: true, adopted: false, state: 'stopped' },
    {
      usage,
      usageEstimated: false,
      adopted: true,
      route: { model: 'lumen' },
      cost: { total: 0.00008 },
    },
  ])
  expect(result?.messages[1]?.comparisonId).toBe(result?.messages[0]?.id)
})
it('remaps Arena turns and pipeline runs to their matching user messages on restore', async () => {
  const c = importConversations(
    '# Lab\n## User\nfirst\n## Assistant\ncomparison\n## User\nsecond\n## Assistant\nstage',
    target,
  )[0]!
  const [a, b, x, y] = c.messages
  b!.comparisonId = a!.id
  b!.channel = 0
  y!.stage = {
    run: x!.id,
    index: 0,
    agent: { ...defaultLane('atlas'), name: 'step', systemPrompt: 'evaluate' },
  }
  const raw = JSON.stringify({ format: 'astelume.library.v1', projects: [], conversations: [c] })
  const [copy] = (await previewArchive(raw, '', target, redactCredentials, guard)).conversations
  const messages = copy!.messages
  expect(messages[1]!.comparisonId).toBe(messages[0]!.id)
  expect(messages[1]!.comparisonId).not.toBe(a!.id)
  expect(messages[3]!.stage?.run).toBe(messages[2]!.id)
  expect(messages[3]!.stage?.run).not.toBe(x!.id)
})
it('restores with CAS and cleans up just the new copies when a later insert fails', async () => {
  const a = new WebPlatformAdapter()
  const archive = await previewArchive(
    JSON.stringify([
      { messages: [{ role: 'user', content: 'one' }] },
      { messages: [{ role: 'assistant', content: 'two' }] },
    ]),
    '',
    target,
    redactCredentials,
    guard,
  )
  const store = a.localDb.saveConversation
  vi.spyOn(a.localDb, 'saveConversation')
    .mockImplementationOnce(store)
    .mockRejectedValueOnce(new Error('full'))
  await expect(installArchive(archive, a, storage())).rejects.toThrow()
  expect(await a.localDb.countConversations()).toBe(0)
})
it('enumerates distinct local search scopes using the paginated history index, with isolated KB stores', async () => {
  const a = new WebPlatformAdapter()
  for (const id of ['a', 'b', 'c'])
    for (const source of ['demo', 'live'] as const) {
      const c = importConversations('## User\nsample', target)[0]!
      await a.localDb.saveConversation({
        ...c,
        source,
        gateway: source === 'demo' ? undefined : 'https://' + id + '.test',
      })
    }
  const list = await a.localDb.listSearchScopes!()
  expect(list).toHaveLength(4)
  expect(list.filter((s) => s.source === 'demo')).toHaveLength(1)
  await a.projectIndex!.save('live', 'project', indexDocument('doc', 'book', 'text'))
  expect(await a.projectIndex!.list('demo', 'project')).toHaveLength(0)
  expect(await a.projectIndex!.list('live', 'other')).toHaveLength(0)
  const b = new WebPlatformAdapter()
  expect(await b.projectIndex!.list('live', 'project')).toHaveLength(1)
  await b.projectIndex!.remove('live', 'project')
  expect(await a.projectIndex!.list('live', 'project')).toHaveLength(0)
})
