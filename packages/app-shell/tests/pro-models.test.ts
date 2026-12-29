import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  defaultLane,
  replyVersions,
  selectVersion,
  type ChatMessage,
  type Conversation,
  type ModelGroup,
} from '@astelume/core-sdk'
import type { PlatformAdapter, ConversationStore } from '@astelume/platform-bridge'
import { artifacts } from '../src/workbench/artifacts'
import { replacement, applyCanvas, lineDiff, canvasPrompt } from '../src/workbench/canvasModel'
import { noFilters, findTurns, searchTurns } from '../src/workbench/library'
import { inspect } from '../src/workbench/review'
import { planFor } from '../src/workbench/oneShot'
import { engineFor } from '../src/workbench/RunBlock'
import { runnerDocument } from '../src/workbench/runner'
import { extract, fetchArticles, publicPage } from '../src/workbench/webpage'
import {
  variables,
  expand,
  importCases,
  pool,
  rate,
  success,
  csvReport,
  type Cell,
} from '../src/eval/bench'
import { receive } from '../src/workbench/Companion'

const lane = { ...defaultLane('atlas'), group: 'fast' }
const reply = (content: string): ChatMessage => ({
  id: 'm',
  role: 'assistant',
  content,
  route: lane,
  state: 'complete',
  createdAt: '2026-03-01T12:00:00Z',
})
const conversation = (id: string): Conversation => ({
  ...lane,
  id,
  source: 'demo',
  systemPrompt: '',
  starred: true,
  title: 'Client',
  schemaVersion: 2,
  revision: 1,
  updatedAt: '2026-03-01T12:00:00Z',
  messages: [
    {
      ...reply('~~~typescript\nconst id = 4\n~~~\ncontext'),
      version: 1,
      versions: [reply('previous draft')],
    },
  ],
})
afterEach(() => vi.unstubAllGlobals())
describe('Canvas', () => {
  it('anchors review to the selected artifact, preserving indentation and rejecting empty ranges', () => {
    const original = reply('~~~ts\nconst a=1\n  fix()\nreturn a\n~~~')
    const item = artifacts([original])[0]!
    const instruction = canvasPrompt(item, item.source, '修复函数', [10, 17])
    expect(instruction).toContain(item.filename + ' · v1')
    expect(instruction).toContain('选中片段')
    expect(instruction.endsWith('  fix()')).toBe(true)
    expect(instruction).not.toContain('return a')
    expect(canvasPrompt(item, item.source, '润色')).toContain('完整产物')
    expect(() => canvasPrompt(item, item.source, ' ')).toThrow()
    expect(() => canvasPrompt(item, item.source, '改写', [5, 5])).toThrow()
    expect(() => canvasPrompt(item, item.source, '改写', [-1, 2])).toThrow()
    const updated = replacement(item.source, 10, 17, '  fixed()')
    expect(applyCanvas(original, item, updated).content).toBe(
      original.content.replace('fix()', 'fixed()'),
    )
    expect(lineDiff(item.source, updated).filter((d) => d.kind !== ' ')).toHaveLength(2)
  })
  it('writes one of two identical fenced ranges without changing the rest or charging twice', () => {
    const a = reply('first\r\n~~~ts\r\nlet x=1\r\n~~~\r\nmiddle\r\n~~~ts\r\nlet x=1\r\n~~~\r\nend')
    a.usage = { outputTokens: 300 }
    const item = artifacts([a])[1]!
    const b = applyCanvas(a, item, 'let x=2')
    expect(b.content).toBe(
      'first\r\n~~~ts\r\nlet x=1\r\n~~~\r\nmiddle\r\n~~~ts\r\nlet x=2\r\n~~~\r\nend',
    )
    expect(b.usage).toBeUndefined()
    expect(replyVersions(b)).toHaveLength(2)
    expect(selectVersion(b, 0).content).toBe(a.content)
    expect(() => applyCanvas(a, item, 'bad\n~~~\nrest')).toThrow()
    expect(() => applyCanvas({ ...a, content: 'changed' }, item, 'x')).toThrow()
  })
  it('proposes only the highlighted range and keeps a trailing line break', () => {
    expect(replacement('ABC\nDEF\nGHI', 4, 8, '~~~js\nXYZ\n~~~')).toBe('ABC\nXYZ\nGHI')
    expect(() => replacement('x', 0, 0, 'y')).toThrow()
    expect(() => replacement('x', 0, 2, 'y')).toThrow()
  })
  it('reconstructs both sides of the bounded diff on small and big changes', () => {
    for (const [a, b] of [
      ['a\nb\nc', 'a\nd\nc'],
      ['', 'a\nb'],
      ['x\nx\n', 'x\ny\nx\n'],
      ['a\n'.repeat(2600), 'b\n'.repeat(3000)],
    ] as const) {
      const rows = lineDiff(a, b)
      expect(
        rows
          .filter((r) => r.before)
          .map((r) => r.text)
          .join('\n'),
      ).toBe(a)
      expect(
        rows
          .filter((r) => r.after)
          .map((r) => r.text)
          .join('\n'),
      ).toBe(b)
      expect(rows.filter((r) => r.kind !== ' ').length).toBeGreaterThan(0)
    }
  })
  it('keeps the runner to supported blocks and a fixed CSP-hashed bootstrap', async () => {
    expect(['js', 'javascript', 'python', 'py', 'html-chart', 'sh', 'ts'].map(engineFor)).toEqual([
      'js',
      'js',
      'python',
      'python',
      'html',
      undefined,
      undefined,
    ])
    const doc = await runnerDocument()
    expect(doc).toContain("default-src 'none'; script-src 'sha256-")
    expect(doc).toContain("worker-src blob:; connect-src 'none'")
    expect(doc).not.toMatch(/allow-same-origin|unsafe-inline|['"]unsafe-eval['"]/)
  })
})
describe('local cross-library search', () => {
  it('combines case-insensitive code, language alias, route, date and collection filters per turn', () => {
    const filters = {
      ...noFilters,
      body: 'context',
      language: 'ts',
      snippet: 'ID =',
      model: 'Atlas',
      group: 'fast',
      from: '2026-03-01',
      to: '2026-03-01',
      starred: true,
      artifact: true,
    }
    const c = conversation('test')
    expect(findTurns(c, filters)).toMatchObject([
      { language: 'typescript', snippet: 'const id = 4', historical: false },
    ])
    for (const diff of [
      { language: 'py' },
      { snippet: 'context' },
      { body: 'extra' },
      { model: 'bad' },
      { group: 'cheap' },
      { from: '2026-03-02' },
      { to: '2026-02-01' },
    ])
      expect(findTurns(c, { ...filters, ...diff })).toEqual([])
    expect(findTurns({ ...c, starred: false }, filters)).toEqual([])
    expect(findTurns(c, { ...noFilters, body: 'draft' })).toMatchObject([
      { historical: true, version: 0, message: 'm' },
    ])
  })
  it('scans past page 100, handles cancellation and never loads full backup data', async () => {
    const all = Array.from({ length: 101 }, (_, i) => ({
      ...conversation('c' + i),
      messages: [reply(i === 100 ? 'needle' : 'other')],
    }))
    const db = {
      listConversationSummaries: vi.fn(async (_, cursor) => ({
        items: cursor ? all.slice(100) : all.slice(0, 100),
        nextCursor: cursor ? null : { id: 'end' },
      })),
      listConversations: vi.fn(),
      getConversation: vi.fn(async (id: string) => all.find((c) => c.id === id)),
    } as unknown as ConversationStore
    const abort = new AbortController(),
      update = vi.fn()
    await searchTurns(
      db,
      all[0]!,
      { ...noFilters, body: 'needle' },
      abort.signal,
      update,
      () => undefined,
    )
    expect(update).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'c100' })], 101)
    expect(db.listConversations).not.toHaveBeenCalled()
    expect(db.listConversationSummaries).toHaveBeenCalledTimes(2)
    abort.abort()
    await searchTurns(db, all[0]!, noFilters, abort.signal, update, () => undefined)
    expect(db.listConversationSummaries).toHaveBeenCalledTimes(2)
  })
})
describe('webpage context', () => {
  it.each([
    'ftp://not.test',
    'http://127.0.0.99',
    'https://0177.1',
    'http://2130706433',
    'http://10.0.0.9',
    'http://169.254.0.4',
    'https://172.31.255.254',
    'http://192.168.4.3',
    'https://[::1]',
    'https://[fe80::a]',
    'https://[fc00::1]',
    'https://[::ffff:127.0.0.1]',
    'http://user:pw@example.org',
    'https://example.org/?%2574oken=x',
    'https://example.org/ghp_12345abc',
  ])('blocks %s before transport', (input) => {
    expect(() => publicPage(input)).toThrow()
  })
  it('extracts article and metadata while treating scripts, hidden content and nav as inert', () => {
    const a = extract({
      url: 'https://news.test/info#section',
      body: '<title>Paper</title><meta name="author" content="Ada"><main><nav>ignore</nav><article>A &amp; B <script>fetch("/secret")</script><span hidden>nope</span><p>paper text</p></article></main>',
      contentType: 'text/html',
    })
    expect(a).toMatchObject({
      name: 'Paper',
      text: expect.stringMatching(/Ada[\s\S]*A & B\npaper text/),
    })
    expect(JSON.stringify(a)).not.toMatch(/ignore|secret|nope|section/)
  })
  it('validates every URL before the first request and refuses a misbehaving native bridge', async () => {
    const webpage = vi.fn(async () => ({
      url: 'http://127.0.0.1',
      body: 'private',
      contentType: 'text/plain',
    }))
    const adapter = { desktop: { webpage } } as unknown as PlatformAdapter
    const exec = (urls: string[]) =>
      fetchArticles(urls, adapter, new AbortController().signal, () => false)
    await expect(exec(['https://example.test', 'file:///a'])).rejects.toThrow()
    expect(webpage).not.toHaveBeenCalled()
    await expect(exec(['https://example.test'])).rejects.toThrow()
    expect(webpage).toHaveBeenCalledTimes(1)
  })
  it('requests without cookies, fails closed on redirects and offers CORS recovery', async () => {
    const mock = vi.fn().mockRejectedValue(new Error('network'))
    vi.stubGlobal('fetch', mock)
    await expect(
      fetchArticles(
        ['https://news.test'],
        {} as PlatformAdapter,
        new AbortController().signal,
        () => false,
      ),
    ).rejects.toThrow(/CORS/)
    expect(mock).toHaveBeenCalledWith(
      'https://news.test/',
      expect.objectContaining({
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      }),
    )
  })
})
describe('cost and redaction review', () => {
  it('charges final group quotes across targets, masks system and attachment values, and never offers to forward a gateway key', () => {
    const p = planFor({
      ...lane,
      systemPrompt: 'ghp_abcd1234',
      messages: [
        {
          role: 'user',
          content: 'x'.repeat(20000) + ' account-fixture',
          attachments: [{ kind: 'text', name: 'doc', text: 'sk-value123' }],
        },
      ],
    })
    const price: ModelGroup = {
      name: 'fast',
      currency: 'USD',
      input: 25,
      output: 15,
      ratio: 5,
      description: '',
    }
    const result = inspect(
      [p, p],
      () => [price],
      {
        turnLimit: 0.2,
        contextLimit: 80000,
        threshold: 1,
        dailyBudget: 0,
        monthlyBudget: 0,
        dictation: 'browser',
        speech: 'browser',
        autoTitle: true,
      },
      (s) => s.includes('account-fixture'),
    )
    expect(result.tokens).toBeGreaterThan(10000)
    expect(result.dollars).toBeCloseTo((result.tokens * 25) / 1_000_000)
    expect(result.original).toBe(false)
    expect(result.warning).toBe(true)
    expect(JSON.stringify(result.clean)).not.toMatch(/account-fixture|sk-value123|ghp_abcd/)
    expect(result.preview).toContain('[REDACTED_')
    expect(p.request.systemPrompt).toBe('ghp_abcd1234')
  })
})
describe('evaluation bench', () => {
  it('expands Unicode template keys literally from quoted CSV cells and JSON vars', () => {
    const parsed = importCases('\uFEFFquestion,目标\r\n"a,\n""b""",中文\r\n')
    expect(parsed).toEqual([{ question: 'a,\n"b"', 目标: '中文' }])
    expect(variables('{{ question }}{{目标}} / {{question}}')).toEqual(['question', '目标'])
    expect(expand('{{question}} / {{目标}}', parsed[0]!)).toBe('a,\n"b" / 中文')
    expect(importCases('{"tests":[{"vars":{"a":3,"b":false}}]}')).toEqual([{ a: '3', b: 'false' }])
    expect(expand('{{x}}', { x: '$& {{y}}' })).toBe('$& {{y}}')
    for (const source of [
      'a,a\n1,2',
      'x\n"unclosed',
      '__proto__\nsample',
      'x,y\nx',
      '[{"value":{}}]',
      'x\n' + '1\n'.repeat(101),
    ])
      expect(() => importCases(source)).toThrow()
    expect(() => expand('{{toString}}', {})).toThrow()
    expect(() => expand('{{x}}'.repeat(600), { x: 'a'.repeat(500) })).toThrow()
  })
  it('enforces the worker bound, processes each cell once and stops scheduling after cancellation', async () => {
    const controller = new AbortController()
    let active = 0,
      peak = 0
    const seen: number[] = []
    await pool(13, 3, controller.signal, async (i) => {
      seen.push(i)
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
    })
    expect(peak).toBe(3)
    expect(new Set(seen).size).toBe(13)
    seen.length = 0
    await pool(13, 2, controller.signal, async (i) => {
      seen.push(i)
      if (i === 3) controller.abort()
    })
    expect(seen).toEqual([0, 1, 2, 3])
    await expect(pool(13, 5, new AbortController().signal, async () => {})).rejects.toThrow()
  })
  it('exports complete comparison data including safe CSV cells, metrics and manual ratings', () => {
    const message = {
      ...reply('=SUM(2,3)'),
      usage: { outputTokens: 10 },
      ttftMs: 20,
      elapsedMs: 1020,
    }
    const cell: Cell = {
      model: 'sample',
      protocol: 'openai-chat',
      prompt: '+prompt',
      group: 'default',
      state: '成功',
      message,
      score: '4',
    }
    const cells: Cell[] = [cell, { ...cell, state: '失败', message: undefined }]
    expect(rate(message)).toBe('10.0')
    expect(success(cells)).toBe(50)
    const csv = csvReport(cells, 1, false)
    expect(csv).toContain("'=SUM(2,3)")
    expect(csv).toContain("'+prompt")
    expect(csv).toContain('"50","4"')
  })
})
it('hotkey-only companion accepts a validated PNG or explicit selection as an unsent draft', () => {
  const draft = { text: 'prior', attachments: [] }
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  expect(receive(draft, { kind: 'screenshot', image }).attachments).toEqual([
    { kind: 'image', name: '框选截图.png', dataUrl: image },
  ])
  expect(receive(draft, { kind: 'selection', action: 'polish', text: 'source' }).text).toContain(
    '润色',
  )
  expect(() => receive(draft, { kind: 'screenshot', image: 'data:text/html,denied' })).toThrow()
  expect(() =>
    receive(draft, { kind: 'selection', action: 'continue', text: 'x'.repeat(64001) }),
  ).toThrow()
  expect(draft).toEqual({ text: 'prior', attachments: [] })
})
