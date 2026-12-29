import { expect, it, vi } from 'vitest'
import { nativeNetwork, type Invoke } from '../src/network'
import { sessionXboard, WebPlatformAdapter, publicPlan, xboardOrigin } from '../src'
import type { Transport } from '@astelume/core-sdk'

it('keeps landing credentials and recovery on separate main-only operations', async () => {
  const call = vi.fn(async () => ({}))
  const network = nativeNetwork(call as Invoke)
  await network.landing({
    type: 'socks5',
    server: 'exit.test',
    port: 1080,
    username: 'test',
    password: 'fixture',
  })
  await network.manage({ action: 'enable', takeover: false, revision: 'reviewed' })
  await network.manage({ action: 'emergency' })
  await network.manage({ action: 'relinquish', revision: 'external-state' })
  expect(call).toHaveBeenNthCalledWith(2, 'astelume_network_manage', {
    request: { action: 'enable', takeover: false, revision: 'reviewed' },
  })
  expect(call).toHaveBeenNthCalledWith(3, 'astelume_network_manage', {
    request: { action: 'emergency' },
  })
  expect(call).toHaveBeenNthCalledWith(4, 'astelume_network_manage', {
    request: { action: 'relinquish', revision: 'external-state' },
  })
  expect(JSON.stringify(call.mock.calls.slice(1))).not.toMatch(/fixture|secret_get/)
})
it.each(['sensitive', 'fixture', 'encoded9', 'star\nline', 'Plus'])(
  'filters reflected credentials in Web plan descriptions · %s',
  async (name) => {
    const x = sessionXboard(async () =>
      Response.json({
        data: {
          token: 'sensitive',
          subscribe_url: 'https://plans.test/s/%2565ncoded9',
          plan: { name },
        },
      }),
    )
    const result = await x.plan({ origin: 'https://plans.test', authorization: 'Bearer fixture' })
    expect(result?.name).toBe(name === 'Plus' ? name : null)
  },
)
it('keeps the Web plan in one session without returning its signed feed link', async () => {
  const transport = vi.fn<Transport>(async () =>
    Response.json({
      data: { u: 0, d: 7, subscribe_url: 'https://test.invalid/sensitive', token: 'sensitive' },
    }),
  )
  const x = sessionXboard(transport)
  const result = await x.plan({ origin: 'https://plans.test', authorization: 'fixture' })
  expect(JSON.stringify(result)).not.toMatch(/sensitive|fixture/)
  expect(transport.mock.calls[0]![2]).toEqual({ purpose: 'subscription', route: 'direct' })
  await x.forget()
  expect(await x.plan()).toBeNull()
  expect(new WebPlatformAdapter().capabilities.network.state).toBe('unsupported')
})
it('checks a canonical public site before sending independent credentials', async () => {
  const transport = vi.fn<Transport>()
  const service = sessionXboard(transport)
  for (const origin of [
    'https://@site.test',
    'https://site.test:/',
    'https://site.test:9999',
    'https://127.1',
    'https://[::1]',
    'https://2130706433',
    'https://100.64.2.3',
    'https://169.254.169.254',
    'https://foo.local',
    'https://primary.home.arpa',
    'https://site.test/a/..',
    'https://site.test?token=hidden',
    'https://site.test%2f',
    'https://site.test/secret/',
    'https://site.test\u0000',
  ])
    await expect(service.plan({ origin, authorization: 'private' })).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  expect(xboardOrigin('https://sub.astelume.cc.cd:443/')).toBe('https://sub.astelume.cc.cd')
})
it('does not revive a forgotten Web subscription on a late reply or pick a conflicting feed alias', async () => {
  let release!: (r: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const transport = vi.fn<Transport>(() => pending)
  const service = sessionXboard(transport)
  const profile = { origin: 'https://plans.test', authorization: 'private' }
  const result = service.plan(profile)
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  await service.forget()
  expect(transport.mock.calls[0]?.[1].signal?.aborted).toBe(true)
  release(Response.json({ data: { plan: { name: 'Plus' } } }))
  await expect(result).rejects.toThrow('已更新')
  expect(await service.plan()).toBeNull()
  expect(transport).toHaveBeenCalledTimes(1)
  const ambiguous = sessionXboard(async () =>
    Response.json({
      data: { subscribeUrl: 'https://plans.test/feed', subscribe_url: 'https://plans.test/other' },
    }),
  )
  await expect(ambiguous.plan(profile)).rejects.toThrow()
  expect(await ambiguous.plan()).toBeNull()
})
it('clears a manual request before the optional Web transport module becomes ready', async () => {
  const transport = vi.fn<Transport>()
  const service = sessionXboard(transport)
  const result = service.plan({ origin: 'https://plans.test', authorization: 'independent' })
  await service.forget()
  await expect(result).rejects.toThrow('已更新')
  expect(transport).not.toHaveBeenCalled()
})
it('projects only IPC summary fields, without echoing the current code or credential-looking names', () => {
  const plan = {
    origin: 'https://sub.astelume.cc.cd',
    name: 'manual-fixture'.padEnd(32, 'a'),
    quota: 3,
    used: 1,
    expiresAt: null,
    resetAt: null,
    snapshot: true,
  }
  expect(publicPlan(plan, plan.name).name).toBeNull()
  expect(publicPlan({ ...plan, name: 'a'.repeat(64) }).name).toBeNull()
  for (const bad of [
    { ...plan, origin: 'https://plans.test/path' },
    { ...plan, subscribeUrl: 'hidden' },
    { ...plan, token: 'hidden' },
  ])
    expect(() => publicPlan(bad)).toThrow()
})
