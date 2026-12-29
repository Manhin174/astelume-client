import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

// A single delegated tooltip also covers toolbar buttons mounted in portals.
export function OpticalTooltip() {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [style, position] = useState<CSSProperties>({})
  useEffect(() => {
    let timer: number | undefined
    let pending: HTMLElement | null = null
    let lastTouch = 0
    function hide() {
      window.clearTimeout(timer)
      timer = undefined
      pending = null
      setAnchor(null)
    }
    function pointer(e: PointerEvent) {
      lastTouch = e.pointerType === 'touch' ? Date.now() : 0
      hide()
    }
    function show(e: Event) {
      // Mobile browsers synthesize hover and focus after a tap.
      if (Date.now() - lastTouch < 750) return
      const target =
        e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tooltip]') : null
      if (!target || !target.dataset.tooltip || target === pending) return
      // Native dialogs move focus on open, often to the close button. A
      // pointer-initiated focus should not cover the first row of controls.
      if (e.type === 'focusin' && target.closest('dialog') && !target.matches(':focus-visible'))
        return
      hide()
      pending = target
      timer = window.setTimeout(() => {
        timer = undefined
        if (target.isConnected && target.dataset.tooltip?.trim()) setAnchor(target)
      }, 220)
    }
    function leave(e: MouseEvent | FocusEvent) {
      if (!pending || !(e.target instanceof Node) || !pending.contains(e.target)) return
      if (e.relatedTarget instanceof Node && pending.contains(e.relatedTarget)) return
      hide()
    }
    function scroll() {
      // Focusing a control can scroll it into view while the page is still entering.
      // The delayed tooltip measures its target only after that initial scroll.
      if (timer !== undefined && pending === document.activeElement) return
      hide()
    }
    function escape(e: KeyboardEvent) {
      lastTouch = 0
      if (e.key === 'Escape') hide()
    }
    document.addEventListener('mouseover', show)
    document.addEventListener('mouseout', leave)
    document.addEventListener('focusin', show)
    document.addEventListener('focusout', leave)
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', hide)
    window.visualViewport?.addEventListener('resize', hide)
    window.visualViewport?.addEventListener('scroll', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('mouseover', show)
      document.removeEventListener('mouseout', leave)
      document.removeEventListener('focusin', show)
      document.removeEventListener('focusout', leave)
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', hide)
      window.visualViewport?.removeEventListener('resize', hide)
      window.visualViewport?.removeEventListener('scroll', hide)
    }
  }, [])
  useLayoutEffect(() => {
    if (!anchor || !ref.current) return
    const viewport = window.visualViewport
    const x = viewport?.offsetLeft ?? 0,
      y = viewport?.offsetTop ?? 0
    const w = viewport?.width ?? innerWidth,
      h = viewport?.height ?? innerHeight
    ref.current.style.maxWidth = Math.min(290, w - 16) + 'px'
    ref.current.style.maxHeight = Math.max(0, h - 12) + 'px'
    const box = anchor.getBoundingClientRect()
    const { width, height } = ref.current.getBoundingClientRect()
    const before = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', [before, id].filter(Boolean).join(' '))
    position({
      left: Math.max(x + 8, Math.min(x + w - width - 8, box.left + (box.width - width) / 2)),
      top: Math.max(
        y + 6,
        Math.min(
          y + h - height - 6,
          box.top - height > y + 10 ? box.top - height - 7 : box.bottom + 7,
        ),
      ),
    })
    const observer = new MutationObserver(() => {
      if (!anchor.isConnected || !anchor.dataset.tooltip?.trim()) setAnchor(null)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    observer.observe(anchor, { attributes: true, attributeFilter: ['data-tooltip'] })
    return () => {
      observer.disconnect()
      if (before) anchor.setAttribute('aria-describedby', before)
      else anchor.removeAttribute('aria-describedby')
    }
  }, [anchor, id])
  return anchor
    ? createPortal(
        <div ref={ref} role="tooltip" id={id} style={style} className="opt-tip">
          {anchor.dataset.tooltip}
        </div>,
        anchor.closest('[popover], dialog') ?? document.body,
      )
    : null
}
