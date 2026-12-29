import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { webTransport } from '../src/transport'
import { networkPolicy } from '@astelume/core-sdk'

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
it('ships an installable manifest and the official prism asset', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  expect(manifest).toMatchObject({
    start_url: '/',
    scope: '/',
    display: 'standalone',
    lang: 'zh-CN',
  })
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(
    expect.arrayContaining(['192x192', '512x512']),
  )
  expect(read('public/favicon.svg').replaceAll('\r\n', '\n')).toBe(
    read('../../design/assets/star-prism.svg').replaceAll('\r\n', '\n'),
  )
  expect(read('index.html')).toContain('viewport-fit=cover')
})
it('never handles account, gateway, POST, query-bearing or authenticated requests', async () => {
  const events: Record<string, (event: unknown) => void> = {}
  const match = vi.fn(async () => new Response('cached'))
  const addAll = vi.fn(async (_requests: Request[]) => undefined)
  const open = vi.fn(async () => ({ match, addAll }))
  const remove = vi.fn(async () => true)
  const origin = 'https://client.test'
  runInNewContext(read('public/sw.js'), {
    URL,
    Request,
    self: {
      location: { origin },
      clients: { claim: async () => {} },
      addEventListener: (name: string, fn: (event: unknown) => void) => (events[name] = fn),
    },
    caches: { open, keys: async () => ['other-app', 'astelume-ui-old'], delete: remove },
  })
  let done: Promise<unknown> | undefined
  const waitUntil = (task: Promise<unknown>) => {
    done = task
  }
  events.install!({ waitUntil })
  await done
  const installed = addAll.mock.calls[0]![0]
  expect(installed.map((r) => new URL(r.url).pathname)).toEqual(
    expect.arrayContaining(['/index.html', '/manifest.webmanifest']),
  )
  expect(
    installed.every(
      (r) =>
        r.credentials === 'omit' && r.redirect === 'error' && r.referrerPolicy === 'no-referrer',
    ),
  ).toBe(true)
  events.activate!({ waitUntil })
  await done
  expect(remove).toHaveBeenCalledExactlyOnceWith('astelume-ui-old')
  const respondWith = vi.fn(waitUntil)
  for (const request of [
    ...[
      '/api/status',
      '/api/pricing',
      '/api/data/self',
      '/api/log/self?p=1&page_size=20',
      '/api/user/topup',
      '/account/',
      '/hub-api/auth/logout',
      '/hub-api/account/network/exchange-sync-code',
      '/v1/audio/speech',
      '/v1/audio/transcriptions',
      '/api/token',
      '/v1/chat/completions',
      '/v1/models',
      '/v1beta/models/demo:streamGenerateContent',
      '/astelume/service-status.json',
      '/index.html?auth=x',
    ].map((path) => new Request(origin + path)),
    new Request(origin, { method: 'POST' }),
    new Request(origin + '/api/user/topup', { method: 'POST', body: '{}' }),
    new Request(origin, { headers: { 'New-Api-User': '1' } }),
    new Request(origin, { headers: { 'X-Auth-Session': 'fixture' } }),
    new Request('https://external.test/'),
    new Request(origin, { headers: { Authorization: 'x' } }),
    new Request(origin, { headers: { 'x-api-key': 'x' } }),
    new Request(origin, { headers: { 'x-goog-api-key': 'x' } }),
  ])
    events.fetch!({ request, respondWith })
  expect(respondWith).not.toHaveBeenCalled()
  events.fetch!({ request: new Request(origin), respondWith })
  await done
  expect(match).toHaveBeenCalledWith('/index.html')
})
it('reports the release to its own PWA window without touching account or renderer data', () => {
  const origin = 'https://client.test'
  const events: Record<string, (event: unknown) => void> = {}
  runInNewContext(read('public/sw.js').replaceAll('__BASE_PATH__', '/client/'), {
    URL,
    Request,
    self: {
      location: { origin },
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        events[name] = fn
      },
    },
  })
  const postMessage = vi.fn()
  const send = (url: string, type = 'window') =>
    events.message!({ data: 'astelume:version', source: { type, url }, ports: [{ postMessage }] })
  send(origin + '/')
  send(origin + '/client2/')
  send('https://other.test/client/')
  send(origin + '/client/', 'worker')
  expect(postMessage).not.toHaveBeenCalled()
  send(origin + '/client/#settings')
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({
    version: '0.5.0',
    cache: expect.stringMatching(/^astelume-ui-0\.5\.0-/),
  })
})
it('proxies only the exact configured first-party origin in development', async () => {
  const fetch = vi.fn(async () => new Response('ok'))
  vi.stubGlobal('fetch', fetch)
  const policy = networkPolicy('diagnostic')
  await webTransport('https://astelume.cc.cd/api/status', {}, policy)
  await webTransport('https://astelume.cc.cd.example.org/api/status', {}, policy)
  await webTransport('https://astelume.cc.cd//example.org/v1/models', {}, policy)
  expect(fetch.mock.calls).toEqual([
    ['/api/status', { credentials: 'omit', redirect: 'error' }],
    ['https://astelume.cc.cd.example.org/api/status', { credentials: 'omit', redirect: 'error' }],
    ['https://astelume.cc.cd//example.org/v1/models', { credentials: 'omit', redirect: 'error' }],
  ])
})
it('prepares exactly the local renderer graph, deduplicates jobs, and retries only missing static files', async () => {
  const root = 'https://client.test'
  const assets = ['preview.js', 'diagram.js', 'math.css', 'fonts.woff2', 'parser.js'].map(
    (x) => '/client/assets/' + x,
  )
  const source = read('public/sw.js')
    .replaceAll('__BASE_PATH__', '/client/')
    .replace('/* __CHAT__ */ []', JSON.stringify([assets[0]]))
    .replace('/* __RENDERERS__ */ []', JSON.stringify(assets))
    .replace('/* __OPTIONAL__ */ []', JSON.stringify([...assets, '/client/assets/settings.js']))
  const cache = new Set<string>()
  const events: Record<string, (e: unknown) => void> = {}
  const put = vi.fn(async (path: string) => {
    cache.add(path)
  })
  const match = vi.fn(async (path: string) => cache.has(path))
  let healthy = false
  const fetch = vi.fn(async (path: string, _init: RequestInit) => {
    if (!healthy && path === assets[0])
      return new Response('private', { headers: { 'cache-control': 'private' } })
    if (!healthy && path === assets[1])
      return new Response('index', { headers: { 'content-type': 'text/html' } })
    if (!healthy && path === assets[2])
      return new Response('no-store', { headers: { 'cache-control': 'no-store' } })
    if (!healthy && path === assets[3]) throw new Error('offline')
    return new Response('asset')
  })
  runInNewContext(source, {
    URL,
    Request,
    fetch,
    caches: { open: async () => ({ match, put }) },
    self: {
      location: { origin: root },
      addEventListener: (key: string, cb: (e: unknown) => void) => {
        events[key] = cb
      },
    },
  })
  const port = { postMessage: vi.fn() }
  const promises: Promise<void>[] = []
  const event = {
    data: 'astelume:prepare-renderers',
    source: { type: 'window', url: root + '/client/#settings' },
    ports: [port],
    waitUntil: (p: Promise<void>) => promises.push(p),
  }
  for (const change of [
    { data: { url: 'https://elsewhere.test' } },
    { source: null },
    { ports: [] },
    { source: { ...event.source, type: 'worker' } },
    { source: { ...event.source, url: root + '/client2/' } },
    { source: { ...event.source, url: 'https://external.test/client/' } },
  ])
    events.message!({ ...event, ...change })
  expect(promises).toHaveLength(0)
  events.message!(event)
  events.message!(event)
  await Promise.all(promises)
  expect(port.postMessage.mock.calls).toEqual([[{ ok: false }], [{ ok: false }]])
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([...assets].sort())
  expect([...cache]).toEqual([assets[4]])
  healthy = true
  events.message!(event)
  await Promise.all(promises)
  expect(fetch).toHaveBeenCalledTimes(9)
  expect([...cache].sort()).toEqual([...assets].sort())
  expect(port.postMessage).toHaveBeenLastCalledWith({ ok: true })
  expect(
    fetch.mock.calls.every(
      ([, init]) =>
        init.credentials === 'omit' &&
        init.redirect === 'error' &&
        init.referrerPolicy === 'no-referrer',
    ),
  ).toBe(true)
  cache.clear()
  fetch.mockClear()
  events.message!({ ...event, data: 'astelume:visited-chat' })
  await Promise.all(promises)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([assets[0]])
  expect([...cache]).toEqual([assets[0]])
  expect(port.postMessage).toHaveBeenLastCalledWith({ ok: true })
})
