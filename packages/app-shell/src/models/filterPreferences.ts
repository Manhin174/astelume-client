import {
  catalogGroups,
  listPrice,
  safeGroup,
  safePreferenceLabel,
  type ModelCatalog,
  type PriceView,
  type SessionSnapshot,
} from '@astelume/core-sdk'
import { all, endpointNames, modeLabels, sortOptions, type Filter } from './prices'

export interface PlazaPreferences {
  layout: 'cards' | 'table'
  criteria: Filter
  view: PriceView
}

export const defaultPlaza: PlazaPreferences = { layout: 'cards', criteria: all, view: listPrice }

export function modelTags(catalog: ModelCatalog) {
  return [
    ...new Set([...catalog.models.flatMap((m) => [...m.capabilities, ...(m.tags ?? [])]), '1M+']),
  ]
}

// Persist only selections from the active catalogue. Never copy the search box, a deep
// link's model ID, a label description, account data or arbitrary keys into preferences.
export function plazaPreferences(
  raw: unknown,
  catalog: ModelCatalog,
  account?: SessionSnapshot,
  sensitive: (value: string) => boolean = () => false,
): PlazaPreferences {
  const data = raw as Partial<PlazaPreferences> | null
  const c = data?.criteria
  const showWarnings = c?.showWarnings === true
  function pick(value: unknown, choices: string[]) {
    return safePreferenceLabel(value) && !sensitive(value) && choices.includes(value) ? value : ''
  }
  const groups = catalogGroups(catalog, account).filter((g) => showWarnings || safeGroup(g))
  return {
    layout: data?.layout === 'table' ? 'table' : 'cards',
    view: {
      unit: data?.view?.unit === '1K' ? '1K' : '1M',
      recharge:
        data?.view?.recharge === true &&
        !!catalog.status?.usdExchangeRate &&
        catalog.status.price != null,
    },
    criteria: {
      ...all,
      showWarnings,
      provider: pick(c?.provider, [
        ...catalog.models.map((m) => m.provider),
        ...(catalog.vendors ?? []).map((v) => v.name),
      ]),
      group: pick(
        c?.group,
        groups.map((g) => g.name),
      ),
      ability: pick(c?.ability, modelTags(catalog)),
      protocol: pick(c?.protocol, catalog.models.flatMap(endpointNames)),
      mode: pick(c?.mode, Object.keys(modeLabels)),
      verification: pick(c?.verification, ['verified', 'untested', 'degraded']),
      order: sortOptions.find((item) => item.value === c?.order)?.value ?? 'default',
      favorites: c?.favorites === true,
      accountOnly: !!account && c?.accountOnly === true,
      quoted: catalog.source === 'live' && c?.quoted === true,
    },
  }
}
