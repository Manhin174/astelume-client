import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search, TriangleAlert } from 'lucide-react'

export interface OpticalOption<T extends string = string> {
  value: T
  label: string
  icon?: ReactNode
  subtitle?: string
  badge?: ReactNode
  warning?: boolean
  disabled?: boolean
}
export interface OpticalSelectProps<T extends string> {
  label: string
  value: T
  options: readonly OpticalOption<T>[]
  onChange: (value: T) => void
  className?: string
  disabled?: boolean
  searchable?: boolean
  placeholder?: string
}
export function OpticalSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
  disabled = false,
  searchable = options.length > 10,
  placeholder = '请选择',
}: OpticalSelectProps<T>) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState<CSSProperties>({})
  const typed = useRef({ value: '', time: 0 })
  const selected = options.find((o) => o.value === value)
  const visible = query.trim()
    ? options.filter((o) =>
        [o.label, o.value, o.subtitle].some((s) =>
          s?.toLowerCase().includes(query.trim().toLowerCase()),
        ),
      )
    : options
  const enabled = visible.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0)
  const current = enabled.includes(active) ? active : (enabled[0] ?? -1)
  const focused = current === -1 ? undefined : id + '-' + current
  const locked = disabled || !options.length

  function close(restore = true) {
    setOpen(false)
    setQuery('')
    typed.current = { value: '', time: 0 }
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  function show(index = options.findIndex((o) => o.value === value && !o.disabled)) {
    if (locked) return
    setQuery('')
    setActive(index)
    setOpen(true)
  }
  function choose(index: number) {
    const option = visible[index]
    if (!option || option.disabled || locked) return
    close()
    if (value !== option.value) onChange(option.value)
  }
  useLayoutEffect(() => {
    const anchor = trigger.current
    if (!open || !anchor) return
    if (locked) {
      setOpen(false)
      return
    }
    function place() {
      const rect = anchor!.getBoundingClientRect()
      const viewport = window.visualViewport
      const x = viewport?.offsetLeft ?? 0,
        y = viewport?.offsetTop ?? 0
      const w = viewport?.width ?? window.innerWidth,
        h = viewport?.height ?? window.innerHeight
      const width = Math.min(Math.max(rect.width, 235), w - 16)
      const above = rect.top - y - 12,
        below = h + y - rect.bottom - 12
      const up =
        below < Math.min(330, options.length * 44 + 16 + (searchable ? 46 : 0)) && above > below
      const maxHeight = Math.min(370, Math.max(56, up ? above : below))
      setPosition({
        width,
        left: Math.max(x + 8, Math.min(rect.left, x + w - width - 8)),
        maxHeight,
        ...(up ? { bottom: window.innerHeight - rect.top + 5 } : { top: rect.bottom + 5 }),
      })
    }
    place()
    if (searchable) search.current?.focus({ preventScroll: true })
    const reposition = (event: Event) => {
      if (event.target instanceof Node && popup.current?.contains(event.target)) return
      place()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', reposition, true)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [open, locked, options.length, searchable])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (
        e.target instanceof Node &&
        !popup.current?.contains(e.target) &&
        !trigger.current?.contains(e.target)
      )
        close(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])
  useLayoutEffect(() => {
    if (open && focused) document.getElementById(focused)?.scrollIntoView?.({ block: 'nearest' })
  }, [focused, open, query])

  function keyboard(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || locked) return
    const key = e.key
    if (key === 'Tab') {
      if (open) close()
      return
    }
    if (key === 'Escape' && !open) return
    if (
      ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape'].includes(key) ||
      (key === ' ' && e.target !== search.current)
    ) {
      e.stopPropagation()
      e.preventDefault()
      const index = enabled.indexOf(current)
      if (key === 'Escape') close()
      else if (key === 'Enter' || key === ' ') open ? choose(current) : show()
      else if (key === 'End' || key === 'Home') {
        const next = key === 'End' ? enabled.at(-1) : enabled[0]
        if (open) setActive(next ?? -1)
        else show(next)
      } else if (!open) show()
      else
        setActive(
          enabled[
            Math.min(enabled.length - 1, Math.max(0, index + (key === 'ArrowUp' ? -1 : 1)))
          ] ?? -1,
        )
    } else if (key.length === 1 && e.target !== search.current && !e.altKey) {
      const time = Date.now()
      const input = key.toLowerCase()
      const prev = time - typed.current.time < 650 ? typed.current.value : ''
      const prefix = prev === input ? input : prev + input
      typed.current = { value: prefix, time }
      const from =
        prefix.length === 1
          ? enabled.indexOf(open ? current : options.findIndex((o) => o.value === value)) + 1
          : 0
      const match = [...enabled.slice(from), ...enabled.slice(0, from)].find((i) =>
        visible[i]!.label.toLowerCase().startsWith(prefix),
      )
      if (match !== undefined) {
        e.preventDefault()
        if (open) setActive(match)
        else show(match)
      }
    }
  }
  // The native modal dialog top layer makes document.body inert. Keep the
  // portal inside its dialog, outside scroll containers and clipped panels.
  const host = trigger.current?.closest('dialog') ?? (open ? document.body : null)
  return (
    <div className={'select-wrap ' + className}>
      <button
        type="button"
        ref={trigger}
        role="combobox"
        className="opt-select"
        aria-label={label}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-activedescendant={open ? focused : undefined}
        value={value}
        data-value={value}
        data-warning={selected?.warning || undefined}
        disabled={locked}
        onClick={() => (open ? close() : show())}
        onKeyDown={keyboard}
      >
        {selected?.icon}
        <span className="opt-selection">{selected?.label ?? placeholder}</span>
        {selected?.badge != null && <small>{selected.badge}</small>}
        <ChevronDown className="opt-chevron" size={15} aria-hidden="true" />
      </button>
      {open &&
        host &&
        createPortal(
          <div
            ref={popup}
            className="opt-menu"
            data-side={position.bottom == null ? 'bottom' : 'top'}
            style={position}
            onKeyDown={keyboard}
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
            }}
          >
            {searchable && (
              <div className="opt-filter">
                <Search size={15} />
                <input
                  type="search"
                  aria-label={'筛选' + label}
                  autoComplete="off"
                  placeholder="搜索选项"
                  ref={search}
                  aria-controls={id}
                  aria-activedescendant={focused}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setActive(-1)
                  }}
                />
              </div>
            )}
            <div role="listbox" id={id} aria-label={label}>
              {visible.map((o, i) => (
                <div
                  key={o.value}
                  id={id + '-' + i}
                  role="option"
                  aria-selected={value === o.value}
                  aria-disabled={o.disabled || undefined}
                  data-value={o.value}
                  data-active={i === current}
                  data-warning={o.warning || undefined}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse' && !o.disabled) setActive(i)
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(i)}
                >
                  {o.icon}
                  <span>
                    <span>{o.label}</span>
                    {o.subtitle && <small>{o.subtitle}</small>}
                  </span>
                  {o.badge != null && <small className="opt-badge">{o.badge}</small>}
                  {o.warning && (
                    <small className="opt-alert">
                      <TriangleAlert size={13} />
                      警示
                    </small>
                  )}
                  {o.value === value && <Check size={15} aria-hidden />}
                </div>
              ))}
            </div>
            {!visible.length && (
              <span className="opt-no-match" role="status">
                没有匹配的选项
              </span>
            )}
          </div>,
          host,
        )}
    </div>
  )
}
