import type { ServiceStatus, HealthStatus } from './types'

export const HEALTH_TTL_MS = 15 * 60_000

export function serviceHealth(value: unknown, now = Date.now()): ServiceStatus {
  const record = asRecord(value)
  const checkedAt = typeof record.checkedAt === 'string' ? record.checkedAt : null
  const time = Date.parse(checkedAt ?? '')
  if (!Number.isFinite(time) || time > now + 60_000) return { status: 'unknown', checkedAt: null }
  if (now - time > HEALTH_TTL_MS) return { status: 'stale', checkedAt }
  const services = asRecord(record.services)
  const states = [record.status, services.newapi, services.sub2api]
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.toLowerCase())
  let status: HealthStatus = 'unknown'
  if (states.some((s) => ['offline', 'down', 'outage', 'unhealthy'].includes(s))) status = 'offline'
  else if (states.includes('degraded')) status = 'degraded'
  else if (states.length && states.every((s) => ['healthy', 'ok', 'operational'].includes(s)))
    status = 'healthy'
  return { status, checkedAt }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
