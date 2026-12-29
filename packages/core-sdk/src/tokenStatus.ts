import type { UserTokenSummary } from './session'

// The status badge must not load account management or token-writing code.
export function activeToken(t: UserTokenSummary, now = Date.now()) {
  return t.status === 1 && (t.expired_time <= 0 || t.expired_time * 1000 > now)
}
