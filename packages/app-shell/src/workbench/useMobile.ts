import { useEffect } from 'react'
export function useMobile(active: boolean, drawer: boolean, setDrawer: (next: boolean) => void) {
  useEffect(() => {
    if (!active) return
    let start: Touch | undefined
    let time = 0
    const narrow = () => window.matchMedia?.('(max-width: 768px)').matches
    const touch = (e: TouchEvent) => {
      start = undefined
      if (!narrow() || e.touches.length !== 1 || !(e.target instanceof Element)) return
      if (e.target.closest('input,textarea,select,pre,.md-table,[contenteditable],.studio-filters'))
        return
      if (document.querySelector('dialog[open]:not(.dialog-left)')) return
      const first = e.touches[0]
      if (!first || (!drawer && first.clientX > 38)) return
      start = first
      time = performance.now()
    }
    const end = (e: TouchEvent) => {
      const from = start
      start = undefined
      const to = e.changedTouches[0]
      if (!from || !to || from.identifier !== to.identifier || performance.now() - time > 750)
        return
      const dx = to.clientX - from.clientX
      if (
        Math.abs(dx) > 62 &&
        Math.abs(dx) > Math.abs(to.clientY - from.clientY) * 1.7 &&
        (drawer ? dx < 0 : dx > 0)
      )
        setDrawer(!drawer)
    }
    const cancel = () => {
      start = undefined
    }
    const viewport = window.visualViewport
    const root = document.documentElement
    const resize = () => {
      const keyboard =
        !!viewport && narrow() && viewport.scale === 1 && window.innerHeight - viewport.height > 120
      root.toggleAttribute('data-keyboard', keyboard)
      if (keyboard) root.style.setProperty('--keyboard-height', viewport!.height + 'px')
      else root.style.removeProperty('--keyboard-height')
    }
    resize()
    viewport?.addEventListener('resize', resize)
    document.addEventListener('touchstart', touch, { passive: true })
    document.addEventListener('touchend', end, { passive: true })
    document.addEventListener('touchcancel', cancel)
    return () => {
      viewport?.removeEventListener('resize', resize)
      document.removeEventListener('touchstart', touch)
      document.removeEventListener('touchend', end)
      document.removeEventListener('touchcancel', cancel)
      root.removeAttribute('data-keyboard')
      root.style.removeProperty('--keyboard-height')
    }
  }, [active, drawer, setDrawer])
}
