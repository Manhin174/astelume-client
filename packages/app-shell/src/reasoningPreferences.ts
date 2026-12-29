import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  levelIntent,
  reasoningLevels,
  reasoningValue,
  safePreferenceLabel,
  safeReasoningWord,
  type ReasoningCapability,
  type ReasoningIntent,
  type ReasoningPreset,
} from '@astelume/core-sdk'
import { readPreference, savePreference } from './appearance'

export const reasoningMemoryKey = 'astelume.reasoning.memory.v1'
const locked: ReasoningPreset = { unlocked: false, enabled: [], custom: [] }
const builtin = (v: string) => reasoningLevels.some((level) => level === v.toLowerCase())
const validTokens = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 1024 && n <= 32768 - 2048

export function parseReasoningPreset(raw: unknown): ReasoningPreset {
  const preset = raw as Partial<ReasoningPreset> | null
  if (!Array.isArray(preset?.custom) || !Array.isArray(preset.enabled)) return locked
  const custom = [...new Set(preset.custom.filter((v) => safeReasoningWord(v) && !builtin(v)))]
  const enabled = [...reasoningLevels, ...custom].filter((value) => preset.enabled!.includes(value))
  return enabled.length ? { unlocked: preset.unlocked === true, enabled, custom } : locked
}

function readMap<T>(key: string, parse: (value: unknown) => T | undefined) {
  const raw = readPreference<unknown>(key, null)
  const out: Record<string, T> = Object.create(null)
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      if (!safePreferenceLabel(id)) continue
      const validated = parse(value)
      if (validated !== undefined) out[id] = validated
    }
  }
  return out
}
function memory() {
  return readMap(reasoningMemoryKey, (v) =>
    validTokens(v) || v === 'default' || safeReasoningWord(v) ? v : undefined,
  )
}

export function useReasoningPreferences(scope: string, sensitive?: (input: string) => boolean) {
  // A gateway extension is an opt-in for this gateway AND model, never for another route.
  const presetKey = 'astelume.reasoning.ccs.v1.' + encodeURIComponent(scope)
  const [version, update] = useState(0)
  const refresh = useCallback(() => update((current) => current + 1), [])
  const prefs = useMemo(
    () => ({
      presets: readMap(presetKey, parseReasoningPreset),
      memory: memory(),
    }),
    [presetKey, version],
  )
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (!e.key || e.key === reasoningMemoryKey || e.key === presetKey) refresh()
    }
    window.addEventListener('storage', sync)
    window.addEventListener('astelume:preferences', refresh)
    return () => {
      window.removeEventListener('astelume:preferences', refresh)
      window.removeEventListener('storage', sync)
    }
  }, [presetKey, refresh])
  const preset = useCallback((id: string) => prefs.presets[id] ?? locked, [prefs])
  function restore(id: string, cap: ReasoningCapability): ReasoningIntent {
    const level = prefs.memory[id]
    if (validTokens(level) && cap.budget && level <= cap.maxBudget)
      return { mode: 'budget', tokens: level }
    return levelIntent(cap, typeof level === 'string' ? level : 'default', preset(id))
  }
  function save(key: string, data: unknown) {
    if (sensitive?.(key + JSON.stringify(data)) || !savePreference(key, data)) return false
    refresh()
    return true
  }
  function remember(id: string, intent: ReasoningIntent) {
    if (!safePreferenceLabel(id)) return false
    const value = intent.mode === 'budget' ? intent.tokens : reasoningValue(intent)
    if (!validTokens(value) && value !== 'default' && !safeReasoningWord(value)) return false
    return save(reasoningMemoryKey, { ...memory(), [id]: value })
  }
  function configure(id: string, next: ReasoningPreset) {
    if (!safePreferenceLabel(id)) return false
    return save(presetKey, {
      ...readMap(presetKey, parseReasoningPreset),
      [id]: parseReasoningPreset(next),
    })
  }
  return { refresh, preset, restore, remember, configure }
}
