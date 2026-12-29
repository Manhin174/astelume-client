import { parseBillingExpr, selectBillingTier, type Rates } from './billing-expr'
import { validPrice } from './cost-estimator'
import { asRecord } from './health'
import type {
  Capability,
  CatalogGroup,
  Model,
  ModelCatalog,
  Pricing,
  PricingStatus,
  Protocol,
  QuotaDisplayType,
  UsageExample,
  Vendor,
} from './types'

export const CATALOG_TTL = 5 * 60_000
const protocols: Record<string, Protocol> = {
  openai: 'openai-chat',
  'openai-response': 'openai-responses',
  anthropic: 'anthropic-messages',
  gemini: 'gemini',
}
export const endpointLabels: Record<string, string> = {
  openai: 'Chat',
  'openai-response': 'Responses',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  'image-generation': '生图',
  embeddings: '向量',
  'openai-video': '视频',
}
const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : undefined)
const strings = (x: unknown): string[] =>
  Array.isArray(x) ? [...new Set(x.flatMap((v) => str(v) ?? []))] : []
const number = (x: unknown) => {
  const n = typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x) ? Number(x) : x
  return validPrice(n) ? n : null
}
const times = (a: number | null, b: number | null) =>
  a !== null && b !== null && validPrice(a * b) ? a * b : null

export function isCautionGroup(name: string, ratio?: number | null) {
  return /请勿使用|慎用|do\s*not\s*use/i.test(name) || (ratio != null && ratio >= 5)
}

const quotaDisplayTypes = new Set<QuotaDisplayType>(['USD', 'CNY', 'CUSTOM', 'TOKENS'])
export function parsePricingStatus(input: unknown): PricingStatus {
  const record = asRecord(input)
  const r = asRecord(record.data ?? input)
  const rawType = str(r.quota_display_type)
  const quotaDisplayType =
    rawType && quotaDisplayTypes.has(rawType as QuotaDisplayType)
      ? (rawType as QuotaDisplayType)
      : null
  return {
    price: number(r.price),
    usdExchangeRate: number(r.usd_exchange_rate),
    quotaPerUnit: number(r.quota_per_unit),
    displayInCurrency: typeof r.display_in_currency === 'boolean' ? r.display_in_currency : null,
    ...(quotaDisplayType ? { quotaDisplayType } : {}),
    ...(str(r.custom_currency_symbol)
      ? { customCurrencySymbol: str(r.custom_currency_symbol) }
      : {}),
    ...(number(r.custom_currency_exchange_rate) !== null
      ? { customCurrencyExchangeRate: number(r.custom_currency_exchange_rate) }
      : {}),
  }
}

export function statusCurrency(status?: PricingStatus): {
  currency: 'CNY' | 'USD'
  symbol: string
  scale: number
} {
  if (status?.quotaDisplayType === 'CNY') {
    const rate = status.usdExchangeRate
    return { currency: 'CNY', symbol: '¥', scale: rate && rate > 0 ? rate : 1 }
  }
  if (status?.quotaDisplayType === 'CUSTOM') {
    const rate = status.customCurrencyExchangeRate
    return {
      currency: 'USD',
      symbol: status.customCurrencySymbol || '¤',
      scale: rate && rate > 0 ? rate : 1,
    }
  }
  return { currency: 'USD', symbol: '$', scale: 1 }
}

export function tagContext(tags: string[]) {
  for (const tag of tags) {
    const m = /^(\d+(?:\.\d+)?)\s*([km])$/i.exec(tag.trim())
    if (!m) continue
    const size = Math.round(Number(m[1]) * (m[2]!.toLowerCase() === 'm' ? 1_000_000 : 1_000))
    if (Number.isSafeInteger(size) && size > 0) return size
  }
  return null
}
export function mediaKind(id: string, endpoints: string[] = []) {
  if (
    endpoints.includes('openai-video') ||
    /(?:^|\/)(?:grok-(?:imagine-)?video|sora(?:-|$)|veo-)/i.test(id)
  )
    return 'video'
  if (
    endpoints.includes('image-generation') ||
    /(?:^|\/)(?:gpt-image-|(?:gemini-)?nano-banana|gemini-3[^/]*-image|grok-imagine-(?:image|edit|\d)|dall-e-)/i.test(
      id,
    )
  )
    return 'image'
  if (endpoints.includes('audio-speech') || /(?:^|[-/])(?:tts|speech)(?:-|$)/i.test(id))
    return 'tts'
  if (
    endpoints.includes('audio-transcription') ||
    /(?:^|[-/])(?:whisper|transcribe|stt)(?:-|$)/i.test(id)
  )
    return 'stt'
}
export function isChatModel(model: Model) {
  return (
    !!model.id &&
    !model.deprecated &&
    !mediaKind(model.id, model.endpoints) &&
    !model.capabilities.includes('向量')
  )
}
export function hasVision(model: Model | undefined) {
  if (!model) return false
  return (
    model.capabilities.some((x) => x === '视觉' || x === '多模态') ||
    /(?:^|\/)(?:gpt-(?:4o|4\.1|[56](?:[-.]|$))|claude-(?:(?:opus|sonnet|haiku|mythos|fable)-[45]|3)|gemini-[2-4]|qwen[^/]*-vl)/i.test(
      model.id,
    )
  )
}

function capabilities(
  id: string,
  tags: string[],
  endpoints: string[],
  context: number | null,
  raw: string[],
) {
  const result = new Set<Capability>()
  for (const tag of [...tags, ...raw]) {
    switch (tag) {
      case '推理':
      case 'reasoning':
        result.add('推理')
        break
      case '工具':
      case '工具调用':
      case 'function_calling':
      case 'tools':
        result.add('工具调用')
        break
      case '多模态':
        result.add('多模态')
        result.add('视觉')
        break
      case '视觉':
      case 'vision':
        result.add('视觉')
        break
      case '文件':
      case '长上下文':
      case '音频':
      case '开源权重':
      case '生图':
      case '视频':
      case '联网搜索':
        result.add(tag)
        break
      case 'web_search':
        result.add('联网搜索')
        break
    }
  }
  const kind = mediaKind(id, endpoints)
  if (kind) result.add(kind === 'image' ? '生图' : kind === 'video' ? '视频' : '音频')
  if (endpoints.includes('embeddings')) result.add('向量')
  if (context && context >= 1_000_000) result.add('长上下文')
  return [...result]
}

function examples(value: unknown): UsageExample[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const r = asRecord(item)
    const label = str(r.label)
    if (!label) return []
    const facts = Object.fromEntries(
      Object.entries(asRecord(r.facts)).filter(
        (pair): pair is [string, string | number | boolean] =>
          typeof pair[1] === 'string' || typeof pair[1] === 'boolean' || validPrice(pair[1]),
      ),
    )
    return [{ label, facts, price: number(r.price) ?? undefined }]
  })
}

function tariff(r: Record<string, unknown>, now: number, scale = 1) {
  const rates: Rates = {}
  let requestPrice: number | null = null
  const quotaType = number(r.quota_type)
  const mode: Pricing['mode'] =
    r.billing_mode === 'tiered_expr' || r.billing_expr
      ? 'tiered_expr'
      : quotaType === 1
        ? 'request'
        : 'ratio'
  const expression =
    mode === 'tiered_expr' ? parseBillingExpr(str(r.billing_expr) ?? '') : undefined
  if (expression) {
    const tier = selectBillingTier(expression, 0, new Date(now))
    for (const [key, value] of Object.entries(tier.rates)) {
      const scaled = times(value, scale)
      if (scaled !== null) rates[key as keyof Rates] = scaled
    }
    requestPrice = tier.fixed !== undefined ? times(tier.fixed, scale) : null
  } else if (mode === 'request') requestPrice = times(number(r.model_price), scale)
  else if (mode === 'ratio' && quotaType === 0) {
    const base = times(times(number(r.model_ratio), 2), scale)
    if (base !== null) rates.p = base
    const factors = {
      c: number(r.completion_ratio),
      cr: number(r.cache_ratio),
      cc: number(r.create_cache_ratio),
      img: number(r.image_ratio),
      ai: number(r.audio_ratio),
      ao: times(number(r.audio_ratio), number(r.audio_completion_ratio)),
    }
    for (const [key, factor] of Object.entries(factors)) {
      const rate = times(base, factor)
      if (rate !== null) rates[key as keyof Rates] = rate
    }
  }
  return {
    mode,
    expression,
    rates,
    requestPrice,
    inputPerMillion: rates.p ?? null,
    outputPerMillion: rates.c ?? null,
  }
}

export function parsePricing(
  input: unknown,
  statusInput?: unknown,
  now = Date.now(),
): ModelCatalog {
  const data = asRecord(input)
  if (data.success === false || !Array.isArray(data.data)) throw new Error('模型定价目录不可用')
  const status = parsePricingStatus(statusInput)
  const { currency, scale } = statusCurrency(status)
  const vendors = new Map<number, Vendor>()
  for (const v of Array.isArray(data.vendors) ? data.vendors : []) {
    const row = asRecord(v)
    const id = number(row.id),
      name = str(row.name)
    if (id !== null && name)
      vendors.set(id, { id, name, icon: str(row.icon), description: str(row.description) })
  }
  const ratios = asRecord(data.group_ratio),
    usable = asRecord(data.usable_group)
  const groups = new Map<string, CatalogGroup>()
  function group(name: string) {
    const ratio = number(ratios[name])
    const declaration = asRecord(usable[name])
    const info = {
      name,
      ratio,
      description: str(usable[name]) ?? str(declaration.desc) ?? '',
      cautionGroup:
        declaration.caution_group === true ||
        declaration.cautionGroup === true ||
        isCautionGroup(name, ratio),
    }
    groups.set(name, info)
    return info
  }
  for (const name of [...Object.keys(ratios), ...Object.keys(usable)]) group(name)
  const published = [...groups.values()]
  const models = new Map<string, Model>()
  const supported = new Set(Object.keys(asRecord(data.supported_endpoint)))
  for (const item of data.data) {
    const r = asRecord(item),
      id = str(r.model_name)
    if (!id) continue
    const vendorId = number(r.vendor_id) ?? undefined
    const vendor = vendorId === undefined ? undefined : vendors.get(vendorId)
    const enabled = strings(r.enable_groups)
    const info = enabled.map((g) => groups.get(g) ?? group(g))
    const endpoints = strings(r.supported_endpoint_types)
    endpoints.forEach((endpoint) => supported.add(endpoint))
    const tags = typeof r.tags === 'string' ? strings(r.tags.split(/[,，|]/)) : strings(r.tags)
    const size = number(r.context_length)
    const contextWindow = size && Number.isSafeInteger(size) ? size : tagContext(tags)
    const caps = capabilities(id, tags, endpoints, contextWindow, strings(r.capabilities))
    const model: Model = {
      id,
      source: 'live',
      groups: enabled,
      vendorId,
      provider: vendor?.name ?? str(r.vendor_name) ?? '其他',
      icon: str(r.icon) ?? vendor?.icon,
      description: str(r.description),
      tags,
      endpoints,
      protocols: endpoints.flatMap((e) => (Object.hasOwn(protocols, e) ? [protocols[e]!] : [])),
      deprecated: tags.some((tag) => /已弃用|^deprecated$/i.test(tag)),
      contextWindow,
      capabilities: caps,
      verification: 'untested',
      quotes: [],
      search:
        typeof r.web_search === 'boolean'
          ? r.web_search
          : caps.includes('联网搜索')
            ? true
            : undefined,
      pricingVersion: str(r.pricing_version),
      pricing: {
        ...tariff(r, now, scale),
        status,
        currency,
        multipliers: Object.fromEntries(info.map((g) => [g.name, g.ratio])),
        cautionGroups: info.filter((g) => g.cautionGroup).map((g) => g.name),
        descriptions: Object.fromEntries(info.map((g) => [g.name, g.description])),
        usageSchema: r.billing_usage_schema ? asRecord(r.billing_usage_schema) : undefined,
        usageExamples: examples(r.billing_usage_examples),
      },
    }
    if (hasVision(model) && !caps.includes('视觉')) caps.push('视觉')
    models.set(id, model)
  }
  if (!models.size) throw new Error('模型定价目录为空')
  const until = new Date(now + CATALOG_TTL).toISOString()
  return {
    source: 'live',
    models: [...models.values()],
    vendors: [...vendors.values()],
    groups: published.length ? published : [...groups.values()],
    status,
    autoGroups: strings(data.auto_groups),
    endpoints: [...supported],
    pricingVersion: str(data.pricing_version),
    observedAt: new Date(now).toISOString(),
    validUntil: until,
    quotesUntil: until,
  }
}

export interface PriceView {
  unit: '1M' | '1K'
  recharge: boolean
}
export const listPrice: PriceView = { unit: '1M', recharge: false }
export function displayPrice(
  value: number | null | undefined,
  status: PricingStatus | undefined,
  view: PriceView,
  perToken = true,
) {
  if (!validPrice(value)) return null
  let price = value
  if (view.recharge) {
    if (!status?.usdExchangeRate || status.price === null) return null
    price = (price * status.price) / status.usdExchangeRate
  }
  if (perToken && view.unit === '1K') price /= 1000
  return validPrice(price) ? price : null
}
