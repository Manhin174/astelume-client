// Shared by the blocking first-paint script and React. Keep this module free of UI and SDK imports.
import type { Appearance } from './appearance'

export const APPEARANCE_KEY = 'astelume.appearance.v2'
export const MOTION_KEY = 'astelume.motion'
export const motionQuery = '(prefers-reduced-motion: reduce)'
export const themeKey = 'astelume.theme'
export const consoleTheme = 'newapi:theme:v1:mode'
export const accents = [
  { value: 'cobalt', label: '光学钴蓝' },
  { value: 'pine', label: '松青绿' },
  { value: 'amber', label: '琥珀金' },
  { value: 'slate', label: '曜石青灰' },
] as const
export const opticalThemes = [
  { value: 'daybreak', label: '晴空蓝' },
  { value: 'nebula', label: '暗夜星云' },
  { value: 'parchment', label: '羊皮纸护眼' },
  { value: 'obsidian', label: '极客纯黑' },
] as const

export function readPreference<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}

export function motionMode(value: unknown) {
  if (value === 'full' || value === 'soft' || value === 'minimal') return value
}
export function sharedMotion() {
  try {
    return motionMode(localStorage.getItem(MOTION_KEY))
  } catch {
    return undefined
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
export function sharedMode(theme: Appearance['theme']) {
  if (theme === 'system') return 'system'
  return theme === 'dark' || theme === 'nebula' || theme === 'obsidian' ? 'dark' : 'light'
}
export function initial(): Appearance {
  const prefs = readPreference<Partial<Appearance>>(APPEARANCE_KEY, {})
  const optical = opticalThemes.find((t) => t.value === prefs.theme)?.value
  const shared = sharedTheme()
  return {
    theme:
      optical && (!shared || sharedMode(optical) === shared)
        ? optical
        : (shared ?? (prefs.theme === 'dark' || prefs.theme === 'system' ? prefs.theme : 'light')),
    baseFontSize:
      typeof prefs.baseFontSize === 'number' &&
      Number.isInteger(prefs.baseFontSize * 2) &&
      prefs.baseFontSize >= 13 &&
      prefs.baseFontSize <= 20
        ? prefs.baseFontSize
        : undefined,
    glassBlur:
      typeof prefs.glassBlur === 'number' &&
      Number.isInteger(prefs.glassBlur) &&
      prefs.glassBlur >= 0 &&
      prefs.glassBlur <= 48
        ? prefs.glassBlur
        : undefined,
    accent: accents.find((a) => a.value === prefs.accent)?.value ?? 'cobalt',
    fontSize:
      prefs.fontSize === 'small' || prefs.fontSize === 'large' ? prefs.fontSize : 'standard',
    reducedTransparency: prefs.reducedTransparency === true,
    reasoningNebula: prefs.reasoningNebula !== false,
    motion: sharedMotion() ?? motionMode(prefs.motion) ?? 'full',
    density: prefs.density === 'compact' ? 'compact' : 'comfortable',
  }
}

export function applyAppearance(appearance: Appearance, dark: boolean, reduced: boolean) {
  const root = document.documentElement
  const attributes = {
    theme: appearance.theme === 'system' ? (dark ? 'dark' : 'light') : sharedMode(appearance.theme),
    palette: appearance.theme,
    fineFont: String(appearance.baseFontSize !== undefined),
    motion: reduced ? 'minimal' : appearance.motion,
    reducedTransparency: String(appearance.reducedTransparency),
    density: appearance.density,
    fontSize: appearance.fontSize,
    accent: appearance.accent,
  }
  for (const [key, value] of Object.entries(attributes)) {
    if (root.dataset[key] !== value) root.dataset[key] = value
  }
  root.style.setProperty('--glass-radius', (appearance.glassBlur ?? 24) + 'px')
  if (appearance.baseFontSize) root.style.setProperty('--base-size', appearance.baseFontSize + 'px')
  else root.style.removeProperty('--base-size')
}
