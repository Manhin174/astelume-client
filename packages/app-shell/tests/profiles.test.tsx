// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebPlatformAdapter, TauriPlatformAdapter } from '@astelume/platform-bridge'
import { DEFAULT_GATEWAY, type Transport } from '@astelume/core-sdk'
import { useGateway } from '../src/gateway'
import { validateExtra, loadExtras } from '../src/profiles'

const id = 'db259f80-1608-4ba8-8980-12f47aab9dc5'
const local = {
  name: 'Loop',
  baseUrl: 'http://127.0.0.1:11434',
  apiKey: '',
  models: ['local:latest'],
  protocol: 'openai-chat' as const,
  vision: false,
}
const cloud = {
  ...local,
  name: 'Mirror',
  baseUrl: 'https://mirror.test',
  apiKey: 'isolated-secret',
  models: ['blue'],
}
beforeEach(() => localStorage.clear())
afterEach(cleanup)
it('rejects business and profile vault references at both generic bridge getters', async () => {
  const invoke = vi.fn(async () => null)
  const tauri = new TauriPlatformAdapter(
    'tauri-desktop',
    invoke as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  )
  const web = new WebPlatformAdapter('web', async () => {
    throw new Error('disabled')
  })
  for (const s of [web.secureStore, tauri.secureStore]) {
    for (const name of [
      'gateway.profile.v1',
      'gateway.primary',
      'gateway.extra.v1.' + id,
      'token.98',
      'GATEWAY.primary',
    ]) {
      await expect(s.getSecret(name)).rejects.toThrow()
    }
    for (const ref of ['token.1', 'gateway.primary', 'not-an-id', id + '/../'])
      await expect(s.loadGatewayProfile(ref)).rejects.toThrow()
  }
  expect(invoke).not.toHaveBeenCalled()
  await tauri.secureStore.loadGatewayProfile()
  await tauri.secureStore.loadGatewayProfile(id)
  expect(invoke.mock.calls.map((r) => r.at(0))).toEqual([
    'astelume_primary_profile',
    'astelume_extra_profile',
  ])
})

it('locks the first-party account and rejects reused, encoded and misplaced credentials', () => {
  expect(validateExtra({ ...local, id })).toEqual({ ...local, id })
  for (const p of [
    { baseUrl: DEFAULT_GATEWAY },
    { baseUrl: DEFAULT_GATEWAY + '/other' },
    { baseUrl: 'https://mirror.test/isolated%252Dsecret' },
    { name: cloud.apiKey },
    { models: [cloud.apiKey] },
    { name: 'ghp_fixture-key' },
    { baseUrl: 'http://remote.test' },
    { baseUrl: 'https://bob:q@remote.test' },
    { apiKey: '' },
    { baseUrl: 'https://mirror.test?key=abc' },
    { models: ['a/b'], protocol: 'gemini' as const },
  ])
    expect(() => validateExtra({ ...cloud, id, ...p })).toThrow()
})

it('invalidates stale clients and isolates model catalogs even for two profiles on one origin', async () => {
  const transport = vi.fn<Transport>(async () =>
    Response.json({ data: [{ index: 0, embedding: [1, 2] }] }),
  )
  const adapter = new WebPlatformAdapter('web', transport)
  const notify = vi.fn()
  const { result } = renderHook(() => useGateway(adapter, notify, false))
  await waitFor(() => expect(result.current.loading).toBe(false))
  const primary = {
    baseUrl: DEFAULT_GATEWAY,
    apiKey: 'primary-secret',
    userId: '42',
    token: 'account-secret',
  }
  await act(() => result.current.save(primary))
  const old = result.current.client
  for (const value of [primary.apiKey, primary.token])
    expect(result.current.acceptsCredential(cloud.baseUrl, value)).toBe(false)
  expect(result.current.acceptsCredential(cloud.baseUrl + '/primary%2Dsecret', cloud.apiKey)).toBe(
    false,
  )
  await expect(result.current.addProfile({ ...cloud, apiKey: primary.token })).rejects.toThrow()
  await act(() => result.current.addProfile(cloud))
  const first = result.current.profileId
  const firstClient = result.current.client
  expect(result.current.historyScope).toBe('profile:' + first)
  expect(result.current.catalog.models.map((m) => m.id)).toEqual(['blue'])
  expect(result.current.settings).toEqual({
    ...primary,
    baseUrl: cloud.baseUrl,
    apiKey: '',
    token: '',
    userId: '',
  })
  expect(result.current.acceptsCredential(DEFAULT_GATEWAY, cloud.apiKey)).toBe(false)
  await act(() =>
    result.current.addProfile({
      ...cloud,
      name: 'Twin',
      apiKey: 'twin-credential',
      models: ['red'],
    }),
  )
  const second = result.current.profileId
  expect(first).not.toBe(second)
  expect(result.current.catalog.models.map((m) => m.id)).toEqual(['red'])
  expect(result.current.historyScope).toBe('profile:' + second)
  for (const stale of [old, firstClient])
    await expect(stale.embed('blue', ['test'])).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  act(() => result.current.switchProfile(second))
  expect(await result.current.client.embed('red', ['test'])).toEqual([[1, 2]])
  expect(transport).toHaveBeenCalledTimes(1)
  const [url, init] = transport.mock.calls[0]!
  expect(url).toBe('https://mirror.test/v1/embeddings')
  expect(init.credentials).toBe('omit')
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer twin-credential')
  expect(JSON.stringify(init)).not.toMatch(/primary-secret|account-secret|isolated-secret/)
  expect(JSON.stringify(localStorage)).not.toMatch(
    /primary-secret|account-secret|isolated-secret|twin-credential|mirror.test/,
  )
  expect((await loadExtras(adapter.secureStore)).map((p) => p.id)).toEqual([first, second])
  await act(() => result.current.removeProfile(second))
  expect(await adapter.secureStore.loadGatewayProfile(second)).toBeNull()
  expect(result.current.profileId).toBe('primary')
  expect(result.current.settings).toEqual(primary)
})
it('rotates only the active independent credential without changing its endpoint, workspace or catalog', async () => {
  const transport = vi.fn<Transport>(async () =>
    Response.json({ data: [{ index: 0, embedding: [1, 2] }] }),
  )
  const adapter = new WebPlatformAdapter('web', transport)
  const notify = vi.fn()
  const { result } = renderHook(() => useGateway(adapter, notify, false))
  await waitFor(() => expect(result.current.loading).toBe(false))
  await act(() =>
    result.current.save({
      baseUrl: DEFAULT_GATEWAY,
      apiKey: 'main-inference',
      token: 'main-account',
      userId: '42',
    }),
  )
  await act(() => result.current.addProfile(cloud))
  await act(() =>
    result.current.addProfile({
      ...cloud,
      name: 'Twin',
      apiKey: 'twin-credential',
      models: ['red'],
    }),
  )
  const { client, historyScope, profileId, probeCustom } = result.current
  const probe = vi.spyOn(adapter, 'gatewayProbe').mockRejectedValue(new Error('fixture offline'))
  for (const value of ['main-inference', 'main-account', cloud.apiKey, '', 'invalid key']) {
    await expect(result.current.replaceProfileKey(value)).rejects.toThrow()
  }
  vi.spyOn(adapter.secureStore, 'setSecret').mockRejectedValueOnce(new Error('denied'))
  await expect(result.current.replaceProfileKey('another-credential')).rejects.toThrow()
  expect(result.current.client).toBe(client)
  expect((await loadExtras(adapter.secureStore)).at(-1)?.apiKey).toBe('twin-credential')
  await act(() => result.current.replaceProfileKey('  another-credential  '))
  await expect(client.embed('red', ['test'])).rejects.toThrow()
  expect(() => probeCustom()).toThrow()
  expect(probe).not.toHaveBeenCalled()
  expect(transport).not.toHaveBeenCalled()
  expect(result.current.historyScope).toBe(historyScope)
  expect(result.current.profileId).toBe(profileId)
  expect(result.current.customDetails).toMatchObject({ authorized: true, models: ['red'] })
  expect((await loadExtras(adapter.secureStore)).map((p) => p.apiKey)).toEqual([
    cloud.apiKey,
    'another-credential',
  ])
  await expect(result.current.probeCustom()).rejects.toThrow()
  expect(probe).toHaveBeenCalledWith(cloud.baseUrl, 'another-credential')
  await result.current.client.embed('red', ['test'])
  const [url, init] = transport.mock.calls[0]!
  expect(url).toBe(cloud.baseUrl + '/v1/embeddings')
  expect(init.credentials).toBe('omit')
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer another-credential')
  expect(JSON.stringify([result.current.customDetails, localStorage])).not.toMatch(
    /credential|main-inference|main-account/,
  )
})

it('leaves the previous profile active if the native vault declines a write', async () => {
  const adapter = new WebPlatformAdapter('web', async () => Response.error())
  const notify = vi.fn()
  const { result } = renderHook(() => useGateway(adapter, notify, false))
  await waitFor(() => expect(result.current.loading).toBe(false))
  vi.spyOn(adapter.secureStore, 'setSecret').mockRejectedValueOnce(new Error('denied'))
  await expect(result.current.addProfile(local)).rejects.toThrow()
  expect(result.current.profiles).toHaveLength(1)
  expect(result.current.profileId).toBe('primary')
  expect(await loadExtras(adapter.secureStore)).toEqual([])
})
