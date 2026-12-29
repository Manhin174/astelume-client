// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { choose } from './controls'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { type Transport } from '@astelume/core-sdk'
import { AppShell } from '../src'
import { profileName } from '../src/gateway'
import { useSession } from '../src/useSession'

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
const rows = [
  { id: 1, name: '已过期', group: 'a', status: 1, expired_time: 123 },
  { id: 2, name: '日常', group: 'a', status: 1, model_limits_enabled: true, model_limits: 'one' },
  { id: 3, name: '实验', group: 'b', status: 1, model_limits_enabled: true, model_limits: ['two'] },
  { id: 4, name: '通用', group: 'b', status: 1 },
]
async function setup(profile?: string, tokens = rows, signedIn = true) {
  const reveals: string[] = []
  const transport = Object.assign(
    vi.fn<Transport>(async (url) => {
      const path = new URL(url).pathname
      const ok = (data: unknown) => Response.json({ success: true, data })
      const user = { id: 5, username: 'Ada', quota: 1234, group: 'a' }
      if (path.endsWith('/refresh'))
        return signedIn
          ? ok({ user, session: { sid: 'test' }, access_token: 'secret-bearer' })
          : new Response(null, { status: 401 })
      if (path.endsWith('/self')) return ok(user)
      if (path === '/hub-api/auth/session') return Response.json({ user, csrf: 'hub-challenge' })
      if (path.endsWith('/logout')) return ok({})
      if (path.endsWith('/status')) return ok({ quota_per_unit: 100 })
      if (path.endsWith('/models')) return ok(['one', 'two', 'three'])
      if (path.endsWith('/groups'))
        return ok({ a: { ratio: 0 }, b: { ratio: 1.25 }, c: { ratio: 2 } })
      if (path.endsWith('/token/')) return ok(tokens)
      if (path.endsWith('/key')) {
        reveals.push(path)
        return ok({ key: 'private-test-' + path.split('/')[3] })
      }
      return Response.json({})
    }),
    { supportsSession: true },
  )
  const adapter = new WebPlatformAdapter('web', transport)
  if (profile) await adapter.secureStore.setSecret(profileName, profile)
  const user = userEvent.setup()
  render(
    <StrictMode>
      <AppShell adapter={adapter} />
    </StrictMode>,
  )
  return {
    user,
    adapter,
    transport,
    reveals,
    logout: () => {
      signedIn = false
    },
  }
}
async function settings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '工作台密钥设置' }))
  const drawer = within(await screen.findByRole('dialog', { name: '工作台密钥与账号' }))
  await user.click(drawer.getByText('手动切换其他普通密钥'))
  return drawer
}

it('syncs automatically and respects each manually selected key whitelist and fixed group', async () => {
  localStorage.setItem('astelume.activeTokenId', '2')
  const { user, reveals, adapter, transport } = await setup()
  await screen.findByText('实时会话', {}, { timeout: 4000 })
  expect(screen.getByText('$12.34')).toBeVisible()
  expect(screen.queryByLabelText('当前密钥')).toBeNull()
  expect(screen.queryByLabelText('当前分组')).toBeNull()
  expect(screen.getByRole('button', { name: '直接启用' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: '稍后启用' }))
  expect(screen.queryByRole('button', { name: '直接启用' })).toBeNull()
  expect(reveals).toEqual(['/api/token/2/key'])
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/refresh'))).toHaveLength(1)
  const drawer = await settings(user)
  expect(drawer.getByLabelText('当前密钥')).toHaveAttribute('data-value', '2')
  await user.click(drawer.getByLabelText('当前密钥'))
  expect(drawer.getByRole('option', { name: /已过期/ })).toHaveAttribute('aria-disabled', 'true')
  await choose(user, drawer.getByRole('combobox', { name: '当前密钥' }), '3')
  await user.click(drawer.getByRole('button', { name: '取消' }))
  await user.click(await screen.findByLabelText('选择模型 two'))
  const modal = within(await screen.findByRole('dialog', { name: /模型与分组/ }, { timeout: 5000 }))
  expect(modal.getByText('受当前密钥模型白名单限制')).toBeVisible()
  expect(modal.queryByRole('button', { name: /查看分组 one/ })).toBeNull()
  expect(modal.getByRole('button', { name: /查看分组 two/ })).toBeVisible()
  expect(modal.queryByText('自动优选')).toBeNull()
  await user.click(modal.getByRole('button', { name: /^b.*1\.250×/ }))
  const next = await settings(user)
  await choose(user, next.getByLabelText('当前密钥'), '4')
  expect(reveals).toEqual(['/api/token/2/key', '/api/token/3/key', '/api/token/4/key'])
  expect(transport.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false)
  expect(await adapter.secureStore.loadGatewayProfile()).toBeNull()
  expect(JSON.stringify(localStorage) + document.body.innerHTML).not.toMatch(
    /secret-bearer|private-test/,
  )
})
it('asks before creating or using a business key and keeps explicit choices across refreshes', async () => {
  const { user, transport, reveals } = await setup()
  const create = await screen.findByRole('button', { name: '自定义参数' })
  expect(reveals).toEqual([])
  await user.click(create)
  await user.click(await screen.findByRole('button', { name: '取消' }))
  expect(transport.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1)
  const drawer = await settings(user)
  await choose(user, drawer.getByLabelText('当前密钥'), '2')
  await screen.findByText('实时会话')
  expect(reveals).toEqual(['/api/token/2/key'])
})
it('picks up a new binding on refresh without creating another key in a waiting window', async () => {
  const tokens = [...rows]
  const { user, transport, reveals } = await setup(undefined, tokens)
  await screen.findByRole('button', { name: '直接启用' })
  expect(reveals).toEqual([])
  tokens.push({ id: 8, group: 'auto', status: 1, name: '另一窗口设置的工作台' })
  localStorage.setItem('astelume.dedicatedTokenId.5', '8')
  const drawer = await settings(user)
  await user.click(drawer.getByRole('button', { name: '刷新账号' }))
  await waitFor(() => expect(reveals).toEqual(['/api/token/8/key']))
  expect(await screen.findByText('实时会话')).toBeVisible()
  expect(screen.queryByRole('button', { name: '直接启用' })).toBeNull()
  expect(
    transport.mock.calls.some(([url, init]) => url.endsWith('/token/') && init.method === 'POST'),
  ).toBe(false)
})
it('does not replace an unavailable explicit key with a dedicated key on a later refresh', async () => {
  history.replaceState(null, '', '/?tokenId=999')
  const { user, reveals } = await setup(undefined, [
    ...rows,
    { id: 9, group: 'auto', status: 1, name: 'Astelume Web 工作台' },
  ])
  await screen.findByText('$12.34')
  expect(await screen.findByText('指定的密钥不可用，请重新选择')).toBeVisible()
  const drawer = await settings(user)
  for (let count = 0; count < 2; count++) {
    const refresh = drawer.getByRole('button', { name: '刷新账号' })
    await user.click(refresh)
    await waitFor(() => expect(refresh).toBeEnabled())
  }
  expect(reveals).toEqual([])
})
it.each([
  'tokenId=2&tokenId=4',
  'tokenId=4e0',
  'tokenId=%2B4',
  'tokenId=0',
  'tokenId=9007199254740992',
  'tokenId=4&model=one&model=two',
  'tokenId=4&group=b%00',
])('blocks ambiguous deep links even with a dedicated key (%s)', async (query) => {
  history.replaceState(null, '', '/?' + query + '&keep=yes#workbench')
  const { reveals } = await setup(undefined, [
    ...rows,
    { id: 9, group: 'auto', status: 1, name: 'Astelume Web 工作台' },
  ])
  await screen.findByText('$12.34')
  expect(location.search + location.hash).toBe('?keep=yes#workbench')
  expect(reveals).toEqual([])
})
it('scrubs nested account fields on initial and subsequent navigation without accepting new key selections', async () => {
  history.replaceState(
    null,
    '',
    '/?%2573id=hidden&auth_data=hidden&keep=yes#%2572efresh_token=hidden',
  )
  const { reveals } = await setup()
  await screen.findByRole('button', { name: '直接启用' })
  expect(location.search + location.hash).toBe('?keep=yes')
  act(() => {
    history.replaceState(null, '', '/?tokenId=4&session=hidden&keep=yes#workbench?%2563ode=hidden')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(location.search + location.hash).toBe('?keep=yes')
  expect(reveals).toEqual([])
})
it('uses a bound custom name ahead of the default dedicated name and previous ordinary key', async () => {
  localStorage.setItem('astelume.dedicatedTokenId', '4')
  localStorage.setItem('astelume.activeTokenId', '2')
  const { reveals, user } = await setup(undefined, [
    ...rows,
    { id: 5, group: 'b', status: 1, name: 'Astelume Web 工作台' },
  ])
  await screen.findByText('实时会话')
  const drawer = await settings(user)
  expect(drawer.getByText('专用全模型密钥')).toBeVisible()
  expect(reveals).toEqual(['/api/token/4/key'])
  await choose(user, drawer.getByLabelText('当前密钥'), '2')
  await user.click(drawer.getByRole('button', { name: '刷新账号' }))
  await waitFor(() => expect(drawer.getByLabelText('当前密钥')).toHaveAttribute('data-value', '2'))
  await user.click(drawer.getByRole('button', { name: '使用专用密钥' }))
  expect(drawer.getByLabelText('当前密钥')).toHaveAttribute('data-value', '4')
  expect(reveals).toEqual(['/api/token/4/key', '/api/token/2/key'])
})
it('scrubs only recognized deep-link parameters and reacts to storage sign-out', async () => {
  history.replaceState(null, '', '/?tokenId=4&model=three&group=b&keep=yes#workbench')
  const { reveals, logout } = await setup()
  await screen.findByLabelText('选择模型 three')
  expect(location.search + location.hash).toBe('?keep=yes#workbench')
  expect(reveals).toEqual(['/api/token/4/key'])
  logout()
  act(() =>
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'new-api:auth-session:event',
        newValue: JSON.stringify({ kind: 'signed_out' }),
      }),
    ),
  )
  expect(await screen.findByRole('link', { name: '登录中转站自动同步密钥' })).toBeVisible()
  expect(screen.queryByText('实时会话')).toBeNull()
})
it('requires confirmation, broadcasts only sign-out and does not reauthenticate on visibility changes', async () => {
  const postMessage = vi.fn()
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      constructor(public name: string) {
        expect(name).toBe('new-api:auth-session')
      }
      close = vi.fn()
      postMessage = postMessage
    },
  )
  const { user, transport } = await setup()
  await screen.findByText('$12.34')
  const drawer = await settings(user)
  const open = drawer.getByRole('button', { name: '退出登录' })
  await user.click(open)
  await user.click(within(screen.getByRole('dialog', { name: '退出登录？' })).getByText('取消'))
  const calls = () => transport.mock.calls.filter(([url]) => url.endsWith('/logout'))
  expect(calls()).toHaveLength(0)
  await user.click(open)
  await user.click(screen.getByRole('button', { name: '确认退出登录' }))
  expect(await screen.findByRole('link', { name: '登录中转站自动同步密钥' })).toBeVisible()
  expect(document.querySelector('.session-bar a[aria-label="API 中转"]')).toBeVisible()
  expect(screen.queryByText('$12.34')).toBeNull()
  expect(calls().map(([url]) => new URL(url).pathname)).toEqual([
    '/api/user/auth/logout',
    '/hub-api/auth/logout',
  ])
  expect(calls()[1]?.[1].headers).toMatchObject({ 'X-CSRF-Token': 'hub-challenge' })
  expect(calls()[0]?.[1]).toMatchObject({ method: 'POST', credentials: 'include' })
  expect(postMessage.mock.calls).toEqual([[{ kind: 'signed_out' }]])
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/refresh'))).toHaveLength(1)
  expect(JSON.stringify(localStorage) + location.href).not.toMatch(/secret-bearer|private-test/)
})

it('keeps peer sign-out across independent profiles until a new authenticated signal', async () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  const transport = Object.assign(
    vi.fn<Transport>(async () => new Response(null, { status: 401 })),
    { supportsSession: true },
  )
  const notify = vi.fn()
  const { result, rerender } = renderHook(
    (enabled: boolean) => useSession(transport, enabled, notify),
    { initialProps: false },
  )
  function signal(kind: string) {
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'new-api:auth-session:event',
          newValue: JSON.stringify({ kind }),
        }),
      )
    })
  }
  signal('signed_out')
  rerender(true)
  await waitFor(() => expect(result.current.session.status).toBe('anonymous'))
  expect(transport).not.toHaveBeenCalled()
  signal('authenticated')
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  expect(transport.mock.calls[0]![0]).toMatch(/\/api\/user\/auth\/refresh$/)
})
it('restores a previous active token and shows synced assets without management credentials', async () => {
  localStorage.setItem('astelume.activeTokenId', '3')
  history.replaceState(null, '', '/#keys')
  const { reveals } = await setup()
  await waitFor(() => expect(screen.getByText('实验')).toBeVisible())
  expect(screen.getByText('通用')).toBeVisible()
  expect(screen.queryByText('连接账号查看账本')).toBeNull()
  expect(reveals).toEqual(['/api/token/3/key'])
})
it('does not probe a manually overridden third party gateway', async () => {
  const { transport } = await setup(
    JSON.stringify({ baseUrl: 'https://third.test', apiKey: '', token: '', userId: '' }),
  )
  await screen.findByText('本地演示模式')
  expect(transport).not.toHaveBeenCalled()
})
it('does not reveal expired keys and offers a direct creation link', async () => {
  const { reveals, user } = await setup(undefined, rows.slice(0, 1))
  await screen.findByRole('button', { name: '直接启用' })
  const drawer = await settings(user)
  expect(drawer.getByRole('link', { name: '管理密钥' })).toHaveAttribute('href', '/keys')
  expect(screen.getByText('本地演示模式')).toBeVisible()
  expect(reveals).toEqual([])
})
it('keeps a manual inference profile live after an anonymous refresh', async () => {
  const { reveals, user } = await setup(
    JSON.stringify({
      baseUrl: 'https://astelume.cc.cd',
      apiKey: 'manual-key',
      token: '',
      userId: '',
    }),
    [],
    false,
  )
  await screen.findByText('实时会话')
  await user.click(screen.getByRole('button', { name: '工作台密钥设置' }))
  await screen.findByText('登录中转站自动同步密钥')
  expect(screen.getByText('实时会话')).toBeVisible()
  expect(reveals).toEqual([])
})
it('does not reuse an ordinary or dedicated ID from another account', async () => {
  localStorage.setItem('astelume.sessionPreferenceOwner', '8')
  for (const name of ['astelume.dedicatedTokenId', 'astelume.activeTokenId']) {
    localStorage.setItem(name, '4')
    localStorage.setItem(name + '.8', '4')
  }
  const { reveals, transport } = await setup()
  await screen.findByRole('button', { name: '直接启用' })
  expect(reveals).toEqual([])
  expect(transport.mock.calls.filter(([, init]) => init.body)).toEqual([])
})
it('removes credential-like query values and fragments without opening a business key', async () => {
  history.replaceState(
    null,
    '',
    '/?keep=yes&access_token=secret-bearer&value=%73%6B-unsafe-value&model=sk-invalid-model&api-key=fixture#auth_token=fixture',
  )
  const { reveals } = await setup()
  await screen.findByRole('button', { name: '直接启用' })
  expect(location.search + location.hash).toBe('?keep=yes')
  expect(reveals).toEqual([])
  expect(JSON.stringify(localStorage)).not.toMatch(
    /secret-bearer|unsafe-value|invalid-model|fixture/,
  )
})
