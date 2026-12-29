import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { reasoningLevelName } from './reasoning-labels'
import './reasoning-scrubber.css'

export interface ReasoningScrubberProps {
  levels: readonly string[]
  value: string
  onChange: (value: string) => void
  onDraggingChange?: (dragging: boolean) => void
  label?: string
  disabled?: boolean
  compact?: boolean
  nebula?: boolean
  extension?: boolean | ((level: string) => boolean)
  formatLevel?: (value: string) => string
}

interface Drag {
  id: number
  start: number
  distance: number
  energy?: number
  index?: number
  aura?: boolean
}

function progress(drag: Drag, clientX: number) {
  return Math.min(1, Math.max(0, (clientX - drag.start) / drag.distance))
}

/** Preview on the captured rail. Only the final detent belongs to the controlled model. */
export function ReasoningScrubber({
  levels,
  value,
  onChange,
  onDraggingChange,
  label = '推理等级',
  disabled = false,
  compact = false,
  nebula = true,
  extension = false,
  formatLevel = reasoningLevelName,
}: ReasoningScrubberProps) {
  const panel = useRef<HTMLDivElement>(null)
  const slider = useRef<HTMLDivElement>(null)
  const pointer = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<{ index: number; aura: boolean } | null>(null)
  const [flash, setFlash] = useState(0)
  const last = Math.max(0, levels.length - 1)
  const locked = disabled || !last
  const committed = Math.max(0, levels.indexOf(value))
  const dragging = preview !== null
  const rest = committed / (last || 1)
  const index = preview?.index ?? committed
  const selected = levels[index] ?? 'default'
  const name = formatLevel(selected)
  const isExtension = (level: string) =>
    typeof extension === 'function' ? extension(level) : extension
  const stops = levels.join('\0')

  function commit(next: number, confirm = false) {
    const level = levels[Math.min(last, Math.max(0, next))]
    if (locked || level === undefined || (!confirm && level === value)) return
    setFlash((n) => n + 1)
    onChange(level)
  }

  // A continuous touch event can reach the next paint before React commits a render.
  // Move the carrier and clip synchronously. Only the label and aura need React state.
  function track(drag: Drag, x: number) {
    const energy = progress(drag, x)
    if (energy === drag.energy) return
    drag.energy = energy
    panel.current!.style.setProperty('--rs-energy', String(energy))
    const index = Math.round(energy * last)
    const aura = energy >= 0.85 || index === last
    if (index === drag.index && aura === drag.aura) return
    drag.index = index
    drag.aura = aura
    setPreview({ index, aura })
  }

  function release(el: HTMLDivElement, id: number) {
    pointer.current = null
    panel.current?.style.removeProperty('--rs-energy')
    if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id)
    onDraggingChange?.(false)
    setPreview(null)
  }
  function cancel(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerId === pointer.current?.id) release(e.currentTarget, e.pointerId)
  }
  // An asynchronous model/preset change invalidates the captured geometry and stop list.
  useLayoutEffect(() => {
    const el = slider.current!
    return () => {
      if (pointer.current) release(el, pointer.current.id)
    }
  }, [locked, stops, value])

  // React delegates wheel events passively. Only consume a wheel step on a focused slider.
  useEffect(() => {
    const el = slider.current!
    function wheel(event: WheelEvent) {
      if (
        locked ||
        pointer.current ||
        document.activeElement !== el ||
        !event.deltaY ||
        event.ctrlKey ||
        event.metaKey
      )
        return
      event.preventDefault()
      commit(committed - Math.sign(event.deltaY))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [locked, committed, levels, onChange, value])

  return (
    <div
      ref={panel}
      className="opt-scrubber"
      data-compact={compact}
      data-nebula={nebula}
      data-dragging={dragging}
      data-aura={preview?.aura ?? rest >= 0.85}
      style={{ '--rs-rest': rest } as CSSProperties}
    >
      <div className="opt-scrubber-heading">
        <span>推理等级</span>
        <strong className="opt-scrubber-label" title={name}>
          {levels.map((level) => (
            <span key={level} aria-hidden={level !== selected}>
              {isExtension(level) && (
                <small data-label="网关扩展">{level === selected ? '网关扩展' : null}</small>
              )}
              <span data-label={formatLevel(level)}>{level === selected ? name : null}</span>
            </span>
          ))}
          {flash > 0 && <i key={flash} aria-hidden className="opt-scrubber-bloom" />}
        </strong>
      </div>
      <div
        role="slider"
        ref={slider}
        tabIndex={locked ? -1 : 0}
        aria-label={label}
        aria-orientation="horizontal"
        aria-disabled={locked}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={name + (isExtension(selected) ? ' · 网关扩展' : '')}
        data-value={selected}
        className="opt-scrubber-rail"
        onPointerDown={(e) => {
          if (locked || e.button !== 0 || pointer.current) return
          const el = e.currentTarget
          el.focus({ preventScroll: true })
          onDraggingChange?.(true)
          // Establish the final rail geometry even on the first frame of a modal.
          for (const animation of el.closest('dialog')?.getAnimations?.() ?? []) {
            if ('animationName' in animation && animation.animationName === 'opt-appear')
              animation.finish()
          }
          const { width, left, height } = el.getBoundingClientRect()
          if (width <= height) {
            onDraggingChange?.(false)
            return
          }
          pointer.current = { id: e.pointerId, start: left + height / 2, distance: width - height }
          el.setPointerCapture?.(e.pointerId)
          track(pointer.current, e.clientX)
        }}
        onPointerMove={(e) => {
          const drag = pointer.current
          if (drag?.id === e.pointerId) track(drag, e.clientX)
        }}
        onPointerUp={(e) => {
          const drag = pointer.current
          if (drag?.id !== e.pointerId) return
          release(e.currentTarget, e.pointerId)
          commit(Math.round(progress(drag, e.clientX) * last), true)
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={(e) => {
          if (
            locked ||
            pointer.current ||
            e.ctrlKey ||
            e.metaKey ||
            e.altKey ||
            e.nativeEvent.isComposing
          )
            return
          switch (e.key) {
            case 'ArrowLeft':
            case 'ArrowDown':
              commit(index - 1)
              break
            case 'ArrowRight':
            case 'ArrowUp':
              commit(index + 1)
              break
            case 'Home':
              commit(0)
              break
            case 'End':
              commit(last)
              break
            case 'Enter':
              commit(index, true)
              break
            default:
              return
          }
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <span className="opt-scrubber-orbit" aria-hidden>
          {levels.map((level, i) => (
            <i
              key={level}
              data-snap={index === i}
              data-passed={i < index}
              style={{ left: (i * 100) / (last || 1) + '%' }}
            />
          ))}
          <span className="opt-scrubber-fill">
            <span className="opt-scrubber-dust" />
          </span>
          <span className="opt-scrubber-carrier">
            <span className="opt-scrubber-thumb" />
          </span>
        </span>
      </div>
    </div>
  )
}
