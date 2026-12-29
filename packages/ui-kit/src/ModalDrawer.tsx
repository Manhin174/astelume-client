import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { OpticalButton } from './components'

export function ModalDrawer({
  title,
  children,
  onClose,
  mode = 'drawer',
  footer,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  mode?: 'drawer' | 'modal' | 'left'
  footer?: ReactNode
}) {
  const label = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const timer = useRef<number | undefined>(undefined)
  function dismiss() {
    if (timer.current !== undefined) return
    if (
      !ref.current?.animate ||
      document.documentElement.dataset.motion === 'minimal' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return onClose()
    ref.current.dataset.closing = 'true'
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      if (ref.current) delete ref.current.dataset.closing
      onClose()
    }, 155)
  }
  useEffect(() => {
    const dialog = ref.current!
    const previous = document.activeElement
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    const focus = dialog.querySelector<HTMLElement>('[data-autofocus]')
    if (focus) focus.focus({ preventScroll: true })
    else dialog.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      window.clearTimeout(timer.current)
      dialog.close?.()
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className={'opt-dialog dialog-' + mode}
      aria-labelledby={label}
      onCancel={(e) => {
        e.preventDefault()
        // Release keyboard focus synchronously so Escape followed by a shortcut works.
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="dialog-inside">
        <header>
          <h2 id={label}>{title}</h2>
          <OpticalButton variant="ghost" iconOnly aria-label="关闭" onClick={dismiss}>
            <X size={20} />
          </OpticalButton>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>,
    document.body,
  )
}
