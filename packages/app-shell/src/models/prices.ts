import {
  displayPrice,
  endpointLabels,
  groupTier,
  listPrice,
  mediaKind,
  modelGroups,
  protocolNames,
  safeGroup,
  statusCurrency,
  type BillingFactor,
  type Capability,
  type CatalogGroup,
  type Model,
  type ModelGroup,
  type PriceView,
  type SessionSnapshot,
  type UserTokenSummary,
} from '@astelume/core-sdk'

export const sortOptions = [
  { value: 'default', label: '收藏优先 · 名称' },
  { value: 'inputAsc', label: '输入价从低到高' },
  { value: 'inputDesc', label: '输入价从高到低' },
  { value: 'outputAsc', label: '输出价从低到高' },
  { value: 'outputDesc', label: '输出价从高到低' },
  { value: 'requestAsc', label: '按次价从低到高' },
  { value: 'requestDesc', label: '按次价从高到低' },
  { value: 'context', label: '上下文从长到短' },
] as const
export type ModelSort = (typeof sortOptions)[number]['value']
const modelNames = new Intl.Collator('en', { numeric: true })
const priceFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7 })
export const modeLabels = { ratio: '按量 Token', request: '按次计费', tiered_expr: '动态分层' }
export function billingMode(model: Model) {
  return model.pricing.requestPrice != null ? 'request' : (model.pricing.mode ?? 'ratio')
}
export const isMedia = (model: Model) => mediaKind(model.id, model.endpoints)
export function endpointNames(m: Model) {
  return m.endpoints?.length
    ? m.endpoints.map((e) => (Object.hasOwn(endpointLabels, e) ? endpointLabels[e]! : e))
    : m.protocols.map((p) => (p === 'anthropic-messages' ? 'Anthropic' : protocolNames[p]))
}
export function groupOption(g: CatalogGroup | ModelGroup) {
  return {
    value: g.name,
    label: g.name === 'auto' ? '自动优选' : g.name,
    badge: g.ratio != null ? g.ratio + '×' : undefined,
    subtitle: g.description || undefined,
    warning: !!g.cautionGroup,
  }
}
export function priceText(
  m: Model,
  value: number | null | undefined,
  view: PriceView = listPrice,
  perToken = true,
  currency = m.pricing.currency,
) {
  const n = displayPrice(value, m.pricing.status, view, perToken)
  if (n === null) return '—'
  const symbol =
    m.pricing.status?.quotaDisplayType === 'CUSTOM'
      ? statusCurrency(m.pricing.status).symbol
      : currency === 'CNY'
        ? '¥'
        : '$'
  return symbol + priceFormat.format(n)
}
export function availableRoutes(m: Model, account?: SessionSnapshot, token?: UserTokenSummary) {
  if (m.deprecated) return []
  if (
    account &&
    (!account.models.includes(m.id) ||
      (token?.model_limits_enabled && !token.model_limits.includes(m.id)))
  )
    return []
  const options = modelGroups(m, account, token)
  const allowAuto =
    options.every(safeGroup) &&
    (!m.groups?.length || options.some((g) => g.name !== 'auto') || token?.group === 'auto')
  return options.filter((g) => safeGroup(g) && (g.name !== 'auto' || allowAuto))
}
export function priceGroups(model: Model, account?: SessionSnapshot, showWarnings = false) {
  const publicRows = modelGroups(model).filter((g) => g.name !== 'auto')
  const overrides = account
    ? new Map(modelGroups(model, account).map((g) => [g.name, g]))
    : undefined
  return publicRows
    .map((g) => overrides?.get(g.name) ?? g)
    .filter((g) => showWarnings || safeGroup(g))
    .sort((a, b) => Number(!safeGroup(a)) - Number(!safeGroup(b)))
}
export function preferredQuote(rows: ModelGroup[], group = '') {
  if (group) return rows.find((row) => row.name === group)
  return rows
    .filter(safeGroup)
    .sort(
      (a, b) =>
        (a.input ?? a.requestPrice ?? a.output ?? Infinity) -
        (b.input ?? b.requestPrice ?? b.output ?? Infinity),
    )[0]
}
export function quote(
  m: Model,
  group: ModelGroup | undefined,
  key: BillingFactor | 'fixed',
  view: PriceView,
) {
  const tier = group && groupTier(group)
  return priceText(
    m,
    key === 'fixed' ? tier?.fixed : tier?.rates[key],
    view,
    key !== 'fixed',
    group?.currency,
  )
}
export function scenario(m: Model, g: ModelGroup | undefined, view: PriceView, index = 0) {
  const example = m.pricing.usageExamples?.[index]
  if (!example) return ''
  // The server may include facts without an associated settlement price.
  return (
    example.label +
    ' · ' +
    (example.price != null && g?.ratio != null
      ? priceText(m, example.price * g.ratio * statusCurrency(m.pricing.status).scale, view, false)
      : '按次参考 ' + quote(m, g, 'fixed', view))
  )
}

export interface Filter {
  group: string
  provider: string
  ability: string
  protocol: string
  mode: string
  verification: string
  query: string
  favorites: boolean
  accountOnly: boolean
  showWarnings: boolean
  quoted: boolean
  order: ModelSort
}
export const all: Filter = {
  group: '',
  provider: '',
  ability: '',
  protocol: '',
  mode: '',
  verification: '',
  query: '',
  favorites: false,
  accountOnly: false,
  showWarnings: false,
  quoted: false,
  order: 'default',
}
/** Rebuild when authorization, catalogue or filters change. Typing a query
 * only scans normalized strings and keeps each priced row's identity. */
export function prepareRows(
  models: Model[],
  filter: Filter,
  stars: string[],
  account?: SessionSnapshot,
  token?: UserTokenSummary,
) {
  const selected = new Set(stars)
  const {
    group,
    provider,
    ability,
    protocol,
    mode,
    verification,
    favorites,
    accountOnly,
    showWarnings,
    quoted,
    order,
  } = filter
  const rows = models.flatMap((m) => {
    if (
      (m.deprecated && !showWarnings) ||
      (provider && m.provider !== provider) ||
      (mode && billingMode(m) !== mode) ||
      (ability &&
        (ability === '1M+'
          ? (m.contextWindow ?? 0) < 1_000_000
          : !m.capabilities.includes(ability as Capability) && !m.tags?.includes(ability))) ||
      (protocol && !endpointNames(m).includes(protocol)) ||
      (favorites && !selected.has(m.id)) ||
      (verification && m.verification !== verification)
    )
      return []
    const groups = priceGroups(m, account, showWarnings)
    if (!showWarnings && !groups.length && m.groups?.length) return []
    if (group && !groups.some((g) => g.name === group)) return []
    if (
      quoted &&
      !groups.some((g) => g.input != null || g.output != null || g.requestPrice != null)
    )
      return []
    const routes = availableRoutes(m, account, token)
    if (accountOnly && (!account || !routes.some((g) => !group || g.name === group))) return []
    const quote = preferredQuote(groups, group)
    return [{ model: m, groups, routes, quote }]
  })
  type Row = (typeof rows)[number]
  const cost = (item: Row) =>
    order === 'context'
      ? item.model.contextWindow
      : order.startsWith('input')
        ? item.quote?.input
        : order.startsWith('output')
          ? item.quote?.output
          : item.quote?.requestPrice
  rows.sort((a, b) => {
    if (order === 'default') {
      const starred = Number(selected.has(b.model.id)) - Number(selected.has(a.model.id))
      if (starred) return starred
    } else {
      const x = cost(a),
        y = cost(b)
      if (x == null && y != null) return 1
      if (y == null && x != null) return -1
      if (x != null && y != null && x !== y) return order.endsWith('Asc') ? x - y : y - x
    }
    return modelNames.compare(a.model.id, b.model.id)
  })
  const text = rows.map(({ model: m, groups }) =>
    [
      m.id,
      m.provider,
      m.description,
      ...(m.tags ?? []),
      ...m.capabilities,
      ...groups.map((g) => g.name),
    ]
      .join(' ')
      .toLowerCase(),
  )
  return (query: string) => {
    const term = query.trim().toLowerCase()
    return term ? rows.filter((_, i) => text[i]!.includes(term)) : rows
  }
}
export function filterRows(...args: Parameters<typeof prepareRows>) {
  return prepareRows(...args)(args[1].query)
}
export type PlazaRow = ReturnType<typeof filterRows>[number]

// Keep a bounded set of already rendered cards during text search. Both
// arrays come from one account, one filter set and the same ordered rows.
export function cardColumns(candidates: PlazaRow[], list: PlazaRow[], narrow: boolean) {
  const source = candidates.length <= 128 ? candidates : list
  const matches = source === list ? undefined : new Set(list)
  const column = (id: number) => ({ id, rows: [] as { row: PlazaRow; hidden: boolean }[] })
  const home = [column(0), column(1)]
  const visible = narrow ? [home[0]!] : [...home]
  // Removing a leading result can change the column of every following card.
  // Swap the keyed parents when that preserves more of their children.
  if (matches && !narrow) {
    let changed = 0
    let position = 0
    source.forEach((row, i) => {
      if (!matches.has(row)) return
      if (i % 2 !== position % 2) changed++
      position++
    })
    if (changed > list.length / 2) visible.reverse()
  }
  let next = 0
  source.forEach((row, i) => {
    const hidden = !!matches && !matches.has(row)
    const owner = narrow ? home[0] : hidden ? home[i % 2] : visible[next++ % 2]
    owner!.rows.push({ row, hidden })
  })
  return visible
}
