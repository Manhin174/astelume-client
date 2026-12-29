// @vitest-environment jsdom
import { renderHook, act, cleanup } from '@testing-library/react'
import { afterEach, it, expect } from 'vitest'
import { portableData } from '@astelume/core-sdk'
import { useAppearance } from '../src/appearance'
afterEach(() => {
  cleanup()
  localStorage.clear()
})
it.each(['daybreak', 'parchment', 'nebula', 'obsidian'] as const)(
  'remembers %s and syncs only validated presentation values',
  (theme) => {
    const first = renderHook(useAppearance)
    act(() => {
      first.result.current.update({ theme, baseFontSize: 16.5, glassBlur: 12 })
    })
    first.unmount()
    const second = renderHook(useAppearance)
    const root = document.documentElement
    expect(root.dataset.theme).toBe(['daybreak', 'parchment'].includes(theme) ? 'light' : 'dark')
    expect(root.dataset.palette).toBe(theme)
    expect(root.style.getPropertyValue('--glass-radius')).toBe('12px')
    expect(root.style.getPropertyValue('--base-size')).toBe('16.5px')
    const prefs = second.result.current.appearance
    expect(portableData('appearance', prefs)).toMatchObject({
      theme,
      glassBlur: 12,
      baseFontSize: 16.5,
    })
    for (const patch of [
      { theme: 'unknown' },
      { glassBlur: 500 },
      { glassBlur: -1 },
      { baseFontSize: 200 },
      { baseFontSize: '14px' },
    ])
      expect(() => portableData('appearance', { ...prefs, ...patch })).toThrow()
    act(() => {
      second.result.current.update({
        fontSize: 'small',
        baseFontSize: undefined,
        reducedTransparency: true,
      })
    })
    expect(root.style.getPropertyValue('--base-size')).toBe('')
    expect(root.dataset.reducedTransparency).toBe('true')
  },
)
