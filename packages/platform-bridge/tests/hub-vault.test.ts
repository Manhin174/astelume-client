import { it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { DEFAULT_GATEWAY, encryptSync, syncRecord, maxEnvelopeBytes } from '@astelume/core-sdk'
import { HubVault, HttpsSync, scopedSyncToken, TauriPlatformAdapter } from '../src'
const password = 'local fixture password'
const snapshot = { records: [await syncRecord('favorites', 'default', { models: ['demo-model'] })] }
const tag = (s: string) => '"' + createHash('sha256').update(s).digest('hex') + '"'
const web = () => vi.stubGlobal('location', { origin: DEFAULT_GATEWAY, pathname: '/client/' })
it('sends cookie-only vault reads and a fresh Hub CSRF and idempotency key on each conditional write', async () => {
  web()
  let current = ''
  const calls: RequestInit[] = []
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({
      credentials: 'same-origin',
      redirect: 'error',
      mode: 'same-origin',
      cache: 'no-store',
    })
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    if (url === DEFAULT_GATEWAY + '/hub-api/auth/session')
      return Response.json({ user: { id: 1 }, csrf: 'fixture' })
    expect(url).toBe(DEFAULT_GATEWAY + '/hub-api/account/sync/vault')
    if (init.method === 'PUT') {
      const headers = new Headers(init.headers)
      expect(headers.get('X-CSRF-Token')).toBe('fixture')
      expect(headers.get('Content-Type')).toBe('application/json')
      expect(headers.get('Idempotency-Key')).toMatch(/^[a-f\d-]{36}$/)
      calls.push(init)
      if (current && headers.get('If-Match') !== tag(current))
        return new Response(null, { status: 412 })
      if (!current) expect(headers.get('If-None-Match')).toBe('*')
      current = String(init.body)
      expect(current).not.toContain('demo-model')
      expect(current).not.toContain(password)
      return Response.json({ ok: true }, { headers: { ETag: tag(current) } })
    }
    return current
      ? new Response(current, { headers: { ETag: tag(current) } })
      : new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', send)
  const service = new HubVault()
  expect(send).not.toHaveBeenCalled()
  expect(await service.pull(password)).toBeNull()
  await service.push(snapshot, password, 'a')
  const etag = tag(current)
  await expect(new HubVault().pull('incorrect password')).rejects.toThrow('无法验证')
  expect(await service.pull(password)).toEqual(snapshot)
  await service.push(snapshot, password, 'a')
  expect(new Headers(calls[1]?.headers).get('If-Match')).toBe(etag)
  expect(new Headers(calls[1]?.headers).get('If-None-Match')).toBeNull()
  expect(new Headers(calls[1]?.headers).get('Idempotency-Key')).not.toEqual(
    new Headers(calls[0]?.headers).get('Idempotency-Key'),
  )
  await expect(new HubVault().push(snapshot, password, 'b')).rejects.toThrow('版本冲突')
  await expect(service.push({ records: [] }, password, 'a')).rejects.toThrow('范围以外')
})
it('refuses untrusted Web origins, invalid CSRF, weak/incorrect tags, oversized envelopes and redirect responses', async () => {
  vi.stubGlobal('location', { origin: 'https://other.invalid', pathname: '/client/' })
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(new HubVault().pull(password)).rejects.toThrow('同源')
  expect(send).not.toHaveBeenCalled()
  web()
  send.mockResolvedValueOnce(Response.json({ user: null, csrf: 'abc' }))
  await expect(new HubVault().push(snapshot, password, 'a')).rejects.toThrow('登录')
  expect(send).toHaveBeenCalledOnce()
  for (const response of [
    new Response('bad', { headers: { ETag: 'W/' + tag('bad') } }),
    new Response('bad', { headers: { ETag: tag('different') } }),
    new Response('bad', {
      headers: { ETag: tag('bad'), 'content-length': String(maxEnvelopeBytes + 1) },
    }),
    Object.defineProperty(new Response('bad'), 'redirected', { value: true }),
  ]) {
    send.mockResolvedValueOnce(response)
    await expect(new HubVault().pull(password)).rejects.toThrow()
  }
})
it('isolates scoped credentials in the OS service and never lets BYO HTTPS carry one', async () => {
  const secret = 'astsync_' + 'x'.repeat(43)
  expect(scopedSyncToken.test(secret)).toBe(true)
  expect(scopedSyncToken.test(secret + 'x')).toBe(false)
  expect(
    () =>
      new HttpsSync(
        'https://elsewhere.test/vault',
        secret,
        vi.fn(async () => new Response()),
      ),
  ).toThrow()
  expect(
    () =>
      new HttpsSync(
        'https://elsewhere.test/' + secret,
        '',
        vi.fn(async () => new Response()),
      ),
  ).toThrow()
  const body = await encryptSync(snapshot, password, 'device')
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'astelume_sync_token') return true
    if (command !== 'astelume_sync_vault') throw new Error('unexpected')
    return { status: 200, body: args?.body ?? body, etag: tag(String(args?.body ?? body)) }
  })
  const native = new TauriPlatformAdapter(
    'tauri-desktop',
    invoke as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  ).hubSync
  expect(invoke).not.toHaveBeenCalled()
  await native.token('store', secret)
  const vault = new HubVault(native)
  expect(await vault.pull(password)).toEqual(snapshot)
  await vault.push(snapshot, password, 'device')
  await expect(vault.remove(true)).rejects.toThrow(/网页/)
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(invoke.mock.calls[2]?.[1]).toMatchObject({ expected: tag(body) })
  expect(JSON.stringify(invoke.mock.calls.slice(1))).not.toContain(secret)
})

it('blocks embedded scoped tokens at gateway, citation and export boundaries before any transport', async () => {
  const { ApiClient, citationUrl, redactCredentials, portableData } =
    await import('@astelume/core-sdk')
  const key = 'astsync_' + 'Z'.repeat(43)
  const transport = vi.fn(async () => new Response())
  const service = new ApiClient({ baseUrl: 'https://another.test', transport, apiKey: 'other' })
  const other = new ApiClient({ baseUrl: 'https://another.test', transport, apiKey: key })
  await expect(
    service.speech('read ' + key, undefined, new AbortController().signal),
  ).rejects.toThrow()
  await expect(other.speech('read this', undefined, new AbortController().signal)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  expect(citationUrl('https://other.test/s/prefix' + key)).toBeFalsy()
  expect(citationUrl('https://other.test/s/%61' + key.slice(1))).toBeFalsy()
  expect(
    () => new HttpsSync('https://other.test/s/%61' + key.slice(1), 'fake', transport),
  ).toThrow()
  expect(redactCredentials('prefix' + key)).not.toContain(key)
  const result = portableData('knowledge', {
    name: 'name',
    type: 'prompt',
    text: 'prefix' + key + '\nCookie: sid=private; test=other',
  })
  expect(JSON.stringify(result)).not.toMatch(/astsync_|private|test=other/)
})

it('requires explicit web consent and the decrypted ETag before removing a vault, without retrying 412', async () => {
  web()
  const data = await encryptSync(snapshot, password, 'fixture')
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(data, { headers: { ETag: tag(data) } }))
    .mockResolvedValueOnce(Response.json({ user: { id: 'a' }, csrf: 'proof' }))
    .mockResolvedValueOnce(new Response(null, { status: 412 }))
  vi.stubGlobal('fetch', send)
  const vault = new HubVault()
  await expect(vault.remove(true)).rejects.toThrow(/版本/)
  await vault.pull(password)
  await expect(vault.remove(false)).rejects.toThrow(/确认/)
  expect(send).toHaveBeenCalledTimes(1)
  await expect(vault.remove(true)).rejects.toThrow(/冲突/)
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[2]![1]).toMatchObject({
    method: 'DELETE',
    headers: { 'If-Match': tag(data), 'X-CSRF-Token': 'proof' },
  })
})
