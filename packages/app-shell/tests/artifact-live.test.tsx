// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type ChatMessage } from '@astelume/core-sdk'
import { ShellContext } from '../src/context'
import { ArtifactPane } from '../src/workbench/ArtifactPane'
import { artifacts } from '../src/workbench/artifacts'
import { checkpoint, type SnapshotBook } from '../src/workbench/snapshots'
import { markdownPreview } from '../src/workbench/markdownPreview'
import type { Chat } from '../src/workbench/useConversations'
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('retains a bounded per-session edit history, excluding empty, duplicate and sensitive drafts', () => {
  const book: SnapshotBook = new Map()
  const sensitive = (s: string) => s.includes('simulated-auth')
  for (const text of ['', '  ', 'simulated-auth', 'sk-1234567890abcdefghi', 'x'.repeat(512001)])
    expect(checkpoint(book, 'a', text, false, sensitive)).toBe(false)
  for (let i = 0; i < 28; i++)
    expect(checkpoint(book, 'a', 'draft ' + i, i === 27, sensitive)).toBe(true)
  expect(checkpoint(book, 'a', 'draft 27', false, sensitive)).toBe(false)
  expect(book.get('a')).toHaveLength(24)
  expect(book.get('a')?.[0]).toMatchObject({ source: 'draft 27', generated: true })
  for (let i = 0; i < 34; i++) checkpoint(book, String(i), 'sample', false, sensitive)
  expect(book.size).toBe(32)
  expect(book.has('a')).toBe(false)
  for (let i = 0; i < 5; i++) checkpoint(book, 'large', '界'.repeat(500000) + i, false, sensitive)
  expect([...book.values()].flat().reduce((n, v) => n + v.source.length, 0)).toBeLessThanOrEqual(
    2000000,
  )
})
it('renders Markdown as an inert document including tasks, tables, and raw script examples', () => {
  const markup = markdownPreview(
    '# Hello\n\n- [x] done\n- [ ] pending\n\n|A|B|\n|-|-|\n|1|2|\n\n<script>document.cookie</script>\n\n![bad](https://outside.example/x) [bad](javascript:alert(1))',
  )
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  expect(doc.querySelector('h1')?.textContent).toBe('Hello')
  expect(doc.querySelector('table')).not.toBeNull()
  expect(doc.body.textContent).toContain('☑')
  expect(doc.body.textContent).toContain('☐')
  expect(doc.querySelector('script,input,iframe,[src],[href],[onload]')).toBeNull()
  expect(markup).toContain("script-src 'none'")
  expect(markup).toContain("connect-src 'none'")
})
it('re-renders the latest split draft, compares it and restores an edit without rewriting the reply', async () => {
  const message: ChatMessage = {
    id: 'm1',
    role: 'assistant',
    createdAt: '2026-12-28T14:10:00Z',
    source: 'demo',
    state: 'complete',
    content: '~~~markdown\n# Original\n~~~',
  }
  const items = artifacts([message])
  const current = { id: 't1', model: 'test', messages: [message] }
  const change = vi.fn()
  const chat = { current, mode: 'single', latest: { current }, change } as unknown as Chat
  const book: SnapshotBook = new Map()
  const fixture = {
    copy: vi.fn(),
    notify: vi.fn(),
    adapter: { shell: {} },
    gateway: { demo: true, containsSecret: () => false },
  }
  render(
    <ShellContext.Provider
      value={fixture as unknown as ComponentProps<typeof ShellContext.Provider>['value']}
    >
      <ArtifactPane
        drafts={new Map()}
        snapshots={book}
        chat={chat}
        items={items}
        item={items[0]!}
        select={vi.fn()}
        toggle={vi.fn()}
        full={false}
      />
    </ShellContext.Provider>,
  )
  fireEvent.click(screen.getByText('实时分屏'))
  const editor = await screen.findByLabelText('编辑产物源码', {}, { timeout: 3000 })
  const edit = (value: string) => fireEvent.change(editor, { target: { value } })
  edit('# Draft 1')
  const frame = await screen.findByTitle('Markdown 隔离预览', {}, { timeout: 3000 })
  expect(frame).toHaveAttribute('sandbox', '')
  await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('Draft 1'))
  await waitFor(() => expect([...book.values()][0]?.length).toBe(1))
  edit('# Draft 2')
  edit('# Latest')
  await waitFor(() => expect(frame.getAttribute('srcdoc')).toContain('Latest'))
  expect(frame.getAttribute('srcdoc')).not.toContain('Draft 2')
  fireEvent.click(screen.getByText(/版本记录 · 当前/))
  fireEvent.click(screen.getByLabelText('比较快照 1'))
  const diff = await screen.findByRole('region', { name: '逐行差异' })
  expect(diff).toHaveTextContent('Draft 1')
  expect(diff).toHaveTextContent('Latest')
  fireEvent.click(screen.getByText('恢复到编辑器'))
  expect(editor).toHaveValue('# Draft 1')
  expect(change).not.toHaveBeenCalled()
  expect(message.content).toContain('# Original')
  expect([...book.values()][0]?.some((v) => v.source === '# Latest')).toBe(true)
  expect(JSON.stringify(localStorage)).not.toContain('Draft 1')
})
