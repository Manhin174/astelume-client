import {
  addSpend,
  budgetLevel,
  conversationSpend,
  type CostEstimate,
  type ChatMessage,
  type Reply,
  type Spend,
} from '@astelume/core-sdk'
import type { Options } from '../personal'

export function sessionUsage(
  messages: ChatMessage[],
  price: (reply: Reply) => CostEstimate | undefined,
  today: Spend,
  monthly: Spend,
) {
  let tokens = 0
  let estimated = false
  const session = conversationSpend(messages, price, (reply, cost) => {
    const u = reply.usage
    tokens += u?.totalTokens ?? (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0)
    if (
      reply.usageEstimated ||
      (!u?.totalTokens && (u?.inputTokens == null || u.outputTokens == null))
    )
      estimated = true
    // The persistent ledgers receive only terminal snapshots, once per
    // request. Overlay the visible streams without writing each token to disk.
    if (reply.state === 'streaming') {
      today = addSpend(today, cost)
      monthly = addSpend(monthly, cost)
    }
  })
  return { tokens, estimated, session, today, monthly }
}

export type SessionUsage = ReturnType<typeof sessionUsage>

export function budgetRows({ session, today, monthly }: SessionUsage, settings: Options) {
  return (
    [
      ['本会话', session, 'USD', settings.sessionBudget],
      ['本会话', session, 'CNY', settings.sessionBudgetCny],
      ['今日', today, 'USD', settings.dailyBudget],
      ['今日', today, 'CNY', settings.dailyBudgetCny],
      ['本月', monthly, 'USD', settings.monthlyBudget],
    ] as const
  ).flatMap(([label, sum, currency, limit]) => {
    if (!(limit > 0) || !Number.isFinite(limit)) return []
    const used = sum[currency] ?? 0
    return [{ label, currency, limit, used, level: budgetLevel(used, limit) }]
  })
}
