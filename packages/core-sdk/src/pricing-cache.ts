import { asRecord } from './health'
import { CATALOG_TTL, parsePricing } from './pricing'
import { validPrice } from './cost-estimator'
import type { ModelCatalog } from './types'

// Store only the public fields that were parsed. Never persist a gateway
// response envelope, account metadata or a deserializable executable tree.
export function pricingCache(input: unknown, catalog: ModelCatalog) {
  const raw = asRecord(input)
  const status = catalog.status
  if (!status || !Array.isArray(raw.data) || !catalog.observedAt) return
  const rules = new Map(
    raw.data.map((item) => {
      const row = asRecord(item)
      const id = typeof row.model_name === 'string' ? row.model_name.trim() : ''
      const amounts = Object.fromEntries(
        [
          'quota_type',
          'model_ratio',
          'completion_ratio',
          'cache_ratio',
          'create_cache_ratio',
          'image_ratio',
          'audio_ratio',
          'audio_completion_ratio',
          'model_price',
        ].map((key) => {
          const value = row[key]
          const amount =
            typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value
          return [key, validPrice(amount) ? amount : undefined]
        }),
      )
      return [
        id,
        {
          ...amounts,
          billing_expr:
            typeof row.billing_expr === 'string' && row.billing_expr.length <= 2048
              ? row.billing_expr
              : undefined,
        },
      ]
    }),
  )
  const groups = catalog.groups ?? []
  return {
    pricingVersion: catalog.pricingVersion,
    observedAt: catalog.observedAt,
    status: {
      price: status.price,
      usd_exchange_rate: status.usdExchangeRate,
      quota_per_unit: status.quotaPerUnit,
      display_in_currency: status.displayInCurrency,
      ...(status.quotaDisplayType ? { quota_display_type: status.quotaDisplayType } : {}),
      ...(status.customCurrencySymbol
        ? { custom_currency_symbol: status.customCurrencySymbol }
        : {}),
      ...(status.customCurrencyExchangeRate != null
        ? { custom_currency_exchange_rate: status.customCurrencyExchangeRate }
        : {}),
    },
    directory: {
      pricing_version: catalog.pricingVersion,
      vendors: catalog.vendors,
      group_ratio: Object.fromEntries(groups.map((g) => [g.name, g.ratio])),
      usable_group: Object.fromEntries(
        groups.map((g) => [
          g.name,
          g.cautionGroup ? { desc: g.description, caution_group: true } : g.description,
        ]),
      ),
      auto_groups: catalog.autoGroups,
      supported_endpoint: Object.fromEntries((catalog.endpoints ?? []).map((name) => [name, true])),
      data: catalog.models.map((model) => ({
        ...rules.get(model.id),
        model_name: model.id,
        description: model.description,
        icon: model.icon,
        vendor_id: model.vendorId,
        vendor_name: model.provider,
        tags: model.tags,
        capabilities: model.capabilities,
        context_length: model.contextWindow,
        enable_groups: model.groups,
        supported_endpoint_types: model.endpoints,
        web_search: model.search,
        pricing_version: model.pricingVersion,
        billing_mode: model.pricing.mode,
        billing_usage_schema: model.pricing.usageSchema,
        billing_usage_examples: model.pricing.usageExamples,
      })),
    },
  }
}
export type PricingCache = NonNullable<ReturnType<typeof pricingCache>>

/** Apply the same parser and depth limits to untrusted local storage.
 * Re-reading an entry does not extend its lifetime. */
export function restorePricing(input: unknown, now = Date.now()) {
  const cache = asRecord(input)
  if (typeof cache.observedAt !== 'string') return
  const at = Date.parse(cache.observedAt)
  if (!Number.isFinite(at) || at > now || now - at >= CATALOG_TTL) return
  try {
    return parsePricing(cache.directory, cache.status, at)
  } catch {
    return
  }
}
