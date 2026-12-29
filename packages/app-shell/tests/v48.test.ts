import { describe, it, expect, vi } from 'vitest'
import { defaultLane, type Conversation, type ChatMessage } from '@astelume/core-sdk'
import type { ConversationStore } from '@astelume/platform-bridge'
import { firstVariable } from '../src/knowledge/templateVars'
import { slashToken } from '../src/workbench/slashToken'
import { commandIndex, inlinePrompt } from '../src/workbench/slashCommands'
import { codeFences } from '../src/workbench/fences'
import { artifacts } from '../src/workbench/artifacts'
import { applyCanvas } from '../src/workbench/canvasModel'
import { historyMatch, pendingHistory, summaryMatch } from '../src/workbench/historyActions'
import {
  excerpt,
  indexConversation,
  findTurns,
  noFilters,
  readLibrary,
  searchIndex,
  type SearchDocument,
} from '../src/workbench/library'

const time = '2026-12-15T11:50:00.000Z'
function message(content: string, role: ChatMessage['role'] = 'assistant'): ChatMessage {
  return { role, content, id: role, createdAt: time, state: 'complete' }
}
function thread(id: string, ...messages: ChatMessage[]): Conversation {
  return {
    ...defaultLane('atlas'),
    source: 'demo',
    title: '光学记录 ' + id,
    id,
    revision: 1,
    schemaVersion: 2,
    systemPrompt: 'internal-only',
    updatedAt: time,
    messages,
  }
}

describe('v4.8 inline commands', () => {
  const match = commandIndex(
    [
      { id: 'review', name: '项目周报', text: '列出 {{里程碑}}', type: 'prompt' },
      { id: 'x', name: '不能挂载', text: 'reference', type: 'reference' },
    ],
    [],
  )
  it.each([
    ['review', '审阅'],
    ['EXPLAIN', '解析'],
    ['refactor', '重构'],
    ['translate', '互译'],
    ['summarize', '提炼'],
    ['sql', '优化'],
    ['翻译', '互译'],
    ['shenyue', '审阅'],
    ['chonggou', '重构'],
    ['zhuhang', '解析'],
    ['zongjie', '提炼'],
    ['xMzb', '项目周报'],
    ['xiangmuzhoubao', '项目周报'],
    ['周报', '项目周报'],
  ])('resolves %s without matching user IDs', (query, title) => {
    expect(match(query!)[0]?.title).toContain(title!)
    expect(match(query!)[0]?.prompt).toMatch(/\{\{.+?\}\}/)
  })
  it('preserves local presets, built-in templates and the dedicated review command', () => {
    expect(match('')[0]?.title).toBe('项目周报')
    expect(match('代码审查清单')[0]?.source).toBe('知识库')
    expect(match('review')[0]?.source).toBeUndefined()
    expect(match('不能挂载')).toEqual([])
  })
  it('lets saved clones override the built-in template without discarding other user presets', () => {
    const list = commandIndex(
      ['开发', '测试'].map((id) => ({ id, name: '代码审查清单', text: id, type: 'prompt' })),
      [],
    )
    expect(list('代码审查清单').map((c) => c.prompt)).toEqual(['开发', '测试'])
    expect(list('review')[0]?.id).toBe('review')
  })
  it.each(['/', ' /explain', '提问\n/sql', '中文　/审阅', 'line\t/abc'])(
    'detects only the active token in %s',
    (text) => {
      expect(slashToken(text, text.length, text.length)?.start).toBe(text.lastIndexOf('/'))
    },
  )
  it.each([
    'https://example.net/review',
    'C:/work/review',
    'foo/review',
    ' /etc/hosts',
    ' //',
    '/a.b',
    '/x?query',
    '~~~sh\n/abc',
    '\x60\x60\x60\n/review',
    'a \x60b /review',
  ])('ignores path and code text %s', (text) => {
    expect(slashToken(text, text.length, text.length)).toBeUndefined()
  })
  it('does not capture pasted code, dragged text, undo, selections or the middle of a path', () => {
    for (const type of ['insertFromPaste', 'insertFromDrop', 'historyUndo'])
      expect(slashToken('/review', 7, 7, type)).toBeUndefined()
    expect(slashToken('/review.md', 7, 7)).toBeUndefined()
    expect(slashToken('/review ', 7, 8)).toBeUndefined()
    expect(slashToken('~~~sql\nSELECT 1\n~~~\n/', 21, 21)?.query).toBe('')
  })
  it('replaces only a middle token and selects the first nonempty variable including braces', () => {
    const text = '🌙 {{前文}} /copy 保留'
    const caret = text.indexOf(' 保留')
    const token = slashToken(text, caret, caret)!
    const next = inlinePrompt(text, token.start, token.end, {
      prompt: '注释\r\n{{ }} {{ 名称 }}，{{值}}',
    })
    expect(next.text).toBe('🌙 {{前文}} 注释\n{{ }} {{ 名称 }}，{{值}} 保留')
    expect(next.text.slice(next.start, next.end)).toBe('{{ 名称 }}')
    expect(firstVariable('{{ }} {{bad\nbreak}}')).toBeUndefined()
    expect(inlinePrompt(' /q end', 1, 3, { prompt: '文本' })).toEqual({
      text: ' 文本 end',
      start: 3,
      end: 3,
    })
  })
})

describe('v4.8 local search and filters', () => {
  const body = 'intro needle\n~~~ts\r\nconst key = "[x].*";\r\n~~~\r\nend'
  const first = { ...thread('first', message('Needle', 'user'), message(body)), pinned: true }
  const other = thread('second', message('needle', 'user'))
  const docs = [first, other].map((c) => indexConversation(c))
  it('distinguishes code-only, assistant-only, pinned, user and title results', () => {
    const all = { ...noFilters, body: 'needle' }
    expect(searchIndex(docs, all).total).toBe(3)
    expect(searchIndex(docs, { ...all, kind: '仅代码块' }).total).toBe(0)
    expect(searchIndex(docs, { ...all, kind: '仅助手回复' }).items).toMatchObject([
      { role: 'assistant', id: 'first' },
    ])
    expect(searchIndex(docs, { ...all, kind: '仅已置顶会话' }).total).toBe(2)
    expect(searchIndex(docs, { ...all, body: 'FIRST' }).items).toMatchObject([
      { role: 'title', message: 'assistant', time },
    ])
    expect(searchIndex(docs, { ...all, body: 'FIRST', kind: '仅助手回复' }).total).toBe(0)
    expect(searchIndex(docs, { ...all, body: '[x].*', kind: '仅代码块' }).items).toMatchObject([
      { role: 'assistant', language: 'ts', snippet: 'const key = "[x].*";' },
    ])
    expect(searchIndex(docs, all, 1)).toMatchObject({ total: 3, items: [{ id: 'first' }] })
    expect(searchIndex(docs, all, Infinity, new Set(['first'])).total).toBe(1)
  })
  it('does not duplicate a title hit, and never indexes system messages, hidden reasoning or attachments', () => {
    const c = thread('first', message('system-only', 'system'), {
      ...message('first'),
      attachments: [{ kind: 'text', name: 'private.txt', text: 'attachment-only' }],
      reasoningContent: 'reasoning-only',
    })
    expect(findTurns(c, { ...noFilters, body: 'first' })).toHaveLength(1)
    expect(JSON.stringify(indexConversation(c))).not.toMatch(/-only|private\.txt/)
  })
  it('searches a code term in the same block as the language and snippet', () => {
    const c = thread('scoped', message('~~~js\nlet answer\n~~~\n~~~ts\nconst foo\n~~~'))
    const filters = { ...noFilters, body: 'answer', kind: '仅代码块' as const, snippet: 'foo' }
    expect(findTurns(c, filters)).toEqual([])
    expect(findTurns(c, { ...filters, body: 'const', language: 'typescript' })).toHaveLength(1)
  })
  it('keeps context at Unicode offsets and literal punctuation', () => {
    const text = 'İ'.repeat(140) + '🌙' + 'b'.repeat(54) + '[x*] end'
    const hit = findTurns(thread('demo', message(text)), { ...noFilters, body: '[x*]' })[0]!
    expect(hit.snippet).toBe('…🌙' + 'b'.repeat(54) + '[x*] end')
    expect(excerpt('a'.repeat(171) + '🌙 end', 'a', 0)).toBe('a'.repeat(171) + '🌙…')
  })
  it('reads summaries once, overlays live messages and checks scope again after reading', async () => {
    const reject = { ...thread('wrong', message('cross')), source: 'live' as const }
    const rows = [first, other, reject, thread('pending', message('removed'))]
    const db = {
      listConversationSummaries: vi.fn(async () => ({ items: rows, nextCursor: null })),
      getConversation: vi.fn(async (id: string) => rows.find((c) => c.id === id)),
      listSearchScopes: vi.fn(),
    } as unknown as ConversationStore
    const stage = pendingHistory(db).stage([rows[3]!], vi.fn(), vi.fn())
    const cache: SearchDocument[] = []
    await readLibrary(
      db,
      first,
      false,
      new AbortController().signal,
      (page) => cache.push(...page),
      (id) => (id === other.id ? thread(id, message('live reply')) : undefined),
    )
    expect(cache.map((d) => d.id)).toEqual(['first', 'second'])
    for (const q of ['live', 'reply', 'Live Reply'])
      expect(searchIndex(cache, { ...noFilters, body: q }).total).toBe(1)
    expect(db.listConversationSummaries).toHaveBeenCalledOnce()
    expect(db.listSearchScopes).not.toHaveBeenCalled()
    expect(db.getConversation).toHaveBeenCalledExactlyOnceWith('wrong')
    stage.action?.run()
  })
  it('publishes recent rows first and keeps later matches when a record is unreadable', async () => {
    const unreadable = thread('missing', message('hidden'))
    const wrong = thread('alias', message('wrong'))
    const db = {
      listConversationSummaries: vi
        .fn()
        .mockResolvedValueOnce({
          items: [first, unreadable],
          nextCursor: { id: first.id, updatedAt: time },
        })
        .mockResolvedValueOnce({ items: [wrong, other], nextCursor: null }),
      getConversation: vi.fn(async (id: string) => {
        if (id === unreadable.id) throw new Error('read failed')
        return id === wrong.id ? thread('bad-id', message('hidden')) : other
      }),
    } as unknown as ConversationStore
    const delivered: string[][] = []
    await expect(
      readLibrary(
        db,
        first,
        false,
        new AbortController().signal,
        (rows) => delivered.push(rows.map((r) => r.id)),
        () => undefined,
      ),
    ).rejects.toThrow('部分本地记录')
    expect(delivered).toEqual([['first'], ['second']])
    expect(db.listConversationSummaries).toHaveBeenCalledTimes(2)
  })
  it('cancels a slow page without publishing stale results', async () => {
    const ctrl = new AbortController()
    const db = {
      listConversationSummaries: async () => ({ items: [other], nextCursor: null }),
      getConversation: async () => {
        ctrl.abort()
        return other
      },
    } as unknown as ConversationStore
    const update = vi.fn()
    await readLibrary(db, first, false, ctrl.signal, update, () => undefined)
    expect(update).not.toHaveBeenCalled()
  })
  it('matches a rolling seven days and pins without reading message bodies', () => {
    const now = Date.parse(time)
    expect(summaryMatch(first, '已置顶')).toBe(true)
    expect(summaryMatch(other, '已置顶')).toBe(false)
    expect(summaryMatch(first, '近期活跃', now + 7 * 86400000)).toBe(true)
    expect(summaryMatch(first, '近期活跃', now + 7 * 86400000 + 1)).toBe(false)
    expect(summaryMatch({ ...first, updatedAt: 'invalid' }, '近期活跃', now)).toBe(false)
    expect(summaryMatch(first, '含代码')).toBeUndefined()
    expect(historyMatch(first, '含代码')).toBe(true)
    expect(historyMatch(thread('x', message(body, 'user')), '含代码')).toBe(true)
    expect(
      historyMatch(thread('x', { ...message('hi'), versions: [message(body)] }), '含代码'),
    ).toBe(true)
    expect(historyMatch(thread('x', message('~~~js\nx')), '含代码')).toBe(false)
    expect(historyMatch(thread('x', message(body, 'system')), '含代码')).toBe(false)
  })
  it('shares closed-fence boundaries with the canvas, including CRLF, blank lines and longer fences', () => {
    const text =
      '  ~~~~sql\r\nselect 1;\r\n~~~\r\n\r\n~~~~~\r\n\x60\x60\x60\nabc\n\x60\x60\x60\n~~~open\nhi'
    const blocks = Array.from(codeFences(text))
    expect(blocks.map((b) => b.closed)).toEqual([true, true, false])
    const m = message(text)
    const items = artifacts([m])
    expect(items.map((a) => a.source)).toEqual(['select 1;\n~~~\n', 'abc'])
    expect(applyCanvas(m, items[0]!, 'select 2;').content).toContain('sql\r\nselect 2;\r\n~~~~~')
    expect(applyCanvas(m, items[1]!, 'def').content).toContain('\x60\x60\x60\ndef\n\x60\x60\x60')
  })
})
