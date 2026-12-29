import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { ArrowUpRight, X } from 'lucide-react'
import { addSpend, conversationSpend, type Spend } from '@astelume/core-sdk'
import { useShell } from '../context'
import { AccountLink } from '../GatewayActions'
import { budgetRows, type SessionUsage } from './sessionUsage'
import type { Chat } from './useConversations'
import { amount } from './Usage'
import { money } from './ModelStudio'
import './telemetry.css'

export function breakdown(messages: Chat['current']['messages'], price: Chat['price']) {
  const models = new Map<string, { tokens: number; spend: Spend }>()
  let input = 0,
    output = 0,
    read: number | undefined,
    write: number | undefined
  conversationSpend(messages, price, (reply, cost) => {
    const u = reply.usage
    const name = reply.model ?? reply.route?.model ?? '未知模型'
    const prior = models.get(name) ?? { tokens: 0, spend: {} }
    input += u?.inputTokens ?? 0
    output += u?.outputTokens ?? 0
    if (u?.cacheReadTokens !== undefined) read = (read ?? 0) + u.cacheReadTokens
    if (u?.cacheWriteTokens !== undefined) write = (write ?? 0) + u.cacheWriteTokens
    models.set(name, {
      tokens: prior.tokens + (u?.totalTokens ?? (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0)),
      spend: addSpend(prior.spend, cost),
    })
  })
  return { models, input, output, read, write }
}

const format = new Intl.NumberFormat('en-US')
const count = (n?: number) => (n === undefined ? '—' : format.format(n))
export default function TelemetryPopover({
  id,
  chat,
  usage,
  anchor,
  close,
}: {
  id: string
  chat: Chat
  usage: SessionUsage
  anchor: RefObject<HTMLButtonElement | null>
  close: () => void
}) {
  const { personal, gateway } = useShell()
  const panel = useRef<HTMLDivElement>(null)
  const { input, output, read, write, models } = useMemo(
    () => breakdown(chat.current.messages, chat.price),
    [chat.current.messages, chat.price],
  )
  useLayoutEffect(() => {
    const el = panel.current!
    const trigger = anchor.current!
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !el.contains(target) && !trigger.contains(target)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      close()
      trigger.focus({ preventScroll: true })
    }
    if (trigger.matches(':focus-visible')) el.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor])
  return (
    <div
      id={id}
      className="telemetry-popover"
      ref={panel}
      role="dialog"
      tabIndex={-1}
      aria-label="会话用量与费用"
    >
      <div className="spread">
        <h3>会话用量与费用</h3>
        <button
          className="opt-button opt-ghost opt-icon"
          type="button"
          aria-label="关闭费用明细"
          onClick={() => {
            close()
            anchor.current?.focus({ preventScroll: true })
          }}
        >
          <X size={16} />
        </button>
      </div>
      <div className="telemetry-total">
        <strong className="mono">{amount(usage.session)}</strong>
        <span>
          {usage.estimated ? '≈ ' : ''}
          {count(usage.tokens)} Tokens
        </span>
      </div>
      <dl className="telemetry-tokens">
        {(
          [
            ['输入', input],
            ['输出', output],
            ['缓存读取', read],
            ['缓存写入', write],
          ] as const
        ).map(([title, n]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd className="mono">{count(n)}</dd>
          </div>
        ))}
      </dl>
      <small>
        输入含缓存。— 表示未提供。{usage.estimated && '部分用量按文本估算，收到回包后校正。'}
      </small>
      <h4>按模型估算</h4>
      {models.size ? (
        <ul className="telemetry-models">
          {Array.from(models, ([name, value]) => (
            <li key={name}>
              <span>{name}</span>
              <small className="mono">{count(value.tokens)} Tokens</small>
              <b className="mono">{amount(value.spend)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <small>发送第一条消息后显示分布。</small>
      )}
      <dl className="telemetry-periods">
        <div>
          <dt>今日约</dt>
          <dd className="mono">{amount(usage.today)}</dd>
        </div>
        <div>
          <dt>本月约</dt>
          <dd className="mono">{amount(usage.monthly)}</dd>
        </div>
      </dl>
      {budgetRows(usage, personal.settings).map(({ label, used, currency, limit, level }) => (
        <div className="telemetry-budget" key={label + currency}>
          <span>{label}软预算</span>
          <span
            role="progressbar"
            aria-label={label + '预算 ' + currency}
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={Math.min(used, limit)}
            aria-valuetext={money(used, currency) + ' / ' + money(limit, currency)}
            data-level={level}
          >
            <i style={{ width: Math.min(100, (100 * used) / limit) + '%' }} />
          </span>
          <span className="mono">
            {money(used, currency)} / {money(limit, currency)}
          </span>
        </div>
      ))}
      <small>
        {gateway.demo ? '本地演示，不消耗额度。' : '本机估算，以钱包账单为准。'}
        含全部候选和重答。起表示最低已知报价，* 表示部分费用待确认。
      </small>
      <div className="telemetry-wallet">
        <AccountLink wallet label="前往统一钱包中心" className="wallet-center" />
        <ArrowUpRight size={16} />
      </div>
    </div>
  )
}
