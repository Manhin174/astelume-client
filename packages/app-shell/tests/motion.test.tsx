// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { portableData } from '@astelume/core-sdk'
import { APPEARANCE_KEY, MOTION_KEY, useAppearance } from '../src/appearance'
import { applyAppearance, initial, motionQuery } from '../src/appearance-state'

const root = document.documentElement
const stored = () => JSON.parse(localStorage.getItem(APPEARANCE_KEY) ?? '{}')

function remote(value: string | null, area: Storage = localStorage) {
  if (value === null) area.removeItem(MOTION_KEY)
  else area.setItem(MOTION_KEY, value)
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: MOTION_KEY, newValue: value, storageArea: area }),
    )
  })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  delete root.dataset.motion
})

it.each([
  ['fluid', 'full'],
  ['full', 'full'],
  ['soft', 'soft'],
  ['minimal', 'minimal'],
])('keeps first paint and React aligned while migrating %s to the shared %s value', (old, mode) => {
  localStorage.setItem(
    APPEARANCE_KEY,
    JSON.stringify({ motion: old, accent: 'pine', glassBlur: 17 }),
  )
  applyAppearance(initial(), false, false)
  expect(root.dataset.motion).toBe(mode)
  const { result } = renderHook(useAppearance)
  expect(result.current.appearance.motion).toBe(mode)
  expect(root.dataset.motion).toBe(mode)
  expect(localStorage.getItem(MOTION_KEY)).toBe(mode)
  expect(stored()).toEqual({ motion: mode, accent: 'pine', glassBlur: 17 })
})

it('honors the shared preference in both directions, ignoring invalid, stale and session-only events', () => {
  localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ motion: 'minimal', theme: 'nebula' }))
  localStorage.setItem(MOTION_KEY, 'soft')
  const { result } = renderHook(useAppearance)
  expect(root.dataset.motion).toBe('soft')
  expect(stored()).toEqual({ motion: 'soft', theme: 'nebula' })
  act(() => {
    result.current.update({ motion: 'full', accent: 'amber' })
  })
  expect(localStorage.getItem(MOTION_KEY)).toBe('full')
  expect(stored()).toMatchObject({ motion: 'full', theme: 'nebula', accent: 'amber' })
  remote('minimal')
  remote('soft', sessionStorage)
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: MOTION_KEY, newValue: 'full', storageArea: localStorage }),
    )
  })
  expect(root.dataset.motion).toBe('minimal')
  expect(stored()).toMatchObject({ motion: 'minimal', theme: 'nebula', accent: 'amber' })
  remote('unrecognized')
  expect(result.current.appearance.motion).toBe('minimal')
  remote(null)
  expect(root.dataset.motion).toBe('full')
  expect(stored().motion).toBe('full')
  localStorage.clear()
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })
  expect(result.current.appearance.theme).toBe('light')
  expect(result.current.appearance.accent).toBe('cobalt')
})

it('overrides only the effective setting on system changes and restores even a newly saved choice', () => {
  const reduce = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', (q: string) => (q === motionQuery ? reduce : { matches: false }))
  localStorage.setItem(MOTION_KEY, 'soft')
  applyAppearance(initial(), false, true)
  expect(root.dataset.motion).toBe('minimal')
  const { result, unmount } = renderHook(useAppearance)
  expect(result.current.reducedMotion).toBe(true)
  expect(result.current.appearance.motion).toBe('soft')
  act(() => {
    result.current.update({ motion: 'full' })
  })
  expect(root.dataset.motion).toBe('minimal')
  expect(localStorage.getItem(MOTION_KEY)).toBe('full')
  remote('soft')
  expect(root.dataset.motion).toBe('minimal')
  reduce.matches = false
  act(() => {
    reduce.dispatchEvent(new Event('change'))
  })
  expect(result.current.reducedMotion).toBe(false)
  expect(root.dataset.motion).toBe('soft')
  expect(stored().motion).toBe('soft')
  unmount()
  reduce.matches = true
  reduce.dispatchEvent(new Event('change'))
  expect(root.dataset.motion).toBe('soft')
})

it('uses the default in memory on a fresh or storage-blocked client', () => {
  const { unmount } = renderHook(useAppearance)
  expect(localStorage.length).toBe(0)
  unmount()
  const block = () => {
    throw new DOMException('blocked', 'SecurityError')
  }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(block)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(block)
  const { result } = renderHook(useAppearance)
  expect(root.dataset.motion).toBe('full')
  act(() => {
    expect(result.current.update({ motion: 'soft' })).toBe(false)
  })
  expect(root.dataset.motion).toBe('soft')
})

it('validates new and legacy vault values without rewriting the serialized legacy record', () => {
  const prefs = { theme: 'daybreak', density: 'compact', reducedTransparency: false }
  for (const motion of ['fluid', 'full', 'soft', 'minimal']) {
    expect(portableData('appearance', { ...prefs, motion })).toEqual({ ...prefs, motion })
  }
  expect(() => portableData('appearance', { ...prefs, motion: 'bouncy' })).toThrow()
  const { result } = renderHook(useAppearance)
  act(() => {
    result.current.update({ motion: 'fluid' })
  })
  expect(result.current.appearance.motion).toBe('full')
  expect(localStorage.getItem(MOTION_KEY)).toBe('full')
})
