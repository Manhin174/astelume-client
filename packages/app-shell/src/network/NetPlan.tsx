import { useEffect, useState } from 'react'
import { Clock3, Network } from 'lucide-react'
import type { Plan } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { AccountLink } from '../GatewayActions'
import './net-plan.css'

const day = 86400
const valid = (n: number | null): n is number => n !== null && Number.isSafeInteger(n) && n >= 0

export function traffic(bytes: number | null) {
  if (!valid(bytes)) return '—'
  if (bytes > 0 && bytes < 1_048_576) return bytes.toLocaleString('zh-CN') + ' B'
  if (bytes > 0 && bytes < 1_073_741_824) return (bytes / 1_048_576).toFixed(2) + ' MiB'
  return (bytes / 1_073_741_824).toFixed(2) + ' GiB'
}

export function planStatus({ quota, used, expiresAt }: Plan, now: number) {
  // No quota is inferred for zero/unpublished limits. A delayed snapshot can
  // also show usage above the limit, in which case the remaining amount is 0.
  const remaining = valid(quota) && quota > 0 && valid(used) ? Math.max(0, quota - used) : null
  const percent = remaining === null || !quota ? null : Math.round((remaining / quota) * 1000) / 10
  const date = valid(expiresAt) ? new Date(expiresAt * 1000) : null
  if (!date || !Number.isFinite(date.getTime()))
    return { remaining, percent, expiry: '到期时间待确认', soon: false }
  const seconds = (date.getTime() - now) / 1000
  const soon = seconds < 3 * day
  const countdown =
    seconds <= 0
      ? '已到期'
      : seconds < 60
        ? '不足 1 分钟到期'
        : seconds < 3600
          ? '剩余 ' + Math.floor(seconds / 60) + ' 分钟'
          : seconds < day
            ? '剩余 ' + Math.floor(seconds / 3600) + ' 小时'
            : '剩余 ' +
              Math.floor(seconds / day) +
              ' 天' +
              (soon ? ' ' + Math.floor((seconds % day) / 3600) + ' 小时' : '')
  return {
    remaining,
    percent,
    expiry:
      (soon && seconds > 0 ? '即将到期 · ' : '') +
      countdown +
      ' · ' +
      date.toLocaleDateString('zh-CN'),
    soon,
  }
}

// Undefined denotes an initial read. Null is explicit removal. A late
// Keyring read must never replace a just-synced or forgotten plan.
export function useLocalPlan(initial?: Plan) {
  const { adapter } = useShell()
  const sync = adapter.capabilities.xboard.service?.sync
  const [plan, setPlan] = useState<Plan | null | undefined>(initial)
  useEffect(() => {
    if (initial || !sync) return
    let active = true
    void sync
      .snapshot()
      .then((summary) => {
        if (active) setPlan((current) => (current === undefined ? summary : current))
      })
      .catch(() => {
        // Keep the account entry usable while the native vault is locked.
      })
    return () => {
      active = false
    }
  }, [sync, initial])
  return [plan, setPlan] as const
}

export function NetPlan({ plan }: { plan?: Plan | null }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (plan?.expiresAt == null) return
    const tick = () => setNow(Date.now())
    tick()
    const timer = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [plan?.expiresAt])
  const status = plan && planStatus(plan, now)
  return (
    <section className="net-plan" aria-label="Astelume Net 套餐">
      <div className="spread wrap">
        <strong className="row">
          <Network size={17} />
          Astelume Net{plan?.name && ' · ' + plan.name}
        </strong>
        <AccountLink network label="续费 / 升级 / 重置订阅" className="link" />
      </div>
      {plan && status ? (
        <>
          <div className="spread wrap">
            <span>
              剩余流量 <b className="mono">{traffic(status.remaining)}</b>
            </span>
            <span className="net-expiry" data-soon={status.soon}>
              <Clock3 size={14} />
              {status.expiry}
            </span>
          </div>
          {status.percent !== null && (
            <div
              role="progressbar"
              aria-label="套餐剩余流量"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={status.percent}
              aria-valuetext={traffic(status.remaining) + ' · ' + status.percent + '%'}
            >
              <span style={{ width: status.percent + '%' }} />
            </div>
          )}
          <div className="spread wrap subtle">
            <span>
              已用 / 总量　{traffic(plan.used)} / {traffic(plan.quota)}
            </span>
            <span>
              {status.percent === null ? '剩余额度待确认' : '剩余 ' + status.percent + '%'}
            </span>
          </div>
          <small>
            以上为上次同步时的套餐摘要。请在账户网络中心生成新码，回到桌面网络中心更新。
          </small>
        </>
      ) : (
        <small>在账户网络中心管理套餐与订阅。桌面版可用一次性同步码导入。</small>
      )}
    </section>
  )
}

export function GatewayNetPlan() {
  const [plan] = useLocalPlan()
  return <NetPlan plan={plan} />
}
