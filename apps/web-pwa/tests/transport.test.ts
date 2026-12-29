import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_GATEWAY, networkPolicy } from '@astelume/core-sdk'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})
it.each([DEFAULT_GATEWAY, 'https://other.test'])(
  'permits cookies only for a trusted first-party refresh or logout on %s',
  async (origin) => {
    vi.stubEnv('VITE_ASTELUME_SAME_ORIGIN', 'true')
    vi.stubGlobal('location', { origin })
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null))
    vi.stubGlobal('fetch', fetch)
    const { webTransport } = await import('../src/transport')
    const refresh = '/api/user/auth/refresh'
    const post = {
      method: 'POST',
      credentials: 'same-origin' as const,
      redirect: 'follow' as const,
    }
    const account = networkPolicy('gateway-account')
    await webTransport(DEFAULT_GATEWAY + refresh, post, account)
    await webTransport(DEFAULT_GATEWAY + refresh, { ...post, method: 'GET' }, account)
    await webTransport(DEFAULT_GATEWAY + '/api/token/1/key', post, account)
    await webTransport('https://other.test' + refresh, post, account)
    await webTransport(DEFAULT_GATEWAY + refresh, post, networkPolicy('workspace-sync'))
    const logout = DEFAULT_GATEWAY + '/api/user/auth/logout'
    const include = { ...post, credentials: 'include' as const }
    await webTransport(logout, include, account)
    await webTransport(logout, { ...include, method: 'GET' }, account)
    await webTransport(logout + '?other', include, account)
    await webTransport(logout, include, networkPolicy('workspace-sync'))
    await webTransport('https://other.test/api/user/auth/logout', include, account)
    await webTransport(DEFAULT_GATEWAY + refresh, include, account)
    const hub = DEFAULT_GATEWAY + '/hub-api/auth/logout'
    await webTransport(hub, include, account)
    await webTransport(hub + '?other', include, account)
    await webTransport(hub, { ...include, method: 'GET' }, account)
    await webTransport(hub, include, networkPolicy('workspace-sync'))
    await webTransport('https://other.test/hub-api/auth/logout', include, account)
    await webTransport(
      DEFAULT_GATEWAY + '/hub-api/account/network/exchange-sync-code',
      include,
      account,
    )
    expect(fetch.mock.calls[11]?.[0]).toBe(hub)
    expect(fetch.mock.calls.map(([, init]) => init?.credentials)).toEqual([
      origin === DEFAULT_GATEWAY ? 'same-origin' : 'omit',
      'omit',
      'omit',
      'omit',
      'omit',
      origin === DEFAULT_GATEWAY ? 'include' : 'omit',
      'omit',
      'omit',
      'omit',
      'omit',
      'omit',
      origin === DEFAULT_GATEWAY ? 'include' : 'omit',
      'omit',
      'omit',
      'omit',
      'omit',
      'omit',
    ])
    expect(fetch.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
    for (const [, init] of fetch.mock.calls)
      if (init?.credentials !== 'omit')
        expect(init).toMatchObject({
          mode: 'same-origin',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        })
    for (const [url, header] of [
      ['https://other.test' + refresh, 'X-Auth-Session'],
      [hub + '?other', 'X-CSRF-Token'],
      [hub, 'X-Auth-Session'],
      [logout, 'X-CSRF-Token'],
    ] as const) {
      await expect(
        webTransport(url, { ...include, headers: { [header]: 'fixture' } }, account),
      ).rejects.toThrow()
    }
    expect(fetch).toHaveBeenCalledTimes(17)
    expect(webTransport.supportsSession).toBe(origin === DEFAULT_GATEWAY)
    fetch.mockClear()
    const session = DEFAULT_GATEWAY + '/hub-api/auth/session'
    const get = { ...post, method: 'GET' }
    await webTransport(session, get, account)
    await webTransport(session + '?extra', get, account)
    await webTransport(session, post, account)
    await webTransport(session, get, networkPolicy('diagnostic'))
    await webTransport('https://other.test/hub-api/auth/session', get, account)
    expect(fetch.mock.calls.map(([, init]) => init?.credentials)).toEqual([
      origin === DEFAULT_GATEWAY ? 'same-origin' : 'omit',
      'omit',
      'omit',
      'omit',
      'omit',
    ])
  },
)
