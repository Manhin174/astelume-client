import { useEffect, useRef } from 'react'
import { checkImage } from '@astelume/core-sdk'
import type { CompanionAction } from '@astelume/platform-bridge'
import { useShell } from '../context'
import type { Draft } from './Composer'

const prompts = {
  translate: '请翻译以下选中文字：',
  explain: '请解释以下选中文字：',
  polish: '请润色以下选中文字：',
  continue: '',
}
export function receive(draft: Draft, event: CompanionAction): Draft {
  if (event.kind === 'screenshot') {
    if (checkImage(event.image).mime !== 'image/png' || draft.attachments.length >= 8)
      throw new Error()
    return {
      ...draft,
      attachments: [
        ...draft.attachments,
        { kind: 'image', name: '框选截图.png', dataUrl: event.image },
      ],
    }
  }
  if (
    event.kind !== 'selection' ||
    !Object.hasOwn(prompts, event.action) ||
    typeof event.text !== 'string' ||
    !event.text.trim() ||
    event.text.length > 64000
  )
    throw new Error()
  return {
    ...draft,
    text: [draft.text, prompts[event.action], event.text].filter(Boolean).join('\n\n'),
  }
}
export function useCompanion(draft: Draft, update: (next: Draft) => void, focus: () => void) {
  const { adapter, notify, navigate } = useShell()
  const latest = useRef({ draft, update, focus })
  latest.current = { draft, update, focus }
  useEffect(() => {
    let live = true
    const off = adapter.desktop
      ?.onCompanion?.((event) => {
        if (!live) return
        try {
          const state = latest.current
          const next = receive(state.draft, event)
          navigate('workbench')
          state.update(next)
          requestAnimationFrame(() => state.focus())
          notify('已放入草稿，请核对后发送')
        } catch {
          notify('未能接收选区，请检查附件数量和大小')
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
      void off?.then((fn) => fn?.())
    }
  }, [adapter, notify, navigate])
}
