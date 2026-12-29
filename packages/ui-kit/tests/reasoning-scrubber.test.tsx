// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Profiler, useState } from 'react'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { ReasoningScrubber, reasoningLevelName } from '../src'

const levels = ['default', 'low', 'medium', 'high', 'xhigh']
function Fixture() {
  const [value, set] = useState('default')
  return <ReasoningScrubber value={value} onChange={set} levels={levels} />
}
afterEach(cleanup)

it('updates within a detent without re-rendering and skips duplicate clamped CSS writes', () => {
  const rendered = vi.fn()
  render(
    <Profiler id="scrubber" onRender={rendered}>
      <Fixture />
    </Profiler>,
  )
  const slider = screen.getByRole('slider')
  const panel = slider.parentElement!
  const write = vi.spyOn(panel.style, 'setProperty')
  Object.assign(slider, { getBoundingClientRect: () => ({ left: 0, width: 244, height: 44 }) })
  fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 22 })
  rendered.mockClear()
  write.mockClear()
  for (const clientX of [10, 20, 23, 24, 24, 25, 25, 25])
    fireEvent.pointerMove(slider, { pointerId: 1, clientX })
  expect(write.mock.calls.filter(([name]) => name === '--rs-energy')).toHaveLength(3)
  expect(rendered).not.toHaveBeenCalled()
  fireEvent.pointerMove(slider, { pointerId: 1, clientX: 126 })
  expect(rendered).toHaveBeenCalledTimes(1)
  expect(slider).toHaveAttribute('aria-valuenow', '2')
  fireEvent.pointerCancel(slider, { pointerId: 1 })
  expect(slider).toHaveAttribute('aria-valuenow', '0')
  write.mockRestore()
})

it('clips both left-flowing layers inside the fill, with separate snap, aura and bloom timing', () => {
  const css = readFileSync(new FileURL('../src/reasoning-scrubber.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.opt-scrubber-fill\s*\{[^}]*overflow: hidden;[^}]*clip-path: inset\(/)
  expect(css).toMatch(
    /\.opt-scrubber-dust\s*\{[^}]*overflow: hidden;[^}]*mask-image: linear-gradient\(/,
  )
  expect(css).toMatch(
    /\.opt-scrubber-dust::before,\s*\.opt-scrubber-dust::after\s*\{[^}]*rs-left 1\.8s linear infinite/,
  )
  expect(css).toMatch(/\.opt-scrubber-dust::after\s*\{[^}]*rs-left 3\.6s linear infinite/)
  expect(css).toMatch(/translateX\(calc\(-1 \* var\(--rs-tile\)\)\)/)
  expect(css).toContain('--rs-snap: 160ms cubic-bezier(0.22, 1, 0.36, 1)')
  expect(css).toMatch(/\[data-aura='true'\]::before\s*\{\s*opacity: 1/)
  expect(css).toContain('animation: rs-bloom 180ms')
  expect(css).toMatch(/\[data-motion='minimal'\] \.opt-scrubber-dust::before/)
  expect(css).toContain('@media (prefers-reduced-motion: reduce)')
  for (const stop of [
    '#5682ff',
    '#567cf7',
    '#8366f9',
    '#5158d9',
    '#8e48f6',
    '#b569ff',
    '#46297a',
    '#782ef0',
    '#a955f7',
    '#e1b8ff',
  ])
    expect(css).toContain(stop)
})

it('previews continuous energy, captures just one geometry, and commits exactly once on release', () => {
  const change = vi.fn()
  const drag = vi.fn()
  render(
    <ReasoningScrubber value="default" levels={levels} onChange={change} onDraggingChange={drag} />,
  )
  const slider = screen.getByRole('slider')
  const panel = slider.parentElement!
  const bounds = vi.fn(() => ({ left: 20, width: 244, height: 44 }))
  Object.assign(slider, { getBoundingClientRect: bounds })
  expect(panel).toHaveAttribute('data-nebula', 'true')
  expect(panel.querySelector('.opt-scrubber-fill > .opt-scrubber-dust')).toBeInTheDocument()
  expect(panel.querySelectorAll('.opt-scrubber-orbit > i')).toHaveLength(levels.length)
  fireEvent.pointerDown(slider, { pointerId: 9, button: 0, clientX: 42 })
  expect(panel).toHaveAttribute('data-dragging', 'true')
  for (const px of [2.25, 33, 55.5, 122.25, 166, 170, 192]) {
    fireEvent.pointerMove(slider, { pointerId: 9, clientX: 42 + px })
    expect(Number(panel.style.getPropertyValue('--rs-energy'))).toBeCloseTo(px / 200, 4)
    expect(panel).toHaveAttribute('data-aura', String(px >= 170))
  }
  fireEvent.wheel(slider, { deltaY: 1 })
  fireEvent.keyDown(slider, { key: 'Home' })
  expect(change).not.toHaveBeenCalled()
  fireEvent.pointerUp(slider, { pointerId: 9, clientX: 234 })
  fireEvent.lostPointerCapture(slider, { pointerId: 9 })
  expect(bounds).toHaveBeenCalledOnce()
  expect(drag.mock.calls).toEqual([[true], [false]])
  expect(change.mock.calls).toEqual([['xhigh']])
  expect(panel).toHaveAttribute('data-dragging', 'false')
  expect(panel.style.getPropertyValue('--rs-energy')).toBe('')
  const bloom = panel.querySelector('.opt-scrubber-bloom')
  expect(bloom).toBeInTheDocument()
  fireEvent.keyDown(slider, { key: 'Enter' })
  expect(change).toHaveBeenLastCalledWith('default')
  expect(panel.querySelector('.opt-scrubber-bloom')).not.toBe(bloom)
})

it('rolls back lost capture without leaking a preview to the model or the next preset', () => {
  const change = vi.fn()
  const { rerender } = render(<ReasoningScrubber value="high" levels={levels} onChange={change} />)
  const slider = screen.getByRole('slider')
  Object.assign(slider, { getBoundingClientRect: () => ({ left: 0, width: 244, height: 44 }) })
  fireEvent.pointerDown(slider, { pointerId: 6, button: 0, clientX: 12 })
  fireEvent.lostPointerCapture(slider, { pointerId: 6 })
  expect(slider).toHaveAttribute('data-value', 'high')
  fireEvent.pointerDown(slider, { pointerId: 7, button: 0, clientX: 200 })
  rerender(<ReasoningScrubber value="low" levels={['default', 'low']} onChange={change} />)
  fireEvent.pointerUp(slider, { pointerId: 7, clientX: 0 })
  expect(slider).toHaveAttribute('data-value', 'low')
  expect(change).not.toHaveBeenCalled()
})

it('announces a discrete bilingual value and handles keyboard, focus and wheel boundaries', async () => {
  const user = userEvent.setup()
  render(<Fixture />)
  const slider = screen.getByRole('slider', { name: '推理等级' })
  expect(slider).toHaveAttribute('aria-valuemin', '0')
  expect(slider).toHaveAttribute('aria-valuemax', '4')
  expect(slider).toHaveAttribute('aria-valuetext', '默认 Default')
  expect(fireEvent.wheel(slider, { deltaY: -1 })).toBe(true)
  expect(slider).toHaveAttribute('aria-valuenow', '0')
  await user.tab()
  await user.keyboard('{ArrowRight}{ArrowUp}')
  expect(slider).toHaveAttribute('aria-valuetext', '中 Medium')
  expect(fireEvent.wheel(slider, { deltaY: -50 })).toBe(false)
  expect(slider).toHaveAttribute('aria-valuenow', '3')
  expect(fireEvent.wheel(slider, { deltaY: 50, ctrlKey: true })).toBe(true)
  expect(slider).toHaveAttribute('aria-valuenow', '3')
  await user.keyboard('{End}{ArrowRight}')
  expect(slider).toHaveAttribute('aria-valuetext', '极高 Extra High')
  await user.keyboard('{ArrowLeft}{ArrowDown}')
  expect(slider).toHaveAttribute('aria-valuenow', '2')
  await user.keyboard('{Home}{ArrowLeft}')
  expect(slider).toHaveAttribute('aria-valuenow', '0')
})

it('captures a single pointer, snaps to thumb centres and ignores movement after release or cancel', () => {
  render(<Fixture />)
  const slider = screen.getByRole('slider')
  const capture = vi.fn(),
    release = vi.fn()
  Object.assign(slider, {
    setPointerCapture: capture,
    hasPointerCapture: () => true,
    releasePointerCapture: release,
    getBoundingClientRect: () => ({ left: 30, width: 244, height: 44 }),
  })
  fireEvent.pointerDown(slider, { pointerId: 5, button: 0, clientX: 124 })
  expect(capture).toHaveBeenCalledWith(5)
  expect(slider).toHaveFocus()
  expect(slider).toHaveAttribute('data-value', 'low')
  fireEvent.pointerMove(slider, { pointerId: 6, clientX: 260 })
  expect(slider).toHaveAttribute('data-value', 'low')
  fireEvent.pointerMove(slider, { pointerId: 5, clientX: 130 })
  expect(slider).toHaveAttribute('data-value', 'medium')
  fireEvent.pointerMove(slider, { pointerId: 5, clientX: 401 })
  expect(slider).toHaveAttribute('data-value', 'xhigh')
  fireEvent.pointerUp(slider, { pointerId: 5, clientX: 401 })
  expect(release).toHaveBeenCalledWith(5)
  fireEvent.pointerMove(slider, { pointerId: 5, clientX: 36 })
  expect(slider).toHaveAttribute('data-value', 'xhigh')
  fireEvent.pointerDown(slider, { pointerId: 8, button: 0, clientX: 36 })
  fireEvent.pointerCancel(slider, { pointerId: 8 })
  fireEvent.pointerMove(slider, { pointerId: 8, clientX: 244 })
  expect(slider).toHaveAttribute('data-value', 'xhigh')
})

it('adapts to checked levels and handles a single disabled stop, compact mode and an extension', () => {
  const change = vi.fn()
  const { rerender } = render(
    <ReasoningScrubber levels={['default']} value="default" onChange={change} />,
  )
  const slider = screen.getByRole('slider')
  expect(slider).toHaveAttribute('aria-disabled', 'true')
  fireEvent.keyDown(slider, { key: 'End' })
  expect(change).not.toHaveBeenCalled()
  rerender(
    <ReasoningScrubber
      levels={['default', 'ultra']}
      value="ultra"
      extension
      nebula
      compact
      onChange={change}
    />,
  )
  expect(slider).toHaveAttribute('aria-valuemax', '1')
  expect(slider).toHaveAttribute('aria-valuetext', 'Ultra · 网关扩展')
  expect(slider.parentElement).toHaveAttribute('data-nebula', 'true')
  expect(slider.parentElement).toHaveAttribute('data-compact', 'true')
  expect(reasoningLevelName('minimal')).toBe('最低 Minimal')
  expect(reasoningLevelName('off')).toBe('关闭 Off')
  expect(reasoningLevelName('max')).toBe('最高 Max')
  expect(reasoningLevelName('constructor')).toBe('constructor')
})
