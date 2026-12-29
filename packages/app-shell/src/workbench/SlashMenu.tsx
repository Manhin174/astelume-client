import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { CornerDownLeft, Bookmark, Slash } from 'lucide-react'
import type { KnowledgeItem } from '@astelume/platform-bridge'
import { actions, type ComposeAction } from './Composer'
import { commandIndex, inlinePrompt } from './slashCommands'
import { variables } from '../knowledge/templateVars'
import type { SlashToken } from './slashToken'
import './slash.css'

export default function SlashMenu({
  field,
  id,
  value,
  token,
  library,
  close,
  fill,
  insert,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  id: string
  value: string
  token: SlashToken
  library: () => KnowledgeItem[]
  close: () => void
  fill: (action: ComposeAction) => void
  insert: (next: ReturnType<typeof inlinePrompt>, mode?: ComposeAction['mode']) => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const search = useMemo(() => commandIndex(library(), actions), [])
  const choices = useMemo(() => search(token.query), [search, token.query])
  const index = ((token.cursor % choices.length) + choices.length) % choices.length
  const selected = choices[index]
  const fields = selected ? variables(selected.prompt) : []
  function choose(action: ComposeAction, form = false) {
    const input = field.current
    if (!input || input.value !== value || input.selectionEnd !== token.end) return close()
    if (form && variables(action.prompt).length) {
      close()
      fill({ ...action, prepend: value.slice(0, token.start), append: value.slice(token.end) })
    } else insert(inlinePrompt(value, token.start, token.end, action), action.mode)
  }
  useLayoutEffect(() => {
    const item = choices[index]
    if (!item) return close()
    if (token.accept) return choose(item, token.fill || (token.fill === undefined && !!item.source))
    const input = field.current!
    const option = id + '-' + index
    input.setAttribute('aria-controls', id)
    input.setAttribute('aria-activedescendant', option)
    document.getElementById(option)?.scrollIntoView?.({ block: 'nearest' })
    return () => {
      input.removeAttribute('aria-controls')
      input.removeAttribute('aria-activedescendant')
    }
  }, [token, choices, index, id, field])
  // The mobile keyboard makes the composer a scroll container. Anchor outside
  // it so the list stays visible even when the draft grows or the viewport shrinks.
  useLayoutEffect(() => {
    const box = panel.current
    const input = field.current
    const form = input?.form
    if (!box || !input || !form) return
    const viewport = window.visualViewport
    const align = () => {
      const rect = form.getBoundingClientRect()
      const top = Math.max(rect.top, Math.min(input.getBoundingClientRect().top, 180)) - 8
      box.style.left = rect.left + 'px'
      box.style.width = Math.min(rect.width, 460) + 'px'
      box.style.bottom = window.innerHeight - top + 'px'
      box.style.maxHeight = Math.max(0, top - (viewport?.offsetTop ?? 0) - 8) + 'px'
    }
    align()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(align) : undefined
    observer?.observe(form)
    viewport?.addEventListener('resize', align)
    window.addEventListener('resize', align)
    window.addEventListener('scroll', align, true)
    return () => {
      observer?.disconnect()
      viewport?.removeEventListener('resize', align)
      window.removeEventListener('resize', align)
      window.removeEventListener('scroll', align, true)
    }
  }, [field])
  return createPortal(
    <div className="slash-panel" ref={panel} onMouseDown={(e) => e.preventDefault()}>
      <div className="slash-heading" aria-hidden="true">
        <strong>快捷指令</strong>
        <span>↑ ↓ 选择　Tab 插入　Esc 关闭</span>
      </div>
      {selected && fields.length > 0 && (
        <button
          className="slash-fill"
          type="button"
          tabIndex={-1}
          aria-label={'填写变量 · ' + selected.title}
          onClick={() => choose(selected, true)}
        >
          <span>填写变量 · {selected.title}</span>
          <small>{fields.length} 项 · Ctrl ↵</small>
        </button>
      )}
      <div id={id} role="listbox" aria-label="斜杠命令">
        {choices.map((a, i) => (
          <button
            type="button"
            key={(a.source ?? '/') + a.id}
            role="option"
            tabIndex={-1}
            id={id + '-' + i}
            aria-selected={i === index}
            onClick={() => choose(a)}
          >
            {a.source ? <Bookmark size={15} /> : <Slash size={15} />}
            <span>{a.title}</span>
            <small className={a.source ? undefined : 'mono'}>
              {a.source ? a.aliases || a.source : '/' + a.id}
            </small>
            {i === index && <CornerDownLeft size={14} />}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}
