import { useLayoutEffect, useRef } from 'react'
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react'
import { CircleCheck, CircleHelp, CircleX, TriangleAlert } from 'lucide-react'

export function LiquidGlassSurface({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={'liquid-glass ' + className} {...props} />
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'tint' | 'danger'
  iconOnly?: boolean
}
export function OpticalButton({
  variant = 'secondary',
  iconOnly = false,
  title,
  type = 'button',
  className = '',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      data-tooltip={title ?? (iconOnly ? props['aria-label'] : undefined)}
      className={['opt-button', 'opt-' + variant, iconOnly ? 'opt-icon' : '', className].join(' ')}
      {...props}
    />
  )
}

export type Segment<T extends string> = {
  value: T
  label: ReactNode
  ariaLabel?: string
  disabled?: boolean
}
export function SegmentedPill<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string
  value: T
  options: ReadonlyArray<Segment<T>>
  onChange: (value: T) => void
  className?: string
}) {
  const capsule = useRef<HTMLDivElement>(null)
  // Inline option arrays are recreated on every voice meter or stream update.
  // Observe the keyed buttons until their order changes, not the array identity.
  const order = JSON.stringify(options.map((option) => option.value))
  useLayoutEffect(() => {
    const host = capsule.current!
    function align() {
      const button = host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      // Layout-space offsets are stable while an ancestor dialog scales in.
      if (!button?.offsetWidth || !button.offsetHeight) {
        delete host.dataset.measured
        return
      }
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = button
      host.style.setProperty('--seg-x', offsetLeft + 'px')
      host.style.setProperty('--seg-y', offsetTop + 'px')
      host.style.setProperty('--seg-w', offsetWidth + 'px')
      host.style.setProperty('--seg-h', offsetHeight + 'px')
      host.dataset.measured = 'true'
    }
    align()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', align)
      return () => window.removeEventListener('resize', align)
    }
    const observer = new ResizeObserver(align)
    observer.observe(host)
    // A font loading or a sibling wrapping can shift an unchanged button.
    for (const child of host.children) observer.observe(child)
    return () => observer.disconnect()
  }, [value, order, className])
  return (
    <div ref={capsule} role="group" aria-label={label} className={'segmented ' + className}>
      {options.map((opt) => (
        <button
          type="button"
          key={opt.value}
          aria-label={opt.ariaLabel}
          disabled={opt.disabled}
          aria-pressed={opt.value === value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

export type Tone = 'positive' | 'caution' | 'negative' | 'neutral' | 'info'
export function StatusPill({
  tone = 'neutral',
  children,
  dot = false,
  title,
}: {
  tone?: Tone
  children: ReactNode
  dot?: boolean
  title?: string
}) {
  const Icon = {
    positive: CircleCheck,
    negative: CircleX,
    caution: TriangleAlert,
    neutral: CircleHelp,
    info: CircleCheck,
  }[tone]
  return (
    <span className={'status status-' + tone} data-tooltip={title}>
      {dot ? (
        <span
          className={'status-dot' + (tone === 'positive' ? ' opt-pulse' : '')}
          aria-hidden="true"
        />
      ) : (
        <Icon aria-hidden="true" size={14} strokeWidth={1.9} />
      )}
      {children}
    </span>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      className="opt-switch"
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}
