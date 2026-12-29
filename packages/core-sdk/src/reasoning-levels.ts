import type { ReasoningCapability } from './reasoning'
import type { ReasoningIntent } from './types'
import { safePreferenceLabel } from './security'

export const reasoningLevels = [
  'off',
  'default',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const

export type ReasoningPreset = {
  unlocked: boolean
  enabled: string[]
  custom: string[]
}

export function safeReasoningWord(value: unknown): value is string {
  return (
    safePreferenceLabel(value, 32) &&
    /^[a-z][a-z0-9_.-]*$/i.test(value) &&
    !/^(?:default|persistent|budget|adaptive|constructor|prototype|bearer|api[-_]?key|secret|token|password)$/i.test(
      value,
    ) &&
    !/^[a-f0-9]{32}$/i.test(value)
  )
}

export function standardLevels(cap: ReasoningCapability) {
  return [...(cap.off ? ['off'] : []), 'default', ...cap.efforts]
}

export function availableLevels(cap: ReasoningCapability, preset: ReasoningPreset) {
  if (!preset.unlocked || !cap.customField) return standardLevels(cap)
  const enabled = [...reasoningLevels, ...preset.custom.filter(safeReasoningWord)].filter((value) =>
    preset.enabled.includes(value),
  )
  return enabled.length ? enabled : ['default']
}

export function reasoningValue(intent: ReasoningIntent): string {
  switch (intent.mode) {
    case 'adaptive':
    case 'effort':
      return intent.effort ?? 'default'
    case 'custom':
      return intent.value
    default:
      return intent.mode
  }
}

/** A remembered level names a position, never a protocol field. Rebind it on each switch. */
export function levelIntent(
  cap: ReasoningCapability,
  value: string,
  preset: ReasoningPreset,
): ReasoningIntent {
  const levels = availableLevels(cap, preset)
  const next = levels.includes(value) ? value : levels.includes('default') ? 'default' : levels[0]!
  if (next === 'default') return { mode: 'default' }
  if (next === 'off' && cap.off) return { mode: 'off' }
  if (cap.efforts.includes(next))
    return { mode: cap.adaptive ? 'adaptive' : 'effort', effort: next }
  if (preset.unlocked && cap.customField && safeReasoningWord(next))
    return { mode: 'custom', field: cap.customField, value: next }
  return { mode: 'default' }
}

/** Revalidate an editable historical route without changing the recorded request. */
export function restoreReasoningIntent(
  cap: ReasoningCapability,
  intent: ReasoningIntent,
  preset: ReasoningPreset,
): ReasoningIntent {
  if (
    intent.mode === 'budget' &&
    cap.budget &&
    Number.isSafeInteger(intent.tokens) &&
    intent.tokens >= 1024 &&
    intent.tokens <= cap.maxBudget
  )
    return intent
  if (
    intent.mode === 'adaptive' &&
    !intent.effort &&
    cap.adaptive &&
    availableLevels(cap, preset).includes('default')
  )
    return intent
  const value = reasoningValue(intent)
  const rebound = levelIntent(cap, value, preset)
  if (intent.mode !== rebound.mode || value !== reasoningValue(rebound)) return rebound
  if (intent.mode === 'custom' && intent.field !== cap.customField) return rebound
  return intent
}
