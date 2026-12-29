// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_GATEWAY, type Transport } from '@astelume/core-sdk'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { AppShell } from '../src'
import { useGateway } from '../src/gateway'

beforeEach(() => {
  history.replaceState(null, '', '/client/')
  localStorage.clear()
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
const id = 'lab/model-92'
const group = '创作组'
const path = '?model=' + encodeURIComponent(id) + '&group=' + encodeURIComponent(group)
function setup(supportsSession = true, count = 93) {
  const transport = Object.assign(
    vi.fn<Transport>(async (url) => {
      if (url === DEFAULT_GATEWAY + '/api/user/auth/refresh')
        return new Response(null, { status: 401 })
      if (url === DEFAULT_GATEWAY + '/api/status')
        return Response.json({
          success: true,
          data: { quota_display_type: 'CNY', price: 5, usd_exchange_rate: 7 },
        })
      if (url === DEFAULT_GATEWAY + '/api/pricing')
        return Response.json({
          group_ratio: { base: 1, [group]: 0.5, warning: 10 },
          data: Array.from({ length: count }, (_, i) => ({
            model_name: 'lab/model-' + (93 - count + i),
            enable_groups: ['base', group, 'warning'],
            supported_endpoint_types: ['openai'],
            quota_type: 0,
            model_ratio: 37.5,
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("base", p * 3 + c * 4)',
          })),
        })
      throw new Error('unexpected request')
    }),
    { supportsSession },
  )
  const adapter = new WebPlatformAdapter('web', transport)
  return { adapter, transport }
}
function expectPublicOnly(transport: ReturnType<typeof setup>['transport']) {
  // Existing SSO discovery may ask whether the browser has a session. It returns 401.
  const calls = transport.mock.calls.filter(([url]) => !url.endsWith('/api/user/auth/refresh'))
  expect(calls.map(([url]) => url).sort()).toEqual(
    ['/api/pricing', '/api/status'].map((p) => DEFAULT_GATEWAY + p),
  )
  for (const [, init] of calls) {
    expect(init.method ?? 'GET').toBe('GET')
    expect(init.credentials).toBe('omit')
    expect(init.body).toBeUndefined()
    expect([...new Headers(init.headers).keys()]).toEqual(['accept'])
  }
}
it('hydrates 93 public rows once in StrictMode without granting inference or disclosing credentials', async () => {
  const { adapter, transport } = setup()
  const notify = vi.fn()
  const { result, rerender } = renderHook(
    (demand: boolean) => useGateway(adapter, notify, demand),
    { initialProps: true, wrapper: StrictMode },
  )
  await waitFor(() => expect(result.current.catalog.models).toHaveLength(93))
  expect(result.current.catalog.models[0]?.pricing).toMatchObject({
    currency: 'CNY',
    inputPerMillion: 21,
    outputPerMillion: 28,
  })
  expect(result.current.demo).toBe(true)
  expect(result.current.taskGateway).toBeUndefined()
  rerender(false)
  rerender(true)
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expectPublicOnly(transport)
})
it('keeps unconfigured transports without session capability completely offline, including linked visits', async () => {
  history.replaceState(null, '', '/client/' + path + '#chat')
  const { adapter, transport } = setup(false)
  render(
    <StrictMode>
      <AppShell adapter={adapter} />
    </StrictMode>,
  )
  await screen.findByText('本地演示模式', {}, { timeout: 4000 })
  expect(location.search).toBe('')
  expect(screen.queryByLabelText('选择模型 ' + id)).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})
it('opens the linked public model and quoted group and can hand off to demo chat', async () => {
  history.replaceState(
    null,
    '',
    '/client/' + path + '&unknown=tracking&api_key=private&tokenId=7#models',
  )
  const { adapter, transport } = setup(true, 2)
  const user = userEvent.setup()
  render(
    <StrictMode>
      <AppShell adapter={adapter} />
    </StrictMode>,
  )
  const modal = await screen.findByRole('dialog', { name: '模型详情' }, { timeout: 5000 })
  expect(location.search + location.hash).toBe('#models')
  expect(modal).toHaveTextContent(id)
  expect(modal).toHaveTextContent('¥10.5')
  expect(screen.getByLabelText('详情计价分组')).toHaveAttribute('data-value', group)
  await user.click(screen.getAllByRole('button', { name: '在工作台试用' }).at(-1)!)
  await screen.findByLabelText('选择模型 ' + id, {}, { timeout: 4000 })
  expect(screen.getByLabelText(/^分组 创作组/)).toBeVisible()
  expect(screen.getByText('本地演示模式')).toBeVisible()
  expectPublicOnly(transport)
  expect(JSON.stringify(localStorage)).not.toMatch(/tracking|private/)
})
it('accepts a new validated chat link on hashchange but ignores duplicated, unknown or unsafe selections', async () => {
  history.replaceState(null, '', '/client/' + path + '#chat')
  const { adapter, transport } = setup(true, 2)
  render(
    <StrictMode>
      <AppShell adapter={adapter} />
    </StrictMode>,
  )
  await screen.findByLabelText('选择模型 ' + id, {}, { timeout: 4000 })
  const visit = async (query: string) =>
    act(async () => {
      history.replaceState(null, '', '/client/?' + query + '#chat')
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
  for (const query of [
    'model=sk-invalid-value',
    'model=lab/model-91&model=missing',
    'model=lab/model-91&group=warning',
    'model=lab/model-91&group=unknown',
    'model=lab/model-91&group=sk-unsafe',
    'model=not-a-custom-route',
  ]) {
    await visit(query)
    expect(location.search).toBe('')
    expect(screen.getByLabelText('选择模型 ' + id)).toBeVisible()
  }
  await visit('model=lab%2Fmodel-91&group=base&%2573id=secret')
  await screen.findByLabelText('选择模型 lab/model-91')
  expect(screen.getByLabelText(/^分组 base/)).toBeVisible()
  expectPublicOnly(transport)
  expect(JSON.stringify(localStorage)).not.toMatch(/sk-invalid|sk-unsafe|not-a-custom-route/)
})
it('holds a group-less navigation intent across a separate popstate and hashchange, discarding credential fields', async () => {
  history.replaceState(null, '', '/client/#chat')
  const { adapter, transport } = setup(true, 2)
  render(<AppShell adapter={adapter} />)
  await screen.findByLabelText('选择模型 lab/model-91', {}, { timeout: 5000 })
  await act(async () => {
    history.replaceState(
      null,
      '',
      '/client/?model=lab%2Fmodel-92&tokenId=invalid-credential&tokenId=9&tracking=foo#models',
    )
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(location.search).toBe('')
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  const modal = await screen.findByRole('dialog', { name: '模型详情' }, { timeout: 4000 })
  expect(modal).toHaveTextContent(id)
  expectPublicOnly(transport)
  expect(JSON.stringify(localStorage)).not.toMatch(/tokenId|tracking|invalid-credential/)
})
