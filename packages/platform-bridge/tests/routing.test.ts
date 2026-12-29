import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import { networkPolicy } from '@astelume/core-sdk'
import { fetch as http } from '@tauri-apps/plugin-http'
import { WebPlatformAdapter, TauriPlatformAdapter } from '../src'
import type { Invoke } from '../src/network'

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn(async () => new Response('ok')) }))

beforeEach(() => {
  vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'windows' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
const target = 'https://gateway.test/v1/models'
it('uses the explicit native route, refuses missing outlets and bypasses inherited proxies', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(7890)
    .mockResolvedValueOnce(null)
  const adapter = new TauriPlatformAdapter('tauri-desktop', call as Invoke)
  await adapter.transport(target, {}, networkPolicy('gateway-account'))
  expect(http).toHaveBeenCalledWith(
    target,
    expect.objectContaining({
      maxRedirections: 0,
      proxy: { all: { url: 'http://127.0.0.1:0', noProxy: '*,0.0.0.0/0,::/0' } },
    }),
  )
  const policy = networkPolicy('gateway-inference', 'specific-outbound', 'exit-a')
  await adapter.transport(target, {}, policy)
  expect(call.mock.calls[1]).toEqual([
    'astelume_network_route',
    { ...policy, port: 443, host: 'gateway.test' },
  ])
  expect(http).toHaveBeenLastCalledWith(
    target,
    expect.objectContaining({ proxy: { all: 'http://127.0.0.1:7890' } }),
  )
  await expect(adapter.transport(target, {}, policy)).rejects.toThrow()
  await expect(adapter.transport(target, {}, networkPolicy('subscription'))).rejects.toThrow()
  await expect(adapter.transport(target, {}, networkPolicy('remote-control'))).rejects.toThrow()
  expect(http).toHaveBeenCalledTimes(2)
})
it('does not silently downgrade managed transport to browser or Android fetch', async () => {
  const policy = networkPolicy('gateway-inference', 'managed-proxy')
  const browser = new WebPlatformAdapter()
  const android = new TauriPlatformAdapter('tauri-android', vi.fn() as Invoke)
  expect(() => browser.transport(target, {}, policy)).toThrow()
  await expect(android.transport(target, {}, policy)).rejects.toThrow()
  expect(http).not.toHaveBeenCalled()
})
