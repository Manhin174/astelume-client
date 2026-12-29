import { lazy, useState } from 'react'
import { Clock3 } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import type { PersistentFormat } from '@astelume/core-sdk'
import { OptionalPanel } from '../OptionalPanel'

const PersistentDialog = lazy(() => import('./PersistentDialog'))
export type PersistentProps = {
  requested: boolean
  dismiss: () => void
  prompt: string
  model: string
  group?: string
  fallbacks: string[]
  conversationId: string
  onDone: () => void
  disabled: boolean
}
export function Persistent(props: PersistentProps) {
  const [format, setFormat] = useState<PersistentFormat>('gateway')
  const [open, setOpen] = useState(false)
  function close() {
    props.dismiss()
    setOpen(false)
  }
  return (
    <>
      <div className="async-compose">
        <OpticalButton
          variant="ghost"
          disabled={props.disabled || !props.prompt.trim()}
          onClick={() => setOpen(true)}
        >
          <Clock3 size={15} /> 异步持续思考
        </OpticalButton>
        <small>Responses · persistent</small>
      </div>
      {(open || props.requested) && (
        <OptionalPanel close={close}>
          <PersistentDialog {...props} close={close} format={format} setFormat={setFormat} />
        </OptionalPanel>
      )}
    </>
  )
}
