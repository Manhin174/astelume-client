import { expect, it, vi } from 'vitest'
import {
  ApiClient,
  DEFAULT_GATEWAY,
  GatewaySessionManager,
  activeToken,
  preferredToken,
  type Transport,
} from '../src'

const success = (data: unknown) => Response.json({ success: true, data })
const user = { id: 7, username: 'Ada', group: 'core', quota: 3000000 }
const fresh = (n = 1) =>
  success({ access_token: 'session-fixture-' + n, session: { sid: 'session-7' }, user })
const conflict = (code: string) => Response.json({ code }, { status: 409 })
const unauthorized = () => new Response(null, { status: 401 })
const tokens = [
  { id: 1, status: 1, expired_time: 1 },
  { id: 2, status: 2 },
  { id: 3, status: 1, key: 'not-for-render', model_limits: 'chat-a, chat-b' },
  { id: 4, status: 1, group: 'plus', model_limits: ['chat-b'] },
]
function fixture(
  override?: (path: string, init: RequestInit) => Response | Promise<Response> | undefined,
) {
  const transport = Object.assign(
    vi.fn<Transport>(async (url, init) => {
      const path = new URL(url).pathname
      const custom = override?.(path, init)
      if (custom) return custom
      if (path === '/hub-api/auth/session') return Response.json({ user, csrf: 'hub-challenge' })
      if (path.endsWith('/refresh')) return fresh()
      if (path.endsWith('/self')) return success(user)
      if (path.endsWith('/groups'))
        return success({ core: { ratio: 0 }, plus: { desc: 'Plus', ratio: 2 } })
      if (path.endsWith('/models')) return success(['chat-a', 'chat-b'])
      if (path.endsWith('/token/')) return success({ items: tokens, total: 4 })
      if (path.endsWith('/key')) return success({ key: 'fixture-key' })
      return success({})
    }),
    { supportsSession: true },
  )
  const cleared = vi.fn()
  const manager = new GatewaySessionManager(transport, cleared)
  return { manager, transport, cleared }
}

it('single-flights sync, projects metadata, parses limits and reveals only the selected active key', async () => {
  const { manager, transport } = fixture()
  const [account, b] = await Promise.all([manager.syncAccount(), manager.syncAccount()])
  expect(account).toBe(b)
  expect(transport).toHaveBeenCalledTimes(7)
  expect(account?.groups[0]?.ratio).toBe(0)
  expect(account?.tokens.map((t) => t.model_limits)).toEqual([
    [],
    [],
    ['chat-a', 'chat-b'],
    ['chat-b'],
  ])
  expect(account?.quotaPerUnit).toBe(500000)
  expect(JSON.stringify(account)).not.toMatch(/session-fixture|not-for-render/)
  expect(activeToken(account!.tokens[0]!)).toBe(false)
  expect(preferredToken(account!, 2)?.id).toBe(3)
  expect(preferredToken(account!, undefined, 'plus')?.id).toBe(4)
  manager.selectToken(1)
  await expect(manager.revealTokenKey(1)).rejects.toThrow()
  manager.selectToken(3)
  await expect(manager.revealTokenKey(4)).rejects.toThrow()
  const keys = await Promise.all([manager.revealTokenKey(3), manager.revealTokenKey(3)])
  expect(keys).toEqual(['sk-fixture-key', 'sk-fixture-key'])
  await manager.revealTokenKey(3)
  expect(transport).toHaveBeenCalledTimes(8)
  expect(transport.mock.calls.at(-1)?.[0]).toBe(DEFAULT_GATEWAY + '/api/token/3/key')
  for (const [url, init] of transport.mock.calls) {
    const refresh = url.endsWith('/refresh')
    expect(init.credentials).toBe(refresh ? 'same-origin' : 'omit')
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).has('New-Api-User')).toBe(false)
    expect(new Headers(init.headers).get('Authorization')).toBe(
      refresh ? null : 'Bearer session-fixture-1',
    )
  }
})
it('backs off refresh races and retries SID mismatch exactly once without the old sid', async () => {
  let n = 0
  const { manager, transport } = fixture((path) => {
    if (!path.endsWith('/refresh')) return
    return [fresh(), conflict('AUTH_REFRESH_RACE'), conflict('AUTH_SESSION_MISMATCH'), fresh(2)][
      n++
    ]
  })
  await manager.refresh()
  await Promise.all([manager.refresh(), manager.refresh()])
  expect(transport.mock.calls.map(([, i]) => new Headers(i.headers).get('X-Auth-Session'))).toEqual(
    [null, 'session-7', 'session-7', null],
  )
  expect(manager.containsSecret('session-fixture-2')).toBe(true)
})
it.each([
  ['AUTH_SESSION_MISMATCH', 2],
  ['AUTH_REFRESH_RACE', 4],
] as const)('bounds %s', async (code, count) => {
  const { manager, transport } = fixture(() => conflict(code))
  await expect(manager.refresh()).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(count)
})
it('retries parallel 401s with a single rotated bearer, never repeating a rejected retry', async () => {
  let refreshes = 0
  let rejectAll = false
  const { manager, transport } = fixture((path, init) => {
    if (path.endsWith('/refresh')) return fresh(++refreshes)
    if (rejectAll || new Headers(init.headers).get('authorization') === 'Bearer session-fixture-1')
      return unauthorized()
  })
  expect((await manager.syncAccount())?.user.id).toBe(7)
  expect(refreshes).toBe(2)
  rejectAll = true
  manager.selectToken(3)
  await expect(manager.revealTokenKey(3)).rejects.toThrow()
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/key'))).toHaveLength(2)
  expect(refreshes).toBe(3)
  expect(manager.containsSecret('session-fixture-3')).toBe(false)
})
it('becomes anonymous on refresh 401 without account requests', async () => {
  const { manager, cleared, transport } = fixture(unauthorized)
  expect(await manager.syncAccount()).toBeNull()
  expect(cleared).toHaveBeenCalledWith(false)
  expect(transport).toHaveBeenCalledOnce()
})
it('caps pagination at 500 and accepts array responses and prefixed strings', async () => {
  let page = 0
  const { manager, transport } = fixture((path) => {
    if (path.endsWith('/token/')) {
      const offset = page++ * 100
      return success(Array.from({ length: 100 }, (_, i) => ({ id: offset + i + 1, status: 1 })))
    }
    if (path.endsWith('/groups')) return success([{ name: 'core', ratio: 0.9 }, 'auto'])
    if (path.endsWith('/key')) return success('sk-fixture')
  })
  const data = await manager.syncAccount()
  expect(data?.groups.map((g) => g.name)).toEqual(['core', 'auto'])
  expect(data?.tokens).toHaveLength(500)
  expect(page).toBe(5)
  expect(transport.mock.calls.at(-1)?.[0]).toContain('?p=5&size=100')
  manager.selectToken(500)
  expect(await manager.revealTokenKey(500)).toBe('sk-fixture')
})
it.each(['signed_out', 'authenticated'])(
  'invalidates cached and late secrets on %s',
  async (kind) => {
    let resolve!: (r: Response) => void
    const pending = new Promise<Response>((r) => {
      resolve = r
    })
    const { manager, cleared } = fixture((path) => (path.endsWith('/4/key') ? pending : undefined))
    await manager.syncAccount()
    manager.selectToken(3)
    await manager.revealTokenKey(3)
    manager.handleSessionEvent({ kind: 'authenticated', sid: 'session-7' })
    expect(manager.currentKey(3)).toBe('sk-fixture-key')
    manager.selectToken(4)
    const late = manager.revealTokenKey(4)
    manager.handleSessionEvent({ kind, sid: 'other' })
    expect(cleared).toHaveBeenCalledWith(kind === 'authenticated')
    expect(manager.containsSecret('session-fixture-1 sk-fixture-key')).toBe(false)
    resolve(success('late'))
    await expect(late).rejects.toThrow()
    expect(manager.currentKey(4)).toBeUndefined()
  },
)
it('clears all account readers before logout resolves, never replays, and rejects late refreshes', async () => {
  let resolveLogout!: (r: Response) => void
  let resolveRefresh!: (r: Response) => void
  const logout = new Promise<Response>((r) => {
    resolveLogout = r
  })
  const late = new Promise<Response>((r) => {
    resolveRefresh = r
  })
  let refreshes = 0
  const { manager, transport, cleared } = fixture((path) => {
    if (path.endsWith('/logout')) return logout
    if (path.endsWith('/refresh') && ++refreshes > 1) return late
  })
  await manager.syncAccount()
  manager.selectToken(3)
  await manager.revealTokenKey(3)
  const old = manager.keyReader(3)
  const refreshing = manager.refresh()
  const refreshingSignal = transport.mock.calls.at(-1)?.[1].signal
  expect(refreshingSignal?.aborted).toBe(false)
  const done = manager.logout()
  expect(refreshingSignal?.aborted).toBe(true)
  await manager.logout()
  expect(old()).toBeUndefined()
  expect(cleared.mock.calls).toEqual([[false]])
  expect(manager.containsSecret('session-fixture-1 sk-fixture-key')).toBe(false)
  expect(await manager.syncAccount()).toBeNull()
  await vi.waitFor(() =>
    expect(transport.mock.calls.some(([url]) => url.endsWith('/hub-api/auth/logout'))).toBe(true),
  )
  const calls = transport.mock.calls.filter(([url]) => url.endsWith('/logout'))
  expect(calls).toHaveLength(2)
  expect(calls[1]?.[0]).toBe(DEFAULT_GATEWAY + '/hub-api/auth/logout')
  expect(calls[1]?.[1]).toMatchObject({
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  })
  expect(calls[1]?.[1].headers).toEqual({
    'X-CSRF-Token': 'hub-challenge',
    'Idempotency-Key': expect.stringMatching(/^[a-f0-9-]{36}$/),
    'Content-Type': 'application/json',
  })
  expect(calls[1]?.[1].body).toBe('{}')
  expect(calls[0]?.[0]).toBe(DEFAULT_GATEWAY + '/api/user/auth/logout')
  expect(calls[0]?.[1]).toMatchObject({
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { 'X-Auth-Session': 'session-7' },
  })
  expect(new Headers(calls[0]?.[1].headers).has('Authorization')).toBe(false)
  resolveRefresh(fresh(2))
  await expect(refreshing).rejects.toThrow()
  resolveLogout(unauthorized())
  await expect(done).rejects.toThrow()
  expect(await manager.refresh()).toBe(false)
  expect(refreshes).toBe(2)
  expect(manager.containsSecret('session-fixture-2')).toBe(false)
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/logout'))).toHaveLength(2)
})

it.each(['404', '401', '503', 'offline', 'pending'])(
  'a Hub logout response of %s never blocks New API or replays either POST',
  async (mode) => {
    const { manager, transport } = fixture((path) => {
      if (path === '/api/user/auth/logout') return new Response(null, { status: 204 })
      if (path !== '/hub-api/auth/logout') return
      if (mode === 'pending') return new Promise<Response>(() => {})
      if (mode === 'offline') return Promise.reject(new Error('offline'))
      return new Response(null, { status: Number(mode) })
    })
    await manager.syncAccount()
    expect(manager.containsSecret('session-7')).toBe(true)
    expect(manager.redact('session-7')).not.toContain('session-7')
    await Promise.all([manager.logout(), manager.logout()])
    expect(manager.containsSecret('session-7')).toBe(false)
    expect(await manager.refresh()).toBe(false)
    await vi.waitFor(() =>
      expect(transport.mock.calls.filter(([url]) => url.endsWith('/logout'))).toHaveLength(2),
    )
    const posts = transport.mock.calls.filter(([url]) => url.endsWith('/logout'))
    expect(posts.map(([url]) => url)).toEqual([
      DEFAULT_GATEWAY + '/api/user/auth/logout',
      DEFAULT_GATEWAY + '/hub-api/auth/logout',
    ])
  },
)

it.each([
  'offline',
  'missing',
  'anonymous',
  'malformed',
  'invalid',
  'late',
  'empty-user',
  'bad-id',
  'redirected',
])('does not post a Hub logout for a %s challenge', async (mode) => {
  let resume!: (r: Response) => void
  const pending = new Promise<Response>((r) => {
    resume = r
  })
  const { manager, transport } = fixture((path) => {
    if (path !== '/hub-api/auth/session') return
    if (mode === 'offline') return Promise.reject(new Error('offline'))
    if (mode === 'missing') return new Response(null, { status: 404 })
    if (mode === 'anonymous') return Response.json({ user: null, csrf: 'anonymous' })
    if (mode === 'malformed') return Response.json({ user: 'not an account', csrf: 'challenge' })
    if (mode === 'empty-user') return Response.json({ user: {}, csrf: 'challenge' })
    if (mode === 'bad-id') return Response.json({ user: { id: -1 }, csrf: 'challenge' })
    if (mode === 'redirected')
      return Object.defineProperty(Response.json({ user, csrf: 'challenge' }), 'redirected', {
        value: true,
      })
    if (mode === 'invalid') return Response.json({ user, csrf: 'malformed\r\nheader' })
    return pending
  })
  await manager.syncAccount()
  await manager.logout()
  expect(transport.mock.calls.find(([url]) => url.endsWith('/auth/session'))?.[1]).toMatchObject({
    method: 'GET',
    credentials: 'same-origin',
    headers: {},
    cache: 'no-store',
    redirect: 'error',
  })
  if (mode === 'late') {
    manager.handleSessionEvent({ kind: 'authenticated' })
    resume(Response.json({ user, csrf: 'stale' }))
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(
    transport.mock.calls.filter(([url]) => url.endsWith('/logout')).map(([url]) => url),
  ).toEqual([DEFAULT_GATEWAY + '/api/user/auth/logout'])
})

it.each(['204', 'success', 'failure', 'offline'])(
  'handles one-shot logout %s without restoring the account',
  async (mode) => {
    const { manager, transport } = fixture((path) => {
      if (!path.endsWith('/logout')) return
      if (mode === 'offline') return Promise.reject(new Error('offline'))
      if (mode === '204') return new Response(null, { status: 204 })
      return Response.json({ success: mode === 'success' })
    })
    await manager.syncAccount()
    const done = manager.logout()
    if (mode === '204' || mode === 'success') await expect(done).resolves.toBeUndefined()
    else await expect(done).rejects.toThrow()
    expect(await manager.syncAccount()).toBeNull()
    await expect(manager.usageLogs()).rejects.toThrow()
    await vi.waitFor(() =>
      expect(transport.mock.calls.filter(([url]) => url.endsWith('/logout'))).toHaveLength(2),
    )
  },
)

it('limits dynamic bearer to the trusted gateway and leaves manual clients independent', async () => {
  const { transport } = fixture()
  const accessToken = vi.fn(() => 'temporary')
  await expect(
    new ApiClient({ baseUrl: 'https://other.test', transport, accessToken }).user(),
  ).rejects.toThrow()
  expect(accessToken).not.toHaveBeenCalled()
  await new ApiClient({ transport, accessToken }).user()
  expect(transport.mock.calls[0]?.[1].headers).toEqual({
    Accept: 'application/json',
    Authorization: 'Bearer temporary',
  })
})
it('does not revive a signed-out sid or an old client when token IDs are reused', async () => {
  const { manager } = fixture()
  await manager.syncAccount()
  manager.selectToken(3)
  await manager.revealTokenKey(3)
  const old = manager.keyReader(3)
  expect(old()).toBe('sk-fixture-key')
  manager.handleSessionEvent({ kind: 'signed_out' })
  expect(old()).toBeUndefined()
  expect(await manager.syncAccount()).toBeNull()
  manager.handleSessionEvent({ kind: 'authenticated', sid: 'session-7' })
  await manager.syncAccount()
  manager.selectToken(3)
  await manager.revealTokenKey(3)
  expect(old()).toBeUndefined()
  expect(manager.currentKey(3)).toBe('sk-fixture-key')
})

const issue = {
  tool: 'claude',
  name: 'Claude project',
  group: 'plus',
  quotaUsd: '3.125',
  confirmed: true,
} as const
function toolAccount(result: 'ok' | 'old' | 'ambiguous' | 'wrong-quota' | 'no-id' | 'fail' = 'ok') {
  const rows: Record<string, unknown>[] = [
    { id: 3, status: 1, group: 'core', name: 'Astelume Web 工作台' },
  ]
  const posts: Record<string, unknown>[] = []
  const revealed: string[] = []
  const session = fixture((path, init) => {
    if (path.endsWith('/token/')) {
      if (init.method === 'POST') {
        const payload = JSON.parse(String(init.body))
        posts.push(payload)
        if (result === 'fail') throw new Error('opaque transport error')
        const id = rows.length + 10
        rows.push({
          ...payload,
          id,
          status: 1,
          remain_quota: result === 'wrong-quota' ? 7 : payload.remain_quota,
        })
        if (result === 'ambiguous') rows.push({ ...payload, id: id + 1, status: 1 })
        return success(
          result === 'no-id' || result === 'ambiguous' ? null : { id: result === 'old' ? 3 : id },
        )
      }
      return success({ items: rows, total: rows.length })
    }
    if (path.endsWith('/key')) {
      revealed.push(path)
      return success({ key: 'fake-key-' + path.split('/')[3] })
    }
  })
  return { ...session, posts, rows, revealed }
}
it('issues separate credentials for each tool without changing the selected Workbench key', async () => {
  const { manager, transport, posts, rows } = toolAccount()
  await manager.syncAccount()
  expect(posts).toEqual([])
  manager.selectToken(3)
  const original = await manager.revealTokenKey(3)
  for (const tool of ['claude', 'codex', 'cursor', 'cline', 'cherry', 'opencode'] as const) {
    const snapshot = await manager.createToolToken({ ...issue, name: tool, tool })
    expect(snapshot.tokens.find((t) => t.isDedicated)?.id).toBe(3)
    expect(manager.currentKey(3)).toBe(original)
    const issued = manager.issuedTool(tool)!
    expect(issued.read() === 'sk-fake-key-' + issued.id).toBe(true)
    expect(manager.containsSecret(issued.read()!)).toBe(true)
    expect(manager.redact(issued.read()!)).toBe('[已隐藏凭据]')
    expect(JSON.stringify([snapshot, issued])).not.toContain('fake-key-')
    expect(posts.at(-1)).toMatchObject({
      name: tool,
      group: 'plus',
      remain_quota: 1562500,
      unlimited_quota: false,
      cross_group_retry: false,
    })
    await expect(manager.revealTokenKey(issued.id)).rejects.toThrow()
  }
  expect(posts).toHaveLength(6)
  for (const [url, init] of transport.mock.calls) {
    expect(init.credentials).toBe(url.endsWith('/refresh') ? 'same-origin' : 'omit')
    expect(init.redirect).toBe('error')
    expect(url).not.toMatch(/sk-|session-fixture|access_token/)
  }
  const claude = manager.issuedTool('claude')!
  rows[1]!.status = 2
  await manager.syncAccount()
  expect(claude.read()).toBeUndefined()
  const codex = manager.issuedTool('codex')!
  manager.handleSessionEvent({ kind: 'signed_out' })
  expect(codex.read()).toBeUndefined()
  expect(manager.issuedTool('codex')).toBeUndefined()
})
it('only reveals a uniquely verified new row when the API omits the id', async () => {
  const { manager, posts, revealed } = toolAccount('no-id')
  await manager.syncAccount()
  await manager.createToolToken({ ...issue, quotaUsd: '' })
  expect(posts[0]).toMatchObject({ remain_quota: 0, unlimited_quota: true })
  expect(revealed).toEqual(['/api/token/11/key'])
  await expect(manager.createToolToken(issue)).rejects.toThrow()
  expect(posts).toHaveLength(1)
})
it.each(['ambiguous', 'old', 'wrong-quota', 'fail'] as const)(
  'never guesses or automatically resubmits after %s',
  async (result) => {
    const { manager, posts, revealed } = toolAccount(result)
    await manager.syncAccount()
    await expect(manager.createToolToken(issue)).rejects.toThrow()
    expect(posts).toHaveLength(1)
    expect(revealed).toEqual([])
    expect(manager.issuedTool('claude')).toBeUndefined()
  },
)
it('requires explicit confirmation and validates tool, account group, quota and name before issuing', async () => {
  const { manager, posts } = toolAccount()
  await manager.syncAccount()
  for (const patch of [
    { confirmed: false },
    { tool: 'other' },
    { group: 'unavailable' },
    { quotaUsd: '-3' },
    { name: 'Astelume Web 工作台' },
    { name: 'sk-fake-credential' },
  ]) {
    await expect(manager.createToolToken({ ...issue, ...patch } as typeof issue)).rejects.toThrow()
  }
  expect(posts).toHaveLength(0)
})

it('aggregates seven local dates across months and converts raw quota only once', async () => {
  const now = new Date(2026, 0, 2, 14)
  const t = new Date(2025, 11, 31, 23).getTime() / 1000
  const { manager, transport } = fixture((path) =>
    path === '/api/data/self'
      ? success([
          { created_at: t, quota: 250000, token_used: 90 },
          { created_at: t, quota: 750000, token_used: 30 },
          { created_at: t + 3600, quota: 50000, token_used: 30 },
          { created_at: t - 86400 * 10, quota: 99 },
        ])
      : undefined,
  )
  await manager.syncAccount()
  const result = await manager.usageWeek(now)
  expect(result).toHaveLength(7)
  expect(result.slice(4)).toEqual([
    { date: '2025-12-31', spend: 2, tokens: 120 },
    { date: '2026-01-01', spend: 0.1, tokens: 30 },
    { date: '2026-01-02', spend: 0, tokens: 0 },
  ])
  const [url, init] = transport.mock.calls.at(-1)!
  expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
    start_timestamp: String(new Date(2025, 11, 27).getTime() / 1000),
    end_timestamp: String(now.getTime() / 1000),
    default_time: 'day',
  })
  expect(init).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store' })
})
it('paginates logs, projects display fields and rejects secrets before constructing query strings', async () => {
  const { manager, transport } = fixture((path) =>
    path === '/api/log/self'
      ? success({
          items: Array(23).fill({
            created_at: 1390000000,
            type: 2,
            model_name: 'sk-test-log-value',
            group: 'session-fixture-1',
            prompt_tokens: 15,
            completion_tokens: 3,
            quota: 1500000,
            use_time: 2,
            ip: 'hidden',
            token_name: 'hidden',
            content: 'hidden',
            other: 'hidden',
          }),
          total: 52,
        })
      : undefined,
  )
  await manager.syncAccount()
  const result = await manager.usageLogs({ model: ' GPT&One ', group: '约+1', page: 2, type: 2 })
  expect(result).toMatchObject({ page: 2, total: 52 })
  expect(result.items).toHaveLength(20)
  expect(result.items[0]).toEqual({
    createdAt: 1390000000000,
    type: 2,
    model: '已脱敏',
    group: '已脱敏',
    input: 15,
    output: 3,
    cacheRead: null,
    cacheWrite: null,
    httpStatus: null,
    status: '已计费',
    cautionGroup: false,
    seconds: 2,
    amount: 3,
  })
  expect(JSON.stringify(result)).not.toMatch(/hidden|session-fixture|sk-test/)
  const [url, init] = transport.mock.calls.at(-1)!
  expect(init.method).toBe('GET')
  expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
    p: '2',
    page_size: '20',
    group: '约+1',
    model_name: 'GPT&One',
    type: '2',
  })
  await expect(manager.usageLogs({ model: 'session-fixture-1' })).rejects.toThrow()
  await expect(manager.usageLogs({ page: 0 })).rejects.toThrow()
  expect(transport.mock.calls.at(-1)?.[0]).toBe(url)
})
it.each([401, 500, 0, 200])(
  'submits a voucher exactly once on status %s and never discloses server errors',
  async (status) => {
    const { manager, transport } = fixture((path) => {
      if (path !== '/api/user/topup') return
      if (!status) return Promise.reject(new Error('fixture-code'))
      return Response.json({ success: false, message: 'fixture-code' }, { status })
    })
    await manager.syncAccount()
    transport.mockClear()
    await expect(manager.redeem('  fixture-code  ')).rejects.toThrow('中转站会话请求未完成')
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport.mock.calls[0]?.[0]).toBe(DEFAULT_GATEWAY + '/api/user/topup')
    expect(transport.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      body: '{"key":"fixture-code"}',
    })
  },
)
it('prevents duplicate redemption, invalidates stale responses and accepts a new code later', async () => {
  let complete!: (response: Response) => void
  const { manager, transport } = fixture((path) =>
    path === '/api/user/topup'
      ? new Promise<Response>((resolve) => {
          complete = resolve
        })
      : undefined,
  )
  await manager.syncAccount()
  transport.mockClear()
  const result = manager.redeem('first')
  await expect(manager.redeem('second')).rejects.toThrow()
  expect(transport).toHaveBeenCalledOnce()
  complete(success(750000))
  expect(await result).toBe(1.5)
  const stale = manager.redeem('third')
  manager.clear()
  complete(success(250000))
  await expect(stale).rejects.toThrow('已变更')
  expect(transport).toHaveBeenCalledTimes(2)
})
