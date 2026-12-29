// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@astelume/core-sdk'
import { ShellContext } from '../src/context'
import { applyEvent } from '../src/workbench/run'
import Timeline from '../src/workbench/Timeline'
import { inlineSources, safeSources, SourceLink, Sources } from '../src/workbench/Citations'
import PassageLinks from '../src/workbench/PassageLinks'
import { PromptFields } from '../src/knowledge/PromptFields'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const shell = (ui: ReactNode, adapter: object, notify = vi.fn()) =>
  render(
    <ShellContext.Provider
      value={
        { adapter, notify, gateway: { demo: true } } as unknown as ComponentProps<
          typeof ShellContext.Provider
        >['value']
      }
    >
      {ui}
    </ShellContext.Provider>,
  )
const answer: ChatMessage = {
  id: 'a',
  role: 'assistant',
  content: '',
  createdAt: '2026-10-01T10:00:00Z',
  source: 'demo',
}
it('keeps observed tool records distinct from measured MCP results and excludes tool time from thinking', () => {
  const m = { ...answer }
  applyEvent(m, { type: 'reasoning', text: '整理需求' }, 1400)
  const tool = { type: 'step', kind: 'tool', key: 'step-1', title: 'lookup' } as const
  applyEvent(m, { ...tool, state: 'running', text: '参数\n{"id":7}' }, 1500)
  applyEvent(
    m,
    { ...tool, state: 'complete', elapsedMs: 232, text: '\n\n结果 · 232 ms\nfound' },
    1733,
  )
  applyEvent(m, { ...tool, key: 'step-2', text: '参数\nx\n\n结果 · 42 ms\nunverified' }, 1777)
  applyEvent(
    m,
    {
      ...tool,
      key: 'step-3',
      state: 'failed',
      text: '参数\n{}\n\n未执行或失败 · 0 ms\ndenied',
      elapsedMs: 0,
    },
    1800,
  )
  expect(m.steps).toHaveLength(3)
  expect(m.steps?.[0]).toMatchObject({ startedMs: 1500, elapsedMs: 232, state: 'complete' })
  const { container } = render(<Timeline message={{ ...m, state: 'complete', elapsedMs: 2300 }} />)
  const timeline = container.querySelector('details')!
  expect(timeline).toHaveAttribute('open')
  expect(timeline).toHaveTextContent('已思考 1.4 s')
  expect(timeline).toHaveTextContent('3 步 · 2.3 s')
  const steps = Array.from(container.querySelectorAll<HTMLElement>('.execution-step'))
  fireEvent.click(steps[0]!.querySelector('summary')!)
  expect(steps[0]).toHaveAttribute('open')
  expect(within(steps[0]!).getByText('found')).toBeInTheDocument()
  expect(steps[0]).toHaveTextContent('232 ms')
  expect(steps[0]).toHaveTextContent('已完成')
  expect(steps[1]).toHaveTextContent('仅记录')
  expect(steps[1]).toHaveTextContent('未收到工具输出')
  expect(steps[2]).toHaveTextContent('未执行或失败')
  expect(steps[2]).toHaveTextContent('denied')
  fireEvent.click(timeline.querySelector('summary')!)
  expect(timeline).not.toHaveAttribute('open')
})
it('does not leave a stopped step spinning', () => {
  render(
    <Timeline
      message={{
        ...answer,
        state: 'stopped',
        steps: [{ kind: 'tool', title: 'stop', content: '', state: 'running' }],
      }}
    />,
  )
  expect(screen.getByText('已停止')).toBeInTheDocument()
})
it('opens the correct answer rail, focuses the matching source and never interpolates the URL into Markdown', () => {
  const source = { title: 'Source [x](unsafe)', url: 'https://example.org/guide', endIndex: 2 }
  const items = [
    source,
    { title: 'bad', url: 'javascript:alert(1)' },
    { title: 'leak', url: 'https://account:private@example.com/' },
  ]
  const openCitation = vi.fn(async () => {})
  expect(safeSources(items)).toEqual([source])
  expect(inlineSources('你好。', [source])).toBe('你好[1](#astelume-source-1)。')
  const row = (
    <article className="answer">
      <SourceLink source={source} index={1} />
      <Sources items={items} />
    </article>
  )
  const { container } = shell(
    <>
      {row}
      {row}
    </>,
    { shell: { openCitation } },
  )
  fireEvent.click(container.querySelectorAll('.citation-badge')[1]!)
  expect(openCitation).not.toHaveBeenCalled()
  const rails = container.querySelectorAll('.source-list')
  expect(rails[0]).not.toHaveAttribute('open')
  expect(rails[1]).toHaveAttribute('open')
  const card = rails[1]!.querySelector('a')!
  expect(card).toHaveFocus()
  expect(card).toHaveTextContent('example.org')
  expect(card.rel).toContain('noopener noreferrer')
  expect(card).toHaveAttribute('referrerpolicy', 'no-referrer')
  fireEvent.click(card)
  expect(openCitation).toHaveBeenCalledWith(source.url)
})
it('reads a matching project chunk locally and jumps to the focused original document', async () => {
  const item = { documentId: 'd', projectId: 'p', start: 3, end: 8, title: 'notes.md' }
  const list = vi.fn(async () => [
    { id: 'd', name: 'notes.md', text: 'aaaHELLOend', chunks: [{ start: 3, end: 8 }] },
  ])
  const chat = {
    indexScope: 'demo',
    projects: [{ id: 'p', name: 'Alpha', references: [], systemPrompt: '' }],
    saveProject: vi.fn(),
    deleteProject: vi.fn(),
  }
  const { container } = shell(<PassageLinks passages={[item]} chat={chat} />, {
    projectIndex: { list },
    capabilities: { knowledge: {} },
  })
  expect(list).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/KB-1/))
  const dialog = await screen.findByRole('dialog', { name: '知识库原文 · notes.md' })
  expect(list).toHaveBeenCalledWith('demo', 'p')
  expect(dialog.querySelector('mark')?.textContent).toBe('HELLO')
  expect(container).not.toHaveTextContent('HELLO')
  fireEvent.click(screen.getByText('前往项目资料'))
  await waitFor(() => expect(document.querySelector('[data-reference=true]')).toHaveFocus(), {
    timeout: 3000,
  })
  expect(await screen.findByRole('dialog', { name: '编辑项目' })).toHaveTextContent('notes.md')
})
it('refuses a stale passage even when the local document ID matches', async () => {
  const notify = vi.fn()
  const item = { documentId: 'd', projectId: 'p', start: 0, end: 20, title: 'notes.md' }
  const list = vi.fn(async () => [{ id: 'd', text: 'hidden', chunks: [{ start: 0, end: 6 }] }])
  shell(
    <PassageLinks
      passages={[item]}
      chat={{ indexScope: 'demo', projects: [], saveProject: vi.fn(), deleteProject: vi.fn() }}
    />,
    { projectIndex: { list } },
    notify,
  )
  fireEvent.click(screen.getByText(/KB-1/))
  await waitFor(() => expect(notify).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('fills repeated template fields once and does not recursively expand the supplied value', () => {
  const insert = vi.fn()
  render(
    <PromptFields
      title="评审"
      prompt="{{语言}} / {{问题}} / {{语言}}"
      insert={insert}
      close={vi.fn()}
    />,
  )
  const fields = screen.getAllByRole('textbox')
  expect(fields).toHaveLength(2)
  fireEvent.change(fields[0]!, { target: { value: '{{问题}}' } })
  expect(screen.getByText('填入对话')).toBeDisabled()
  fireEvent.change(fields[1]!, { target: { value: '测试' } })
  fireEvent.keyDown(fields[1]!, { key: 'Enter', ctrlKey: true })
  expect(insert).toHaveBeenCalledExactlyOnceWith('{{问题}} / 测试 / {{问题}}')
})
