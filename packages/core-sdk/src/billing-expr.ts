/** A closed grammar for public New API tariff data. All token rates are per
 * million. Fixed prices are already in currency units, including image_count. */
export const billingFactors = [
  'p',
  'c',
  'cr',
  'cc',
  'cc1h',
  'cc12h',
  'img',
  'img_cr',
  'img_o',
  'ai',
  'ao',
] as const
export type BillingFactor = (typeof billingFactors)[number]
export type Rates = Partial<Record<BillingFactor, number>>
export interface BillingTier {
  name: string
  condition: string
  rates: Rates
  fixed?: number
  perImage?: boolean
}
type Field = 'len' | 'hour' | 'weekday'
type Operator = '<' | '<=' | '>' | '>=' | '=='
type Predicate =
  | { kind: 'compare'; field: Field; op: Operator; value: number }
  | { kind: 'and' | 'or'; items: Predicate[] }
type Choice =
  | { kind: 'tier'; tier: BillingTier }
  | {
      kind: 'if'
      test: Predicate
      yes: Choice
      no: Choice
    }
export interface BillingExpression {
  tiers: BillingTier[]
  root: Choice
}
const invalid = (): never => {
  throw new Error('分层计费表达式无效或超出限制')
}
const checkDepth = (depth: number) => {
  if (depth > 24) invalid()
}

function lex(source: string) {
  if (typeof source !== 'string' || source.length > 2048) invalid()
  const token =
    /\s+|[a-z_][a-z_0-9]*|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|"[^"\\\x00-\x1f]{1,80}"|<=|>=|==|&&|\|\||[<>(),?:*+]/y
  const result: string[] = []
  while (token.lastIndex < source.length) {
    const next = token.exec(source)?.[0] ?? invalid()
    if (next.trim()) result.push(next)
  }
  return result
}

function conditionText(p: Predicate, inverse = false): string {
  if (p.kind !== 'compare')
    return (
      '(' +
      p.items
        .map((child) => conditionText(child, inverse))
        .join((p.kind === 'and') !== inverse ? ' 且 ' : ' 或 ') +
      ')'
    )
  const label = { len: '上下文', hour: 'UTC 小时', weekday: 'UTC 星期' }[p.field]
  const op = inverse ? { '<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': '≠' }[p.op] : p.op
  return label + ' ' + op + ' ' + p.value
}

class Parser {
  private position = 0
  constructor(private tokens: string[]) {}
  private peek() {
    return this.tokens[this.position]
  }
  private match(value: string) {
    if (this.peek() !== value) return false
    this.position++
    return true
  }
  private take(value?: string) {
    const word = this.tokens[this.position++]
    if (!word || (value && word !== value)) return invalid()
    return word
  }
  private numeric() {
    const value = Number(this.take())
    if (!Number.isFinite(value) || value < 0) invalid()
    return value
  }
  private factor() {
    const factor = this.take() as BillingFactor
    if (!billingFactors.includes(factor)) invalid()
    return factor
  }
  private tariff(depth: number): BillingTier {
    checkDepth(depth)
    this.take('tier')
    this.take('(')
    const text = this.take()
    if (!text.startsWith('"')) invalid()
    this.take(',')
    const tier: BillingTier = { name: text.slice(1, -1), condition: '', rates: {} }
    if (this.match('fixed')) {
      checkDepth(depth + 1)
      this.take('(')
      tier.fixed = this.numeric()
      this.take(')')
    } else {
      do {
        let factor: BillingFactor
        let rate: number
        if (/^[\d.]/.test(this.peek() ?? '')) {
          rate = this.numeric()
          this.take('*')
          factor = this.factor()
        } else {
          factor = this.factor()
          rate = this.match('*') ? this.numeric() : 1
        }
        if (Object.hasOwn(tier.rates, factor)) invalid()
        tier.rates[factor] = rate
      } while (this.match('+'))
    }
    this.take(')')
    if (this.match('*')) {
      if (tier.fixed === undefined) invalid()
      this.take('image_count')
      tier.perImage = true
    }
    return tier
  }
  private primary(depth: number): Predicate | Choice {
    checkDepth(depth)
    if (this.match('(')) {
      const value = this.expression(depth + 1)
      this.take(')')
      return value
    }
    if (this.peek() === 'tier') return { kind: 'tier', tier: this.tariff(depth + 1) }
    const field = this.take() as Field
    if (field === 'hour' || field === 'weekday') {
      checkDepth(depth + 1)
      this.take('(')
      this.take('"UTC"')
      this.take(')')
    } else if (field !== 'len') invalid()
    const op = this.take() as Operator
    if (!['<', '<=', '>', '>=', '=='].includes(op)) invalid()
    return { kind: 'compare', field, op, value: this.numeric() }
  }
  private logical(depth: number, kind: 'and' | 'or'): Predicate | Choice {
    const next = () => (kind === 'and' ? this.primary(depth) : this.logical(depth, 'and'))
    const first = next()
    const token = kind === 'and' ? '&&' : '||'
    if (this.peek() !== token) return first
    const items = [predicate(first)]
    while (this.match(token)) items.push(predicate(next()))
    return { kind, items }
  }
  private expression(depth: number): Predicate | Choice {
    checkDepth(depth)
    const first = this.logical(depth, 'or')
    if (!this.match('?')) return first
    const test = predicate(first)
    const yes = choice(this.expression(depth + 1))
    this.take(':')
    return { kind: 'if', test, yes, no: choice(this.expression(depth + 1)) }
  }
  parse(): BillingExpression {
    const root = choice(this.expression(0))
    if (this.peek()) invalid()
    const tiers: BillingTier[] = []
    function visit(node: Choice, tests: string[]) {
      if (node.kind === 'tier') {
        node.tier.condition = tests.join(' 且 ')
        tiers.push(node.tier)
      } else {
        visit(node.yes, [...tests, conditionText(node.test)])
        visit(node.no, [...tests, conditionText(node.test, true)])
      }
    }
    visit(root, [])
    return { root, tiers }
  }
}
function choice(value: Predicate | Choice): Choice {
  return value.kind === 'if' || value.kind === 'tier' ? value : invalid()
}
function predicate(value: Predicate | Choice): Predicate {
  return value.kind === 'if' || value.kind === 'tier' ? invalid() : value
}

/** Unsupported expressions remain unpriced. Never substitute the gateway's
 * zero-filled ratio fields on a failed dynamic tariff. */
export function parseBillingExpr(source: string): BillingExpression | null {
  try {
    return new Parser(lex(source)).parse()
  } catch {
    return null
  }
}
function matches(p: Predicate, len: number, now: Date): boolean {
  if (p.kind !== 'compare') {
    const match = (child: Predicate) => matches(child, len, now)
    return p.kind === 'and' ? p.items.every(match) : p.items.some(match)
  }
  const n = p.field === 'len' ? len : p.field === 'hour' ? now.getUTCHours() : now.getUTCDay()
  switch (p.op) {
    case '<':
      return n < p.value
    case '<=':
      return n <= p.value
    case '>':
      return n > p.value
    case '>=':
      return n >= p.value
    case '==':
      return n === p.value
  }
}
export function selectBillingTier(
  expr: BillingExpression,
  len: number,
  now = new Date(),
): BillingTier {
  let node = expr.root
  while (node.kind === 'if') node = matches(node.test, len, now) ? node.yes : node.no
  return node.tier
}

export function tierCost(tier: BillingTier, usage: Rates, images = 1): number | null {
  if (tier.fixed !== undefined) {
    if (!Number.isInteger(images) || images < 1 || images > 128) return null
    const total = tier.fixed * (tier.perImage ? images : 1)
    return Number.isFinite(total) ? total : null
  }
  let value = 0
  for (const factor of billingFactors) {
    const amount = usage[factor] ?? 0
    if (!Number.isFinite(amount) || amount < 0) return null
    if (!amount) continue
    const rate = tier.rates[factor]
    if (rate === undefined) return null
    value += amount * rate
  }
  return Number.isFinite(value) ? value / 1_000_000 : null
}
