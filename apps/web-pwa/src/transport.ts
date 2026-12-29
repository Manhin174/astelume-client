import { DEFAULT_GATEWAY, networkPolicy, type Transport } from '@astelume/core-sdk'

/** Local Vite proxies only the fixed first-party gateway. Production can opt in
 * to the same-origin paths when deployed with an equivalent reverse proxy. */
export const webTransport: Transport = async (url, init, policy) => {
  const { route, purpose } = networkPolicy(policy.purpose, policy.route, policy.outboundId)
  if (route !== 'direct') throw new Error('浏览器不支持指定出站')
  const sameOrigin = import.meta.env.DEV || import.meta.env.VITE_ASTELUME_SAME_ORIGIN === 'true'
  const path = url.slice(DEFAULT_GATEWAY.length)
  const proxy =
    sameOrigin &&
    purpose !== 'subscription' &&
    url.startsWith(DEFAULT_GATEWAY + '/') &&
    /^\/(api|v1|astelume)\//.test(path)
  const authPost =
    webTransport.supportsSession && purpose === 'gateway-account' && init.method === 'POST'
  const refresh =
    authPost && proxy && path === '/api/user/auth/refresh' && init.credentials === 'same-origin'
  const hubSession =
    webTransport.supportsSession &&
    purpose === 'gateway-account' &&
    init.method === 'GET' &&
    url === DEFAULT_GATEWAY + '/hub-api/auth/session' &&
    init.credentials === 'same-origin'
  const logout =
    authPost &&
    (url === DEFAULT_GATEWAY + '/api/user/auth/logout' ||
      url === DEFAULT_GATEWAY + '/hub-api/auth/logout') &&
    init.credentials === 'include'
  const headers = new Headers(init.headers)
  const cookie = logout || refresh || hubSession
  if (
    (headers.has('X-Auth-Session') && !refresh && !(logout && path === '/api/user/auth/logout')) ||
    (headers.has('X-CSRF-Token') && !(logout && path === '/hub-api/auth/logout')) ||
    (cookie && headers.has('Authorization'))
  )
    throw new Error('会话请求无效')
  // Keep authenticated requests absolute, even if the document has a base element.
  return fetch(proxy && !webTransport.supportsSession ? path : url, {
    ...init,
    ...(cookie &&
      ({ mode: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' } as const)),
    redirect: 'error',
    credentials: logout ? 'include' : refresh || hubSession ? 'same-origin' : 'omit',
  })
}

// The development proxy alone does not confer trust on a browser origin.
webTransport.supportsSession =
  import.meta.env.VITE_ASTELUME_SAME_ORIGIN === 'true' &&
  typeof location !== 'undefined' &&
  location.origin === DEFAULT_GATEWAY
