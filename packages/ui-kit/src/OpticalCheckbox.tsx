import { Check, Minus } from 'lucide-react'
import type { ReactNode } from 'react'

export interface CheckProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  'aria-label'?: string
  children?: ReactNode
  className?: string
}
export function OpticalCheckbox({
  checked,
  indeterminate = false,
  onChange,
  children,
  className = '',
  ...props
}: CheckProps & { indeterminate?: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      className={'opt-check ' + className}
      {...props}
      onClick={() => onChange(indeterminate || !checked)}
    >
      <span className="opt-box" aria-hidden>
        {indeterminate ? <Minus aria-hidden size={14} /> : <Check aria-hidden size={14} />}
      </span>
      {children}
    </button>
  )
}
