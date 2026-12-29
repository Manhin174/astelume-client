import type { ReactNode } from 'react'
import { LoaderCircle, Search, X } from 'lucide-react'
import { StatusPill, type Tone } from '@astelume/ui-kit'
import type { HealthStatus } from '@astelume/core-sdk'
import { useShell } from './context'

export function Busy({ text = '加载中' }: { text?: string }) {
  return (
    <span role="status" className="row subtle">
      <LoaderCircle size={16} className="spin" />
      {text}
    </span>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}

export function SearchBar({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="input-wrap search">
      <Search size={16} />
      <input
        aria-label={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
      {value && (
        <button type="button" aria-label="清空搜索" onClick={() => onChange('')}>
          <X size={16} />
        </button>
      )}
    </div>
  )
}

const statusText: Record<HealthStatus, [Tone, string]> = {
  healthy: ['positive', '网关正常'],
  degraded: ['caution', '服务降级'],
  offline: ['negative', '网关离线'],
  stale: ['caution', '状态已过期'],
  unknown: ['neutral', '状态未知'],
}
export function GatewayHealth() {
  const { gateway } = useShell()
  const [tone, label] = statusText[gateway.health.status]
  return (
    <StatusPill dot tone={tone} title={gateway.health.checkedAt ?? '尚无可用状态数据'}>
      {label}
    </StatusPill>
  )
}
