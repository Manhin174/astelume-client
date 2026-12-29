import { lazy, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Scissors, Wallet, ChevronDown, X } from 'lucide-react'
import type { Spend } from '@astelume/core-sdk'
import { useShell } from '../context'
import { DeferredPanel } from '../OptionalPanel'
import { budgetRows, type SessionUsage } from './sessionUsage'
import type { Chat } from './useConversations'
import { money } from './ModelStudio'
import './usage.css'

const TelemetryPopover = lazy(() => import('./TelemetryPopover'))
type UsageProps = { chat: Chat; usage: SessionUsage }

export function amount(value: Spend) {
  const price = (['USD', 'CNY'] as const)
    .flatMap((k) => (value[k] === undefined ? [] : [money(value[k], k)]))
    .join(' + ')
  return price
    ? price + (value.minimum ? ' 起' : '') + (value.unknown ? ' *' : '')
    : value.unknown
      ? '待确认'
      : '—'
}

export function SpendBar({
  chat,
  usage,
  active,
  children,
}: UsageProps & { active: boolean; children: ReactNode }) {
  const { gateway, personal } = useShell()
  const account = gateway.account
  const balance = account ? account.user.quota / account.quotaPerUnit : undefined
  const limit = personal.settings.threshold
  const id = useId()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!active) setOpen(false)
  }, [active])
  return (
    <>
      <div className="workbench-status">
        <button
          className="spend-bar"
          type="button"
          ref={anchor}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <Wallet size={14} />
          <span className="spend-amount">
            <span className="assistive">会话用量与费用 · </span>
            {gateway.demo ? '演示估算' : '本会话约'} <b className="mono">{amount(usage.session)}</b>
          </span>
          <span className="spend-token mono">
            {usage.estimated ? '≈ ' : ''}
            {tokens(usage.tokens)} Tokens
          </span>
          {!gateway.demo && (
            <span className="spend-today">
              今日约 <b className="mono">{amount(usage.today)}</b>
            </span>
          )}
          <ChevronDown size={13} />
        </button>
        {active && open && (
          <DeferredPanel close={() => setOpen(false)}>
            <TelemetryPopover
              id={id}
              anchor={anchor}
              chat={chat}
              usage={usage}
              close={() => setOpen(false)}
            />
          </DeferredPanel>
        )}
        {children}
      </div>
      {balance !== undefined && limit > 0 && balance < limit && (
        <div className="low-balance" role="status">
          余额 ${balance.toFixed(2)}，低于提醒阈值 ${limit.toFixed(2)}
          <a href="/wallet" target="_blank" rel="noopener noreferrer">
            前往充值
            <ArrowUpRight size={14} />
          </a>
        </div>
      )}
    </>
  )
}

export function BudgetNotice({ chat, usage }: UsageProps) {
  const { personal } = useShell()
  const [ignored, ignore] = useState<Set<string>>(() => new Set())
  const { day, month } = chat.metrics
  const rows = budgetRows(usage, personal.settings).flatMap((row) => {
    const { label, limit, currency, level } = row
    const period = label === '本会话' ? chat.current.id : label === '今日' ? day : month
    const key = [chat.indexScope, label, currency, limit, period, level].join('|')
    return level && (label !== '本会话' || level === 100) && !ignored.has(key)
      ? [{ ...row, key }]
      : []
  })
  if (!rows.length) return null
  return (
    <div className="budget-progress" role="status">
      <Wallet size={15} />
      <span>
        {rows.map(({ key, label, level, limit, currency }) => (
          <strong key={key}>
            {label}预算 {money(limit, currency)} 已达 {level}%
          </strong>
        ))}
        <span>可继续发送</span>
      </span>
      <button
        className="opt-button opt-ghost opt-icon"
        type="button"
        aria-label="忽略预算提醒"
        onClick={() => ignore(new Set([...ignored, ...rows.map((r) => r.key)]))}
      >
        <X size={15} />
      </button>
    </div>
  )
}
const tokens = (n: number) => (n >= 1000 ? Number((n / 1000).toFixed(1)) + 'k' : String(n))
export function ContextMeter({
  chat,
  counts,
  compact,
}: {
  chat: Chat
  counts: number[]
  compact: () => void
}) {
  const lane = chat.targets[0] ?? chat.current
  const limit = chat.entries.get(lane.model)?.contextWindow
  const used = counts[0] ?? 0
  const percent = limit ? Math.round((100 * used) / limit) : null
  const high = percent !== null && percent >= 80
  const label = tokens(used) + ' / ' + (limit ? tokens(limit) + ' · ' + percent + '%' : '窗口未知')
  const detail = chat.targets
    .map(
      (target, i) =>
        target.model +
        ' · ' +
        counts[i] +
        ' / ' +
        (chat.entries.get(target.model)?.contextWindow || '—'),
    )
    .join('\n')
  return (
    <button
      className="context-meter"
      type="button"
      data-high={high}
      data-tooltip={'估算文本上下文 · 点击在新对话中压缩接续\n' + detail}
      aria-label={'估算上下文 ' + label + ' 压缩接续'}
      onClick={compact}
      disabled={!chat.current.messages.length || chat.busy || chat.switching || chat.conflict}
    >
      {limit ? (
        <span className="context-track">
          <span style={{ width: Math.min(100, (100 * used) / limit) + '%' }} />
        </span>
      ) : null}
      <span className="mono">{label}</span>
      {chat.current.messages.length > 0 && (
        <>
          <Scissors size={13} />
          <span className="context-label">压缩接续</span>
        </>
      )}
    </button>
  )
}
