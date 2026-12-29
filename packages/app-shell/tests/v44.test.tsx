// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  defaultLane,
  reasoningCapability,
  sampleCatalog,
  usageDetails,
  type ReasoningPreset,
  type UsageLog,
  type StreamEvent,
} from '@astelume/core-sdk'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { AppShell } from '../src'
import { ShellContext, type useShell } from '../src/context'
import {
  useReasoningPreferences,
  parseReasoningPreset,
  reasoningMemoryKey,
} from '../src/reasoningPreferences'
import { APPEARANCE_KEY } from '../src/appearance'
import { QuickAsk } from '../src/QuickAsk'
import { publishTargets, quickTargets } from '../src/quickModels'
import { FavoriteModels } from '../src/workbench/ReasoningCapsule'
import type { Chat } from '../src/workbench/useConversations'
import ImageLightbox, { imageDownload } from '../src/ImageLightbox'
import { plazaPreferences, defaultPlaza } from '../src/models/filterPreferences'
import { reuseProblem, LogDetail } from '../src/keys/LogDetail'

const base = 'https://fixture.example'
const gpt = 'gpt-5.2'
const claude = 'claude-sonnet-4-5'
const entries = new Map(sampleCatalog.models.map((m) => [m.id, m]))
const ccs: ReasoningPreset = {
  unlocked: true,
  enabled: ['default', 'high', 'ultra', 'none'],
  custom: ['none'],
}

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('binds local levels to each protocol and limits the unlock to a gateway/model pair after rereading', () => {
  const { result, rerender } = renderHook((scope: string) => useReasoningPreferences(scope), {
    initialProps: base,
  })
  const responses = reasoningCapability(gpt, 'openai-responses')
  const messages = reasoningCapability(claude, 'anthropic-messages')
  act(() => {
    result.current.configure(gpt, ccs)
    result.current.remember(gpt, { mode: 'custom', field: 'reasoning.effort', value: 'ultra' })
    result.current.remember(claude, { mode: 'budget', tokens: 8192 })
  })
  expect(JSON.parse(localStorage.getItem(reasoningMemoryKey)!)).toEqual({
    [gpt]: 'ultra',
    [claude]: 8192,
  })
  expect(result.current.restore(gpt, responses)).toEqual({
    mode: 'custom',
    field: 'reasoning.effort',
    value: 'ultra',
  })
  expect(result.current.restore(gpt, reasoningCapability(gpt, 'openai-chat'))).toEqual({
    mode: 'custom',
    field: 'reasoning_effort',
    value: 'ultra',
  })
  expect(result.current.restore(claude, messages)).toEqual({ mode: 'budget', tokens: 8192 })
  expect(result.current.restore(claude, { ...messages, maxBudget: 6144 })).toEqual({
    mode: 'default',
  })
  expect(result.current.preset(claude).unlocked).toBe(false)
  rerender('https://different.example')
  expect(result.current.restore(gpt, responses)).toEqual({ mode: 'default' })
  rerender(base)
  expect(result.current.preset(gpt)).toEqual(ccs)
  localStorage.setItem(reasoningMemoryKey, JSON.stringify({ [gpt]: 'high' }))
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: reasoningMemoryKey }))
  })
  expect(result.current.restore(gpt, responses)).toEqual({ mode: 'effort', effort: 'high' })
})

it('filters unknown keys, credential-like values and damaged preferences before reuse or write', () => {
  const raw = {
    ...ccs,
    token: 'private',
    custom: [
      'none',
      'none',
      'sk-fixture',
      'persistent',
      'MAX',
      'with space',
      'a'.repeat(33),
      1,
      null,
    ],
    enabled: ['none', 'sk-fixture', 'persistent', 'missing', 'high', 'default', 'ultra'],
  }
  expect(parseReasoningPreset(raw)).toEqual(ccs)
  for (const bad of [null, 1, 'bad', {}, { enabled: [], custom: [], unlocked: true }])
    expect(parseReasoningPreset(bad).unlocked).toBe(false)
  localStorage.setItem(
    reasoningMemoryKey,
    JSON.stringify({ [gpt]: 'persistent', 'sk-fixture': 'high', invalid: -1 }),
  )
  const { result } = renderHook(() => useReasoningPreferences(base, (v) => v.includes('sensitive')))
  expect(result.current.restore(gpt, reasoningCapability(gpt, 'openai-chat'))).toEqual({
    mode: 'default',
  })
  act(() => {
    expect(result.current.remember('sk-fixture', { mode: 'default' })).toBe(false)
    expect(result.current.remember('sensitive', { mode: 'default' })).toBe(false)
    expect(
      result.current.remember(gpt, {
        mode: 'custom',
        field: 'reasoning.effort',
        value: 'sensitive',
      }),
    ).toBe(false)
    expect(result.current.configure(gpt, { ...ccs, custom: ['sensitive'] })).toBe(false)
    expect(result.current.remember(gpt, { mode: 'effort', effort: 'medium' })).toBe(true)
  })
  expect(JSON.parse(localStorage.getItem(reasoningMemoryKey)!)).toEqual({ [gpt]: 'medium' })
})

it('updates gateway stops, removes a selected custom word, restores focus and keeps Nebula local to the scrubber', async () => {
  const user = userEvent.setup()
  const transport = vi.fn(async () => new Response(null, { status: 503 }))
  render(<AppShell adapter={new WebPlatformAdapter('web', transport)} />)
  await screen.findByText('你好，今天想探索什么？', {}, { timeout: 5000 })
  const capsule = screen.getByRole('button', { name: /^思考 ·/ })
  const accent = document.documentElement.dataset.accent
  await user.click(capsule)
  const dialog = within(await screen.findByRole('dialog', { name: '思考设置' }))
  const slider = dialog.getByRole('slider', { name: '推理等级' })
  expect(slider).toHaveAttribute('aria-valuemax', '1')
  await user.click(dialog.getByRole('switch', { name: '星云紫光' }))
  expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toMatchObject({
    reasoningNebula: false,
  })
  expect(document.documentElement.dataset.accent).toBe(accent)
  await user.click(dialog.getByRole('switch', { name: '解锁网关扩展' }))
  expect(dialog.getAllByRole('checkbox')).toHaveLength(9)
  await user.click(dialog.getByRole('checkbox', { name: /Ultra/ }))
  expect(slider).toHaveAttribute('aria-valuemax', '2')
  const word = dialog.getByLabelText('自定义网关扩展词')
  await user.type(word, 'persistent{Enter}')
  expect(dialog.getByRole('alert')).toHaveTextContent('保留词')
  await user.clear(word)
  await user.type(word, 'none{Enter}')
  expect(slider).toHaveAttribute('aria-valuemax', '3')
  fireEvent.keyDown(slider, { key: 'End' })
  await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', 'none · 网关扩展'))
  await user.click(dialog.getByRole('button', { name: '移除扩展词 none' }))
  await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', '默认 Default'))
  expect(slider).toHaveAttribute('aria-valuemax', '2')
  await user.click(dialog.getByRole('switch', { name: '解锁网关扩展' }))
  expect(slider).toHaveAttribute('aria-valuemax', '1')
  fireEvent.keyDown(slider, { key: 'Escape' })
  expect(capsule).toHaveFocus()
  expect(transport).not.toHaveBeenCalled()
})

it('refreshes Quick Ask from the main window on wake and sends exactly the remembered extension through the bridge', async () => {
  publishTargets(base, { model: gpt, protocol: 'openai-responses' }, [claude], entries, () => false)
  const { result } = renderHook(() => useReasoningPreferences(base))
  act(() => {
    result.current.configure(gpt, ccs)
    result.current.remember(gpt, { mode: 'effort', effort: 'high' })
  })
  const bridge = {
    status: async () => ({ gateway: base }),
    cancel: vi.fn(),
    transfer: vi.fn(),
    stream: vi.fn(async (_prompt: unknown, receive: (event: StreamEvent) => void) => {
      receive({ type: 'done' })
    }),
  }
  render(<QuickAsk bridge={bridge} />)
  const slider = screen.getByRole('slider')
  await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', '高 High'))
  expect(slider.closest('.opt-scrubber')).toHaveAttribute('data-compact', 'true')
  act(() => {
    result.current.remember(gpt, { mode: 'custom', field: 'reasoning.effort', value: 'ultra' })
    window.dispatchEvent(new Event('focus'))
  })
  await waitFor(() => expect(slider).toHaveAttribute('aria-valuetext', 'Ultra · 网关扩展'))
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('消息输入框'), 'test')
  await user.click(screen.getByRole('button', { name: '发送消息' }))
  expect(bridge.stream).toHaveBeenCalledWith(
    expect.objectContaining({
      model: gpt,
      protocol: 'openai-responses',
      reasoning: { mode: 'custom', field: 'reasoning.effort', value: 'ultra' },
    }),
    expect.any(Function),
  )
  expect(quickTargets('https://other.example')).toEqual([])
})

it('shows stars only within the 1–5 range, with safe groups and the model memory in the one-click route', async () => {
  const route = (model: string) => ({
    ...defaultLane(model, entries.get(model)),
    group: model === gpt ? 'plus' : '',
    reasoning: { mode: 'effort' as const, effort: 'xhigh' },
  })
  const chat = {
    current: route(claude),
    stars: [gpt, claude],
    mode: 'single',
    entries,
    ready: true,
    capability: () => ({ supported: true }),
    route,
    configure: vi.fn(),
  } as unknown as Chat
  const { rerender } = render(<FavoriteModels chat={chat} />)
  const chips = within(screen.getByRole('group', { name: '收藏模型快切' }))
  expect(chips.getAllByRole('button')).toHaveLength(1)
  const chip = chips.getByRole('button', { name: /gpt-5.2/ })
  expect(chip).toHaveTextContent('极高')
  expect(chip).toHaveTextContent('plus')
  await userEvent.setup().click(chip)
  expect(chat.configure).toHaveBeenCalledWith(0, route(gpt))
  for (const stars of [[], [gpt, claude, 'a', 'b', 'c', 'd']]) {
    rerender(<FavoriteModels chat={{ ...chat, stars }} />)
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  }
})

it('keeps uploads in their own gallery during background changes and downloads the original image only', async () => {
  const user = userEvent.setup()
  const adapter = new WebPlatformAdapter('web')
  const saveMedia = vi.fn(async () => 'saved')
  const ctx = {
    adapter: { ...adapter, shell: { ...adapter.shell, saveMedia } },
  } as unknown as ReturnType<typeof useShell>
  const close = vi.fn()
  const images = [
    { name: 'one.png', src: 'data:image/png;base64,AQID' },
    { name: 'two.png', src: 'data:image/gif;base64,BAUG' },
  ]
  function lightbox(list: typeof images) {
    return (
      <ShellContext.Provider value={ctx}>
        <ImageLightbox images={list} initial={1} close={close} />
      </ShellContext.Provider>
    )
  }
  const { rerender } = render(lightbox(images))
  const box = screen.getByRole('dialog', { name: '图片灯箱' })
  expect(box).toHaveTextContent('two.png')
  rerender(lightbox(images.slice(0, 1)))
  fireEvent.wheel(box, { deltaY: -1 })
  expect(box).toHaveTextContent('125%')
  await user.click(screen.getByRole('button', { name: '下载图片' }))
  expect(saveMedia).toHaveBeenCalledWith(expect.any(String), new Uint8Array([4, 5, 6]), 'gif')
  fireEvent.keyDown(box, { key: 'ArrowRight' })
  expect(box).toHaveTextContent('one.png')
  expect(box).toHaveTextContent('100%')
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
  await user.click(box)
  expect(close).toHaveBeenCalledTimes(2)
  expect(imageDownload({ name: 'x/y.php', src: 'data:image/jpeg;base64,AA==' }).filename).toBe(
    'x_y.jpg',
  )
  for (const src of [
    'https://external.invalid/test',
    'data:image/svg+xml;base64,AAA',
    'data:text/plain,test',
  ])
    expect(() => imageDownload({ name: 'unsafe', src })).toThrow('图片格式无效')
})

it('revalidates plaza preferences against the active directory, omits search and drops stale or sensitive filters', () => {
  const raw = {
    layout: 'table',
    view: { unit: '1K', recharge: true },
    apiKey: 'private',
    criteria: {
      provider: 'Anthropic',
      group: 'plus',
      mode: 'ratio',
      protocol: 'Anthropic',
      ability: '视觉',
      order: 'context',
      showWarnings: true,
      accountOnly: true,
      verification: 'verified',
      query: 'private',
    },
  }
  const prefs = plazaPreferences(raw, sampleCatalog)
  expect(prefs).toMatchObject({
    layout: 'table',
    view: { unit: '1K', recharge: false },
    criteria: {
      provider: 'Anthropic',
      group: 'plus',
      mode: 'ratio',
      protocol: 'Anthropic',
      ability: '视觉',
      order: 'context',
      showWarnings: true,
      accountOnly: false,
      verification: 'verified',
      query: '',
    },
  })
  expect(JSON.stringify(prefs)).not.toContain('private')
  expect(
    plazaPreferences(raw, sampleCatalog, undefined, (v) => v === 'Anthropic').criteria.provider,
  ).toBe('')
  expect(
    plazaPreferences(
      {
        ...raw,
        criteria: { provider: 'removed', group: 'sk-fixture', order: 'removed', mode: 'other' },
      },
      sampleCatalog,
    ).criteria,
  ).toEqual(defaultPlaza.criteria)
  expect(plazaPreferences(null, sampleCatalog)).toEqual(defaultPlaza)
  expect(plazaPreferences({ layout: 'bad', view: { unit: 'bad' } }, sampleCatalog)).toEqual(
    defaultPlaza,
  )
})

const row: UsageLog = {
  ...usageDetails({
    prompt_tokens: 75,
    completion_tokens: 12,
    other: { cache_tokens: 25, cache_creation_tokens: 8, content: 'private', status_code: 200 },
    use_time: 1.7,
  }),
  createdAt: Date.UTC(2026, 11, 28),
  type: 2,
  model: gpt,
  group: 'plus',
  amount: 0.012345,
}
it('displays only the billing projection and starts a fresh conversation with the exact group', async () => {
  const tryModel = vi.fn(),
    close = vi.fn()
  const ctx = { gateway: { routingCatalog: sampleCatalog }, tryModel } as unknown as ReturnType<
    typeof useShell
  >
  function drawer(item: UsageLog) {
    return (
      <ShellContext.Provider value={ctx}>
        <LogDetail row={item} type="消费" close={close} />
      </ShellContext.Provider>
    )
  }
  const { rerender } = render(drawer(row))
  const box = screen.getByRole('dialog', { name: '调用日志详情' })
  for (const text of [gpt, 'plus', '成功', 'HTTP 200', '1.7 s', '75', '12', '25', '8', '0.012345'])
    expect(box).toHaveTextContent(text)
  expect(box).not.toHaveTextContent('private')
  const user = userEvent.setup()
  const reuse = screen.getByRole('button', { name: '用此模型与分组开启新对话' })
  await user.click(reuse)
  expect(close).toHaveBeenCalledOnce()
  expect(tryModel).toHaveBeenCalledWith(entries.get(gpt), 'plus')
  rerender(drawer({ ...row, cautionGroup: true }))
  await user.click(reuse)
  expect(screen.getByRole('alert')).toHaveTextContent('警示分组')
  expect(tryModel).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})
it('never falls back to a different model or group for a blocked billing row', () => {
  const model = entries.get(gpt)!
  expect(reuseProblem(row, model)).toBe('')
  expect(reuseProblem(row)).toContain('不可用')
  expect(reuseProblem(row, { ...model, deprecated: true })).toContain('不可用')
  expect(reuseProblem({ ...row, model: '已脱敏' }, model)).toContain('脱敏')
  expect(reuseProblem({ ...row, group: 'missing' }, model)).toContain('密钥')
  expect(reuseProblem({ ...row, group: '慎用' }, model)).toContain('警示')
  expect(reuseProblem(row, model, undefined, undefined, true)).toContain('警示')
  expect(
    reuseProblem(row, { ...model, pricing: { ...model.pricing, multipliers: { plus: 5 } } }),
  ).toContain('警示')
})
