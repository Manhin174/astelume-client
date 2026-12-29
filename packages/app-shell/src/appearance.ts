import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react'
import { redactCredentials } from '@astelume/core-sdk'
export const APPEARANCE_KEY = 'astelume.appearance.v2'
export const AppearanceContext = createContext<ReturnType<typeof useAppearance> | null>(null)
export function useAppearanceSettings() {
  const settings = useContext(AppearanceContext)
  if (!settings) throw new Error('Missing appearance provider')
  return settings
}
const themeKey = 'astelume.theme'
const consoleTheme = 'newapi:theme:v1:mode'
export const accents = [
  { value: 'cobalt', label: '光学钴蓝' },
  { value: 'pine', label: '松青绿' },
  { value: 'amber', label: '琥珀金' },
  { value: 'slate', label: '曜石青灰' },
] as const
export interface Appearance {
  fontSize: 'small' | 'standard' | 'large'
  accent: (typeof accents)[number]['value']
  theme: 'light' | 'dark' | 'system'
  reducedTransparency: boolean
  reasoningNebula: boolean
  motion: 'fluid' | 'minimal'
  density: 'compact' | 'standard' | 'comfortable'
}
export function readPreference<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function savePreference<T>(key: string, value: T) {
  try {
    const data = JSON.stringify(value)
    if (redactCredentials(key) !== key || redactCredentials(data) !== data) return false
    localStorage.setItem(key, data)
    return true
  } catch {
    return false
  }
}
function sharedTheme() {
  try {
    for (const key of [themeKey, consoleTheme]) {
      const mode = localStorage.getItem(key)
      if (mode === 'dark' || mode === 'light' || mode === 'system') return mode
    }
  } catch {
    /* local preferences may be unavailable */
  }
}
function initial(): Appearance {
  const prefs = readPreference<Partial<Appearance>>(APPEARANCE_KEY, {})
  return {
    theme:
      sharedTheme() ?? (prefs.theme === 'dark' || prefs.theme === 'system' ? prefs.theme : 'light'),
    accent: accents.find((a) => a.value === prefs.accent)?.value ?? 'cobalt',
    fontSize:
      prefs.fontSize === 'small' || prefs.fontSize === 'large' ? prefs.fontSize : 'standard',
    reducedTransparency: prefs.reducedTransparency === true,
    reasoningNebula: prefs.reasoningNebula !== false,
    motion: prefs.motion === 'minimal' ? 'minimal' : 'fluid',
    density: prefs.density === 'compact' ? 'compact' : 'comfortable',
  }
}
export function useAppearance() {
  const [appearance, setAppearance] = useState(initial)
  useLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    function change() {
      const theme =
        appearance.theme === 'system' ? (media?.matches ? 'dark' : 'light') : appearance.theme
      const attributes = {
        theme,
        motion: reducedMotion?.matches ? 'minimal' : appearance.motion,
        reducedTransparency: String(appearance.reducedTransparency),
        density: appearance.density,
        fontSize: appearance.fontSize,
        accent: appearance.accent,
      }
      const color = document.querySelector('meta[name="theme-color"]')
      const refreshColor =
        !root.dataset.accent ||
        root.dataset.theme !== theme ||
        root.dataset.accent !== appearance.accent
      for (const [key, value] of Object.entries(attributes)) {
        if (root.dataset[key] !== value) root.dataset[key] = value
      }
      if (color && refreshColor)
        color.setAttribute(
          'content',
          getComputedStyle(root).getPropertyValue('--opt-canvas').trim(),
        )
    }
    change()
    media?.addEventListener?.('change', change)
    reducedMotion?.addEventListener?.('change', change)
    return () => {
      media?.removeEventListener?.('change', change)
      reducedMotion?.removeEventListener?.('change', change)
    }
  }, [appearance])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === themeKey)
        setAppearance((prev) => ({
          ...prev,
          theme:
            event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system',
        }))
      else if (event.key === null || event.key === consoleTheme || event.key === APPEARANCE_KEY)
        setAppearance(initial())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  function update(next: Partial<Appearance>) {
    const settings = { ...appearance, ...next }
    if (settings.density === 'standard') settings.density = 'comfortable'
    setAppearance(settings)
    try {
      if (next.theme) {
        localStorage.setItem(consoleTheme, next.theme)
        if (next.theme === 'system') localStorage.removeItem(themeKey)
        else localStorage.setItem(themeKey, next.theme)
      }
    } catch {
      return false
    }
    return savePreference(APPEARANCE_KEY, settings)
  }
  return { appearance, update }
}
