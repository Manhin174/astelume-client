// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CodeFrame } from '@astelume/ui-kit'
import type { ChatMessage } from '@astelume/core-sdk'
import {
  artifacts,
  createArtifactReader,
  tableData,
  type Artifact,
} from '../src/workbench/artifacts'
import { preview } from '../src/workbench/preview'
import { inertSvg, previewCsp, previewDocument, splitHtml } from '../src/workbench/sandbox'
import { normalizeMath } from '../src/workbench/MarkdownBody'
import Formula from '../src/workbench/Formula'
import { readFile } from '../src/workbench/files'

afterEach(cleanup)
const record = (content: string): ChatMessage => ({
  id: 'm',
  role: 'assistant',
  content,
  createdAt: new Date(0).toISOString(),
  state: 'complete',
})
const item = (kind: Artifact['kind'], source: string): Artifact => ({
  kind,
  source,
  language: kind,
  id: 'a',
  title: 'fixture',
  filename: 'a',
  messageId: 'm',
  version: 0,
})

it('reuses immutable fences, invalidates updated replies and renumbers files after a deletion', () => {
  const read = createArtifactReader()
  const first = record('~~~js\nfirst\n~~~')
  const second = { ...record('~~~js\nsecond\n~~~'), id: 'two' }
  const tail = { ...record('~~~js\npartial'), id: 'three', state: 'streaming' as const }
  const initial = read([first, second, tail])
  expect(initial).toHaveLength(2)
  const next = read([first, second, { ...tail, content: tail.content + '\n~~~' }])
  expect(next[0]).toBe(initial[0])
  expect(next[1]).toBe(initial[1])
  expect(next[2]?.filename).toBe('astelume-3.js')
  expect(read([second])[0]?.filename).toBe('astelume-1.js')
  const changed = { ...second, content: '~~~html\nnew\n~~~', version: 1, versions: [second] }
  const updated = read([changed])
  expect(updated).toEqual(artifacts([changed]))
  expect(updated[1]?.source).toBe('new')
})
it('indexes only closed assistant artifacts and preserves versions, explicit documents and Diff steps', () => {
  const code = '~~~html\n<h1>First</h1>\n~~~'
  const message = {
    ...record('~~~html\n<h1>Second</h1>\n~~~\n~~~js\nlet a=1\n~~~'),
    versions: [record(code)],
    version: 1,
  }
  const list = artifacts([
    { ...record(code), role: 'user' },
    message,
    {
      ...record('# Document\nBody'),
      steps: [{ kind: 'diff', title: 'Review', content: '-old\n+new' }],
    },
  ])
  expect(list.map((a) => [a.kind, a.version])).toEqual([
    ['html', 0],
    ['html', 1],
    ['javascript', 1],
    ['diff', 0],
    ['markdown', 0],
  ])
  expect(artifacts([{ ...record(code.slice(0, -3)), state: 'streaming' }])).toEqual([])
  expect(artifacts([{ ...record(code + '\n'), state: 'streaming' }])).toHaveLength(1)
  expect(artifacts([record('<svg viewBox="0 0 5 5"></svg>')])[0]?.kind).toBe('svg')
  expect(artifacts([record('~~~rust\n' + 'let x=1;\n'.repeat(32) + '~~~')])[0]?.kind).toBe('code')
})
it('emits the strict document policy before styles or code and never interpolates a guest program as a native script', () => {
  const { markup, css, program } = splitHtml(
    '<base href="https://outside.test/"><meta http-equiv=refresh content="0;URL=https://outside.test/">' +
      '<style>@import "https://outside.test/a";h1 {color: blue}</style>' +
      '<form action="https://outside.test"><a href="https://outside.test" ping="/leak">No</a></form>' +
      '<iframe src="https://outside.test"></iframe><img src="//outside.test" onerror="parent.pwned=true">' +
      '<button onclick="this.textContent=1">Run</button><script src="//outside.test"></script>' +
      '<script>window.parent.document.title="guest";fetch("https://outside.test")</script>',
  )
  expect(markup).not.toMatch(
    /<iframe|<form|<base|<meta|<script|onerror|onclick|href=|ping=|outside\.test/,
  )
  expect(css).not.toContain('@import')
  expect(program).toContain('addEventListener')
  const digest = createHash('sha256').update('trusted()').digest('base64')
  expect(() => previewDocument(markup, css, program, 'trusted()')).toThrow('无法验证本地脚本')
  const html = previewDocument(markup, css, program, 'trusted()', digest)
  expect(html).toContain("script-src 'sha256-" + digest + "'")
  expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style>'))
  expect(html).toContain(previewCsp)
  for (const directive of [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "form-action 'none'",
  ])
    expect(previewCsp).toContain(directive)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(Array.from(doc.scripts, (s) => s.textContent)).toEqual(['trusted()'])
  expect(doc.body.dataset.program).toBe(program)
  expect(doc.querySelector('meta[name=referrer]')?.getAttribute('content')).toBe('no-referrer')
  const escaped = previewDocument(
    '',
    'body{}</style><script>alert(1)</script>',
    '"></body><script>evil()</script>',
    'trusted()',
    digest,
  )
  expect(
    Array.from(new DOMParser().parseFromString(escaped, 'text/html').scripts, (s) => s.textContent),
  ).toEqual(['trusted()'])
})
it('drops SVG resources before native parsing and renders static artifacts without script permissions', async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><image href="https://outside.test"/><script>alert(1)</script><foreignObject><iframe src="/"></iframe></foreignObject><circle cx="1" cy="2" r="3"/></svg>'
  expect(inertSvg(svg)).not.toMatch(/outside\.test|onload|<image|<script|foreignObject|<iframe/)
  const result = await preview(item('svg', svg))
  expect(result.scripts).toBe(false)
  expect(result.html).toContain("script-src 'none'")
  expect(result.html).toContain('<circle')
  await expect(preview(item('svg', 'not SVG'))).rejects.toThrow('SVG 无效')
})
it.each([
  '%%{init: {"securityLevel":"loose"}}%%\ngraph LR\n A-->B',
  '---\nconfig: {}\n---\ngraph TD\n A-->B',
  'graph TD\n A-->B\n click A "https://outside.test"',
])('rejects Mermaid configuration or link directives', async (source) => {
  await expect(preview(item('mermaid', source))).rejects.toThrow('不支持外部指令')
})
it('normalizes both TeX delimiter styles but preserves inline and fenced code', () => {
  const quote = String.fromCharCode(96)
  const code = quote + '\\(literal\\)' + quote + '\n~~~text\n$$untouched$$\n~~~'
  expect(normalizeMath(code)).toBe(code)
  expect(normalizeMath('\\(x\\) + $y$')).toBe('$x$ + $y$')
  expect(normalizeMath('\\[a+b\\]').trim()).toBe('$$\na+b\n$$')
  expect(normalizeMath('$$a+b$$').trim()).toBe('$$\na+b\n$$')
})
it('renders local KaTeX but never permits embedded links or HTML', () => {
  const view = render(<Formula block source={'\\frac{a}{b}'} />)
  expect(view.container.querySelector('.katex-display math')).toBeTruthy()
  for (const source of [
    '\\href{https://outside.test}{x}',
    '\\htmlStyle{color:red}{x}',
    '\\includegraphics{https://outside.test/image.png}',
  ]) {
    view.rerender(<Formula block={false} source={source} />)
    expect(view.container.querySelector('a,img,[style*="color:red"]')).toBeNull()
  }
})
it('copies complete highlighted code, including folded rows, while keeping source text inert', async () => {
  const user = userEvent.setup()
  const copy = vi.fn(async () => {})
  const show = vi.fn()
  const source = 'const sample = "<script>data</script>";\n'.repeat(31) + 'const end=1;'
  const view = render(<CodeFrame code={source} language="typescript" copy={copy} preview={show} />)
  await waitFor(() => expect(view.container.querySelector('.syntax-keyword')).toBeTruthy())
  expect(view.container.querySelector('script')).toBeNull()
  expect(view.container.querySelectorAll('.syntax-line')).toHaveLength(12)
  const button = (name: string) => screen.getByRole('button', { name })
  await user.click(button('复制代码'))
  expect(copy).toHaveBeenCalledWith(source)
  expect(button('已复制')).toBeVisible()
  await user.click(button('展开全部 32 行'))
  await user.click(button('行号'))
  await user.click(button('自动换行'))
  await user.click(button('在右侧预览'))
  expect(view.container.querySelectorAll('.wrap-code .syntax-line[data-number]')).toHaveLength(32)
  expect(show).toHaveBeenCalledOnce()
})
it('escapes spreadsheet formulas and quoted cells for CSV and plain table copy', () => {
  expect(
    tableData(
      [
        ['a"b', '1,2'],
        ['  =SUM(A1)', '@evil'],
      ],
      true,
    ),
  ).toBe('"a""b","1,2"\r\n"\'  =SUM(A1)","\'@evil"')
  expect(tableData([['a\nb', '+cmd']], false)).toBe("a b\t'+cmd")
})
it('checks files before reading and refuses malformed, binary and unsupported attachments', async () => {
  await expect(readFile(new File(['hello'], 'test.ts'))).resolves.toEqual({
    kind: 'text',
    name: 'test.ts',
    text: 'hello',
  })
  for (const file of [
    new File(['\0bin'], 'file.rs'),
    new File(['hello'], 'x.pdf'),
    new File([], 'empty.txt'),
    new File(['not an image'], 'fake.gif', { type: 'image/gif' }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }),
    new File([new Uint8Array(512 * 1024 + 1)], 'big.json'),
  ])
    await expect(readFile(file)).rejects.toThrow()
})
