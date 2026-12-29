import { isCautionGroup, statusCurrency } from './pricing'
import { selectBillingTier, tierCost, type BillingTier } from './billing-expr'
import { validPrice } from './cost-estimator'
import type { SessionSnapshot, UserTokenSummary } from './session'
import type {
  CatalogGroup,
  Currency,
  Model,
  ModelCatalog,
  Pricing,
  PricingStatus,
  TokenUsage,
} from './types'

export type ModelGroup = {
  name: string
  description: string
  ratio: number | null
  input: number | null
  output: number | null
  currency: Currency
  cautionGroup?: boolean
  deprecated?: boolean
  cacheRead?: number | null
  cacheWrite?: number | null
  requestPrice?: number | null
  pricing?: Pricing
}

export function catalogGroups(
  catalog: ModelCatalog,
  account?: SessionSnapshot,
  extra: string[] = [],
): CatalogGroup[] {
  const groups = new Map<string, CatalogGroup>()
  const add = (name: string, ratio?: number | null, description?: string, caution = false) => {
    if (name === 'auto' || !name) return
    const previous = groups.get(name)
    const rate = validPrice(ratio) ? ratio : (previous?.ratio ?? null)
    groups.set(name, {
      name,
      ratio: rate,
      description: description || previous?.description || '',
      cautionGroup: caution || !!previous?.cautionGroup || isCautionGroup(name, rate),
    })
  }
  for (const g of catalog.groups ?? []) add(g.name, g.ratio, g.description, g.cautionGroup)
  if (!catalog.groups)
    for (const m of catalog.models)
      for (const g of modelGroups(m)) add(g.name, g.ratio, g.description, g.cautionGroup)
  if (account) {
    add(account.user.group)
    for (const row of account.groups) add(row.name, row.ratio, row.desc)
  }
  for (const name of extra) add(name)
  return [...groups.values()].sort((a, b) => Number(a.cautionGroup) - Number(b.cautionGroup))
}

export function safeGroup(g: Pick<ModelGroup, 'name' | 'ratio' | 'cautionGroup'>) {
  return !g.cautionGroup && !isCautionGroup(g.name, g.ratio)
}
export function defaultGroup(options: ModelGroup[], ...preferences: (string | undefined)[]) {
  const safe = options.filter((g) => !g.deprecated && safeGroup(g))
  // A server-managed route cannot guarantee exclusions. Choose an explicit
  // safe route where a mix of warning and normal groups is known.
  const hasWarnings = safe.length !== options.length
  const eligible = hasWarnings ? safe.filter((g) => g.name !== 'auto') : safe
  return (
    preferences.find((name) => name && eligible.some((g) => g.name === name)) ?? eligible[0]?.name
  )
}

export function safeFallbacks(groups: ModelGroup[]) {
  return groups.filter((g) => !g.deprecated && g.name !== 'auto' && safeGroup(g)).map((g) => g.name)
}

export function groupTier(group: ModelGroup, len = 0, now = new Date()): BillingTier | null {
  const pricing = group.pricing
  const tier = pricing?.expression ? selectBillingTier(pricing.expression, len, now) : null
  if (pricing?.mode === 'tiered_expr' && !tier) return null
  if (!tier) {
    const rates: BillingTier['rates'] = {}
    if (pricing?.rates && validPrice(group.ratio)) {
      for (const [key, rate] of Object.entries(pricing.rates))
        if (validPrice(rate)) rates[key as keyof typeof rates] = rate * group.ratio
    }
    if (group.input != null) rates.p = group.input
    if (group.output != null) rates.c = group.output
    if (group.cacheRead != null) rates.cr = group.cacheRead
    if (group.cacheWrite != null) rates.cc = group.cacheWrite
    if (pricing?.mode === 'request' && group.requestPrice == null) return null
    return { name: 'base', condition: '', rates, fixed: group.requestPrice ?? undefined }
  }
  return scaleTier(tier, group.ratio, pricing?.status)
}

export function scaleTier(tier: BillingTier, ratio: number | null, status?: PricingStatus) {
  if (!validPrice(ratio)) return null
  const factor = ratio * statusCurrency(status).scale
  if (!validPrice(factor)) return null
  return {
    ...tier,
    rates: Object.fromEntries(Object.entries(tier.rates).map(([k, v]) => [k, v * factor])),
    fixed: tier.fixed === undefined ? undefined : tier.fixed * factor,
  }
}

export function fuzzyMatch(value: string, query: string) {
  const text = value.toLowerCase()
  let i = 0
  for (const c of query.trim().toLowerCase().replace(/\s+/g, '')) {
    i = text.indexOf(c, i)
    if (i < 0) return false
    i += c.length
  }
  return true
}

/** Count unrounded quarter-token units so streaming fragments add up. */
export function tokenUnits(text: string) {
  let units = 0
  for (const c of text) units += c.codePointAt(0)! < 128 ? 1 : 4
  return units
}
export function estimateTokens(text: string) {
  return Math.ceil(tokenUnits(text) / 4)
}

/** The directory constrains availability. Only use account groups when the
 * directory has no per-model data. Never turn a final quote into a ratio. */
export function modelGroups(
  model?: Model,
  account?: SessionSnapshot,
  token?: UserTokenSummary,
): ModelGroup[] {
  const pricing = model?.pricing
  const quotes = model?.quotes ?? []
  const groups = account?.groups ?? []
  const known = model?.groups ?? [
    ...new Set([...Object.keys(pricing?.multipliers ?? {}), ...quotes.map((q) => q.group)]),
  ]
  const allowed = new Set([...groups.map((g) => g.name), ...(account ? [account.user.group] : [])])
  const available = (known.length || model?.groups ? known : [...allowed]).filter(
    (name) => name !== 'auto' && (!account || allowed.has(name)),
  )
  if (account && model?.groups?.length && !available.length) return []
  const autoCandidates =
    token && !token.isDedicated && token.group === 'auto'
      ? token.auto_groups_mode === 'custom'
        ? token.auto_groups
        : account?.autoGroups.length
          ? account.autoGroups
          : available
      : []
  const unsafeAuto = autoCandidates.some(
    (group) =>
      pricing?.cautionGroups?.includes(group) ||
      isCautionGroup(group, groups.find((g) => g.name === group)?.ratio) ||
      isCautionGroup(group, pricing?.multipliers[group]),
  )
  const names =
    token && !token.isDedicated
      ? token.group === 'auto' || !model?.groups || available.includes(token.group)
        ? [token.group]
        : []
      : ['auto', ...available]
  return [...new Set(names)].map((name) => {
    const row = groups.find((g) => g.name === name)
    const baseRatio = pricing?.multipliers[name]
    const raw = row?.ratio ?? baseRatio
    const ratio = validPrice(raw) ? raw : null
    const final = quotes.filter(
      (q) => q.group === name && !q.condition && /^tokens?$/i.test(q.unit),
    )
    const input = final.find((q) => /^(输入|input)(?:\s*tokens?)?$/i.test(q.subject))
    const output = final.find((q) => /^(输出|output)(?:\s*tokens?)?$/i.test(q.subject))
    const currency = input?.currency ?? output?.currency ?? pricing?.currency ?? 'USD'
    function price(q: typeof input, base?: number | null) {
      if (q) return q.currency === currency ? (q.amount * 1_000_000) / q.denominator : null
      if (ratio === 0) return 0
      if (pricing?.currency !== currency || ratio === null || !validPrice(base)) return null
      return base * ratio
    }
    return {
      name,
      ratio,
      currency,
      description: row?.desc || pricing?.descriptions?.[name] || '',
      deprecated: model?.deprecated,
      cautionGroup:
        (name === 'auto' && unsafeAuto) ||
        !!pricing?.cautionGroups?.includes(name) ||
        isCautionGroup(name, ratio) ||
        isCautionGroup(name, baseRatio),
      pricing,
      cacheRead: price(undefined, pricing?.rates?.cr),
      cacheWrite: price(undefined, pricing?.rates?.cc),
      requestPrice: validPrice(pricing?.requestPrice)
        ? price(undefined, pricing.requestPrice)
        : null,
      input: price(input, pricing?.inputPerMillion),
      output: price(output, pricing?.outputPerMillion),
    }
  })
}

export function groupCost(
  group: ModelGroup | undefined,
  usage: TokenUsage,
  cached = usage.cacheReadTokens ?? 0,
  now = new Date(),
) {
  if (
    !group ||
    !validPrice(usage.inputTokens) ||
    !validPrice(usage.outputTokens) ||
    !validPrice(cached) ||
    cached > usage.inputTokens
  )
    return null
  const tier = groupTier(group, usage.inputTokens, now)
  if (!tier) return null
  const written = usage.cacheWriteTokens ?? 0
  const cc1h = usage.cacheWrite1hTokens ?? 0
  const cc12h = usage.cacheWrite12hTokens ?? 0
  if (!validPrice(written) || cached + written > usage.inputTokens || cc1h + cc12h > written)
    return null
  const total = tierCost(tier, {
    p: usage.inputTokens - cached - written,
    c: usage.outputTokens,
    cr: cached,
    cc: written - cc1h - cc12h,
    cc1h,
    cc12h,
  })
  return total === null ? null : { total, currency: group.currency }
}

export function cacheSavings(
  group: ModelGroup | undefined,
  inputTokens: number,
  outputTokens: number,
  hitPercent: number,
  now = new Date(),
) {
  if (!validPrice(hitPercent) || hitPercent > 100) return null
  const usage = { inputTokens, outputTokens }
  const normal = groupCost(group, usage, 0, now)
  const cached = groupCost(group, usage, Math.round((inputTokens * hitPercent) / 100), now)
  if (!normal || !cached) return null
  const saved = normal.total - cached.total
  return {
    normal: normal.total,
    cached: cached.total,
    saved,
    thousand: saved * 1000,
    percent: normal.total ? (saved / normal.total) * 100 : 0,
    currency: normal.currency,
  }
}

/** An automatic route has no confirmed clearing price. Only compare complete
 * quotes denominated in the same currency, and label the minimum as such. */
export function estimateRouteCost(
  groups: ModelGroup[],
  selected: string | undefined,
  usage: TokenUsage,
  now = new Date(),
) {
  const automatic = selected === 'auto'
  const exact = groupCost(
    groups.find((g) => g.name === selected),
    usage,
    undefined,
    now,
  )
  if (!automatic || (exact && groups.find((g) => g.name === selected)?.input != null))
    return exact ? { ...exact, minimum: false } : null
  const costs = groups
    .filter((g) => g.name !== 'auto' && safeGroup(g))
    .map((g) => groupCost(g, usage, undefined, now))
    .filter((c) => !!c)
  const first = costs[0]
  if (!first || costs.some((c) => c.currency !== first.currency)) return null
  return { total: Math.min(...costs.map((c) => c.total)), currency: first.currency, minimum: true }
}

/** Fetch takes ByteString header values. Preserve UTF-8 group names as bytes. */
export function groupHeader(group: string) {
  if (
    !group.trim() ||
    group.trim() !== group ||
    group.length > 200 ||
    /[\u0000-\u001f\u007f,]/.test(group)
  )
    throw new Error('分组名称无效')
  return String.fromCharCode(...new TextEncoder().encode(group))
}
