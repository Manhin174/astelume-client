// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  OpticalSlider,
  ReasoningScrubber,
  SegmentedPill,
  ToastQueue,
  bindOpticalEffects,
  useToastQueue,
} from '../src'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete document.documentElement.dataset.motion
})

it('aligns a single measured capsule to the active control even when a label reflows', () => {
  let remeasure!: () => void
  const disconnect = vi.fn()
  const observe = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        remeasure = cb
      }
      observe = observe
      disconnect = disconnect
    },
  )
  const options = [
    { value: 'full', label: '饱满' },
    { value: 'soft', label: '柔和' },
    { value: 'minimal', label: '极简', disabled: true },
  ]
  function Test() {
    const [mode, setMode] = useState('full')
    return <SegmentedPill value={mode} options={[...options]} label="动效强度" onChange={setMode} />
  }
  const { rerender, unmount } = render(<Test />)
  const group = screen.getByRole('group', { name: '动效强度' })
  const full = screen.getByRole('button', { name: '饱满', pressed: true })
  const soft = screen.getByRole('button', { name: '柔和', pressed: false })
  expect(group).not.toHaveAttribute('data-measured')
  rerender(<Test />)
  expect(disconnect).not.toHaveBeenCalled()
  expect(observe).toHaveBeenCalledTimes(4)
  const measure = (node: HTMLElement, x: number, y: number, w: number, h: number) => {
    Object.defineProperties(
      node,
      Object.fromEntries(
        Object.entries({ offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h }).map(
          ([k, value]) => [k, { configurable: true, value }],
        ),
      ),
    )
  }
  const rect = () => ['x', 'y', 'w', 'h'].map((key) => group.style.getPropertyValue('--seg-' + key))
  measure(full, 4, 4, 88, 40)
  measure(soft, 94, 4, 76, 40)
  remeasure()
  expect(group).toHaveAttribute('data-measured', 'true')
  expect(rect()).toEqual(['4px', '4px', '88px', '40px'])
  fireEvent.click(soft)
  expect(soft).toHaveAttribute('aria-pressed', 'true')
  expect(full).toHaveAttribute('aria-pressed', 'false')
  expect(rect()).toEqual(['94px', '4px', '76px', '40px'])
  measure(soft, 4, 50, 113, 44)
  remeasure()
  expect(rect()).toEqual(['4px', '50px', '113px', '44px'])
  fireEvent.click(screen.getByRole('button', { name: '极简' }))
  expect(soft).toHaveAttribute('aria-pressed', 'true')
  measure(soft, 0, 0, 0, 0)
  remeasure()
  expect(group).not.toHaveAttribute('data-measured')
  disconnect.mockClear()
  unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('keeps exactly one lit detent and one bilingual label for every stardust level', () => {
  const levels = ['off', 'default', 'minimal', 'low', 'medium', 'high', 'xhigh']
  const names = [
    '关闭 Off',
    '默认 Default',
    '最低 Minimal',
    '低 Low',
    '中 Medium',
    '高 High',
    '极高 Extra High',
  ]
  function Test() {
    const [level, set] = useState('off')
    return <ReasoningScrubber value={level} onChange={set} levels={levels} />
  }
  render(<Test />)
  const slider = screen.getByRole('slider', { name: '推理等级' })
  const panel = slider.parentElement!
  for (const [i, level] of levels.entries()) {
    if (i) fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(slider).toHaveAttribute('aria-valuetext', names[i])
    expect(slider).toHaveAttribute('data-value', level)
    expect(panel.querySelector('.opt-scrubber-label')?.textContent).toBe(names[i])
    expect(slider.querySelectorAll('[data-passed=true]')).toHaveLength(i)
    expect(slider.querySelectorAll('[data-snap=true]')).toHaveLength(1)
    expect(slider.querySelectorAll('[data-snap]')[i]).toHaveAttribute('data-snap', 'true')
  }
  const capture = vi.fn()
  const release = vi.fn()
  Object.assign(slider, {
    getBoundingClientRect: () => ({ left: 0, width: 344, height: 44 }),
    setPointerCapture: capture,
    hasPointerCapture: () => true,
    releasePointerCapture: release,
  })
  fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 72 })
  fireEvent.pointerDown(slider, { pointerId: 2, button: 0, clientX: 300 })
  fireEvent.pointerUp(slider, { pointerId: 2, clientX: 300 })
  expect(slider).toHaveAttribute('data-value', 'default')
  expect(capture.mock.calls).toEqual([[1]])
  fireEvent.pointerCancel(slider, { pointerId: 1 })
  expect(release.mock.calls).toEqual([[1]])
  expect(slider).toHaveAttribute('data-value', 'xhigh')
  expect(panel).toHaveAttribute('data-dragging', 'false')
})

it('highlights real slider steps, ignores other fingers, and releases capture when cancelled', () => {
  function Test() {
    const [value, set] = useState(13)
    return (
      <OpticalSlider
        value={value}
        onChange={set}
        min={13}
        max={20}
        step={0.5}
        ticks={[9, 13, 14, 16.5, 20, 23]}
        aria-label="字号"
      />
    )
  }
  render(<Test />)
  const slider = screen.getByRole('slider')
  const release = vi.fn()
  Object.assign(slider, {
    getBoundingClientRect: () => ({ left: 0, width: 140 }),
    setPointerCapture: vi.fn(),
    hasPointerCapture: () => true,
    releasePointerCapture: release,
  })
  fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 71 })
  expect(slider).toHaveAttribute('aria-valuenow', '16.5')
  expect(slider.querySelectorAll('i')).toHaveLength(4)
  expect(slider.querySelector('i[data-active=true]')).toBe(slider.querySelectorAll('i')[2])
  fireEvent.pointerDown(slider, { button: 0, pointerId: 2, clientX: 0 })
  fireEvent.pointerCancel(slider, { pointerId: 2 })
  expect(slider).toHaveAttribute('data-dragging', 'true')
  fireEvent.pointerCancel(slider, { pointerId: 1 })
  expect(slider).not.toHaveAttribute('data-dragging')
  expect(release.mock.calls).toEqual([[1]])
  fireEvent.pointerMove(slider, { pointerId: 1, clientX: 120 })
  expect(slider).toHaveAttribute('aria-valuenow', '16.5')
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(slider).toHaveAttribute('aria-valuenow', '17')
  expect(slider.querySelector('i[data-active=true]')).toBeNull()
})

it('stacks toasts with independent progress that pauses for hover or keyboard focus', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useToastQueue)
  const dismiss = vi.fn()
  act(() => {
    result.current.notify('保存成功', {
      duration: 1500,
      onDismiss: dismiss,
      action: { label: '撤销', run: vi.fn() },
    })
    result.current.notify('已复制', { duration: 500 })
  })
  const { rerender } = render(<ToastQueue {...result.current} />)
  expect(screen.getAllByRole('status')).toHaveLength(2)
  const toast = screen.getByText('保存成功').parentElement!
  const progress = toast.querySelector<HTMLElement>('.opt-toast-progress')!
  expect(progress).toHaveAttribute('aria-hidden', 'true')
  expect(progress.style.animationDuration).toBe('1500ms')
  act(() => {
    vi.advanceTimersByTime(300)
  })
  fireEvent.mouseEnter(toast)
  fireEvent.focus(screen.getByText('撤销'))
  fireEvent.mouseLeave(toast)
  expect(toast).toHaveAttribute('data-paused', 'true')
  act(() => {
    vi.advanceTimersByTime(3000)
  })
  rerender(<ToastQueue {...result.current} />)
  expect(screen.getAllByRole('status')).toHaveLength(1)
  expect(dismiss).not.toHaveBeenCalled()
  fireEvent.blur(screen.getByText('撤销'))
  expect(toast).toHaveAttribute('data-paused', 'false')
  act(() => {
    vi.advanceTimersByTime(1199)
  })
  expect(dismiss).not.toHaveBeenCalled()
  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(dismiss).toHaveBeenCalledOnce()
})

it('batches fine pointer highlights once per frame and detaches completely on reduced or minimal motion', async () => {
  const fine = Object.assign(new EventTarget(), { matches: true })
  const reduce = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', (q: string) => (q === '(pointer: fine)' ? fine : reduce))
  let paint!: FrameRequestCallback
  const next = vi.fn((cb: FrameRequestCallback) => {
    paint = cb
    return 1
  })
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', next)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const { container } = render(
    <div className="opt-spotlight">
      <button>卡片</button>
    </div>,
  )
  const target = screen.getByRole('button')
  const card = target.parentElement!
  const listen = vi.spyOn(container, 'addEventListener')
  const bounds = vi.fn(() => ({ width: 200, height: 100, left: 0, top: 0 }))
  Object.assign(card, { getBoundingClientRect: bounds })
  const mode = async (value: string) => {
    document.documentElement.dataset.motion = value
    await Promise.resolve()
  }
  await mode('minimal')
  const dispose = bindOpticalEffects(container)
  const move = (x: number, pointerType = 'mouse') =>
    fireEvent.pointerMove(target, { clientX: x, clientY: 25, pointerType })
  move(50)
  expect(listen).not.toHaveBeenCalled()
  expect(next).not.toHaveBeenCalled()
  await mode('full')
  move(50, 'touch')
  expect(next).not.toHaveBeenCalled()
  move(10)
  move(100)
  move(150)
  expect(next).toHaveBeenCalledOnce()
  paint(0)
  expect(bounds).toHaveBeenCalledOnce()
  expect(card.dataset.lit).toBe('true')
  expect(card.style.getPropertyValue('--opt-mx')).toBe('75.00%')
  expect(card.style.getPropertyValue('--opt-ry')).toBe('1.00deg')
  move(100)
  await mode('soft')
  expect(cancel).toHaveBeenCalledWith(1)
  expect(card.dataset.lit).toBeUndefined()
  move(100)
  paint(1)
  expect(card.dataset.lit).toBe('true')
  expect(card.style.getPropertyValue('--opt-ry')).toBe('')
  reduce.matches = true
  reduce.dispatchEvent(new Event('change'))
  expect(card.dataset.lit).toBeUndefined()
  next.mockClear()
  move(110)
  expect(next).not.toHaveBeenCalled()
  fine.matches = false
  reduce.matches = false
  fine.dispatchEvent(new Event('change'))
  move(70)
  expect(next).not.toHaveBeenCalled()
  dispose()
  fine.matches = true
  fine.dispatchEvent(new Event('change'))
  move(70)
  expect(next).not.toHaveBeenCalled()
})
