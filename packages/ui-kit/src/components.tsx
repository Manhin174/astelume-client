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
  return (
    <div role="group" aria-label={label} className={'segmented ' + className}>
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
        <span className="status-dot" aria-hidden="true" />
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
