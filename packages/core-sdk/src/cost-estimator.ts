import { selectBillingTier, tierCost } from './billing-expr'
import { statusCurrency } from './pricing'
import type { Pricing, PricingGroup } from './types'

export const PRESETS = {
  'short-chat': { label: '短对话', input: 1000, output: 500 },
  'long-doc': { label: '长文档', input: 32000, output: 2000 },
  'code-task': { label: '代码任务', input: 8000, output: 4000 },
} as const
export type CostPreset = keyof typeof PRESETS

export function validPrice(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}

export function estimateCost(
  pricing: Pricing,
  group: PricingGroup,
  preset: CostPreset | { input: number; output: number },
): number | null {
  const ratio = pricing.multipliers?.[group]
  if (!validPrice(ratio)) return null
  const { input, output } = typeof preset === 'string' ? PRESETS[preset] : preset
  if (!validPrice(input) || !validPrice(output)) return null
  if (pricing.mode === 'tiered_expr') {
    if (!pricing.expression) return null
    const factor = ratio * statusCurrency(pricing.status).scale
    const total = tierCost(selectBillingTier(pricing.expression, input), { p: input, c: output })
    return total !== null && validPrice(factor) && validPrice(total * factor)
      ? total * factor
      : null
  }
  if (pricing.mode === 'request')
    return validPrice(pricing.requestPrice) && validPrice(pricing.requestPrice * ratio)
      ? pricing.requestPrice * ratio
      : null
  if (ratio === 0) return 0
  const { inputPerMillion, outputPerMillion } = pricing
  if (!validPrice(inputPerMillion) || !validPrice(outputPerMillion)) return null
  const cost = ((input * inputPerMillion + output * outputPerMillion) * ratio) / 1_000_000
  return Number.isFinite(cost) ? cost : null
}
