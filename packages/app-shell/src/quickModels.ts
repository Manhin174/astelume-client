import {
  gatewayExtensionsAllowed,
  defaultLane,
  defaultGroup,
  modelGroups,
  isChatModel,
  mediaKind,
  reasoningCapability,
  safePreferenceLabel,
  sampleCatalog,
  type ChatProtocol,
  type Model,
} from '@astelume/core-sdk'
import { readPreference, savePreference } from './appearance'

export type QuickTarget = {
  gateway: string | null
  model: string
  protocol: ChatProtocol
  starred?: boolean
}
function valid(t: QuickTarget, gateway: string | null) {
  return (
    t?.gateway === gateway &&
    safePreferenceLabel(t.model) &&
    ['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini'].includes(t.protocol)
  )
}
function saved(gateway: string | null) {
  const list = readPreference<QuickTarget[]>('astelume.quick.choices', [])
  return Array.isArray(list) ? list.filter((t) => valid(t, gateway)) : []
}
// Share only the display ID, protocol and favorite state for the active profile.
export function publishTargets(
  gateway: string | null,
  current: Pick<QuickTarget, 'model' | 'protocol'>,
  stars: string[],
  entries: Map<string, Model>,
  sensitive: (text: string) => boolean,
) {
  const selected = { gateway, model: current.model, protocol: current.protocol }
  if (sensitive(selected.model)) return
  const recent = [
    selected.model,
    ...saved(gateway)
      .filter((t) => !t.starred)
      .map((t) => t.model),
  ].slice(0, 9)
  const choices: QuickTarget[] = []
  for (const id of new Set([current.model, ...stars, ...recent])) {
    const model = entries.get(id)
    if (
      model
        ? !isChatModel(model) || !defaultGroup(modelGroups(model))
        : id !== selected.model || mediaKind(id)
    )
      continue
    const protocol = id === selected.model ? selected.protocol : defaultLane(id, model).protocol
    const entry = { gateway, model: id, protocol, starred: stars.includes(id) }
    if (
      valid(entry, gateway) &&
      !sensitive(id) &&
      reasoningCapability(id, protocol, { protocols: model?.protocols }).supported
    )
      choices.push(entry)
  }
  if (gateway) savePreference('astelume.quick.target', choices[0] ?? null)
  savePreference('astelume.quick.choices', choices)
}

export function quickTargets(gateway: string | null): QuickTarget[] {
  const choices = saved(gateway)
  if (!gateway) {
    for (const m of sampleCatalog.models) {
      if (isChatModel(m) && defaultGroup(modelGroups(m)) && !choices.some((t) => t.model === m.id))
        choices.push({ gateway, model: m.id, protocol: defaultLane(m.id, m).protocol })
    }
  } else if (!choices.length) {
    const fallback = readPreference<QuickTarget | null>('astelume.quick.target', null)
    if (fallback && valid(fallback, gateway)) choices.push(fallback)
  }
  return choices
}

export function quickCapability(target?: QuickTarget) {
  const protocol = target?.protocol ?? 'openai-chat'
  return reasoningCapability(target?.model ?? '', protocol, {
    protocols: [protocol],
    allowExtensions: !!target && (!target.gateway || gatewayExtensionsAllowed(target.gateway)),
  })
}
