import { lazy, Suspense, useCallback, useId, useRef, useState } from 'react'
import { ChevronDown, Star } from 'lucide-react'
import { isChatModel, reasoningValue, type ReasoningIntent } from '@astelume/core-sdk'
import { reasoningLevelName } from '@astelume/ui-kit'
import type { Chat } from './useConversations'
import './reasoning-capsule.css'

const ReasoningPopover = lazy(() => import('./ReasoningPopover'))

export function ReasoningBadge({ intent }: { intent: ReasoningIntent }) {
  const value = reasoningValue(intent)
  const name = intent.mode === 'budget' ? '预算 ' + intent.tokens : reasoningLevelName(value)
  return (
    <span className="reasoning-badge" data-level={value} data-tooltip={name}>
      {reasoningLevelName(value, true)}
    </span>
  )
}

export function ReasoningCapsule({ chat }: { chat: Chat }) {
  const { current } = chat
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const id = useId()
  const value = reasoningValue(current.reasoning)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="reasoning-capsule"
        disabled={chat.busy || chat.conflict || chat.switching || !chat.ready || !current.model}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={'思考 · ' + reasoningLevelName(value)}
        data-value={value}
        onClick={() => setOpen(!open)}
      >
        <span>思考</span>
        <ReasoningBadge intent={current.reasoning} />
        <ChevronDown size={14} />
      </button>
      {open && (
        <Suspense fallback={null}>
          <ReasoningPopover id={id} anchor={anchor} chat={chat} close={close} />
        </Suspense>
      )}
    </>
  )
}

export function FavoriteModels({ chat }: { chat: Chat }) {
  if (chat.mode === 'pipeline' || !chat.stars.length || chat.stars.length > 5) return null
  const lanes = chat.stars.flatMap((id) => {
    const model = chat.entries.get(id)
    if (!model || !isChatModel(model)) return []
    const lane = chat.route(id)
    return lane.group && chat.capability(lane).supported ? [lane] : []
  })
  if (!lanes.length) return null
  return (
    <div className="favorite-models" role="group" aria-label="收藏模型快切">
      {lanes.map((lane) => (
        <button
          type="button"
          key={lane.model}
          aria-pressed={lane.model === chat.current.model && lane.group === chat.current.group}
          disabled={chat.busy || chat.conflict || chat.switching || !chat.ready}
          title={lane.model + ' · ' + lane.group}
          onClick={() => chat.configure(0, lane)}
        >
          <Star size={13} fill="currentColor" />
          <span>{lane.model}</span>
          <ReasoningBadge intent={lane.reasoning} />
          <small>{lane.group === 'auto' ? '自动优选' : lane.group}</small>
        </button>
      ))}
    </div>
  )
}
