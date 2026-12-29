import { checkProxyHost, redactCredentials } from '@astelume/core-sdk'
import type { Plan, XboardCredentials } from './capabilities'

export function xboardOrigin(origin: string) {
  if (
    typeof origin !== 'string' ||
    origin.length > 300 ||
    !/^https:\/\/[^:/?#\\@%\s\p{Cc}\p{Cf}]+(?::443)?\/?$/iu.test(origin)
  )
    return
  try {
    const url = new URL(origin)
    // Check both the submitted spelling and the URL parser's canonical host.
    const supplied = origin.slice(8).replace(/(:443)?\/?$/, '')
    if (/^[a-z0-9.-]+$/i.test(supplied)) checkProxyHost(supplied)
    checkProxyHost(url.hostname)
    if (redactCredentials(url.origin) !== url.origin) return
    return url.origin
  } catch {
    return
  }
}

export function checkXboard({ origin, authorization }: XboardCredentials): XboardCredentials {
  const site = xboardOrigin(origin)
  if (
    !site ||
    !authorization.trim() ||
    authorization.length > 1850 ||
    /[^\x20-\x7e]|:\/\//.test(authorization) ||
    /^(?:Bearer\s+)?sk-/i.test(authorization.trim())
  )
    throw new Error('请填写 Xboard HTTPS 站点和独立授权值')
  return { origin: site, authorization: authorization.trim() }
}
export function displayPlanName(
  name: unknown,
  authorization: string,
  token: unknown,
  feed: unknown,
) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    !/^[\p{L}\p{N} ·+()（）./-]{1,80}$/u.test(name) ||
    name.includes('//') ||
    /sk-|\b[a-f0-9]{64}\b/i.test(name)
  )
    return null
  const secrets = [
    ...authorization
      .trim()
      .replace(/^Bearer\s+/i, '')
      .split(/\s+/),
    token,
  ]
  if (typeof feed === 'string') {
    if (feed.length > 2048) return null
    try {
      const url = new URL(feed)
      const parts = url.pathname.split('/').filter(Boolean)
      secrets.push(
        ...url.searchParams.values(),
        parts.at(-1),
        ...parts.filter((part) => part.length >= 8),
      )
    } catch {
      return null
    }
  }
  for (const secret of secrets) {
    if (!secret || typeof secret !== 'string') continue
    let value = secret
    for (let i = 0; i <= 3; i++) {
      if (name.includes(value)) return null
      if (!value.includes('%')) break
      try {
        value = decodeURIComponent(value)
      } catch {
        return null
      }
    }
  }
  return name
}

/** Pick fields explicitly, even for native responses. A signed URL must never
 * be mistaken for the display origin or copied along with a plan. */
export function publicPlan(value: Plan, code?: string) {
  if (
    !value ||
    typeof value.origin !== 'string' ||
    xboardOrigin(value.origin) !== value.origin ||
    Object.keys(value).some(
      (key) =>
        !['origin', 'name', 'quota', 'used', 'expiresAt', 'resetAt', 'snapshot'].includes(key),
    )
  )
    throw 'invalid_response'
  const number = (n: number | null) => (n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null)
  const { origin, quota, used, expiresAt, resetAt, snapshot } = value
  return {
    origin,
    name: displayPlanName(value.name, code ?? '', null, null),
    quota: number(quota),
    used: number(used),
    expiresAt: number(expiresAt),
    resetAt: number(resetAt),
    snapshot: snapshot === true,
  }
}
