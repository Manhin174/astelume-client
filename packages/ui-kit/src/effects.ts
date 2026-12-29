// Delegate only on pages that actually have cards. One read per animation
// frame, no per-card subscriptions, no pointer listeners in minimal mode.
export function bindOpticalEffects(root: Document | HTMLElement) {
  const html = document.documentElement
  const fine = window.matchMedia?.('(pointer: fine)')
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let active: HTMLElement | null = null
  let x = 0
  let y = 0
  let frame = 0

  function clear() {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    if (!active) return
    delete active.dataset.lit
    for (const key of ['--opt-mx', '--opt-my', '--opt-rx', '--opt-ry'])
      active.style.removeProperty(key)
    active = null
  }
  function paint() {
    frame = 0
    if (!active?.isConnected || !root.contains(active)) return clear()
    const rect = active.getBoundingClientRect()
    if (!rect.width || !rect.height) return clear()
    const u = (x - rect.left) / rect.width
    const v = (y - rect.top) / rect.height
    if (u < 0 || v < 0 || u > 1 || v > 1) return clear()
    const style = active.style
    style.setProperty('--opt-mx', (u * 100).toFixed(2) + '%')
    style.setProperty('--opt-my', (v * 100).toFixed(2) + '%')
    if (html.dataset.motion === 'full') {
      style.setProperty('--opt-rx', ((0.5 - v) * 4).toFixed(2) + 'deg')
      style.setProperty('--opt-ry', ((u - 0.5) * 4).toFixed(2) + 'deg')
    }
    if (!active.dataset.lit) active.dataset.lit = 'true'
  }
  function move(event: Event) {
    const e = event as PointerEvent
    const card =
      e.pointerType !== 'touch' && e.target instanceof Element
        ? e.target.closest<HTMLElement>('.opt-spotlight')
        : null
    if (active !== card) clear()
    if (!card || !root.contains(card)) return
    active = card
    x = e.clientX
    y = e.clientY
    if (!frame) frame = requestAnimationFrame(paint)
  }
  function leave(event: Event) {
    const next = (event as PointerEvent).relatedTarget
    if (active && (!(next instanceof Node) || !active.contains(next))) clear()
  }
  function stop() {
    root.removeEventListener('pointermove', move)
    root.removeEventListener('pointerout', leave)
    root.removeEventListener('pointercancel', clear)
    window.removeEventListener('blur', clear)
    window.removeEventListener('scroll', clear, true)
    clear()
  }
  function sync() {
    stop()
    if (!fine?.matches || reduce?.matches || !['full', 'soft'].includes(html.dataset.motion ?? ''))
      return
    root.addEventListener('pointermove', move, { passive: true })
    root.addEventListener('pointerout', leave)
    root.addEventListener('pointercancel', clear)
    window.addEventListener('blur', clear)
    window.addEventListener('scroll', clear, { passive: true, capture: true })
  }
  const observer = new MutationObserver(sync)
  observer.observe(html, { attributeFilter: ['data-motion'] })
  fine?.addEventListener?.('change', sync)
  reduce?.addEventListener?.('change', sync)
  sync()
  return () => {
    observer.disconnect()
    fine?.removeEventListener?.('change', sync)
    reduce?.removeEventListener?.('change', sync)
    stop()
  }
}
