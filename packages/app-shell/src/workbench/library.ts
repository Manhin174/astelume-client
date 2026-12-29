import { replyVersions, type Conversation, type ConversationScope } from '@astelume/core-sdk'
import type { ConversationStore, HistoryCursor } from '@astelume/platform-bridge'
import { pendingHistory } from './historyActions'
import { artifacts } from './artifacts'
import { codeFences } from './fences'

export const searchKinds = ['全部', '仅代码块', '仅助手回复', '仅已置顶会话'] as const
export const noFilters = {
  body: '',
  kind: '全部' as (typeof searchKinds)[number],
  snippet: '',
  language: '',
  model: '',
  group: '',
  from: '',
  to: '',
  starred: false,
  artifact: false,
  all: false,
}
export type Filters = typeof noFilters
export type Hit = {
  id: string
  title: string
  message: string
  version: number
  other: boolean
  historical: boolean
  role: string
  model: string
  group: string
  date: string
  time: string
  snippet: string
  match: string
  language?: string
}

function localDate(time: string) {
  const d = new Date(time)
  return Number.isFinite(d.getTime())
    ? [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
      ].join('-')
    : ''
}

export function excerpt(text: string, term: string, at: number) {
  let start = Math.max(0, at - 55)
  let end = start + Math.max(172, term.length + 96)
  if (/[\uDC00-\uDFFF]/.test(text[start] ?? '')) start--
  if (/[\uDC00-\uDFFF]/.test(text[end] ?? '')) end++
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}
const language = (id: string) => {
  switch (id.toLowerCase()) {
    case 'js':
      return 'javascript'
    case 'py':
      return 'python'
    case 'ts':
      return 'typescript'
    default:
      return id.toLowerCase()
  }
}
// Match literal text at offsets in the original string. Lowercasing the whole
// body can change its length (e.g. dotted capital I) and misplace a highlight.
export function literal(term: string) {
  return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
}

type Turn = Pick<
  Hit,
  'role' | 'message' | 'version' | 'historical' | 'model' | 'group' | 'time'
> & {
  text: string
  blocks?: { lang: string; text: string }[]
}
// Do not retain attachment data, reasoning, prompts, credentials or the DB
// payload itself. This projection is owned by one mounted search dialog.
export function indexConversation(c: Conversation, other = false) {
  const turns: Turn[] = []
  for (const m of c.messages) {
    if (m.role === 'system') continue
    const versions = m.versions?.length ? replyVersions(m) : [m]
    versions.forEach((v, version) =>
      turns.push({
        role: m.role,
        message: m.id,
        version,
        historical: version !== (m.version ?? versions.length - 1),
        text: v.content,
        model: v.route?.model ?? v.model ?? c.model,
        group: v.route?.group ?? c.group ?? 'auto',
        time: v.createdAt,
      }),
    )
  }
  return {
    id: c.id,
    title: c.title,
    time: c.updatedAt,
    pinned: c.pinned,
    starred: c.starred,
    model: c.model,
    other,
    turns,
    artifact: c.messages.some((m) => m.role === 'assistant' && artifacts([m]).length > 0),
  }
}
export type SearchDocument = ReturnType<typeof indexConversation>
function blocks(turn: Turn) {
  return (turn.blocks ??= Array.from(codeFences(turn.text))
    .filter((block) => block.closed && block.start < block.end)
    .map((block) => ({ lang: block.language, text: turn.text.slice(block.start, block.end) })))
}

export function searchIndex(
  documents: SearchDocument[],
  f: Filters,
  limit = Infinity,
  hidden?: ReadonlySet<string>,
) {
  const items: Hit[] = []
  let total = 0
  const body = f.body.trim()
  const match = literal(body)
  const codeOnly = f.kind === '仅代码块'
  const codeTerm = f.snippet.trim() || (codeOnly ? body : '')
  const codeMatch = literal(codeTerm)
  const lang = language(f.language.trim())
  const model = f.model.trim().toLowerCase()
  const group = f.group.trim().toLowerCase()
  const requireCode = !!(codeOnly || lang || codeTerm)
  for (const doc of documents) {
    if (
      hidden?.has(doc.id) ||
      (doc.other && !f.all) ||
      (f.starred && !doc.starred) ||
      (f.kind === '仅已置顶会话' && !doc.pinned) ||
      (f.artifact && !doc.artifact)
    )
      continue
    const before = total
    for (const turn of doc.turns) {
      if (f.kind === '仅助手回复' && turn.role !== 'assistant') continue
      if (model && !turn.model.toLowerCase().includes(model)) continue
      if (group && !turn.group.toLowerCase().includes(group)) continue
      const pos = body ? turn.text.search(match) : 0
      if (pos < 0) continue
      if (f.from || f.to) {
        const date = localDate(turn.time)
        if ((f.from && date < f.from) || (f.to && date > f.to)) continue
      }
      const block = requireCode
        ? blocks(turn).find(
            (b) =>
              (!lang || language(b.lang) === lang) &&
              (!codeTerm || codeMatch.test(b.text)) &&
              (!codeOnly || !body || match.test(b.text)),
          )
        : undefined
      if (requireCode && !block) continue
      if (++total > limit) continue
      const sample = block && (codeTerm || !body) ? block.text : turn.text
      const term = block && (codeTerm || !body) ? codeTerm : body
      items.push({
        id: doc.id,
        title: doc.title,
        other: doc.other,
        role: turn.role,
        message: turn.message,
        version: turn.version,
        historical: turn.historical,
        model: turn.model,
        group: turn.group,
        time: turn.time,
        date: localDate(turn.time),
        language: block?.lang,
        match: term,
        snippet: excerpt(sample, term, sample === turn.text ? pos : sample.search(codeMatch)),
      })
    }
    // A generated title often repeats the first prompt. Prefer the actual
    // message over a second result with no matching message to scroll to.
    if (
      before === total &&
      body &&
      !requireCode &&
      f.kind !== '仅助手回复' &&
      !model &&
      !group &&
      !f.from &&
      !f.to &&
      match.test(doc.title)
    ) {
      if (++total > limit) continue
      const latest = doc.turns.findLast((turn) => !turn.historical)
      items.push({
        id: doc.id,
        title: doc.title,
        other: doc.other,
        message: latest?.message ?? '',
        version: latest?.version ?? 0,
        historical: false,
        role: 'title',
        model: doc.model,
        group: '',
        time: doc.time,
        date: localDate(doc.time),
        match: body,
        snippet: latest ? excerpt(latest.text, '', 0) : '',
      })
    }
  }
  return { items, total }
}

export function findTurns(c: Conversation, f: Filters, other = false) {
  return searchIndex([indexConversation(c, other)], f).items
}

export async function readLibrary(
  db: ConversationStore,
  current: Conversation,
  all: boolean,
  signal: AbortSignal,
  update: (page: SearchDocument[]) => void,
  live: (id: string) => Conversation | undefined,
) {
  if (signal.aborted) return
  const scope: ConversationScope = { source: current.source, gateway: current.gateway }
  const same = (s: ConversationScope) => s.source === scope.source && s.gateway === scope.gateway
  const scopes = [scope]
  if (all) scopes.push(...((await db.listSearchScopes?.()) ?? []).filter((s) => !same(s)))
  let incomplete = false
  const seen = new Set<string>()
  const pending = pendingHistory(db)
  for (const s of scopes) {
    let cursor: HistoryCursor | null = null
    do {
      if (signal.aborted) return
      // Show recent results without waiting for a full 100-thread page.
      const page = await db.listConversationSummaries(s, cursor, seen.size ? 100 : 8)
      cursor = page.nextCursor
      const documents: SearchDocument[] = []
      for (let i = 0; i < page.items.length; i += 8) {
        if (signal.aborted) return
        const candidates = page.items.slice(i, i + 8).filter((r) => !pending.get().has(r.id))
        const rows = await Promise.allSettled(
          candidates.map(async ({ id }) =>
            current.id === id ? current : (live(id) ?? db.getConversation(id)),
          ),
        )
        if (signal.aborted) return
        for (const [i, result] of rows.entries()) {
          if (result.status === 'rejected') {
            incomplete = true
            continue
          }
          const c = result.value
          if (
            !c ||
            c.id !== candidates[i]?.id ||
            seen.has(c.id) ||
            pending.get().has(c.id) ||
            c.source !== s.source ||
            c.gateway !== s.gateway
          )
            continue
          seen.add(c.id)
          documents.push(indexConversation(c, !same(c)))
        }
      }
      if (!signal.aborted) update(documents)
    } while (cursor)
  }
  if (incomplete) throw new Error('部分本地记录无法读取')
}

export async function searchTurns(
  db: ConversationStore,
  current: Conversation,
  filters: Filters,
  signal: AbortSignal,
  update: (hits: Hit[], scanned: number) => void,
  live: (id: string) => Conversation | undefined,
) {
  const found: Hit[] = []
  let scanned = 0
  return readLibrary(
    db,
    current,
    filters.all,
    signal,
    (page) => {
      scanned += page.length
      for (const item of searchIndex(page, filters).items) found.push(item)
      update([...found], scanned)
    },
    live,
  )
}
