import { useState, type ReactNode } from 'react'
import { Check, Copy, FlaskConical, Radio, type LucideIcon } from 'lucide-react'
import { OpticalButton, StatusPill } from '@astelume/ui-kit'
import {
  protocolNames,
  type ProbeResult,
  type Model,
  type Source,
  type ChatProtocol,
} from '@astelume/core-sdk'
import { useShell } from './context'

export const protocolOptions: { value: ChatProtocol; label: string }[] = [
  { value: 'openai-chat', label: 'Chat' },
  { value: 'openai-responses', label: 'Responses' },
  { value: 'anthropic-messages', label: 'Messages' },
  { value: 'gemini', label: 'Gemini' },
]

export function PageHeading({
  title,
  meta,
  children,
}: {
  title: ReactNode
  meta?: ReactNode
  children?: ReactNode
}) {
  return (
    <header className="page-heading">
      <div className="row title-line">
        <h1>{title}</h1>
        {meta}
      </div>
      <div className="row page-actions">{children}</div>
    </header>
  )
}

export function SectionTitle({
  title,
  icon: Icon,
  children,
}: {
  title: string
  icon?: LucideIcon
  children?: ReactNode
}) {
  return (
    <div className="section-title">
      <h2>
        {Icon && <Icon size={18} />}
        {title}
      </h2>
      {children}
    </div>
  )
}

export function SourceBadge({ source }: { source: Source }) {
  return source === 'demo' ? (
    <span className="demo-label">
      <FlaskConical size={14} />
      本地演示
    </span>
  ) : (
    <span className="live-label">
      <Radio size={14} />
      实时数据
    </span>
  )
}

export { Busy, Empty, GatewayHealth, SearchBar } from './ShellFeedback'
export { OpticalSelect as SelectField, ProviderMark } from '@astelume/ui-kit'

export function CopyButton({
  value,
  label = '复制',
  text = false,
}: {
  value: string
  label?: string
  text?: boolean
}) {
  const { adapter, notify } = useShell()
  const [copied, setCopied] = useState(false)
  const Icon = copied ? Check : Copy
  async function copy() {
    try {
      await adapter.shell.copyText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      notify('剪贴板不可用，请手动复制')
    }
  }
  return (
    <OpticalButton
      variant="ghost"
      iconOnly={!text}
      className="copy-button"
      title={copied ? '已复制' : label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        void copy()
      }}
    >
      <Icon size={15} />
      {text && (copied ? '已复制' : label)}
    </OpticalButton>
  )
}

export function Verification({ status }: { status: Model['verification'] }) {
  return (
    <StatusPill
      tone={status === 'verified' ? 'positive' : status === 'untested' ? 'caution' : 'negative'}
    >
      {({ verified: '已验收', untested: '未测试', degraded: '异常' } as const)[status]}
    </StatusPill>
  )
}

export function Protocols({ model }: { model: Model }) {
  return model.protocols.length ? (
    <>
      {model.protocols.map((p) => (
        <span key={p} className="tag">
          {protocolNames[p]}
        </span>
      ))}
    </>
  ) : (
    <span className="tag">协议待确认</span>
  )
}

export function DiagnosticResult({ result }: { result: ProbeResult }) {
  const status = result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300
  return (
    <div className="probe-result" role="status">
      <div className="spread">
        <code>/api/status</code>
        <StatusPill tone={status ? 'positive' : 'negative'}>
          {status ? '可达' : '未通过'} {result.statusCode ?? '—'}
        </StatusPill>
      </div>
      <div className="spread">
        <code>/v1/models</code>
        <StatusPill
          tone={
            result.authenticated === null
              ? 'neutral'
              : result.authenticated
                ? 'positive'
                : 'negative'
          }
        >
          {result.authenticated === null
            ? '无密钥，未测试'
            : result.authenticated
              ? '鉴权通过'
              : '鉴权失败'}{' '}
          {result.modelsCode ?? ''}
        </StatusPill>
      </div>
      <span className="subtle">
        本次检测耗时 <span className="mono">{result.latencyMs} ms</span>
      </span>
    </div>
  )
}

export function money(value: number | null, currency: string, precision = 2) {
  if (value === null || !Number.isFinite(value)) return '—'
  const amount = value.toLocaleString('en-US', {
    maximumFractionDigits: precision,
    minimumFractionDigits: precision,
  })
  return currency === 'quota'
    ? value.toLocaleString('en-US') + ' 额度'
    : (currency === 'USD' ? '$' : '¥') + amount
}
export function contextSize(value: number | null) {
  return value === null
    ? '—'
    : value >= 1000000
      ? value / 1000000 + 'M'
      : value >= 1000
        ? value / 1000 + 'K'
        : String(value)
}
