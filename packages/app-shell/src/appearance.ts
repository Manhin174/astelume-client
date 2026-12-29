import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { redactCredentials } from '@astelume/core-sdk'
import {
  APPEARANCE_KEY,
  MOTION_KEY,
  applyAppearance,
  accents,
  consoleTheme,
  initial,
  motionMode,
  motionQuery,
  opticalThemes,
  readPreference,
  sharedMode,
  sharedMotion,
  themeKey,
} from './appearance-state'
export { APPEARANCE_KEY, MOTION_KEY, accents, opticalThemes, readPreference }

export const AppearanceContext = createContext<ReturnType<typeof useAppearance> | null>(null)
export function useAppearanceSettings() {
  const settings = useContext(AppearanceContext)
  if (!settings) throw new Error('Missing appearance provider')
  return settings
}
export interface Appearance {
  fontSize: 'small' | 'standard' | 'large'
  accent: (typeof accents)[number]['value']
  theme: 'light' | 'dark' | 'system' | (typeof opticalThemes)[number]['value']
  baseFontSize?: number
  glassBlur?: number
  reducedTransparency: boolean
  reasoningNebula: boolean
  motion: 'full' | 'soft' | 'minimal'
  density: 'compact' | 'standard' | 'comfortable'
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

// Mirror just this preference. A motion change in another tab must not clobber
// unrelated edits or replace the stored preference with the OS override.
function mirrorMotion(motion: Appearance['motion']) {
  const prefs = readPreference<Partial<Appearance>>(APPEARANCE_KEY, {})
  if (prefs.motion !== motion) savePreference(APPEARANCE_KEY, { ...prefs, motion })
}

export function useAppearance() {
  const [appearance, setAppearance] = useState(initial)
  const lastColors = useRef('')
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia?.(motionQuery).matches ?? false,
  )
  useLayoutEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const reduce = window.matchMedia?.(motionQuery)
    function change() {
      const reduced = reduce?.matches ?? false
      setReducedMotion(reduced)
      applyAppearance(appearance, media?.matches ?? false, reduced)
      const root = document.documentElement
      const colors = [root.dataset.theme, appearance.theme, appearance.accent].join('/')
      if (colors === lastColors.current) return
      lastColors.current = colors
      const color = document.querySelector('meta[name="theme-color"]')
      if (color) {
        const canvas = getComputedStyle(root).getPropertyValue('--opt-canvas').trim()
        if (canvas && color.getAttribute('content') !== canvas)
          color.setAttribute('content', canvas)
      }
    }
    change()
    media?.addEventListener?.('change', change)
    reduce?.addEventListener?.('change', change)
    return () => {
      media?.removeEventListener?.('change', change)
      reduce?.removeEventListener?.('change', change)
    }
  }, [appearance])
  useEffect(() => {
    // Migrate existing profiles without writing defaults on an unconfigured client.
    const old = readPreference<{ motion?: string }>(APPEARANCE_KEY, {}).motion
    const shared = sharedMotion()
    if (shared) mirrorMotion(shared)
    else if (old === 'fluid' || motionMode(old)) {
      const motion = motionMode(old) ?? 'full'
      try {
        localStorage.setItem(MOTION_KEY, motion)
        mirrorMotion(motion)
      } catch {
        // Read-only storage still supports in-memory settings.
      }
    }
    const sync = (event: StorageEvent) => {
      if (event.storageArea) {
        try {
          if (event.storageArea !== localStorage) return
          // A newer write in this tab can overtake a queued notification.
          if (event.key === MOTION_KEY && event.newValue !== localStorage.getItem(MOTION_KEY))
            return
        } catch {
          return
        }
      }
      if (event.key === MOTION_KEY) {
        const motion = event.newValue === null ? 'full' : motionMode(event.newValue)
        if (!motion) return
        setAppearance((prev) => (prev.motion === motion ? prev : { ...prev, motion }))
        mirrorMotion(motion)
      } else if (event.key === themeKey)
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
  // Keep legacy vault records byte-compatible until verification has finished.
  function update(
    next: Omit<Partial<Appearance>, 'motion'> & { motion?: Appearance['motion'] | 'fluid' },
  ) {
    const settings = {
      ...appearance,
      ...next,
      motion:
        next.motion === 'fluid' ? 'full' : (next.motion ?? sharedMotion() ?? appearance.motion),
    }
    if (settings.density === 'standard') settings.density = 'comfortable'
    setAppearance(settings)
    try {
      if (next.motion || !sharedMotion()) localStorage.setItem(MOTION_KEY, settings.motion)
      if (next.theme) {
        localStorage.setItem(consoleTheme, sharedMode(next.theme))
        if (next.theme === 'system') localStorage.removeItem(themeKey)
        else localStorage.setItem(themeKey, sharedMode(next.theme))
      }
    } catch {
      return false
    }
    return savePreference(APPEARANCE_KEY, settings)
  }
  return { appearance, reducedMotion, update }
}
