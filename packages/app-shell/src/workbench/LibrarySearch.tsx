import { useEffect, useMemo, useRef, useState } from 'react'
import { OpticalButton } from '@astelume/ui-kit'
import { Search, SlidersHorizontal } from 'lucide-react'
import { replyVersions, type Conversation } from '@astelume/core-sdk'
import { useShell } from '../context'
import {
  literal,
  noFilters,
  readLibrary,
  searchIndex,
  searchKinds,
  type Filters,
  type Hit,
  type SearchDocument,
} from './library'
import { revealHit } from './revealHit'
import type { Chat } from './useConversations'
import type { useTranscriptTools } from './TranscriptTools'
import './commands.css'
import './library.css'

function Mark({ text, term }: { text: string; term: string }) {
  if (!term) return text
  const pattern = literal(term)
  const pos = text.search(pattern)
  if (pos < 0) return text
  if (text.length > 512)
    return (
      <>
        {text.slice(0, pos)}
        <mark>{text.slice(pos, pos + term.length)}</mark>
        {text.slice(pos + term.length)}
      </>
    )
  return text
    .split(new RegExp('(' + pattern.source + ')', 'iu'))
    .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
}
function stamp(hit: Hit) {
  const time = new Date(hit.time)
  return hit.date && hit.date + ' ' + time.toTimeString().slice(0, 5)
}

export default function LibrarySearch({
  chat,
  query,
  close,
  locate,
  advanced = false,
}: {
  chat: Chat
  query: string
  close: () => void
  locate: ReturnType<typeof useTranscriptTools>['locate']
  advanced?: boolean
}) {
  const { adapter, navigate, notify } = useShell()
  const [filters, setFilters] = useState({ ...noFilters, body: query })
  const [showAdvanced, expand] = useState(advanced)
  const [docs, setDocs] = useState<SearchDocument[]>([])
  const [limit, more] = useState(50)
  const [status, report] = useState('')
  const [reader, read] = useState<{ c: Conversation; hit: Hit }>()
  const target = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { current, active, hidden } = chat
  const { items, total } = useMemo(
    () => searchIndex(docs, filters, limit, hidden),
    [docs, filters, limit, hidden],
  )
  function set(next: Filters) {
    setFilters(next)
    more(50)
    if (list.current) list.current.scrollTop = 0
  }
  useEffect(() => {
    const controller = new AbortController()
    setDocs([])
    report('正在检索本地记录…')
    void readLibrary(
      adapter.localDb,
      current,
      filters.all,
      controller.signal,
      (page) => setDocs((rows) => rows.concat(page)),
      (id) => active.current.get(id)?.conversation,
    )
      .then(() => {
        if (!controller.signal.aborted) report('')
      })
      .catch(() => {
        if (!controller.signal.aborted) report('部分本地记录无法读取，请重试')
      })
    return () => controller.abort()
  }, [adapter, filters.all, current.source, current.gateway, current.id, active])
  useEffect(() => {
    if (reader) target.current?.scrollIntoView({ block: 'center' })
    else input.current?.focus()
  }, [reader])
  async function jump(hit: Hit) {
    close()
    navigate('workbench')
    if (chat.latest.current.id !== hit.id) await chat.select({ id: hit.id })
    const row = chat.latest.current
    if (row.id !== hit.id || !hit.message) return
    if (!row.messages.some((m) => m.id === hit.message)) {
      notify('这条消息已经变更，请重新搜索')
      return
    }
    const term = hit.role === 'title' || hit.historical ? '' : hit.match
    locate(row, hit.message, revealHit(term, !!hit.language))
  }
  async function open(hit: Hit) {
    if (!hit.other && !hit.historical) {
      await jump(hit)
      return
    }
    try {
      const c = await adapter.localDb.getConversation(hit.id)
      if (!c || hidden.has(c.id)) throw new Error()
      read({ c, hit })
    } catch {
      report('此会话已不可用')
    }
  }
  return reader ? (
    <section className="stack library-search">
      <div className="row wrap">
        <OpticalButton onClick={() => read(undefined)}>返回搜索结果</OpticalButton>
        <small>只读 · {reader.c.title}</small>
        {!reader.hit.other && (
          <OpticalButton onClick={() => void jump(reader.hit)}>定位到当前版本</OpticalButton>
        )}
      </div>
      <div className="library-results">
        {reader.c.messages
          .filter((m) => m.role !== 'system')
          .map((m) => {
            const selected = m.id === reader.hit.message
            const turn = selected ? (replyVersions(m)[reader.hit.version] ?? m) : m
            return (
              <article key={m.id} ref={selected ? target : undefined} data-selected={selected}>
                <strong>{m.role === 'user' ? '我' : (turn.model ?? reader.c.model)}</strong>
                <pre>
                  <Mark text={turn.content} term={reader.hit.match} />
                </pre>
              </article>
            )
          })}
      </div>
    </section>
  ) : (
    <div className="stack library-search">
      <label className="command-input">
        <Search size={18} />
        <input
          ref={input}
          aria-label="搜索消息正文"
          data-autofocus
          placeholder="搜索会话标题、消息正文或代码…"
          value={filters.body}
          autoComplete="off"
          maxLength={256}
          onChange={(e) => set({ ...filters, body: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            const first = list.current?.querySelector<HTMLButtonElement>('button')
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              first?.focus()
            } else if (e.key === 'Enter') {
              e.preventDefault()
              first?.click()
            }
          }}
        />
      </label>
      <div className="library-kinds" role="group" aria-label="全局搜索筛选">
        {searchKinds.map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={kind === filters.kind}
            onClick={() => set({ ...filters, kind })}
          >
            {kind}
          </button>
        ))}
      </div>
      <div className="spread library-status">
        <small role="status">
          {status ||
            '本机 ' + docs.length + ' 个会话 · ' + (total ? total + ' 条结果' : '没有匹配结果')}
        </small>
        <button type="button" aria-expanded={showAdvanced} onClick={() => expand(!showAdvanced)}>
          <SlidersHorizontal size={14} /> 高级筛选
        </button>
      </div>
      {showAdvanced && (
        <>
          <div className="library-fields">
            {(
              [
                ['language', '代码语言'],
                ['snippet', '代码片段'],
                ['model', '模型'],
                ['group', '分组'],
                ['from', '开始日期'],
                ['to', '结束日期'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="field">
                {label}
                <input
                  className="input"
                  type={k === 'from' || k === 'to' ? 'date' : 'text'}
                  autoComplete="off"
                  maxLength={256}
                  value={filters[k]}
                  onChange={(e) => set({ ...filters, [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="row wrap">
            {(
              [
                ['starred', '仅星标'],
                ['artifact', '含产物'],
                ['all', '含其他工作区（只读）'],
              ] as const
            ).map(([k, label]) => (
              <button
                type="button"
                key={k}
                className="feature-pill"
                aria-pressed={filters[k]}
                onClick={() => set({ ...filters, [k]: !filters[k] })}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      <div
        className="library-results"
        ref={list}
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement)) return
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          const next =
            e.key === 'ArrowUp'
              ? (e.target.previousElementSibling ?? input.current)
              : e.target.nextElementSibling
          if (next instanceof HTMLElement) next.focus()
        }}
      >
        {items.map((hit) => (
          <button
            type="button"
            key={JSON.stringify([hit.id, hit.message, hit.version, hit.role])}
            disabled={!chat.ready || chat.switching || chat.conflict}
            onClick={() => void open(hit)}
          >
            <strong>
              <Mark text={hit.title} term={filters.body.trim()} />
              {hit.role === 'title' && ' · 标题'}
              {hit.other && ' · 其他工作区'}
              {hit.historical && ' · 历史版本 ' + (hit.version + 1)}
            </strong>
            <small>
              <time className="mono" dateTime={hit.time}>
                {stamp(hit)}
              </time>
              {hit.role !== 'title' && (
                <>
                  {' '}
                  · {hit.role === 'user' ? '我' : '助手 · ' + hit.model} / {hit.group}
                </>
              )}
              {hit.language && ' · ' + hit.language}
            </small>
            <span className={hit.language ? 'mono' : undefined}>
              <Mark text={hit.snippet} term={hit.match} />
            </span>
          </button>
        ))}
        {total > limit && (
          <OpticalButton onClick={() => more(limit + 50)}>显示更多结果</OpticalButton>
        )}
      </div>
    </div>
  )
}
