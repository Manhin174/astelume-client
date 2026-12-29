import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Gauge } from 'lucide-react'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import ReasoningSettings from './ReasoningSettings'

export default function ReasoningPopover({
  id,
  anchor,
  chat,
  close,
}: {
  id: string
  anchor: RefObject<HTMLButtonElement | null>
  chat: Chat
  close: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const refresh = useRef<() => void>(() => {})
  const onDraggingChange = useCallback((active: boolean) => {
    dragging.current = active
    if (active) {
      // A pointer can land before the opening scale has settled.
      ref.current?.getAnimations?.().forEach((animation) => animation.finish())
    } else refresh.current()
  }, [])
  const { openDestination } = useShell()
  useLayoutEffect(() => {
    const button = anchor.current!
    const panel = ref.current!
    const viewport = window.visualViewport
    // Select a physical edge once. Changes to the button label and the panel height
    // never feed back into horizontal placement.
    const edge = button.getBoundingClientRect()
    const alignRight = edge.left + panel.offsetWidth > (viewport?.width ?? window.innerWidth) - 10
    const anchorX = alignRight ? edge.right - panel.offsetWidth : edge.left
    let frame = 0
    function position() {
      frame = 0
      if (dragging.current) return
      const rect = button.getBoundingClientRect()
      const left = (viewport?.offsetLeft ?? 0) + 10
      const top = (viewport?.offsetTop ?? 0) + 10
      const width = (viewport?.width ?? window.innerWidth) - 20
      const height = (viewport?.height ?? window.innerHeight) - 20
      const above = rect.top - top - 8
      const below = top + height - rect.bottom - 8
      const up = above >= below || above >= 360
      panel.style.maxWidth = width + 'px'
      panel.style.maxHeight = Math.min(height, Math.max(150, up ? above : below)) + 'px'
      panel.style.left = Math.max(left, Math.min(anchorX, left + width - panel.offsetWidth)) + 'px'
      // Native top/bottom anchoring follows height changes without a ResizeObserver feedback loop.
      panel.style.top = up ? 'auto' : Math.max(top, rect.bottom + 8) + 'px'
      panel.style.bottom = up
        ? window.innerHeight - Math.min(top + height, rect.top - 8) + 'px'
        : 'auto'
      panel.style.transformOrigin = (alignRight ? 'right' : 'left') + (up ? ' bottom' : ' top')
    }
    function schedule(e?: Event) {
      if (frame || dragging.current || (e?.target instanceof Node && panel.contains(e.target)))
        return
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(position)
      else position()
    }
    function outside(e: Event) {
      const target = e.target as Node | null
      if (!panel.contains(target) && !button.contains(target)) close()
    }
    position()
    refresh.current = schedule
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null
    observer?.observe(button)
    const focus = panel.querySelector<HTMLElement>(
      '[role="slider"][tabindex="0"],button:not(:disabled)',
    )
    focus?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    return () => {
      refresh.current = () => {}
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
    }
  }, [anchor, close])
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      id={id}
      aria-label="思考设置"
      className="reasoning-popover"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          close()
          anchor.current?.focus({ preventScroll: true })
        }
      }}
    >
      <ReasoningSettings
        chat={chat}
        lane={chat.current}
        prefix=""
        update={(patch) => chat.configure(0, patch)}
        close={close}
        onDraggingChange={onDraggingChange}
      />
      <button
        type="button"
        className="rs-usage"
        onClick={() => {
          close()
          openDestination({ page: 'keys', section: 'logs' })
        }}
      >
        <Gauge size={18} />
        查看用量与日志
        <ArrowUpRight size={17} />
      </button>
    </div>,
    document.body,
  )
}
