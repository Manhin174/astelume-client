import { describe, expect, it } from 'vitest'
import { cosine, indexDocument, knowledgePrompt, retrieve, rrf } from '../src/retrieval'

describe('local project retrieval', () => {
  it('finds Chinese bigrams, full-width Latin, and code symbols in stored terms without a server', () => {
    const docs = [
      indexDocument('1', 'manual.md', '请执行所有变更，文档搜索使用 ＢＭ２５。'),
      indexDocument('2', 'app.py', 'def load_sheet(file_name): return 42'),
      indexDocument('3', 'other', 'Unrelated recipes for dinner'),
    ]
    for (const term of ['bm25', '搜索', '文档搜索'])
      expect(retrieve('p', docs, term).map((m) => m.passage.documentId)).toEqual(['1'])
    expect(retrieve('p', docs, 'load_sheet file_name').map((m) => m.passage.documentId)).toEqual([
      '2',
    ])
    expect(retrieve('p', docs, 'completelyDifferentToken')).toEqual([])
    expect(retrieve('p', docs, '')).toEqual([])
    expect(retrieve('p', [], 'empty')).toEqual([])
  })
  it('preserves UTF-16 offsets across CRLF, astral characters, repeated fragments, punctuation and long lines', () => {
    const text =
      'a'.repeat(899) + '𝛂\r\n'.repeat(150) + 'passage selected\r\n' + '与'.repeat(880) + '。终点'
    const source = indexDocument('b', 'input.md', text)
    expect(source.chunks.map((c) => text.slice(c.start, c.end)).join('')).toBe(text)
    expect(
      source.chunks.every(
        (c) =>
          c.end - c.start <= 900 &&
          !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(text.slice(c.start, c.end)),
      ),
    ).toBe(true)
    const hit = retrieve('p', [source], 'passage selected')[0]!
    expect(hit.passage).toMatchObject({ projectId: 'p', documentId: 'b', title: 'input.md' })
    expect(hit.text).toBe(text.slice(hit.passage.start, hit.passage.end))
    expect(hit.text).toContain('passage selected\r\n')
    expect(knowledgePrompt([hit])).toContain('[KB-1] input.md\n' + hit.text)
    expect(knowledgePrompt([])).toBe('')
  })
  it('normalizes BM25 term frequency by length and caps context at the requested number of passages', () => {
    const docs = [
      'cat cat feline',
      'cat ' + 'fluff '.repeat(60),
      ...Array<string>(12).fill('cat fluff'),
    ].map((t, i) => indexDocument(String(i), 'c.md', t))
    expect(retrieve('p', docs, 'cat', undefined, 1)[0]?.passage.documentId).toBe('0')
    expect(retrieve('p', docs, 'cat')).toHaveLength(4)
    expect(retrieve('p', docs, 'cat', undefined, 10)).toHaveLength(8)
    expect(retrieve('p', docs, 'cat', undefined, -1)).toEqual([])
  })
  it('ranks by RRF and uses only dimensions and model of the enabled embedding index', () => {
    const docs = ['cat cat cat', 'kitten', 'cat feline', 'pet', 'wolf'].map((t, i) => ({
      ...indexDocument('d' + i, 'd.md', t),
      vectorModel: i === 3 ? 'old' : 'enabled',
      vectors: [[[0, -1], [0, 1], [0.1, 0.9], [0, 1], [1]][i]!],
    }))
    expect(
      rrf([
        [4, 3],
        [1, 3],
      ]),
    ).toEqual([3, 4, 1])
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1)
    expect(cosine([1], [1, 1])).toBe(-1)
    expect(cosine([NaN, 0], [0, 1])).toBe(-1)
    expect(cosine([0, 0], [1, 0])).toBe(-1)
    expect(retrieve('p', docs, 'cat').map((m) => m.passage.documentId)).toEqual(['d0', 'd2'])
    expect(
      retrieve('p', docs, 'cat', { model: 'enabled', value: [0, 1] }).map(
        (m) => m.passage.documentId,
      ),
    ).toEqual(['d2', 'd0', 'd1'])
    expect(retrieve('p', docs, 'other', { model: 'unknown', value: [0, 1] })).toEqual([])
  })
  it.each([
    ['notes', ' '],
    ['test.key', 'sk-abc123456'],
    ['a.md', 'x'.repeat(524289)],
    ['a.md', '中'.repeat(174763)],
    ['13900139000.md', 'hello'],
    ['a.md', 'postgres://u:pass@example.test/db'],
    ['\nfalse source', 'article'],
  ])('rejects unindexable input from %s', (name, text) => {
    expect(() => indexDocument('1', name, text)).toThrow()
  })
})
