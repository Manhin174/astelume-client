import { useState, useMemo, useEffect } from 'react'
import {
  healthMetrics,
  addSpend,
  type Spend,
  type Measurement,
  type ChatMessage,
} from '@astelume/core-sdk'
import { readPreference, savePreference } from '../appearance'

export type LocalMetrics = {
  day: string
  month: string
  monthly: Spend
  spend: Spend
  groups: { name: string; samples: Measurement[] }[]
}
const month = () => new Date().getFullYear() + '-' + (new Date().getMonth() + 1)
const day = () => new Date().toDateString()
function read(key: string): LocalMetrics {
  const value = readPreference<Partial<LocalMetrics>>(key, {})
  const groups = Array.isArray(value.groups)
    ? value.groups
        .filter((g) => typeof g?.name === 'string' && Array.isArray(g.samples))
        .slice(0, 96)
        .map((g) => ({
          name: g.name,
          samples: g.samples
            .filter(
              (s) =>
                typeof s?.ok === 'boolean' &&
                (s.ttft === undefined || (Number.isFinite(s.ttft) && s.ttft >= 0)),
            )
            .slice(-32),
        }))
    : []
  const spend: Spend = {}
  if (value.day === day() && value.spend) {
    for (const k of ['USD', 'CNY'] as const)
      if (Number.isFinite(value.spend[k])) spend[k] = value.spend[k]
    spend.minimum = !!value.spend.minimum
    spend.unknown = !!value.spend.unknown
  }
  const monthly: Spend = value.month === month() ? {} : { ...spend }
  if (value.month === month() && value.monthly) {
    for (const k of ['USD', 'CNY'] as const)
      if (Number.isFinite(value.monthly[k])) monthly[k] = value.monthly[k]
    monthly.unknown = !!value.monthly.unknown
    monthly.minimum = !!value.monthly.minimum
  }
  return { day: day(), groups, spend, month: month(), monthly }
}
// Live endpoint and authenticated account have separate histories. No request
// text, credentials, conversation IDs, or server errors are stored here.
export function useMetrics(scope: string) {
  const key = 'astelume.metrics.v1.' + scope
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const change = () => refresh((v) => v + 1)
    const sync = (e: StorageEvent) => {
      if (e.key === key) change()
    }
    window.addEventListener('storage', sync)
    window.addEventListener('astelume:measure', change)
    const timer = setInterval(change, 60000)
    return () => {
      clearInterval(timer)
      window.removeEventListener('storage', sync)
      window.removeEventListener('astelume:measure', change)
    }
  }, [key])
  const data = useMemo(() => read(key), [key, revision])
  const stats = useMemo(
    () => new Map(data.groups.map((g) => [g.name, healthMetrics(g.samples)])),
    [data],
  )
  function record(m: ChatMessage) {
    const name = m.route?.group ?? 'auto'
    const demo = scope === 'demo'
    if (demo !== (m.source === 'demo') || m.state === 'queued' || m.state === 'streaming') return
    const save = () => {
      const values = read(key)
      if (!demo && m.state !== 'stopped') {
        const entries = values.groups.filter((g) => g.name !== name)
        const samples = values.groups.find((g) => g.name === name)?.samples ?? []
        values.groups = [
          {
            name,
            samples: [...samples.slice(-31), { ok: m.state === 'complete', ttft: m.ttftMs }],
          },
          ...entries.slice(0, 95),
        ]
      }
      if (m.usage || m.state === 'complete') {
        values.spend = addSpend(values.spend, m.cost)
        values.monthly = addSpend(values.monthly, m.cost)
      }
      if (savePreference(key, values)) window.dispatchEvent(new Event('astelume:measure'))
    }
    if (navigator.locks) void navigator.locks.request(key, save).catch(() => undefined)
    else save()
  }
  return {
    day: data.day,
    month: data.month,
    today: data.spend,
    monthly: data.monthly,
    stats,
    record,
  }
}
