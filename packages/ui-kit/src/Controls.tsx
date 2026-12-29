import { useRef, type CSSProperties, type PointerEvent } from 'react'

import type { CheckProps } from './OpticalCheckbox'
export { OpticalCheckbox } from './OpticalCheckbox'

export function OpticalRadio({
  checked,
  onChange,
  name,
  value,
  children,
  className = '',
  ...props
}: CheckProps & { name: string; value: string; tabIndex?: 0 | -1 }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      name={name}
      value={value}
      className={'opt-radio ' + className}
      {...props}
      onClick={() => {
        if (!checked) onChange(true)
      }}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key))
          return
        const root = e.currentTarget.closest('[role="radiogroup"],form,dialog') ?? document
        const options = Array.from(
          root.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)'),
        ).filter((b) => b.name === name)
        if (!options.length) return
        e.preventDefault()
        const offset = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1
        const index =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? options.length - 1
              : (options.indexOf(e.currentTarget) + offset + options.length) % options.length
        options[index]?.focus()
        options[index]?.click()
      }}
    >
      <span className="opt-dot" aria-hidden />
      {children}
    </button>
  )
}

interface SliderProps {
  id?: string
  'aria-label': string
  'aria-valuetext'?: string
  value: number
  min?: number
  max?: number
  step?: number
  ticks?: readonly number[]
  unit?: string
  disabled?: boolean
  onChange: (value: number) => void
  onBlur?: () => void
  className?: string
}
export function OpticalSlider({
  min = 0,
  max = 100,
  step = 1,
  ticks = [],
  disabled = false,
  value,
  onChange,
  onBlur,
  className = '',
  unit = '',
  ...props
}: SliderProps) {
  const pointer = useRef<number | null>(null)
  const pct = (n: number) => (100 * (n - min)) / (max - min || 1)
  const clamp = (n: number) => Math.max(min, Math.min(max, n))
  const current = clamp(value)
  function update(raw: number) {
    if (disabled || !Number.isFinite(raw) || step <= 0) return
    const next = clamp(Number((min + Math.round((raw - min) / step) * step).toFixed(10)))
    if (next !== value) onChange(next)
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== e.pointerId) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width) update(min + ((e.clientX - rect.left) / rect.width) * (max - min))
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== e.pointerId) return
    pointer.current = null
    delete e.currentTarget.dataset.dragging
    if (e.currentTarget.hasPointerCapture?.(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId)
  }
  return (
    <div
      role="slider"
      className={'opt-slider ' + className}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={current}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      style={{ '--opt-fill': pct(current) + '%' } as CSSProperties}
      {...props}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || pointer.current !== null) return
        e.currentTarget.focus({ preventScroll: true })
        pointer.current = e.pointerId
        e.currentTarget.dataset.dragging = 'true'
        e.currentTarget.setPointerCapture?.(e.pointerId)
        drag(e)
      }}
      onPointerMove={drag}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (disabled) return
        const shifts: Record<string, number> = {
          ArrowLeft: -1,
          ArrowRight: 1,
          ArrowUp: 1,
          ArrowDown: -1,
          PageUp: 10,
          PageDown: -10,
        }
        if (e.key === 'End') update(max)
        else if (e.key === 'Home') update(min)
        else if (Object.hasOwn(shifts, e.key)) update(current + shifts[e.key]! * step)
        else return
        e.stopPropagation()
        e.preventDefault()
      }}
    >
      <span className="opt-track" aria-hidden>
        {ticks
          .filter((t) => t >= min && t <= max)
          .map((t) => (
            <i
              key={t}
              data-active={t === current}
              style={{ '--opt-fill': pct(t) + '%' } as CSSProperties}
            />
          ))}
        <span className="opt-thumb" />
        <span className="opt-slider-value">
          {current}
          {unit}
        </span>
      </span>
    </div>
  )
}

export function Skeleton({
  width = '100%',
  height = '1em',
  className = '',
}: {
  width?: number | string
  height?: number | string
  className?: string
}) {
  return (
    <span aria-hidden="true" className={'opt-skeleton ' + className} style={{ width, height }} />
  )
}
