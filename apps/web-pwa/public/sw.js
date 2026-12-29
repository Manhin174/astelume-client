// Vite injects the content-hashed JS, CSS and font paths into the production copy.
const CACHE_PREFIX = 'astelume-ui-'
const VERSION = '0.5.0'
const CACHE_NAME = CACHE_PREFIX + VERSION + '-__BUILD_ID__'
const BASE_PATH = '__BASE_PATH__' === '__BASE_' + 'PATH__' ? '/' : '__BASE_PATH__'
const withBase = (file) => BASE_PATH + file.replace(/^\/+/, '')
const ASSETS = /* __ASSETS__ */ []
const OPTIONAL = /* __OPTIONAL__ */ []
const RENDERERS = /* __RENDERERS__ */ []
const CHAT = /* __CHAT__ */ []
const anonymous = { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
const SHELL = new Set([
  withBase('index.html'),
  withBase('manifest.webmanifest'),
  withBase('favicon.svg'),
  withBase('prism-192.png'),
  withBase('prism-512.png'),
  ...ASSETS,
])

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          [...SHELL].map((path) => new Request(new URL(path, self.location.origin), anonymous)),
        ),
      )
      .then(() => self.skipWaiting?.()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME)
          .map((n) => caches.delete(n)),
      )
      await self.clients.claim()
    })(),
  )
})

// A user can prepare every renderer before travelling offline. Only this
// build's static assets may be downloaded, never a caller-provided URL.
let preparation
async function prepareRenderers(assets = RENDERERS) {
  const cache = await caches.open(CACHE_NAME)
  const paths = [...assets]
  let missing = 0
  async function worker() {
    while (paths.length) {
      const path = paths.pop()
      try {
        if (await cache.match(path)) continue
        const response = await fetch(path, anonymous)
        if (!cacheable(response)) throw new Error('Invalid asset')
        await cache.put(path, response)
      } catch {
        missing++
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return assets.length > 0 && !missing
}

self.addEventListener('message', (event) => {
  const sender = event.source
  if (!sender || sender.type !== 'window' || !event.ports?.[0]) return
  const url = new URL(sender.url)
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE_PATH)) return
  if (event.data === 'astelume:version') {
    event.ports[0].postMessage({ version: VERSION, cache: CACHE_NAME })
    return
  }
  // The first visit can fetch the chat route before this SW controls the
  // page. Retain just that visited route using the build's fixed asset list.
  if (event.data === 'astelume:visited-chat') {
    event.waitUntil(
      prepareRenderers(CHAT)
        .catch(() => false)
        .then((ok) => event.ports[0].postMessage({ ok })),
    )
    return
  }
  if (event.data !== 'astelume:prepare-renderers') return
  preparation ??= prepareRenderers()
    .catch(() => false)
    .finally(() => {
      preparation = undefined
    })
  event.waitUntil(preparation.then((ok) => event.ports[0].postMessage({ ok })))
})

function cacheable(response) {
  return (
    response.ok &&
    !response.redirected &&
    !/text\/html/i.test(response.headers.get('content-type') || '') &&
    !/(?:private|no-store)/i.test(response.headers.get('cache-control') || '')
  )
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (
    request.method !== 'GET' ||
    request.headers.has('Authorization') ||
    request.headers.has('x-api-key') ||
    request.headers.has('x-goog-api-key') ||
    request.headers.has('New-Api-User') ||
    request.headers.has('X-Auth-Session') ||
    request.headers.has('Range')
  )
    return
  const url = new URL(request.url)
  if (
    url.origin !== self.location.origin ||
    url.search ||
    /^\/(api|hub-api|account|v1|v1beta|astelume)(\/|$)/.test(url.pathname)
  )
    return
  const path =
    url.pathname === BASE_PATH || (BASE_PATH !== '/' && url.pathname + '/' === BASE_PATH)
      ? withBase('index.html')
      : url.pathname
  if (!SHELL.has(path) && !OPTIONAL.includes(path)) return
  const isEntry = path === withBase('index.html')
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      if (isEntry) {
        try {
          const fresh = await fetch(path, anonymous)
          if (fresh.ok && !fresh.redirected) {
            if (!/private|no-store/i.test(fresh.headers.get('cache-control') || ''))
              await cache.put(path, fresh.clone()).catch(() => undefined)
            return fresh
          }
        } catch {
          // Offline fallback to cached shell HTML below.
        }
        const cached = await cache.match(path)
        if (cached) return cached
        return fetch(path, anonymous)
      }
      const cached = await cache.match(path)
      if (cached) return cached
      const response = await fetch(path, anonymous)
      if (cacheable(response)) {
        await cache.put(path, response.clone()).catch(() => undefined)
      }
      return response
    })(),
  )
})
