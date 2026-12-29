import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { ChevronDown, ChevronUp, ListOrdered, Search, X } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import type { Conversation } from '@astelume/core-sdk'

type Finder = typeof import('./TranscriptSearch')
export function messageStart(total: number, count: number, target?: number) {
  return Math.max(0, Math.min(total - count, target ?? total))
}
function messageNode(root: HTMLElement, id: string) {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-message-id]')).find(
    (e) => e.dataset.messageId === id,
  )
}
export function useTranscriptTools(
  current: Conversation,
  active: boolean,
  canvas: RefObject<HTMLDivElement | null>,
  unpin: () => void,
) {
  const { messages, id } = current
  const [windowSize, setSize] = useState({ id, count: 24 })
  const [visible, setVisible] = useState(false)
  const [finder, setFinder] = useState<Finder | null>()
  const [outline, setOutline] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [anchor, jump] = useState<{
    id: string
    index: number
    conversation: string
    library?: (root: HTMLElement, node: HTMLElement) => () => void
  }>()
  const input = useRef<HTMLInputElement>(null)
  // A library jump can point at a plain-text fallback on a cold route.
  // Reattach the anchor and search marks when the rich rows replace it.
  const [rendered, reveal] = useReducer((revision: number) => revision + 1, 0)
  const previous = useRef<{ height: number; top: number } | undefined>(undefined)
  const questions = useMemo(
    () => messages.flatMap((m, i) => (m.role === 'user' ? [{ message: m, index: i }] : [])),
    [messages],
  )
  // Focus the search box immediately. Defer indexing and DOM text walks until
  // the panel is requested and replay the latest query when the module lands.
  useEffect(() => {
    if (!visible || finder) return
    void import('./TranscriptSearch').then(setFinder, () => setFinder(null))
  }, [visible])
  const hits = useMemo(
    () => (visible && query.trim() ? finder?.findHits(messages, query) : undefined),
    [messages, query, visible, finder],
  )
  const matches = hits?.length ?? 0
  const position = index % Math.max(1, matches)
  const selected = useMemo(() => hits?.at(position), [hits, position])
  const target = anchor?.conversation === id ? anchor : selected
  const count = windowSize.id === id ? windowSize.count : 24
  const start = messageStart(messages.length, count, target?.index)
  function toggleSearch() {
    setOutline(false)
    jump(undefined)
    setVisible(true)
    requestAnimationFrame(() => input.current?.select())
  }
  function close() {
    setVisible(false)
    setQuery('')
    setIndex(0)
  }
  function locate(
    conversation: Conversation,
    message: string,
    library?: (root: HTMLElement, node: HTMLElement) => () => void,
  ) {
    const index = conversation.messages.findIndex((m) => m.id === message)
    if (index < 0) return
    close()
    setOutline(false)
    jump({ conversation: conversation.id, id: message, index, library })
  }
  useEffect(() => {
    close()
    setOutline(false)
    jump((hit) => (active && hit?.conversation === id ? hit : undefined))
  }, [id, active])
  useEffect(() => {
    if (!active) return
    function key(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        toggleSearch()
      } else if (e.key === 'Escape') {
        close()
        setOutline(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [active])
  useLayoutEffect(() => {
    const root = canvas.current
    if (!root) return
    if (previous.current) {
      root.scrollTop = previous.current.top + root.scrollHeight - previous.current.height
      previous.current = undefined
    }
    if (target && active) {
      unpin()
      const node = messageNode(root, target.id)
      const stage = node?.closest('details')
      if (stage) stage.open = true
      if (node && anchor?.library && anchor.conversation === id) return anchor.library(root, node)
      // A long smooth jump would mount every intermediate code block. Jump
      // directly and keep the result anchored while nearby math and code
      // acquire their final height, yielding immediately to a user gesture.
      const long = messages.length >= 60
      const stop = new AbortController()
      let frame: number
      const align = () => {
        if (stop.signal.aborted || !node) return
        const behavior =
          long ||
          document.documentElement.dataset.motion === 'minimal' ||
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth'
        const range = globalThis.CSS?.highlights?.get('astelume-current')?.values().next().value
        if (range instanceof Range) {
          const rect = range.getBoundingClientRect()
          if (rect.height && node.getBoundingClientRect().height > root.clientHeight) {
            root.scrollBy({
              top: rect.top - root.getBoundingClientRect().top - root.clientHeight / 2,
              behavior,
            })
            return
          }
        }
        const tall = node.getBoundingClientRect().height > root.clientHeight
        node.scrollIntoView?.({ block: tall ? 'start' : 'center', behavior })
      }
      frame = requestAnimationFrame(align)
      const flow = root.querySelector('.message-flow')
      if (long && flow && typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(align)
        })
        ro.observe(flow)
        const end = () => stop.abort()
        const expiry = window.setTimeout(end, 850)
        for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
          window.addEventListener(type, end, { capture: true, passive: true, signal: stop.signal })
        stop.signal.onabort = () => {
          window.clearTimeout(expiry)
          ro.disconnect()
        }
      }
      node?.classList.add('located-message')
      return () => {
        cancelAnimationFrame(frame)
        stop.abort()
        node?.classList.remove('located-message')
      }
    }
  }, [
    id,
    target?.id,
    selected?.offset,
    rendered,
    anchor,
    visible,
    active,
    query,
    anchor?.library ? null : windowSize,
  ])
  useLayoutEffect(() => {
    if (!finder || !active || !visible || !query.trim() || !canvas.current) return
    const { highlight } = finder
    const root = canvas.current
    const clean = highlight(root, query, selected)
    const row = selected && messageNode(root, selected.id)
    if (!clean || !row || typeof MutationObserver === 'undefined') return clean
    // Suspense swaps in Markdown, syntax and math after the jump. Recreate
    // ranges pointing into the replacement nodes, never mutate their text.
    let frame = 0
    const observer = new MutationObserver(() => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          highlight(root, query, selected)
        })
    })
    observer.observe(row, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      clean()
    }
  }, [messages, visible, active, query, selected, start, finder, rendered])
  function advance(step: number) {
    if (!matches) return
    jump(undefined)
    setIndex((position + matches + step) % matches)
  }
  function load(all: boolean) {
    const root = canvas.current
    if (root) previous.current = { height: root.scrollHeight, top: root.scrollTop }
    unpin()
    setSize({ id, count: all ? Infinity : messages.length - start + 24 })
  }
  const m = selected ? messages[selected.index] : undefined
  return {
    start,
    locate,
    reveal,
    release: () => jump(undefined),
    target: target?.id,
    controls: (
      <>
        <OpticalButton
          iconOnly
          variant="ghost"
          aria-label="搜索当前会话"
          title="搜索当前会话 Ctrl+F"
          aria-keyshortcuts="Control+F Meta+F"
          aria-expanded={visible}
          onClick={() => (visible ? close() : toggleSearch())}
        >
          <Search size={16} />
        </OpticalButton>
        {questions.length >= 3 && (
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="对话大纲"
            title="对话大纲"
            aria-expanded={outline}
            onClick={() => {
              close()
              setOutline(!outline)
            }}
          >
            <ListOrdered size={17} />
          </OpticalButton>
        )}
      </>
    ),
    bar: visible && (
      <section className="conversation-search" role="search" aria-label="会话内搜索">
        <div className="row">
          <input
            className="input"
            ref={input}
            autoFocus
            placeholder="查找本次对话"
            aria-label="会话关键词"
            value={query}
            maxLength={160}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
              jump(undefined)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                advance(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <span className="mono" role="status">
            {finder ? (
              <>
                {matches ? position + 1 : 0} / {matches}
              </>
            ) : finder === null ? (
              '搜索暂不可用，请联网重试'
            ) : (
              '…'
            )}
          </span>
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="上一处"
            disabled={!matches}
            onClick={() => advance(-1)}
          >
            <ChevronUp size={16} />
          </OpticalButton>
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="下一处"
            disabled={!matches}
            onClick={() => advance(1)}
          >
            <ChevronDown size={16} />
          </OpticalButton>
          <OpticalButton iconOnly variant="ghost" aria-label="关闭会话搜索" onClick={close}>
            <X size={16} />
          </OpticalButton>
        </div>
        {m && selected && (
          <p>
            {m.content.slice(Math.max(0, selected.offset - 22), selected.offset)}
            <mark>{m.content.slice(selected.offset, selected.offset + query.trim().length)}</mark>
            {m.content.slice(
              selected.offset + query.trim().length,
              selected.offset + query.trim().length + 35,
            )}
          </p>
        )}
      </section>
    ),
    outline: outline && questions.length >= 3 && (
      <aside className="outline-float" aria-label="对话大纲">
        <header className="spread">
          <strong>对话大纲</strong>
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="收起大纲"
            onClick={() => setOutline(false)}
          >
            <X size={15} />
          </OpticalButton>
        </header>
        {questions.map(({ message, index }, i) => (
          <button
            key={message.id}
            type="button"
            aria-current={anchor?.id === message.id ? 'location' : undefined}
            onClick={() => {
              jump({ conversation: id, id: message.id, index })
              setSize({ id, count: Math.max(count, messages.length - index) })
              setOutline(false)
            }}
          >
            <b className="mono">{i + 1}</b>
            <span>{message.content.trim().split('\n', 1)[0]?.slice(0, 90) || '附件消息'}</span>
          </button>
        ))}
      </aside>
    ),
    earlier: start > 0 && (
      <div className="earlier row">
        <OpticalButton variant="tint" onClick={() => load(false)}>
          加载更早 24 条
        </OpticalButton>
        <OpticalButton variant="ghost" onClick={() => load(true)}>
          全部展开
        </OpticalButton>
        <small>还有 {start} 条</small>
      </div>
    ),
  }
}
