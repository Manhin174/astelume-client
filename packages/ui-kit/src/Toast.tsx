import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleCheck, CircleX, Info, TriangleAlert, X } from 'lucide-react'

export interface ToastOptions {
  tone?: 'info' | 'positive' | 'caution' | 'negative'
  duration?: number
  action?: { label: string; run: () => void }
  onDismiss?: () => void
}
export type Notify = (message: string, options?: ToastOptions) => void
type Entry = ToastOptions & { message: string; id: number }
export function useToastQueue() {
  const next = useRef(0)
  const queue = useRef<Entry[]>([])
  const [items, setItems] = useState<Entry[]>([])
  const notify = useCallback<Notify>((message, options = {}) => {
    const entry = { ...options, message, id: next.current++ }
    const pending = queue.current
    // An actionable notification is never evicted early by a newer status.
    if (pending.length >= 3) {
      const discard = pending.findIndex((item) => !item.action && !item.onDismiss)
      if (discard >= 0) pending.splice(discard, 1)
    }
    pending.push(entry)
    setItems(pending.slice(0, 3))
  }, [])
  const finish = useCallback((id: number, action = false) => {
    const current = queue.current.findIndex((item) => item.id === id)
    if (current === -1) return
    const [item] = queue.current.splice(current, 1)
    setItems(queue.current.slice(0, 3))
    if (action) item?.action?.run()
    else item?.onDismiss?.()
  }, [])
  return { notify, items, finish }
}
type Queue = ReturnType<typeof useToastQueue>
function Toast({ item, finish }: { item: Entry; finish: Queue['finish'] }) {
  const { tone = 'info', duration = 3200, message, id, action } = item
  const Icon = { info: Info, positive: CircleCheck, negative: CircleX, caution: TriangleAlert }[
    tone
  ]
  const remaining = useRef(duration)
  const [seconds, setSeconds] = useState(Math.ceil(duration / 1000))
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  useEffect(() => {
    if (hover || focus) return
    const start = Date.now()
    const left = () => Math.max(0, remaining.current - (Date.now() - start))
    const tick = () => setSeconds(Math.ceil(left() / 1000))
    tick()
    const timeout = window.setTimeout(() => finish(id), remaining.current)
    const clock = action ? window.setInterval(tick, 200) : undefined
    return () => {
      remaining.current = left()
      window.clearInterval(clock)
      window.clearTimeout(timeout)
    }
  }, [hover, focus, id, action, finish])
  return (
    <div
      className="opt-toast"
      data-tone={tone}
      data-paused={hover || focus}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false)
      }}
    >
      <i
        className="opt-toast-progress"
        aria-hidden
        style={{ animationDuration: duration + 'ms' }}
      />
      <Icon size={18} aria-hidden />
      <span role={tone === 'negative' ? 'alert' : 'status'}>{message}</span>
      {action && (
        <>
          <small aria-hidden>{seconds}s</small>
          <button type="button" onClick={() => finish(id, true)}>
            {action.label}
          </button>
        </>
      )}
      <button type="button" aria-label="关闭通知" onClick={() => finish(id)}>
        <X size={15} />
      </button>
    </div>
  )
}
export function ToastQueue({ items, finish }: Pick<Queue, 'items' | 'finish'>) {
  return items.length ? (
    <div className="opt-toasts">
      {items.map((item) => (
        <Toast key={item.id} item={item} finish={finish} />
      ))}
    </div>
  ) : null
}
