// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { DEFAULT_GATEWAY, demoConversations, type Transport } from '@astelume/core-sdk'
import { AppShell } from '../src'
import { useLedger } from '../src/ledger'
import { profileName, useGateway } from '../src/gateway'

beforeEach(() => {
  history.replaceState(null, '', '/')
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(cleanup)

const profile = { baseUrl: DEFAULT_GATEWAY, apiKey: 'test-inference', userId: '', token: '' }
const offline: Transport = async () => new Response(null, { status: 503 })
const demoKey = 'astelume.demo.conversations.v1'
const named = (name: string) => screen.getByRole('button', { name })

it('keeps gateway and auth together when a write fails and rejects reuse at another URL', async () => {
  const adapter = new WebPlatformAdapter('web', offline)
  const notify = vi.fn()
  const { result } = renderHook(() => useGateway(adapter, notify))
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(() => result.current.save(profile))
  const other = { ...profile, baseUrl: 'https://another.example' }
  await expect(result.current.save(other)).rejects.toThrow('更换网关')
  const submit = vi
    .spyOn(adapter.secureStore, 'setSecret')
    .mockRejectedValueOnce(new Error('vault refused'))
  await expect(result.current.save({ ...other, apiKey: 'different' })).rejects.toThrow(
    'vault refused',
  )
  expect(submit).toHaveBeenCalledOnce()
  expect(result.current.settings).toEqual(profile)
  expect(JSON.parse((await adapter.secureStore.loadGatewayProfile())!)).toEqual(profile)
  expect(JSON.stringify(localStorage)).not.toContain(profile.apiKey)
})

it('does not forward a previous gateway conversation when changing endpoints', async () => {
  const transport = vi.fn<Transport>(async (url) => {
    if (url.endsWith('live-model-directory'))
      return Response.json({ models: [{ name: 'model-gateway-b' }] })
    if (url.endsWith('chat/completions'))
      return new Response('data: {"choices":[{"delta":{"content":"新回复"}}]}\n\ndata: [DONE]\n\n')
    return Response.json({})
  })
  const adapter = new WebPlatformAdapter('web', transport)
  await adapter.secureStore.setSecret(
    profileName,
    JSON.stringify({ ...profile, baseUrl: 'https://gateway-b.test' }),
  )
  await adapter.localDb.saveConversation({
    ...demoConversations()[0]!,
    title: 'A 的工作记录',
    source: 'live',
    gateway: 'https://gateway-a.test',
  })
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  await screen.findByRole('button', { name: '选择模型 model-gateway-b' }, { timeout: 4000 })
  expect(screen.queryByText('A 的工作记录')).toBeNull()
  await user.type(screen.getByLabelText('消息输入框'), '来自 B 的新话题')
  await user.click(named('发送消息'))
  await screen.findByText('新回复')
  const inference = transport.mock.calls.filter(([, init]) => init.method === 'POST')
  expect(inference).toHaveLength(1)
  expect(inference[0]?.[0]).toBe('https://gateway-b.test/v1/chat/completions')
  expect(JSON.parse(String(inference[0]?.[1].body)).messages).toEqual([
    { role: 'user', content: '来自 B 的新话题' },
  ])
  await waitFor(async () =>
    expect((await adapter.localDb.listConversations()).map((c) => c.gateway).sort()).toEqual([
      'https://gateway-a.test',
      'https://gateway-b.test',
    ]),
  )
})

it('seeds only once and respects deletion of the last local sample', async () => {
  const adapter = new WebPlatformAdapter('web', offline)
  const view = render(<AppShell adapter={adapter} />)
  await screen.findByText('你好，今天想探索什么？', {}, { timeout: 4000 })
  const history = await adapter.localDb.listConversations()
  expect(history).toHaveLength(5)
  expect(localStorage.getItem(demoKey)).toBe('true')
  view.unmount()
  await Promise.all(history.map((c) => adapter.localDb.deleteConversation(c.id, c.revision)))
  render(<AppShell adapter={adapter} />)
  expect(await screen.findByText('还没有会话')).toBeVisible()
  expect(await adapter.localDb.listConversations()).toEqual([])
})

it('distinguishes public pricing from an explicit opt-in to billable inference', async () => {
  const transport = vi.fn<Transport>(async (url) =>
    Response.json(
      url.endsWith('/api/pricing')
        ? {
            group_ratio: { plus: 0.5 },
            data: [
              { model_name: 'quoted', enable_groups: ['plus'], quota_type: 0, model_ratio: 9.2 },
              { model_name: 'pending', enable_groups: ['plus'] },
            ],
          }
        : { price: 1, usd_exchange_rate: 1 },
    ),
  )
  const adapter = new WebPlatformAdapter('web', transport)
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  await screen.findByText('你好，今天想探索什么？', {}, { timeout: 10000 })
  await user.click(named('模型广场与实时报价'))
  await user.click(await screen.findByRole('button', { name: '刷新报价' }, { timeout: 10000 }))
  await screen.findByText('1 条分组报价')
  await user.click(named('有分组报价'))
  expect(screen.queryByText('pending')).toBeNull()
  const card = screen.getByRole('article', { name: 'quoted' })
  await user.click(within(card).getByText('分组成本估算器'))
  expect(within(card).getByLabelText('估算金额')).toHaveTextContent('—')
  await user.click(within(card).getByText('在工作台试用'))
  expect(screen.getByText('本地演示模式')).toBeVisible()
  expect(
    transport.mock.calls.every(
      ([, init]) => !init.method && !new Headers(init.headers).has('Authorization'),
    ),
  ).toBe(true)
})

it.each([1, 2])(
  'discloses the created server key only for a unique new record (%i candidates)',
  async (count) => {
    let created = false
    const transport = vi.fn<Transport>(async (url, request) => {
      const path = new URL(url).pathname
      if (path === '/api/user/self') return Response.json({ success: true, data: { quota: 1200 } })
      if (path === '/api/token/' && request.method === 'POST') {
        created = true
        return Response.json({ success: true })
      }
      if (path === '/api/token/1/key')
        return Response.json({ success: true, data: { key: 'example-inference-key' } })
      const items =
        path === '/api/token/' && created
          ? Array.from({ length: count }, (_, i) => ({
              id: i + 1,
              name: 'created',
              group: 'default',
              status: 1,
              key: 'abcdef****9876',
            }))
          : []
      return Response.json({ success: true, data: { items, total: items.length } })
    })
    const adapter = new WebPlatformAdapter('web', transport)
    await adapter.secureStore.setSecret(
      profileName,
      JSON.stringify({ ...profile, apiKey: '', token: 'management', userId: '241' }),
    )
    const user = userEvent.setup()
    history.replaceState(null, '', '/#keys')
    render(<AppShell adapter={adapter} />)
    await user.click(await screen.findByRole('button', { name: '新建密钥' }, { timeout: 4000 }))
    await user.type(screen.getByLabelText('密钥名称'), 'created')
    await user.click(named('创建密钥'))
    const dialog = await screen.findByRole('dialog', { name: '已创建密钥' })
    expect(dialog).not.toHaveTextContent('example-inference-key')
    const reveals = transport.mock.calls.filter(([url]) => url.endsWith('/key'))
    expect(reveals).toHaveLength(count === 1 ? 1 : 0)
    if (count === 1) {
      await user.click(named('显示本次密钥'))
      expect(dialog).toHaveTextContent('sk-example-inference-key')
    } else expect(dialog).toHaveTextContent('官网查看')
    await user.click(named('完成'))
    expect(document.body.textContent).not.toContain('example-inference-key')
    expect(JSON.stringify(localStorage)).not.toMatch(/management|example-inference-key/)
  },
)

it('ignores a delayed key creation response after the active account changes', async () => {
  let resolveCreation!: (response: Response) => void
  const creation = new Promise<Response>((resolve) => {
    resolveCreation = resolve
  })
  const transport = vi.fn<Transport>(async (url, request) => {
    if (request.method === 'POST') return creation
    if (url.endsWith('/api/user/self'))
      return Response.json({ success: true, data: { quota: 125 } })
    return Response.json({ success: true, data: { items: [], total: 0 } })
  })
  const adapter = new WebPlatformAdapter('web', transport)
  await adapter.secureStore.setSecret(
    profileName,
    JSON.stringify({ ...profile, apiKey: '', token: 'management', userId: '14' }),
  )
  const notify = vi.fn()
  const { result } = renderHook(() => {
    const gateway = useGateway(adapter, notify)
    const wallet = useLedger(adapter, gateway, notify)
    return { gateway, wallet }
  })
  await waitFor(() => expect(result.current.wallet.ledger?.source).toBe('live'))
  const pending = result.current.wallet.create({
    name: 'former',
    group: 'default',
    quota: null,
    expiresAt: null,
  })
  await act(() => result.current.gateway.save({ ...profile, apiKey: '' }))
  expect(result.current.wallet.ledger?.source).toBe('demo')
  const count = transport.mock.calls.length
  resolveCreation(Response.json({ success: true, data: { id: 123 } }))
  await expect(pending).rejects.toThrow('账号已更换')
  expect(transport.mock.calls).toHaveLength(count)
  expect(result.current.wallet.ledger?.source).toBe('demo')
})

it('uses only a fresh matching sanitized pricing cache on both startup and offline refresh', async () => {
  let online = true
  let version = 'r1'
  const transport: Transport = async (url) => {
    if (!online) return new Response(null, { status: 503 })
    if (url.endsWith('/api/pricing'))
      return Response.json({
        pricing_version: version,
        metadata: 'do-not-persist',
        data: [
          {
            model_name: 'cache-model',
            enable_groups: ['daily'],
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("base", p * 3 + c * 4)',
          },
        ],
        group_ratio: { daily: 1 },
      })
    return Response.json({ price: 4, usd_exchange_rate: 8, private_config: 'do-not-persist' })
  }
  const adapter = new WebPlatformAdapter('web', transport)
  await adapter.secureStore.setSecret(profileName, JSON.stringify(profile))
  const notify = vi.fn()
  const { result } = renderHook(() => useGateway(adapter, notify))
  await waitFor(() => expect(result.current.catalog.pricingVersion).toBe('r1'))
  const key = 'astelume.catalog.v2'
  const cache = localStorage.getItem(key)!
  expect(cache).not.toMatch(/do-not-persist|test-inference|"root"/)
  online = false
  await act(() => result.current.refresh())
  expect(result.current.cachedCatalog).toBe(true)
  expect(result.current.catalog.models[0]?.pricing.expression?.tiers[0]?.rates.p).toBe(3)
  for (const broken of [
    cache.replace('cache-model', profile.apiKey),
    cache.replace('cache-model', 'sk-fake'),
    cache.replace(DEFAULT_GATEWAY, 'https://a-different.example'),
    cache.replace(/"observedAt":"[^"]+"/, '"observedAt":"2000-01-01"'),
    '{bad json',
    JSON.stringify({ url: DEFAULT_GATEWAY, data: { source: 'live', models: [null] } }),
  ]) {
    localStorage.setItem(key, broken)
    await act(() => result.current.refresh(false))
    expect(result.current.catalog.source).toBe('demo')
    expect(result.current.cachedCatalog).toBe(false)
    expect(result.current.routingCatalog).toMatchObject({ source: 'live', models: [] })
  }
  online = true
  version = 'r2'
  notify.mockClear()
  await act(() => result.current.refresh(false))
  expect(notify).toHaveBeenCalledWith('定价版本已更新，已重新计算分组报价')
  expect(result.current.catalog.pricingVersion).toBe('r2')
  await act(() => result.current.refresh(false))
  expect(notify).toHaveBeenCalledTimes(1)
})
