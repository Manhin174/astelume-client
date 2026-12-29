import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  applyHunks,
  patchChoices,
  parseUnifiedDiff,
  reviewFile,
  selectedEdits,
} from '../src/workbench/unifiedDiff'

import { artifacts } from '../src/workbench/artifacts'
const source = [
  'diff --git a/a.txt b/a.txt',
  'index 1234..5678 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,2 +1,3 @@ first',
  ' A',
  '-B',
  '+two',
  '+twin',
  '@@ -4 +5 @@ next',
  '-D',
  '\\ No newline at end of file',
  '+four',
  '\\ No newline at end of file',
  'diff --git a/new/file.md b/new/file.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/new/file.md',
  '@@ -0,0 +1 @@',
  '+created',
  '--- a/remove.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-old',
].join('\n')
const original = '\ufeffA\r\nB\r\nC\r\nD'
describe('工作区 Unified Diff', () => {
  it('parses multi-file fenced patches, attaches exact UTF-8 digests and applies only selected hunks', async () => {
    const files = parseUnifiedDiff('建议如下\n~~~diff\n' + source + '\n~~~\n完成')
    expect(files.map((f) => f.kind)).toEqual(['modify', 'create', 'delete'])
    const reviews = await Promise.all(
      files.map((f) => reviewFile(f, async (path) => (path === 'a.txt' ? original : 'old\n'))),
    )
    const sha256 = createHash('sha256').update(original).digest('hex')
    expect(selectedEdits(reviews)).toEqual([
      { path: 'a.txt', expectedSha256: sha256, content: '\ufeffA\r\ntwo\r\ntwin\r\nC\r\nfour' },
      { path: 'new/file.md', expectedSha256: null, content: 'created\n' },
      {
        path: 'remove.txt',
        expectedSha256: createHash('sha256').update('old\n').digest('hex'),
        content: null,
      },
    ])
    expect(selectedEdits(reviews, new Map([['a.txt', new Set([1])]]))).toEqual([
      { path: 'a.txt', expectedSha256: sha256, content: '\ufeffA\r\nB\r\nC\r\nfour' },
    ])
    expect(selectedEdits(reviews, new Map())).toEqual([])
  })
  it('preserves insertion positions, context, CRLF, and missing final newlines', () => {
    const [patch] = parseUnifiedDiff('--- a/x\r\n+++ b/x\r\n@@ -1,0 +2 @@\r\n+insert\r\n')
    expect(applyHunks(patch!, 'line\r\nnext')).toBe('line\r\ninsert\r\nnext')
    expect(() => applyHunks(patch!, null)).toThrow()
    expect(() => applyHunks(parseUnifiedDiff(source)[0]!, original.replace('B', 'C'))).toThrow()
    expect(() => applyHunks(parseUnifiedDiff(source)[2]!, 'old\nextra\n')).toThrow()
    expect(() => applyHunks(parseUnifiedDiff(source)[1]!, 'already here')).toThrow()
  })
  it('rejects ambiguous, incomplete, oversized or unsupported inputs', () => {
    for (const bad of [
      '~~~patch\n' + source,
      source + '\n' + source,
      source.replace('@@ -4 +5', '@@ -1 +2'),
      source.replace('@@ -1,2', '@@ -1,8'),
      source.replace('100644', '120000'),
      source.replace('+++ b/a.txt', '+++ b/renamed'),
      source.replace('+two', '?two'),
      '--- a/missing\n+++ b/missing\n',
      'Binary files a and b differ',
      'x'.repeat(2 * 1024 * 1024 + 1),
    ])
      expect(() => parseUnifiedDiff(bad)).toThrow()
  })
  it('refuses traversal, ADS, reserved names, secrets and deceptive path segments', () => {
    for (const path of [
      '../other',
      '/etc/issue',
      'nested//path',
      'a\\b',
      'C:/test',
      'foo:stream',
      'nul.txt',
      '.git/config',
      '.env.local',
      'id_rsa',
      'name\u202etxt',
      'dir./file',
      'dir/.gitignore',
    ]) {
      expect(() => parseUnifiedDiff(source.replaceAll('a.txt', path))).toThrow()
    }
  })
})

it('groups closed AI patch fences per reply without including another revision or tool output', () => {
  const body = [
    '~~~udiff',
    '--- a/first',
    '+++ b/first',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    '~~~',
    '另一处',
    '~~~unified-diff',
    '--- a/second',
    '+++ b/second',
    '@@ -1 +1 @@',
    '-c',
    '+d',
    '~~~',
  ].join('\n')
  const items = artifacts([
    {
      id: 'r',
      role: 'assistant',
      createdAt: 'now',
      source: 'demo',
      content: body,
      state: 'complete',
    },
  ])
  const choices = patchChoices([
    { ...items[0]!, id: 'older', version: 10 },
    ...items,
    { ...items[0]!, range: undefined, id: 'tool' },
  ])
  expect(choices).toHaveLength(4)
  expect(parseUnifiedDiff(choices[0]!.source).map((d) => d.path)).toEqual(['first', 'second'])
  expect(choices.slice(1).map((d) => d.id)).toEqual([...items.map((i) => i.id), 'older'])
})
