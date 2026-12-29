// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useAppearance, accents } from '../src/appearance'
import { QuickMarkdown } from '../src/QuickMarkdown'
afterEach(() => {
  cleanup()
  localStorage.clear()
})
it('reads the gateway theme, follows cross-tab changes, and persists the new optical palette', () => {
  localStorage.setItem('newapi:theme:v1:mode', 'dark')
  const view = renderHook(() => useAppearance())
  const root = document.documentElement.dataset
  expect(root.theme).toBe('dark')
  act(() => {
    view.result.current.update({
      theme: 'light',
      density: 'compact',
      fontSize: 'large',
      accent: 'pine',
    })
  })
  expect(root).toMatchObject({
    theme: 'light',
    density: 'compact',
    fontSize: 'large',
    accent: 'pine',
  })
  expect(localStorage.getItem('astelume.theme')).toBe('light')
  for (const a of accents) {
    act(() => {
      view.result.current.update({ accent: a.value })
    })
    expect(root.accent).toBe(a.value)
  }
  localStorage.setItem('astelume.theme', 'dark')
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'astelume.theme', newValue: 'dark' }))
  })
  expect(root.theme).toBe('dark')
  view.unmount()
  const second = renderHook(() => useAppearance())
  expect(root).toMatchObject({
    theme: 'dark',
    fontSize: 'large',
    density: 'compact',
    accent: 'slate',
  })
  act(() => {
    second.result.current.update({ theme: 'system' })
  })
  expect(localStorage.getItem('astelume.theme')).toBeNull()
  expect(localStorage.getItem('newapi:theme:v1:mode')).toBe('system')
})
it('touches only the changed root attribute when changing the accent', () => {
  const view = renderHook(() => useAppearance())
  const changes = new MutationObserver(() => {})
  changes.observe(document.documentElement, { attributes: true })
  act(() => {
    view.result.current.update({ accent: 'amber' })
  })
  expect(changes.takeRecords().map((event) => event.attributeName)).toEqual(['data-accent'])
  act(() => {
    view.result.current.update({ accent: 'amber' })
  })
  expect(changes.takeRecords()).toHaveLength(0)
  changes.disconnect()
})
it('renders local-only Quick Ask markdown and highlighted copyable code', async () => {
  const { container } = render(
    <QuickMarkdown
      text={
        '# 回答\n- **要点**\n- 运行 \x60run\x60\n\x60\x60\x60js\nconst x=1\n\x60\x60\x60\n<img src=x onerror=bad>\n![x](https://example.test)'
      }
    />,
  )
  expect(screen.getByRole('heading')).toHaveTextContent('回答')
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(container.querySelector('strong')).toHaveTextContent('要点')
  await waitFor(() => expect(container.querySelector('.syntax-keyword')).toHaveTextContent('const'))
  expect(screen.getByRole('button', { name: '复制代码' })).toBeVisible()
  expect(container.querySelector('img,script,a')).toBeNull()
})
