import { lazy, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Sparkles } from 'lucide-react'
import { type LaneSettings, type ModelGroup } from '@astelume/core-sdk'
import { DeferredPanel, OptionalPanel } from '../OptionalPanel'
import type { Chat } from './useConversations'
import './model-studio.css'

const Chooser = lazy(() => import('./ModelChooser'))
const QuickGroup = lazy(() => import('./GroupOptions'))
export const ratio = (g?: ModelGroup) => (g?.ratio == null ? '' : g.ratio.toFixed(3) + '×')
export const groupLabel = (g?: ModelGroup) =>
  g?.name === 'auto' ? '自动优选' : (g?.name ?? '选择分组')
export function money(value: number, currency: string) {
  return (
    (currency === 'USD' ? '$' : '¥') +
    (value === 0 ? '0' : value < 0.000001 ? '<0.000001' : Number(value.toFixed(6)).toString())
  )
}
export type PickerProps = {
  chat: Chat
  lane: LaneSettings
  onPick: (lane: LaneSettings, pickedLevel?: string) => void
  prefix?: string
}

export function ModelStudio(props: PickerProps & { close: () => void }) {
  return (
    <OptionalPanel close={props.close} fallback={<small role="status">正在载入模型选择…</small>}>
      <Chooser {...props} />
    </OptionalPanel>
  )
}
export function ModelPicker({ chat, lane, onPick, prefix = '' }: PickerProps) {
  const [open, setOpen] = useState(false)
  const [quick, setQuick] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const id = useId()
  const selected = chat.defaultGroup(lane.model, lane.group)
  const group = chat.groups(lane.model).find((o) => o.name === selected)
  const label = prefix ? prefix + '模型' : '选择模型'
  const groupText = groupLabel(group) + (ratio(group) ? ' · ' + ratio(group) : '')
  useEffect(() => {
    if (prefix) return
    const listener = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'm' &&
        !document.querySelector('dialog[open]') &&
        button.current?.getClientRects().length &&
        !chat.busy
      ) {
        event.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [prefix, chat.busy])
  return (
    <div className="pair-capsules">
      <button
        type="button"
        className="model-capsule"
        aria-label={label + ' ' + lane.model}
        data-tooltip={lane.model + ' · Ctrl M'}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={chat.busy}
        onClick={() => setOpen(true)}
      >
        <Sparkles size={15} />
        <span>{lane.model || '选择模型'}</span>
        <ChevronDown size={14} />
      </button>
      <button
        type="button"
        ref={button}
        className="group-capsule"
        popoverTarget={id}
        aria-expanded={quick}
        aria-controls={id}
        aria-label={prefix + '分组 ' + groupText + (group?.name === 'auto' ? ' auto' : '')}
        data-tooltip={groupText}
        disabled={chat.busy || !lane.model}
      >
        <span>{groupText}</span>
        <ChevronDown size={14} />
      </button>
      <div
        popover="auto"
        id={id}
        role="group"
        aria-label={prefix + '选择模型分组'}
        className="quick-group"
        ref={popover}
        onToggle={(e) => setQuick(e.newState === 'open')}
      >
        {quick && (
          <DeferredPanel unavailable={<small>分组暂不可用，请联网后重试</small>}>
            <QuickGroup
              button={button}
              popover={popover}
              chat={chat}
              id={lane.model}
              value={group?.name}
              onPick={(name, model) => {
                popover.current?.hidePopover()
                onPick(model === lane.model ? { ...lane, group: name } : chat.route(model, name))
                button.current?.focus()
              }}
            />
          </DeferredPanel>
        )}
      </div>
      {open && <ModelStudio chat={chat} lane={lane} onPick={onPick} close={() => setOpen(false)} />}
    </div>
  )
}
