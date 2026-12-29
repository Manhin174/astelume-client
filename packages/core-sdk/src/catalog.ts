import { asRecord } from './health'
import { validPrice } from './cost-estimator'
import type { Capability, GroupQuote, Model, ModelCatalog, Protocol } from './types'

export const protocolNames = {
  'openai-chat': 'Chat',
  'openai-responses': 'Responses',
  'anthropic-messages': 'Messages',
  gemini: 'Gemini',
} as const
export const capabilities: Capability[] = [
  '推理',
  '视觉',
  '工具调用',
  '长上下文',
  '生图',
  '联网搜索',
  '多模态',
  '视频',
  '文件',
  '音频',
  '开源权重',
  '向量',
]

function price(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value
  return validPrice(n) ? n : null
}

function contextWindow(value: unknown) {
  const n = price(value)
  return n !== null && Number.isSafeInteger(n) && n > 0 ? n : null
}

function groupQuotes(data: unknown, now: number): GroupQuote[] {
  const { rows, validUntil } = asRecord(data)
  if (!Array.isArray(rows) || (typeof validUntil === 'string' && !(Date.parse(validUntil) > now)))
    return []
  const quotes: GroupQuote[] = []
  for (const row of rows) {
    const { model, groupKey, group, subject, condition, amount, denominator, currency, unit } =
      asRecord(row)
    const name = groupKey ?? group
    const value = price(amount)
    if (
      typeof model === 'string' &&
      typeof name === 'string' &&
      typeof subject === 'string' &&
      typeof unit === 'string' &&
      value !== null &&
      validPrice(denominator) &&
      denominator > 0 &&
      (currency === 'CNY' || currency === 'USD')
    ) {
      quotes.push({
        model,
        group: name,
        subject,
        condition: typeof condition === 'string' ? condition : '',
        amount: value,
        denominator,
        currency,
        unit,
      })
    }
  }
  return quotes
}

/** A final input quote is not a ratio, nor evidence of successful model verification. */
export function parseCatalog(directory: unknown, quotes?: unknown, now = Date.now()): ModelCatalog {
  const { models, observedAt, validUntil } = asRecord(directory)
  if (!Array.isArray(models) || (typeof validUntil === 'string' && !(Date.parse(validUntil) > now)))
    throw new Error('模型目录不可用')
  const rows = groupQuotes(quotes, now)
  const result = new Map<string, Model>()
  for (const entry of models) {
    const r = asRecord(entry)
    const id = r.name ?? r.id
    if (typeof id !== 'string' || !id.trim()) continue
    const p = asRecord(r.pricing)
    const provider = r.brand ?? r.provider
    const groups = r.groups ?? r.groupKeys ?? r.enabled_groups
    result.set(id, {
      id,
      ...(Array.isArray(groups)
        ? {
            groups: groups
              .map((g) => (typeof g === 'string' ? g : (asRecord(g).groupKey ?? asRecord(g).name)))
              .filter((g): g is string => typeof g === 'string' && !!g),
          }
        : {}),
      provider: typeof provider === 'string' ? provider : '其他',
      verification:
        r.verification === 'verified' || r.verification === 'degraded'
          ? r.verification
          : 'untested',
      protocols: Array.isArray(r.protocols)
        ? r.protocols.filter(
            (s): s is Protocol => typeof s === 'string' && Object.hasOwn(protocolNames, s),
          )
        : [],
      search:
        typeof r.web_search === 'boolean'
          ? r.web_search
          : typeof r.webSearch === 'boolean'
            ? r.webSearch
            : Array.isArray(r.capabilities) &&
                r.capabilities.some((c) => ['web_search', 'webSearch', 'grounding'].includes(c))
              ? true
              : undefined,
      capabilities: Array.isArray(r.capabilities)
        ? r.capabilities.filter((s): s is Capability => capabilities.includes(s))
        : [],
      contextWindow: contextWindow(
        r.contextWindow ?? r.context_window ?? r.contextLength ?? r.context_length,
      ),
      pricing: {
        currency: p.currency === 'USD' ? 'USD' : 'CNY',
        inputPerMillion: price(p.inputPerMillion),
        outputPerMillion: price(p.outputPerMillion),
        multipliers: Object.fromEntries(
          Object.entries(asRecord(p.multipliers)).map(([k, v]) => [k, price(v)]),
        ),
      },
      quotes: rows.filter((row) => row.model === id),
      source: 'live',
    })
  }
  if (!result.size) throw new Error('模型目录为空')
  const quotesUntil = asRecord(quotes).validUntil
  return {
    source: 'live',
    models: [...result.values()],
    observedAt: typeof observedAt === 'string' ? observedAt : undefined,
    validUntil: typeof validUntil === 'string' ? validUntil : undefined,
    quotesUntil: typeof quotesUntil === 'string' ? quotesUntil : undefined,
  }
}
