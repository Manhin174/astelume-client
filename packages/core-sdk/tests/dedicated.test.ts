import { expect, it, vi } from 'vitest'
import {
  ApiClient,
  defaultLane,
  dedicatedConfig,
  dedicatedName,
  dedicatedPayload,
  dollarQuota,
  GatewaySessionManager,
  type Transport,
} from '../src'

const ok = (data?: unknown) => Response.json({ success: true, data })
const user = { id: 5, username: 'Lin', group: 'base' }
const standard = { id: 8, status: 1, name: '业务', group: 'base' }
const primary = { ...standard, id: 9, name: dedicatedName, unlimited_quota: true, expired_time: -1 }
function fixture(
  initial: Record<string, unknown>[] = [standard],
  override?: (
    path: string,
    method: string,
    body: Record<string, unknown>,
  ) => Response | Promise<Response> | undefined,
) {
  let tokens = [...initial],
    refreshes = 0
  const transport = Object.assign(
    vi.fn<Transport>(async (url, init) => {
      const path = new URL(url).pathname
      const method = init.method!
      const body = JSON.parse(String(init.body ?? '{}'))
      if (path.endsWith('/refresh'))
        return (
          override?.(path, method, body) ??
          ok({ user, session: { sid: 'same' }, access_token: 'access-' + ++refreshes })
        )
      expect(init.credentials).toBe('omit')
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer access-' + refreshes)
      if (init.body) expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
      const result = override?.(path, method, body)
      if (result) return result
      if (path.endsWith('/self')) return ok(user)
      if (path.endsWith('/status')) return ok({ quota_per_unit: 500000 })
      if (path.endsWith('/groups')) return ok({ base: { ratio: 1 }, plus: { ratio: 1.25 } })
      if (path.endsWith('/models')) return ok(['a', 'b'])
      if (path.endsWith('/auto-groups')) return ok(['base', 'plus'])
      if (path.endsWith('/key')) return ok({ key: 'session-only' })
      if (method === 'DELETE') {
        tokens = tokens.filter((t) => path !== '/api/token/' + t.id + '/')
        return ok()
      }
      if (path.endsWith('/token/')) {
        if (method === 'POST') {
          tokens.push({ ...body, id: 9, status: 1 })
          return ok()
        }
        if (method === 'PUT') {
          tokens = tokens.map((t) => (t.id === body.id ? { ...t, ...body } : t))
          return ok()
        }
        return ok(tokens)
      }
      throw new Error('unexpected request')
    }),
    { supportsSession: true },
  )
  const manager = new GatewaySessionManager(transport)
  return { manager, transport }
}

it('creates only on demand, identifies a unique new ID without a response body and defaults to future models', async () => {
  const { manager, transport } = fixture()
  const data = (await manager.syncAccount())!
  expect(transport.mock.calls.filter(([, i]) => i.body)).toHaveLength(0)
  const created = await manager.createDedicatedToken(dedicatedConfig(data))
  const writes = transport.mock.calls.filter(([, i]) => i.body)
  expect(writes).toHaveLength(1)
  expect(JSON.parse(String(writes[0]![1].body))).toEqual({
    name: dedicatedName,
    group: 'auto',
    remain_quota: 0,
    unlimited_quota: true,
    expired_time: -1,
    allow_ips: '',
    model_limits_enabled: false,
    model_limits: '',
    auto_groups_mode: 'inherit',
    auto_groups: [],
    cross_group_retry: true,
  })
  expect(created.tokens.filter((t) => t.isDedicated).map((t) => t.id)).toEqual([9])
  await expect(manager.createDedicatedToken(dedicatedConfig(created))).rejects.toThrow()
  await expect(manager.updateDedicatedToken(8, dedicatedConfig(created))).rejects.toThrow()
  await expect(manager.toggleDedicatedToken(8, false)).rejects.toThrow()
  await expect(manager.revokeDedicatedToken(8)).rejects.toThrow()
  expect(transport.mock.calls.filter(([, i]) => i.body)).toHaveLength(1)
})
it.each([404, 200])(
  'inherits the gateway default even if the optional ordered list is unavailable %i',
  async (status) => {
    const { manager } = fixture([], (path) =>
      path.endsWith('auto-groups')
        ? status === 404
          ? new Response(null, { status })
          : ok([])
        : undefined,
    )
    const data = (await manager.syncAccount())!
    expect(data.autoGroups).toEqual([])
    const body = dedicatedPayload(dedicatedConfig(data), data)
    expect(body).toMatchObject({
      group: 'auto',
      auto_groups_mode: 'inherit',
      cross_group_retry: true,
    })
    expect(() =>
      dedicatedPayload(
        { ...dedicatedConfig(data), autoGroupsMode: 'custom', autoGroups: ['missing'] },
        data,
      ),
    ).toThrow()
  },
)
it('validates and normalizes ordered groups, models, IP networks and exact decimal quotas', async () => {
  const { manager } = fixture()
  const data = (await manager.syncAccount())!
  const input = {
    ...dedicatedConfig(data),
    name: '  Custom ',
    unlimitedQuota: false,
    quotaUsd: '0.000029',
    validity: '30' as const,
    autoGroupsMode: 'custom' as const,
    autoGroups: ['plus', 'base'],
    crossGroupRetry: false,
    modelLimitsEnabled: true,
    models: ['b', 'a'],
    allowIps: '192.0.2.0/24,\n2001:db8::1, 192.0.2.0/24',
  }
  const payload = dedicatedPayload(input, data, undefined, 123000)
  expect(payload).toEqual({
    name: 'Custom',
    group: 'auto',
    unlimited_quota: false,
    remain_quota: 15,
    expired_time: 123 + 30 * 86400,
    auto_groups_mode: 'custom',
    auto_groups: ['plus', 'base'],
    cross_group_retry: false,
    model_limits_enabled: true,
    model_limits: 'b,a',
    allow_ips: '192.0.2.0/24,2001:db8::1',
  })
  expect(dollarQuota('1.005', 100)).toBe(101)
  for (const patch of [
    { name: ' ' },
    { name: '字'.repeat(65) },
    { group: 'other' },
    { quotaUsd: '0' },
    { quotaUsd: '1e9' },
    { quotaUsd: '9999999999999999' },
    { validity: 'keep' as const },
    { models: [] },
    { models: ['c'] },
    { allowIps: 'example.org' },
    { allowIps: '1.2.3.400' },
    { allowIps: '::1/129' },
    { allowIps: '1.2.3.4/35' },
    { autoGroups: ['plus', 'plus'] },
    { autoGroups: [] },
    { autoGroups: ['missing'] },
  ])
    expect(() => dedicatedPayload({ ...input, ...patch }, data)).toThrow()
})
it('edits the bound key without resetting expiration, disables, re-enables, and clears before revoke refresh', async () => {
  let deleted = false
  const { manager, transport } = fixture(
    [standard, { ...primary, expired_time: 4000000000 }],
    (path, method) => {
      if (method === 'DELETE') deleted = true
      if (deleted && path === '/api/token/') {
        expect(manager.currentKey(9)).toBeUndefined()
        expect(manager.containsSecret('sk-session-only')).toBe(false)
      }
      return undefined
    },
  )
  const initial = (await manager.syncAccount())!
  const token = initial.tokens.find((t) => t.isDedicated)!
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const edited = await manager.updateDedicatedToken(9, {
    ...dedicatedConfig(initial, token),
    name: '专属',
    modelLimitsEnabled: true,
    models: ['b'],
  })
  expect(edited.tokens.find((t) => t.isDedicated)).toMatchObject({
    id: 9,
    name: '专属',
    model_limits: ['b'],
    expired_time: 4000000000,
  })
  const disabled = await manager.toggleDedicatedToken(9, false)
  expect(disabled.tokens.find((t) => t.isDedicated)?.status).toBe(2)
  expect(manager.containsSecret('sk-session-only')).toBe(false)
  await manager.toggleDedicatedToken(9, true)
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const removed = await manager.revokeDedicatedToken(9)
  expect(removed.tokens.map((t) => t.id)).toEqual([8])
  expect(
    transport.mock.calls
      .filter(([, i]) => i.method === 'PUT')
      .map(([url, i]) => [new URL(url).search, JSON.parse(String(i.body))]),
  ).toEqual([
    ['', expect.objectContaining({ id: 9, name: '专属' })],
    ['?status_only=true', { id: 9, status: 2 }],
    ['?status_only=true', { id: 9, status: 1 }],
  ])
  expect(transport.mock.calls.find(([, i]) => i.method === 'DELETE')?.[0]).toMatch(
    /\/api\/token\/9\/$/,
  )
})
it('retries an explicit write once after 401 and rejects concurrent double submission', async () => {
  let attempts = 0
  const { manager } = fixture([standard], (path, method) =>
    path.endsWith('/token/') && method === 'POST' && ++attempts === 1
      ? new Response(null, { status: 401 })
      : undefined,
  )
  const config = dedicatedConfig((await manager.syncAccount())!)
  const pending = manager.createDedicatedToken(config)
  await expect(manager.createDedicatedToken(config)).rejects.toThrow()
  await pending
  expect(attempts).toBe(2)
})
it('refuses to bind ambiguous creations or disclose either key', async () => {
  let created = false
  const { manager, transport } = fixture([], (path, method) => {
    if (path !== '/api/token/') return
    if (method === 'POST') {
      created = true
      return ok()
    }
    if (created)
      return ok([
        { ...primary, group: 'auto' },
        { ...primary, group: 'auto', id: 10 },
      ])
  })
  const config = dedicatedConfig((await manager.syncAccount())!)
  await expect(manager.createDedicatedToken(config)).rejects.toThrow()
  expect(transport.mock.calls.some(([url]) => url.endsWith('/key'))).toBe(false)
})
it('rejects a delayed reveal and ignores stale metadata following confirmed deletion', async () => {
  let resolve!: (res: Response) => void
  const pending = new Promise<Response>((r) => {
    resolve = r
  })
  const { manager } = fixture([primary], (path, method) => {
    if (path.endsWith('/key')) return pending
    if (method === 'DELETE') return ok()
  })
  await manager.syncAccount()
  manager.selectToken(9)
  const late = manager.revealTokenKey(9)
  expect((await manager.revokeDedicatedToken(9)).tokens).toHaveLength(0)
  resolve(ok({ key: 'late-secret' }))
  await expect(late).rejects.toThrow()
  expect(manager.containsSecret('sk-late-secret')).toBe(false)
  expect((await manager.syncAccount())?.tokens).toHaveLength(0)
})
it('never retries a 401 write under another identity', async () => {
  let rotations = 0
  const { manager, transport } = fixture([primary], (path, method) => {
    if (method === 'PUT') return new Response(null, { status: 401 })
    if (path.endsWith('/refresh') && ++rotations === 2)
      return ok({
        access_token: 'other-user',
        session: { sid: 'new-sid' },
        user: { ...user, id: 12 },
      })
  })
  await manager.syncAccount()
  await expect(manager.toggleDedicatedToken(9, false)).rejects.toThrow()
  expect(rotations).toBe(2)
  expect(transport.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
})

it('serializes dedicated PUT + readback + inference headers per lane, without blocking response bodies', async () => {
  const events: string[] = []
  const { manager, transport } = fixture([primary], (path, method, body) => {
    if (path === '/api/token/' && method === 'PUT')
      events.push('put:' + JSON.stringify(body.auto_groups))
    return undefined
  })
  await manager.syncAccount()
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const dispatch = manager.dispatcher(9)
  const client = new ApiClient({
    sessionKey: manager.keyReader(9),
    dispatch,
    transport: Object.assign(
      async (_url: string, init: RequestInit) => {
        const headers = new Headers(init.headers)
        const group = headers.get('X-Astelume-Group') ?? 'auto'
        expect(headers.get('Authorization')).toBe('Bearer sk-session-only')
        expect(init.credentials).toBe('omit')
        events.push('start:' + group)
        await new Promise((r) => setTimeout(r, 8))
        events.push('headers:' + group)
        return new Response('data: [DONE]\n\n')
      },
      { supportsSession: true },
    ),
  })
  const streams = ['plus', 'base', 'auto', 'auto'].map((group) =>
    client.stream({ ...defaultLane('a'), group, messages: [], systemPrompt: '' }),
  )
  await Promise.all(streams.map((s) => s.next()))
  expect(events).toEqual([
    'put:["plus","base"]',
    'start:plus',
    'headers:plus',
    'put:["base","plus"]',
    'start:base',
    'headers:base',
    'put:[]',
    'start:auto',
    'headers:auto',
    'start:auto',
    'headers:auto',
  ])
  for (const [, init] of transport.mock.calls.filter(([, init]) => init.method === 'PUT'))
    expect(JSON.parse(String(init.body))).toMatchObject({
      group: 'auto',
      id: 9,
      unlimited_quota: true,
      expired_time: -1,
      cross_group_retry: true,
    })
  await Promise.all(streams.map((s) => s.return(undefined)))
})
it('routes directly without retry, preserves quota and allowlist and never mutates ordinary keys', async () => {
  const { manager, transport } = fixture([
    {
      ...primary,
      cross_group_retry: false,
      unlimited_quota: false,
      remain_quota: 1999,
      model_limits_enabled: true,
      model_limits: 'a',
      allow_ips: '192.0.2.1',
    },
    standard,
  ])
  await manager.syncAccount()
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const send = vi.fn(async () => ok())
  const run = manager.dispatcher(9)
  await run({ model: 'a', group: 'plus' }, send)
  await expect(run({ model: 'b', group: 'base' }, send)).rejects.toThrow()
  await expect(run({ model: 'a', group: 'bogus' }, send)).rejects.toThrow()
  await expect(
    run({ model: 'a', group: 'plus', signal: AbortSignal.abort() }, send),
  ).rejects.toThrow()
  manager.selectToken(8)
  await manager.revealTokenKey(8)
  await expect(manager.dispatcher(8)({ model: 'a', group: 'plus' }, send)).rejects.toThrow(
    '绑定分组',
  )
  const writes = transport.mock.calls.filter(([, init]) => init.method === 'PUT')
  expect(writes).toHaveLength(1)
  expect(JSON.parse(String(writes[0]![1].body))).toMatchObject({
    id: 9,
    group: 'plus',
    cross_group_retry: false,
    remain_quota: 1999,
    model_limits: 'a',
    allow_ips: '192.0.2.1',
  })
  expect(send).toHaveBeenCalledTimes(1)
})
it('blocks inference on stale successful writes, session invalidation and queued cancellation', async () => {
  const { manager } = fixture([primary], (path, method) =>
    path === '/api/token/' && method === 'PUT' ? ok() : undefined,
  )
  await manager.syncAccount()
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const send = vi.fn(async () => ok())
  const run = manager.dispatcher(9)
  await expect(run({ model: 'a', group: 'plus' }, send)).rejects.toThrow('未能确认')
  const pending = run({ model: 'a', group: 'plus' }, send)
  manager.clear()
  await expect(pending).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
})
it('rechecks the list inside an explicit create and refuses a concurrent custom binding', async () => {
  let stale = false
  const { manager, transport } = fixture([standard], (path, method) =>
    path === '/api/token/' && method === 'GET' && stale
      ? ok([standard, { ...primary, name: '另一标签页创建' }])
      : undefined,
  )
  const data = (await manager.syncAccount())!
  stale = true
  await expect(manager.createDedicatedToken(dedicatedConfig(data))).rejects.toThrow()
  expect(transport.mock.calls.some(([, init]) => !!init.body)).toBe(false)
})

it('keeps the original fallback order across disjoint model routes without using stale token groups', async () => {
  const { manager, transport } = fixture([primary, { ...standard, group: 'former' }], (path) =>
    path.endsWith('/auto-groups') ? ok(['plus', 'base', 'former']) : undefined,
  )
  const data = (await manager.syncAccount())!
  expect(data.groups.map((g) => g.name)).toEqual(['base', 'plus'])
  expect(data.autoGroups).toEqual(['plus', 'base'])
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const send = vi.fn(async () => ok())
  const run = manager.dispatcher(9)
  await expect(run({ model: 'a', group: 'former' }, send)).rejects.toThrow()
  await run({ model: 'a', group: 'base', fallbacks: ['base'] }, send)
  await run({ model: 'b', group: 'base', fallbacks: ['base', 'plus'] }, send)
  const orders = transport.mock.calls
    .filter(([, init]) => init.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init.body)).auto_groups)
  expect(orders).toEqual([['base'], ['base', 'plus']])
  expect(send).toHaveBeenCalledTimes(2)
})

it('does not pass leaked credentials from account metadata into the projection or a route', async () => {
  for (const unsafe of ['access-1', 'sk-unsafe-model']) {
    const { manager, transport } = fixture([primary], (path) =>
      path.endsWith('/models') ? ok(['a', unsafe]) : undefined,
    )
    await expect(manager.syncAccount()).rejects.toThrow('中转站会话请求未完成')
    expect(transport.mock.calls.some(([, init]) => !!init.body)).toBe(false)
  }
})
it('restores automatic inheritance for an old conversation without an explicit group', async () => {
  const { manager, transport } = fixture([
    {
      ...primary,
      group: 'auto',
      auto_groups_mode: 'custom',
      auto_groups: ['plus'],
      cross_group_retry: true,
    },
  ])
  await manager.syncAccount()
  manager.selectToken(9)
  await manager.revealTokenKey(9)
  const send = vi.fn(async () => ok())
  await manager.dispatcher(9)({ model: 'a' }, send)
  expect(send).toHaveBeenCalledTimes(1)
  const update = transport.mock.calls.find(([, init]) => init.method === 'PUT')
  expect(JSON.parse(String(update?.[1].body))).toMatchObject({
    id: 9,
    group: 'auto',
    auto_groups_mode: 'inherit',
    auto_groups: [],
  })
})

it('removes high-rate and warned account groups before dedicated key creation or future route edits', async () => {
  const { manager, transport } = fixture([], (path) =>
    path.endsWith('/groups')
      ? ok({
          base: { ratio: 1 },
          high: { ratio: 5 },
          'Do Not Use': { ratio: 0.1 },
          慎用: { ratio: 0.01 },
        })
      : path.endsWith('/auto-groups')
        ? ok(['慎用', 'base', 'high'])
        : undefined,
  )
  const account = (await manager.syncAccount())!
  const config = dedicatedConfig(account)
  expect(config).toMatchObject({ group: 'auto', autoGroupsMode: 'custom', autoGroups: ['base'] })
  for (const change of [
    { autoGroupsMode: 'inherit' as const },
    { autoGroups: ['base', 'high'] },
    { group: 'Do Not Use' },
    { group: '慎用' },
  ])
    expect(() => dedicatedPayload({ ...config, ...change }, account)).toThrow('警示')
  await manager.createDedicatedToken(config)
  const bodies = transport.mock.calls
    .filter(([, req]) => req.method === 'POST' && req.body)
    .map(([, req]) => JSON.parse(String(req.body)))
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({ auto_groups_mode: 'custom', auto_groups: ['base'] })
})
