// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { choose } from './controls'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  AsyncTaskQueue,
  WebPlatformAdapter,
  TauriPlatformAdapter,
  memoryPrefix,
  instructionsKey,
  type NetworkService,
  type NetworkStatus,
} from '@astelume/platform-bridge'
import {
  newTask,
  defaultLane,
  sampleCatalog,
  type StreamEvent,
  type ChatMessage,
} from '@astelume/core-sdk'
import { AppShell } from '../src'
import { useTaskMonitor } from '../src/useTaskMonitor'
import { useMetrics } from '../src/workbench/metrics'
import { usePersonal } from '../src/personal'
import { publishTargets, quickTargets } from '../src/quickModels'
import { QuickAsk } from '../src/QuickAsk'
import { commandScore, toggleManagedProxy } from '../src/workbench/CommandPalette'
import { shareBlocks, redactForShare, imagePages, drawShare } from '../src/workbench/shareImage'
import { readFile } from '../src/workbench/files'
import { safeSources, inlineSources } from '../src/workbench/Citations'
import { savePreference } from '../src/appearance'

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function web() {
  const transport = vi.fn(async () => new Response(null, { status: 503 }))
  const adapter = new WebPlatformAdapter('web', transport)
  return { adapter, transport }
}
const answer: ChatMessage = {
  id: 'a',
  role: 'assistant',
  content: 'private prompt',
  route: { ...defaultLane('model'), group: 'group' },
  state: 'complete',
  cost: { currency: 'USD', total: 0.125, minimum: false },
  createdAt: '2026-12-27T00:00:00Z',
}
it('bounds local metrics, separates scopes, and keeps text, stop, demo and prior days out', () => {
  const { result, rerender } = renderHook(({ scope }) => useMetrics(scope), {
    initialProps: { scope: 'demo' },
  })
  act(() => result.current.record(answer))
  expect(result.current.stats.size).toBe(0)
  rerender({ scope: 'live' })
  act(() => {
    for (let i = 0; i < 40; i++) result.current.record({ ...answer, ttftMs: i })
    result.current.record({ ...answer, state: 'stopped' })
    result.current.record({ ...answer, state: 'error', cost: undefined })
  })
  expect(result.current.stats.get('group')).toMatchObject({ count: 32, rate: 97, ttft: 24 })
  expect(result.current.today.USD).toBe(5)
  const key = 'astelume.metrics.v1.live'
  expect(localStorage.getItem(key)).not.toContain('private prompt')
  localStorage.setItem(
    key,
    JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), day: 'yesterday' }),
  )
  act(() => window.dispatchEvent(new StorageEvent('storage', { key })))
  expect(result.current.today.USD).toBeUndefined()
  expect(result.current.stats.get('group')?.count).toBe(32)
  rerender({ scope: 'other' })
  expect(result.current.stats.size).toBe(0)
  act(() => {
    for (let i = 0; i < 101; i++)
      result.current.record({ ...answer, route: { ...defaultLane('m'), group: 'g' + i } })
  })
  expect(result.current.stats.size).toBe(96)
  expect(result.current.stats.has('g0')).toBe(false)
})
it('stores editable local preferences and rejects credential-bearing memories and preference keys', () => {
  const notify = vi.fn()
  const { result } = renderHook(() => usePersonal((value) => value.includes('live-opaque'), notify))
  expect(result.current.settings).toEqual({
    turnLimit: 0.2,
    contextLimit: 80000,
    dailyBudget: 0,
    sessionBudget: 0,
    dailyBudgetCny: 0,
    sessionBudgetCny: 0,
    monthlyBudget: 0,
    threshold: 1,
    autoTitle: true,
    speech: 'browser',
    dictation: 'browser',
  })
  act(() => {
    result.current.update({ threshold: 0, autoTitle: false })
    result.current.save('instructions', 'Answer in Chinese')
    result.current.save('memory', 'old', 'item')
  })
  expect(result.current.settings.autoTitle).toBe(false)
  expect(result.current.prompt).toContain('Answer in Chinese')
  expect(result.current.prompt).toContain('old')
  act(() => {
    result.current.save('memory', 'new', 'item')
  })
  expect(result.current.memories).toEqual([{ id: 'item', text: 'new' }])
  act(() => {
    result.current.save('memory', '', 'item')
    result.current.save('instructions', '')
  })
  expect(result.current.prompt).toBe('')
  expect(localStorage.getItem(instructionsKey)).toBeNull()
  expect(localStorage.getItem(memoryPrefix + 'item')).toBeNull()
  for (const text of [
    'live-opaque',
    'sk-a',
    'access_token=example',
    'Bearer synthetic',
    'token=fixture',
  ]) {
    expect(result.current.save('memory', text)).toBe(false)
    expect(JSON.stringify(localStorage)).not.toContain(text)
  }
  expect(savePreference('sk-sample', {})).toBe(false)
  expect(savePreference('a', { value: 'access_token=foo' })).toBe(false)
})
it('honors quoted CSV records, text limits, namespaces and UTF-8, and rejects disguised binaries', async () => {
  const file = (name: string, body: string) => readFile(new File([body], name))
  await expect(file('ledger.CSV', 'a,b\r\n1,"a,\nb"\n2,"c""d"')).resolves.toMatchObject({
    kind: 'text',
    rows: 3,
  })
  await expect(file('memo.md', '# Good')).resolves.toEqual({
    name: 'memo.md',
    kind: 'text',
    text: '# Good',
  })
  await expect(file('memo.txt', '文字')).resolves.toMatchObject({ text: '文字' })
  await expect(file('zero.txt', '\0')).rejects.toThrow()
  await expect(file('too.txt', 'x'.repeat(512 * 1024 + 1))).rejects.toThrow()
  await expect(file('not.pdf', 'hello')).rejects.toThrow()
  await expect(file('not.xlsx', 'hello')).rejects.toThrow()
  await expect(file('not.docx', 'hello')).rejects.toThrow()
})
it('uses numeric citation fragments only and falls back after markdown', () => {
  const rows = safeSources([
    { title: '[unsafe](javascript:alert)', url: 'https://ref.example/', endIndex: 2 },
    { title: 'blocked', url: 'data:text/html,test' },
  ])
  expect(inlineSources('测试。', rows)).toBe('测试[1](#astelume-source-1)。')
  expect(inlineSources('[text](https://e.example)', rows)).toBe(
    '[text](https://e.example)\n\n[1](#astelume-source-1)',
  )
})
it('dispatches ranked fuzzy commands across pages and preserves draft when inserting saved prompts', async () => {
  expect(commandScore('Settings', '', 'settings')).toBeGreaterThan(
    commandScore('Open settings', '', 'settings'),
  )
  expect(commandScore('Astelume settings', '', 'stgs')).toBeGreaterThan(0)
  const { adapter } = web()
  adapter.capabilities.knowledge.service!.save({
    id: 'x',
    type: 'prompt',
    name: 'Translate French',
    text: 'Please translate',
  })
  history.replaceState(null, '', '/#settings')
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  // Wait for the settings route's dynamic import before sending the global shortcut.
  await screen.findByText('外观偏好', {}, { timeout: 10000 })
  fireEvent.keyDown(window, { key: 'k', metaKey: true })
  const field = await screen.findByRole('combobox', { name: /查找模块/ })
  expect(field).toHaveFocus()
  fireEvent.change(field, { target: { value: '/prompt trfr' } })
  expect(screen.getByRole('option', { name: /Translate French/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await user.keyboard('{Enter}')
  await waitFor(() => expect(location.hash).toBe('#workbench'))
  const draft = screen.getByLabelText('消息输入框')
  expect(draft).toHaveValue('Please translate')
  fireEvent.keyDown(window, { key: 'K', ctrlKey: true })
  const next = screen.getByRole('combobox', { name: /查找模块/ })
  fireEvent.change(next, { target: { value: '/debug' } })
  await user.keyboard('{Enter}')
  expect((draft as HTMLTextAreaElement).value).toMatch(/Debug|故障|根因|复现/)
  expect((draft as HTMLTextAreaElement).value).toContain('Please translate')
})
it('allows only a managed release or a revision-checked non-takeover using injected services', async () => {
  const manage = vi.fn(async () => ({}) as NetworkStatus)
  for (const state of ['external', 'degraded', 'unmanaged', 'managed'] as const) {
    const api = {
      manage,
      status: async () => ({ running: {}, degraded: false, ownership: { state, revision: 'rev' } }),
    } as unknown as NetworkService
    const value = await toggleManagedProxy(api)
    if (state === 'external' || state === 'degraded') expect(value).toBeUndefined()
  }
  expect(manage.mock.calls).toEqual([
    [{ action: 'enable', revision: 'rev', takeover: false }],
    [{ action: 'release' }],
  ])
  await toggleManagedProxy({
    manage,
    status: async () => ({ running: null, ownership: { state: 'unmanaged' } }),
  } as unknown as NetworkService)
  expect(manage).toHaveBeenCalledTimes(2)
})
it('reads tray opt-out and fetches a release only after a settings click, without installing anything', async () => {
  const call = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'astelume_tray_settings')
      return { version: '0.5.0', available: true, resident: args?.resident ?? true }
    if (command === 'astelume_check_update')
      return {
        version: '0.5.0',
        newer: true,
        notes: 'Release fixture',
        checksums: [{ kind: 'Windows', sha256: 'a'.repeat(64) }],
      }
    if (command === 'astelume_db_summaries') return { items: [], nextCursor: null }
    if (command === 'astelume_db_list_conversations') return []
    if (command === 'astelume_jobs_list') return []
    if (command === 'astelume_db_count') return 0
    if (command === 'astelume_primary_profile' || command === 'astelume_secret_get') return null
    throw new Error('unsupported fixture')
  })
  const adapter = new TauriPlatformAdapter(
    'tauri-desktop',
    call as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  )
  adapter.shell.onTransfer = async () => () => {}
  const external = vi.spyOn(adapter.shell, 'openExternal').mockResolvedValue()
  history.replaceState(null, '', '/#settings')
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  await user.click(await screen.findByRole('tab', { name: '诊断与维护' }))
  const tray = await screen.findByRole('switch', { name: '关闭时最小化到托盘' })
  await waitFor(() => expect(tray).toHaveAttribute('aria-checked', 'true'))
  await user.click(tray)
  await waitFor(() => expect(tray).toHaveAttribute('aria-checked', 'false'))
  expect(call).toHaveBeenCalledWith('astelume_tray_settings', { resident: false })
  expect(call.mock.calls.filter(([c]) => c === 'astelume_check_update')).toHaveLength(0)
  await user.click(screen.getByRole('button', { name: '检查客户端更新' }))
  expect(await screen.findByText('Release fixture')).toBeVisible()
  expect(screen.getByText('a'.repeat(64))).toBeVisible()
  expect(external).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '打开官方下载页' }))
  expect(external).toHaveBeenCalledWith('https://astelume.cc.cd/downloads/client/')
  expect(call.mock.calls.some(([c]) => /install|network_manage/.test(c))).toBe(false)
})
it('offers only scoped Quick Ask stars and recent protocols, streams with effort and transfers the same prompt', async () => {
  const base = 'https://fixture.example'
  const catalog = new Map(sampleCatalog.models.map((m) => [m.id, m]))
  publishTargets(
    base,
    { model: 'claude-sonnet-4-5', protocol: 'anthropic-messages' },
    ['gpt-5.2'],
    catalog,
    () => false,
  )
  expect(quickTargets('https://other.example')).toEqual([])
  expect(quickTargets(base).some((t) => t.model === 'gpt-5.2' && t.starred)).toBe(true)
  const bridge = {
    status: async () => ({ gateway: base }),
    cancel: vi.fn(),
    transfer: vi.fn(async () => {}),
    stream: vi.fn(async (_p: unknown, receive: (event: StreamEvent) => void) => {
      receive({ type: 'reasoning', text: 'Thought' })
      receive({ type: 'text', text: 'Answer' })
      receive({ type: 'text', text: ' stream' })
      receive({ type: 'done' })
    }),
  }
  const user = userEvent.setup()
  render(<QuickAsk bridge={bridge} />)
  await screen.findByRole('combobox', { name: '快速切换模型' })
  await waitFor(() => expect(screen.getByLabelText('快速切换模型')).toBeEnabled())
  await choose(user, screen.getByLabelText('快速切换模型'), 'gpt-5.2')
  screen.getByRole('slider', { name: '推理等级' }).focus()
  await user.keyboard('{End}{ArrowLeft}')
  await user.type(screen.getByLabelText('消息输入框'), 'Question')
  await user.click(screen.getByRole('button', { name: '发送消息' }))
  expect(await screen.findByText('Answer stream')).toBeVisible()
  await user.click(screen.getByRole('button', { name: '转入主窗口继续' }))
  const prompt = bridge.stream.mock.calls[0]![0]
  expect(prompt).toMatchObject({
    question: 'Question',
    gateway: base,
    model: 'gpt-5.2',
    reasoning: { mode: 'effort', effort: 'high' },
  })
  expect(bridge.transfer).toHaveBeenCalledWith(prompt, 'Answer stream', 'Thought', false)
  expect(JSON.stringify(localStorage)).not.toMatch(/Question|Thought|Answer/)
})
it('paints high-DPI local cards after redaction, excluding system prompts, hidden reasoning, file data and inactive revisions', () => {
  const source = {
    title: 'Title sk-hidden-private',
    messages: [
      { ...answer, role: 'system' as const, content: 'system-only' },
      {
        ...answer,
        reasoningContent: 'inner thinking',
        content: 'This is a response\naccess_token=example-private\nBearer example-value',
        attachments: [{ kind: 'text' as const, name: 'book', text: 'attachment-only' }],
        versions: [{ ...answer, content: 'older-only' }],
      },
    ],
  }
  const blocks = shareBlocks(source, { thinking: false, metadata: false }, (text) => text)
  expect(JSON.stringify(blocks)).not.toMatch(
    /sk-|access_token|private|example-value|system-only|inner thinking|attachment-only|older-only|group|model/,
  )
  const full = shareBlocks(source, { thinking: true, metadata: true }, (text) => text)
  expect(JSON.stringify(full)).toMatch(/inner thinking/)
  expect(JSON.stringify(full)).toContain('model  /  group')
  expect(redactForShare('github_pat_abcdefghijklmn token=secret123')).not.toMatch(
    /abcdefgh|secret123/,
  )
  expect(
    redactForShare(
      '密钥：不能导出\n-----BEGIN TEST PRIVATE KEY-----\nprivate payload\n-----END TEST PRIVATE KEY-----',
    ),
  ).not.toMatch(/不能导出|PRIVATE KEY|payload/)
  const draw = vi.fn()
  const ctx = {
    measureText: (s: string) => ({ width: s.length * 10 }),
    fillText: draw,
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    scale: vi.fn(),
    roundRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
  const pages = imagePages(ctx, [...blocks, { style: 'body', text: '字'.repeat(12000) }])
  expect(pages.length).toBeGreaterThan(1)
  for (let i = 0; i < pages.length; i++) {
    drawShare(canvas, pages, i)
    expect(canvas.width).toBe(1440)
    expect(canvas.height).toBeLessThan(11000)
  }
  expect(JSON.stringify(draw.mock.calls)).not.toMatch(
    /access_token|sk-|example-private|inner thinking/,
  )
})

it.each([true, false])(
  'polls only opted-in hidden desktop tasks and clears timers on unmount (desktop=%s)',
  async (desktop) => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      const task = newTask({
        kind: 'image',
        model: 'image-test',
        prompt: 'mountains',
        size: '1024x1024',
        quality: 'auto',
      })
      const queue = new AsyncTaskQueue(web().adapter.localDb.jobs)
      vi.spyOn(queue, 'list').mockResolvedValue([task])
      const advance = vi.spyOn(queue, 'advance').mockResolvedValue(task)
      const { result, unmount } = renderHook(() =>
        useTaskMonitor(queue, undefined, vi.fn(), desktop),
      )
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(advance).not.toHaveBeenCalled()
      act(() => result.current.resume(task))
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(advance).toHaveBeenCalledTimes(desktop ? 1 : 0)
      hidden.mockReturnValue(false)
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(advance).toHaveBeenCalledTimes(desktop ? 2 : 1)
      unmount()
      await vi.advanceTimersByTimeAsync(3000)
      expect(advance).toHaveBeenCalledTimes(desktop ? 2 : 1)
    } finally {
      hidden.mockRestore()
    }
  },
)

it('keeps media, deprecated and warning-only routes out of Quick Ask, including stale defaults', () => {
  const base = 'https://quick.example'
  const template = sampleCatalog.models.find((m) => m.id === 'gpt-5.2')!
  const normal = { model: template.id, protocol: 'openai-chat' as const }
  const catalog = new Map(
    [
      template,
      { ...template, id: 'gpt-image-2-lab' },
      { ...template, id: 'retired', deprecated: true },
      { ...template, id: 'unsafe', groups: ['慎用'] },
    ].map((m) => [m.id, m]),
  )
  publishTargets(base, normal, [...catalog.keys()], catalog, () => false)
  expect(quickTargets(base).map((v) => v.model)).toEqual([template.id])
  catalog.set(template.id, { ...template, deprecated: true })
  publishTargets(base, normal, [...catalog.keys()], catalog, () => false)
  expect(quickTargets(base)).toEqual([])
})
