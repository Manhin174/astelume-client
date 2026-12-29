import { useEffect, useState } from 'react'
import type { ChatMessage } from '@astelume/core-sdk'
import type { Draft } from './Composer'
import type { Chat } from './useConversations'
import { useShell } from '../context'

export type Waiting = {
  draft: Draft
  signal: AbortSignal
  targets: string[]
  route: string
  paused: boolean
  editing?: boolean
}
export function queueOutcome(entry: Waiting, messages: ChatMessage[], route: string) {
  if (
    entry.paused ||
    entry.editing ||
    entry.signal.aborted ||
    entry.route !== route ||
    !entry.targets.length
  )
    return 'pause'
  return entry.targets.every((id) =>
    messages.some(
      (m) => m.id === id && m.role === 'assistant' && m.state === 'complete' && m.content.trim(),
    ),
  )
    ? 'send'
    : 'pause'
}

// One volatile slot per conversation. An interrupted or replaced turn can
// never release it, even after a later retry completes successfully.
export function useNextMessage(chat: Chat, visible: boolean) {
  const { gateway } = useShell()
  const { current, active } = chat
  const { id } = current
  const [slots, setSlots] = useState<Map<string, Waiting>>(() => new Map())
  const item = slots.get(id)
  const route = JSON.stringify([
    id,
    current.projectId,
    chat.targets,
    gateway.profileId,
    gateway.account?.user.id,
    gateway.account?.token?.id,
  ])
  const thread = active.current.get(id)
  const safe =
    visible && chat.ready && !chat.switching && !chat.conflict && (gateway.hasKey || gateway.demo)
  const interrupted =
    !safe ||
    item?.route !== route ||
    item.signal.aborted ||
    (thread && thread.controller.signal !== item.signal)
  function put(value?: Waiting) {
    setSlots((old) => {
      const next = new Map(old)
      if (value) next.set(id, value)
      else next.delete(id)
      return next
    })
  }
  useEffect(() => {
    setSlots((old) => {
      let next = old
      for (const [key, job] of old) {
        if (job.paused) continue
        if (
          key !== id ||
          interrupted ||
          (!thread && queueOutcome(job, current.messages, route) === 'pause' && !job.editing)
        ) {
          if (next === old) next = new Map(old)
          next.set(key, { ...job, paused: true })
        }
      }
      return next
    })
  }, [id, interrupted, thread, item, route, current.messages])
  return {
    item,
    put,
    ready:
      item && !thread && !interrupted && queueOutcome(item, current.messages, route) === 'send',
    add(draft: Draft) {
      if (!thread || !safe || item || thread.controller.signal.aborted) return false
      put({
        draft,
        signal: thread.controller.signal,
        targets: thread.targets,
        route,
        paused: false,
      })
      return true
    },
  }
}
export type Queue = ReturnType<typeof useNextMessage>
