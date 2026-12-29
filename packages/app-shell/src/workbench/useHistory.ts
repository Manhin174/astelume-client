import {
  eligibleRows,
  historyMatch,
  pendingHistory,
  summaryMatch,
  type HistoryFilter,
} from './historyActions'
import { useMemo, useSyncExternalStore, useCallback, useEffect, useRef, useState } from 'react'
import {
  branch,
  demoConversations,
  fuzzyMatch,
  type ChatMessage,
  type Conversation,
  type ConversationScope,
  type ConversationSummary,
} from '@astelume/core-sdk'
import { conversationSummary, type HistoryCursor } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { readPreference, savePreference } from '../appearance'

export type Thread = {
  conversation: Conversation
  controller: AbortController
  label: string
  targets: string[]
  phase: string
  stopLane?: (id: string) => void
  adopt?: (id: string) => boolean
}
const pageSize = 30
export const now = () => new Date().toISOString()
export const uuid = () => crypto.randomUUID()
const changed = () => window.dispatchEvent(new Event('astelume:history'))
const byRecent = (a: ConversationSummary, b: ConversationSummary) =>
  Number(!!b.pinned) - Number(!!a.pinned) ||
  b.updatedAt.localeCompare(a.updatedAt) ||
  b.id.localeCompare(a.id)
const interrupted = (m: ChatMessage) => m.state === 'streaming' || m.state === 'queued'

/** A thread owns its buffers and revision even when it isn't the visible one.
 * Writes are ordered CAS operations. Never resolve a late read into a different workspace. */
export function useHistory(scope: ConversationScope, blank: () => Conversation, visible: boolean) {
  const { adapter, notify, navigate, gateway } = useShell()
  const db = adapter.localDb
  const [current, setCurrent] = useState(blank)
  const [history, setHistory] = useState<ConversationSummary[]>([])
  const pending = pendingHistory(db)
  const hidden = useSyncExternalStore(pending.subscribe, pending.get)
  const visibleRows = useMemo(() => history.filter((row) => !hidden.has(row.id)), [history, hidden])
  const [cursor, setCursor] = useState<HistoryCursor | null>(null)
  const [ready, setReady] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [, redraw] = useState(0)
  const active = useRef(new Map<string, Thread>())
  const blocked = useRef(new Map<string, Conversation>())
  const unread = useRef(new Map<string, ConversationSummary & { label: string; phase: string }>())
  const latest = useRef(current)
  const reading = useRef(0)
  const writes = useRef(Promise.resolve())
  const generation = useRef(0)
  const isVisible = useRef(visible)
  isVisible.current = visible
  const makeBlank = useRef(blank)
  makeBlank.current = blank
  const signal = useCallback(() => redraw((v) => v + 1), [])
  const remember = useCallback((c: Conversation) => {
    setHistory((old) =>
      [conversationSummary(c), ...old.filter((x) => x.id !== c.id)].sort(byRecent),
    )
  }, [])
  const show = useCallback((c: Conversation) => {
    latest.current = c
    unread.current.delete(c.id)
    setCurrent(c)
  }, [])
  const publish = useCallback((c: Conversation) => {
    const run = active.current.get(c.id)
    if (run) run.conversation = c
    if (blocked.current.has(c.id)) blocked.current.set(c.id, c)
    if (latest.current.id === c.id) {
      latest.current = c
      setCurrent(c)
    }
  }, [])
  const persist = useCallback(
    (c: Conversation, upserts: ChatMessage[], removed: string[] = [], replaceMessages = false) => {
      if (blocked.current.has(c.id)) return Promise.resolve(false)
      const ticket = generation.current
      const optimistic = { ...c, revision: c.revision + 1 }
      publish(optimistic)
      remember(optimistic)
      const action = writes.current.then(async () => {
        if (blocked.current.has(c.id)) return false
        try {
          const { messages, ...metadata } = c
          await db.applyChange({
            id: c.id,
            revision: c.revision,
            metadata,
            upserts: replaceMessages ? messages : upserts,
            removed,
            replaceMessages,
          })
          changed()
          return true
        } catch (error) {
          if (ticket === generation.current) {
            blocked.current.set(
              c.id,
              active.current.get(c.id)?.conversation ??
                (latest.current.id === c.id ? latest.current : optimistic),
            )
            signal()
            notify(
              String(error).includes('revision_conflict')
                ? '另一窗口已修改会话，请重新载入或另存副本'
                : '会话保存失败，请检查存储空间或另存副本',
            )
          }
          return false
        }
      })
      writes.current = action.then(() => undefined)
      return action
    },
    [db, publish, remember, notify, signal],
  )

  useEffect(() => {
    const ticket = ++reading.current
    const runs = active.current
    const epoch = ++generation.current
    // The recency index predates pins and folders. Bring forward bookmarked
    // summaries in bounded pages, without fetching any of their messages.
    async function loadBookmarks(cursor: HistoryCursor | null, first: ConversationSummary[]) {
      const summaries = [...first]
      let next = cursor
      while (next && generation.current === epoch) {
        const page = await db.listConversationSummaries(scope, next, 100)
        if (generation.current !== epoch) return
        summaries.push(...page.items)
        const marked = page.items.filter(
          (row) => row.pinned || row.starred || row.projectId || row.parentId,
        )
        if (marked.length)
          setHistory((old) => {
            const ids = new Set(old.map((row) => row.id))
            return [...old, ...marked.filter((row) => !ids.has(row.id))].sort(byRecent)
          })
        next = page.nextCursor
      }
      if (generation.current !== epoch) return
      const roots = new Set(summaries.flatMap((r) => [r.parentId, r.branchRootId]))
      setHistory((old) => {
        const known = new Set(old.map((row) => row.id))
        return [...old, ...summaries.filter((r) => roots.has(r.id) && !known.has(r.id))].sort(
          byRecent,
        )
      })
    }
    blocked.current.clear()
    unread.current.clear()
    setHistory([])
    setCursor(null)
    setReady(false)
    setSwitching(false)
    async function load() {
      let first: Conversation | undefined
      try {
        await writes.current
        let page = await db.listConversationSummaries(scope, null, pageSize)
        if (ticket !== reading.current) return
        const seed = 'astelume.demo.conversations.v1'
        if (scope.source === 'demo' && !page.items.length && !readPreference(seed, false)) {
          const result = await Promise.allSettled(
            demoConversations().map((c) => db.saveConversation(c)),
          )
          if (
            result.every(
              (r) => r.status === 'fulfilled' || String(r.reason).includes('revision_conflict'),
            )
          )
            savePreference(seed, true)
          page = await db.listConversationSummaries(scope, null, pageSize)
          changed()
        }
        const last = page.items.find((row) => !pending.get().has(row.id))
        if (
          last &&
          !(scope.source === 'demo' && last.id.startsWith('demo-') && last.revision === 1)
        )
          first = await db.getConversation(last.id)
        if (ticket !== reading.current) return
        setHistory(page.items.sort(byRecent))
        setCursor(page.nextCursor)
        if (page.nextCursor)
          void loadBookmarks(page.nextCursor, page.items).catch(() => {
            if (epoch === generation.current) notify('部分早期标记会话尚未载入，可以手动载入更多')
          })
      } catch {
        if (ticket === reading.current) notify('本地历史暂不可用')
      }
      if (ticket !== reading.current) return
      show(first ? resume(first) : makeBlank.current())
      setReady(true)
    }
    void load()
    return () => {
      reading.current++
      generation.current++
      for (const { controller, conversation: c } of runs.values()) {
        controller.abort()
        const partial = resume(c)
        if (c.messages.some(interrupted) && !blocked.current.has(c.id)) {
          writes.current = writes.current
            .then(async () => {
              await db.saveConversation(
                partial,
                partial.messages.filter((_, i) => interrupted(c.messages[i]!)),
              )
            })
            .catch(() => notify('未能保存中断的会话'))
        }
      }
      runs.clear()
    }
  }, [db, scope, show, notify, refresh])

  useEffect(() => {
    if (visible && unread.current.delete(current.id)) signal()
  }, [visible, current.id, signal])

  const select = useCallback(
    async ({ id }: { id: string }, reload = false) => {
      if (pending.get().has(id)) return
      const ticket = ++reading.current
      try {
        const live = active.current.get(id)
        let next = live?.conversation ?? (!reload ? blocked.current.get(id) : undefined)
        if (!next) {
          setSwitching(true)
          await writes.current
          next = await db.getConversation(id)
        }
        if (ticket !== reading.current) return
        if (pending.get().has(id)) return
        if (!next || next.source !== scope.source || next.gateway !== scope.gateway) {
          notify('此会话已删除或属于其他工作区')
          return
        }
        if (reload) blocked.current.delete(id)
        show(live ? live.conversation : resume(next))
        remember(next)
      } catch {
        notify('无法载入会话')
      } finally {
        if (ticket === reading.current) setSwitching(false)
      }
    },
    [db, scope, notify, remember, show],
  )

  useEffect(() => {
    if (!ready) return
    let mounted = true
    function transfer(id: string) {
      if (!mounted) return
      navigate('workbench')
      void select({ id })
    }
    const off = adapter.shell.onTransfer?.(transfer).catch(() => undefined)
    const open = (event: Event) => transfer((event as CustomEvent<string>).detail)
    const reload = () => {
      if (!active.current.size && !blocked.current.size) setRefresh((v) => v + 1)
    }
    window.addEventListener('astelume:workspace-reload', reload)
    window.addEventListener('astelume:open-conversation', open)
    return () => {
      mounted = false
      void off?.then((fn) => fn?.())
      window.removeEventListener('astelume:workspace-reload', reload)
      window.removeEventListener('astelume:open-conversation', open)
    }
  }, [ready, select, adapter, navigate])

  function start(next: Conversation = makeBlank.current()) {
    reading.current++
    setSwitching(false)
    show(next)
  }
  async function more() {
    if (!cursor) return
    const ticket = generation.current
    try {
      const page = await db.listConversationSummaries(scope, cursor, pageSize)
      if (ticket !== generation.current) return
      setCursor(page.nextCursor)
      setHistory((old) =>
        [...old, ...page.items.filter((c) => !old.some((x) => x.id === c.id))].sort(byRecent),
      )
    } catch {
      notify('无法载入更多会话')
    }
  }
  function unavailable(id: string) {
    return active.current.has(id) || blocked.current.has(id) || pending.get().has(id)
  }
  function remove(
    input: ConversationSummary | ConversationSummary[],
    detach: (id: string) => void,
  ) {
    const rows = eligibleRows(Array.isArray(input) ? input : [input], unavailable)
    if (!rows.length) {
      notify('所选会话正在生成或存在冲突，已跳过')
      return
    }
    const ids = new Set(rows.map((row) => row.id))
    const ticket = generation.current
    const restore = ids.has(latest.current.id) ? latest.current : undefined
    if (restore) start()
    const blank = latest.current
    const undo = () => {
      if (ticket !== generation.current) return
      if (restore && latest.current === blank && !blank.messages.length) show(restore)
      notify('已恢复 ' + rows.length + ' 条会话', { tone: 'positive' })
    }
    async function commit() {
      const removed = new Set<string>()
      await writes.current
      for (const row of rows) {
        if (active.current.has(row.id) || blocked.current.has(row.id)) continue
        try {
          await db.deleteConversation(row.id, row.revision)
          removed.add(row.id)
          unread.current.delete(row.id)
          detach(row.id)
        } catch {
          /* Revision changed or storage unavailable. Keep the thread. */
        }
      }
      if (removed.size) {
        changed()
        if (ticket === generation.current)
          setHistory((old) => old.filter((row) => !removed.has(row.id)))
      }
      if (removed.size !== rows.length)
        notify('部分会话已变化或无法删除，已保留原记录', { tone: 'caution' })
    }
    notify('已移除 ' + rows.length + ' 条会话', pending.stage(rows, undo, commit))
  }
  function change(
    patch: Partial<Conversation>,
    upserts: ChatMessage[] = [],
    removed: string[] = [],
  ) {
    const row = latest.current
    if (active.current.has(row.id) || blocked.current.has(row.id)) return
    const next = { ...row, ...patch }
    if (row.revision || next.messages.length) void persist(next, upserts, removed)
    else show(next)
  }
  async function organize(
    row: ConversationSummary,
    patch: Partial<Pick<Conversation, 'title' | 'pinned' | 'starred' | 'projectId'>>,
  ) {
    if (unavailable(row.id)) return
    if (patch.title && gateway.containsSecret(patch.title)) {
      notify('请移除会话标题中的凭据')
      return
    }
    if (latest.current.id === row.id) return persist({ ...latest.current, ...patch }, [])
    const ticket = generation.current
    try {
      await writes.current
      const c = await db.getConversation(row.id)
      if (ticket !== generation.current || unavailable(row.id)) return
      if (
        !c ||
        c.revision !== row.revision ||
        c.gateway !== scope.gateway ||
        c.source !== scope.source
      )
        throw new Error()
      return await persist({ ...c, ...patch }, [])
    } catch {
      notify('会话已变化，请刷新后重新操作')
    }
  }
  // A folder owns references only. Detach metadata without rewriting any
  // messages, including in pages that have not been opened in the sidebar.
  async function detachProject(projectId: string) {
    const ticket = generation.current
    if (latest.current.projectId === projectId && !latest.current.revision)
      change({ projectId: undefined })
    let next: HistoryCursor | null = null
    try {
      await writes.current
      do {
        const page = await db.listConversationSummaries(scope, next, 100)
        next = page.nextCursor
        for (const row of page.items) {
          if (ticket !== generation.current) return
          if (row.projectId !== projectId) continue
          const saved = await db.getConversation(row.id)
          if (ticket !== generation.current) return
          const c =
            active.current.get(row.id)?.conversation ??
            (latest.current.id === row.id ? latest.current : saved)
          if (c?.projectId === projectId) await persist({ ...c, projectId: undefined }, [])
        }
      } while (next && ticket === generation.current)
    } catch {
      notify('项目已移除，部分会话归类可能未能更新')
    }
  }
  async function fork(messageId?: string) {
    const c = latest.current
    const copy = messageId
      ? branch(c, messageId, uuid(), now())
      : { ...c, id: uuid(), revision: 0, title: c.title + ' · 副本', updatedAt: now() }
    start(resume(copy))
    await persist(latest.current, latest.current.messages)
  }
  async function search(
    query: string,
    signal: AbortSignal,
    limit = Infinity,
    filter: HistoryFilter = '全部',
  ) {
    const found: ConversationSummary[] = []
    const time = Date.now()
    let next: HistoryCursor | null = null
    do {
      const page = await db.listConversationSummaries(scope, next, 100)
      next = page.nextCursor
      for (const row of page.items) {
        if (signal.aborted) return []
        if (found.length >= limit) return found.sort(byRecent)
        const matches = summaryMatch(row, filter, time)
        if (pending.get().has(row.id) || matches === false) continue
        let match: Conversation | undefined
        if (matches === undefined) {
          match = active.current.get(row.id)?.conversation ?? (await db.getConversation(row.id))
          if (!match || !historyMatch(match, filter)) continue
        }
        if (!query.trim() || fuzzyMatch(row.title + ' ' + row.model, query)) {
          found.push(row)
          continue
        }
        const c =
          match ?? active.current.get(row.id)?.conversation ?? (await db.getConversation(row.id))
        if (
          c?.messages.some(
            (m) =>
              fuzzyMatch(m.content, query) || m.versions?.some((v) => fuzzyMatch(v.content, query)),
          )
        )
          found.push(row)
      }
    } while (next && !signal.aborted)
    return found.sort(byRecent)
  }
  function finish(thread: Thread) {
    const c = thread.conversation
    if (active.current.get(c.id) !== thread) return
    active.current.delete(c.id)
    if (latest.current.id !== c.id || !isVisible.current) {
      const replies = c.messages.filter((m) => thread.targets.includes(m.id))
      const phase = blocked.current.has(c.id)
        ? '保存失败'
        : replies.some((m) => m.state === 'error')
          ? '生成失败'
          : replies.some((m) => m.state === 'stopped')
            ? '已停止'
            : '已完成未读'
      unread.current.set(c.id, { ...conversationSummary(c), label: thread.label, phase })
    }
    signal()
  }
  return {
    history: visibleRows,
    unavailable,
    hidden,
    cursor,
    current,
    ready,
    switching,
    detachProject,
    active,
    latest,
    signal,
    show,
    persist,
    publish,
    finish,
    start,
    more,
    search,
    select,
    remove,
    change,
    organize,
    fork,
    unread: [...unread.current.values()].filter((r) => !hidden.has(r.id)),
    threads: [...active.current.values()],
    busy: active.current.has(current.id),
    conflict: blocked.current.has(current.id),
    stop: (id = current.id) => active.current.get(id)?.controller.abort(),
  }
}
function resume(c: Conversation) {
  return c.messages.some(interrupted)
    ? {
        ...c,
        messages: c.messages.map((m) => (interrupted(m) ? { ...m, state: 'stopped' as const } : m)),
      }
    : c
}
export type HistoryState = ReturnType<typeof useHistory>
