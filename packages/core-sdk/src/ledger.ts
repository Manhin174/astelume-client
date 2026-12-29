import type { ApiKey, Ledger, UsagePoint, WeekUsage } from './types'
import { asRecord } from './health'
import { maskKey } from './security'

export function calendarDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
export function weekFrom(
  today: Date,
  point: (date: string, index: number) => Omit<UsagePoint, 'date'>,
): WeekUsage {
  return Array.from({ length: 7 }, (_, index) => {
    const date = calendarDay(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index),
    )
    return { date, ...point(date, index) }
  }) as WeekUsage
}
export function parseKey(value: unknown): ApiKey {
  const r = asRecord(value)
  const quota = typeof r.remain_quota === 'number' && !r.unlimited_quota ? r.remain_quota : null
  const used = typeof r.used_quota === 'number' ? r.used_quota : null
  const key = typeof r.key === 'string' ? r.key : ''
  const expires =
    typeof r.expired_time === 'number' && r.expired_time > 0
      ? new Date(r.expired_time * 1000)
      : null
  return {
    id: String(r.id),
    name: String(r.name ?? '未命名'),
    masked: maskKey(key && !key.startsWith('sk-') ? 'sk-' + key : key),
    group: typeof r.group === 'string' && r.group ? r.group : 'default',
    status:
      r.status === 1
        ? 'active'
        : r.status === 3
          ? 'expired'
          : r.status === 4
            ? 'exhausted'
            : 'disabled',
    quota: quota === null ? null : quota + (used ?? 0),
    used,
    expiresAt: expires?.toISOString() ?? null,
    source: 'live',
  }
}

/** New API quota is in native units. Without exchange metadata we deliberately keep those units. */
export function parseLedger(
  user: unknown,
  keys: unknown[],
  logs: unknown[] | null,
  today = new Date(),
): Ledger {
  const r = asRecord(user)
  const month = calendarDay(today).slice(0, 7)
  const days = new Map<string, { spend: number; tokens: number }>()
  let monthlySpend = 0
  let complete = logs !== null
  for (const value of logs ?? []) {
    const { created_at, quota, prompt_tokens, completion_tokens } = asRecord(value)
    if (
      typeof created_at !== 'number' ||
      typeof quota !== 'number' ||
      typeof prompt_tokens !== 'number' ||
      typeof completion_tokens !== 'number'
    ) {
      complete = false
      continue
    }
    const day = calendarDay(new Date(created_at * 1000))
    const point = days.get(day) ?? { spend: 0, tokens: 0 }
    point.tokens += prompt_tokens + completion_tokens
    point.spend += quota
    days.set(day, point)
    if (day.startsWith(month)) monthlySpend += quota
  }
  return {
    source: 'live',
    currency: 'quota',
    group: typeof r.group === 'string' ? r.group : 'default',
    balance: typeof r.quota === 'number' ? r.quota : null,
    quotaLimit:
      typeof r.quota === 'number' && typeof r.used_quota === 'number'
        ? r.quota + r.used_quota
        : null,
    keys: keys.map(parseKey),
    monthlySpend: complete ? monthlySpend : null,
    week: weekFrom(today, (day) =>
      complete ? (days.get(day) ?? { spend: 0, tokens: 0 }) : { spend: null, tokens: null },
    ),
  }
}
