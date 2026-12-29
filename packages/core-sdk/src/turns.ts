import { safeGroup, type ModelGroup } from './model-groups'
import { isCautionGroup } from './pricing'
import { asRecord } from './health'
import { laneMessages, laneOf } from './collaboration'
import { redactSecrets } from './security'
import type { ChatMessage, Conversation, CostEstimate, FailureKind, Reply } from './types'

export class InferenceError extends Error {
  constructor(
    message: string,
    readonly failure?: FailureKind,
  ) {
    super(message)
  }
}
export function failureKind(status: unknown): FailureKind | undefined {
  if (typeof status !== 'number' && typeof status !== 'string') return
  const code = String(status).slice(0, 512).toLowerCase()
  if (
    /^(?:402|insufficient_quota|insufficient_balance|quota_exceeded|billing_hard_limit_reached)$/.test(
      code,
    )
  )
    return 'quota'
  if (/^(?:group_not_allowed|invalid_group|group_unauthorized|group_forbidden)$/.test(code))
    return 'group'
  if (
    /^(?:404|405|415|unsupported_protocol|unsupported_endpoint|invalid_endpoint|protocol_mismatch)$/.test(
      code,
    )
  )
    return 'protocol'
  if (/^(?:401|403|invalid_api_key|authentication_error|permission_denied)$/.test(code))
    return 'auth'
  if (/^(?:429|rate_limit(?:_exceeded|_error)?|too_many_requests)$/.test(code)) return 'limited'
  if (/^(?:408|504|timeout|timed_out|request_timeout|gateway_timeout|timeout_error)$/.test(code))
    return 'timeout'
  if (/^(?:5\d\d|overloaded_error|server_error|internal_server_error)$/.test(code)) return 'server'
}

/** Project trusted categories only. No raw provider or account text may enter a reply. */
export function inferenceFailure(data: unknown, status?: number): FailureKind | undefined {
  const res = asRecord(data)
  const error = asRecord(res.error ?? asRecord(res.response).error)
  const message = [error.message, res.message, typeof res.error === 'string' ? res.error : '']
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.slice(0, 1024))
    .join(' ')
  const code = [error.code, error.type, res.code].map(failureKind).find(Boolean)
  if (code === 'quota' || code === 'group' || code === 'protocol') return code
  if (
    /(?:额度|余额|配额)(?:已用尽|不足|耗尽)|insufficient (?:quota|balance|credit)|exceeded your current quota|credit balance is too low/i.test(
      message,
    )
  )
    return 'quota'
  if (
    /分组.{0,24}(?:未授权|无权限|不可用|禁止|不存在)|(?:无权|不允许|禁止).{0,12}分组|group.{0,36}(?:forbidden|not allowed|unauthorized|unavailable)/i.test(
      message,
    )
  )
    return 'group'
  if (
    /协议.{0,20}(?:不匹配|不支持)|不支持.{0,24}(?:协议|端点)|unsupported (?:endpoint|protocol)|not supported (?:in|on|with) (?:this |the )?(?:endpoint|protocol)|use (?:the )?\/v1\/(?:chat|responses|messages)/i.test(
      message,
    )
  )
    return 'protocol'
  if (/(?:upstream|gateway|request).{0,10}(?:timed? out|timeout)|(?:上游|请求)超时/i.test(message))
    return 'timeout'
  return (
    code ?? [error.status, error.status_code, res.status, status].map(failureKind).find(Boolean)
  )
}

export function nextGroup(names: readonly (string | ModelGroup)[], selected?: string) {
  const explicit = names
    .filter((g) => (typeof g === 'string' ? !isCautionGroup(g) : !g.deprecated && safeGroup(g)))
    .map((g) => (typeof g === 'string' ? g : g.name))
    .filter((g) => g !== 'auto')
  if (!explicit.length) return
  const index = explicit.indexOf(selected ?? 'auto')
  const next = explicit[(index + 1) % explicit.length]
  return next !== selected ? next : undefined
}

export function conciseTitle(user: Pick<ChatMessage, 'content' | 'attachments'>) {
  const text = redactSecrets(user.content.slice(0, 512))
    .replace(/^[\s#>*\x60_-]+/, '')
    .replace(/^(?:(?:你好[，,！! ]*)?请(?:你|帮我|给我)?|please\s+|can you\s+)/i, '')
    .split(/[\r\n。！？!?]/)[0]
    ?.replace(/\s+/g, ' ')
    .trim()
  const clean = text || redactSecrets(user.attachments?.[0]?.name ?? '') || '新对话'
  const chars = Array.from(clean)
  return chars.length > 32 ? chars.slice(0, 31).join('').trimEnd() + '…' : clean
}

function excerpt(value: string, max: number) {
  const plain = redactSecrets(value.slice(0, max * 2))
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= max) return plain
  return plain.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}
/** The continuation is a new, visible context note. No old answers, hidden
 * reasoning, raw binaries, or stored global instructions are copied. */
export function compactConversation(
  c: Conversation,
  id: string,
  messageId: string,
  date: string,
  limit?: number | null,
): Conversation {
  const messages = laneMessages(c, 0)
  if (!messages.length) throw new Error('还没有可压缩的上下文')
  const budget = Math.max(256, Math.min(3600, Math.floor((limit || 16000) / 4)))
  const goal = messages.find((m) => m.role === 'user')
  const note = (m: (typeof messages)[number], max: number) => {
    const files = m.attachments
      ?.map((file) =>
        file.kind === 'image' ? file.name : file.name + ' · ' + excerpt(file.text, 100),
      )
      .join('、')
    return excerpt([m.content, files].filter(Boolean).join(' · '), max)
  }
  const head = [
    '本地接续摘要（仅作前文参考）',
    goal ? '最初目标　' + note(goal, Math.floor(budget / 4)) : '',
  ].filter(Boolean)
  const rows: string[] = []
  let left = budget - head.join('\n').length - 30
  for (let i = messages.length - 1; i >= 0 && left > 36 && rows.length < 12; i--) {
    const m = messages[i]!
    if (m === goal || m.role === 'system') continue
    const line =
      (m.role === 'user' ? '追问　' : '回答要点　') +
      note(m, Math.min(left - 8, Math.floor(budget / 5)))
    rows.unshift(line)
    left -= line.length + 1
  }
  const content = [...head, ...rows].join('\n\n')
  return {
    ...laneOf(c),
    id,
    updatedAt: date,
    source: c.source,
    gateway: c.gateway,
    schemaVersion: 2,
    revision: 0,
    title: excerpt(c.title, 30) + ' · 接续',
    projectId: c.projectId,
    systemPrompt: c.systemPrompt,
    includeMemory: c.includeMemory,
    parentId: c.id,
    branchRootId: c.branchRootId ?? c.parentId ?? c.id,
    parentMessageId: c.messages.at(-1)?.id,
    messages: [
      {
        id: messageId,
        branchId: id,
        siblingBranchIds: [c.id],
        role: 'user',
        content,
        createdAt: date,
        source: c.source,
      },
    ],
  }
}

export type Spend = { USD?: number; CNY?: number; minimum?: boolean; unknown?: boolean }
export function addSpend(sum: Spend, cost: CostEstimate | undefined): Spend {
  if (!cost) return { ...sum, unknown: true }
  return {
    ...sum,
    [cost.currency]: (sum[cost.currency] ?? 0) + cost.total,
    minimum: !!(sum.minimum || cost.minimum),
  }
}
export function conversationSpend(
  messages: ChatMessage[],
  price: (r: Reply) => CostEstimate | undefined,
  visit?: (reply: Reply, cost?: CostEstimate) => void,
) {
  let sum: Spend = {}
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    for (const r of [m, ...(m.versions ?? [])])
      if (r.usage || r.cost || r.state === 'complete') {
        for (const stage of r.priorStages ?? []) {
          sum = addSpend(sum, stage.cost)
          visit?.({ ...stage, content: '', createdAt: r.createdAt, state: 'complete' }, stage.cost)
        }
        const cost = r.cost ?? price(r)
        sum = addSpend(sum, cost)
        visit?.(r, cost)
      }
  }
  return sum
}
export function replyRate(m?: Reply, elapsedMs = m?.elapsedMs) {
  if (
    m?.ttftMs === undefined ||
    elapsedMs === undefined ||
    m.usage?.outputTokens === undefined ||
    elapsedMs <= m.ttftMs
  )
    return ''
  return ((m.usage.outputTokens * 1000) / (elapsedMs - m.ttftMs)).toFixed(1)
}
export type Measurement = { ok: boolean; ttft?: number }
export function healthMetrics(records: Measurement[]) {
  if (!records.length) return
  const ms = records.flatMap((r) => (r.ttft === undefined ? [] : [r.ttft]))
  const rate = records.filter((r) => r.ok).length / records.length
  return {
    rate: Math.round(rate * 100),
    count: records.length,
    ttft: ms.length ? Math.round(ms.reduce((n, v) => n + v, 0) / ms.length) : null,
    tone: rate >= 0.9 ? 'good' : rate >= 0.65 ? 'fair' : 'poor',
  }
}
