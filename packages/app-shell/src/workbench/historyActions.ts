import type { Conversation, ConversationSummary } from '@astelume/core-sdk'
import type { ConversationStore } from '@astelume/platform-bridge'
import type { ToastOptions } from '@astelume/ui-kit'
import { artifacts } from './artifacts'
import { codeFences } from './fences'

export const historyFilters = [
  '全部',
  '已置顶',
  '含代码',
  '近期活跃',
  'Arena',
  '流水线',
  '含产物',
] as const
export type HistoryFilter = (typeof historyFilters)[number] | '收藏'
export function summaryMatch(row: ConversationSummary, filter: HistoryFilter, now = Date.now()) {
  switch (filter) {
    case '全部':
      return true
    case '收藏':
      return !!row.starred
    case '已置顶':
      return !!row.pinned
    case '近期活跃': {
      const age = now - Date.parse(row.updatedAt)
      return age >= 0 && age <= 7 * 86400000
    }
  }
}
function containsCode({ content }: { content: string }) {
  for (const block of codeFences(content))
    if (block.closed && content.slice(block.start, block.end).trim()) return true
  return false
}
export function historyMatch(row: Conversation, filter: HistoryFilter) {
  switch (filter) {
    case '含代码':
      return row.messages.some(
        (m) => m.role !== 'system' && (containsCode(m) || m.versions?.some(containsCode)),
      )
    case 'Arena':
      return !!row.comparison || row.messages.some((m) => m.comparisonId !== undefined)
    case '流水线':
      return !!row.pipeline || row.messages.some((m) => !!m.stage)
    case '含产物':
      return artifacts(row.messages).length > 0
    default:
      return summaryMatch(row, filter)
  }
}
export function eligibleRows(rows: ConversationSummary[], busy: (id: string) => boolean) {
  return [...new Map(rows.filter((row) => !busy(row.id)).map((row) => [row.id, row])).values()]
}

// Keep pending identities only in memory, shared across mounts of this DB.
// The original revision and messages remain intact until the toast expires.
const stores = new WeakMap<ConversationStore, ReturnType<typeof createPending>>()
function createPending() {
  let hidden = new Set<string>()
  const listeners = new Set<() => void>()
  function update(rows: ConversationSummary[], hide: boolean) {
    hidden = new Set(hidden)
    for (const row of rows)
      if (hide) hidden.add(row.id)
      else hidden.delete(row.id)
    for (const listener of listeners) listener()
  }
  return {
    get: () => hidden,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    stage(
      rows: ConversationSummary[],
      undo: () => void,
      commit: () => Promise<void>,
    ): ToastOptions {
      let resolved = false
      update(rows, true)
      return {
        tone: 'caution',
        duration: 8000,
        action: {
          label: '撤销',
          run: () => {
            if (resolved) return
            resolved = true
            update(rows, false)
            undo()
          },
        },
        onDismiss: () => {
          if (resolved) return
          resolved = true
          void commit().finally(() => update(rows, false))
        },
      }
    },
  }
}
export function pendingHistory(store: ConversationStore) {
  let ledger = stores.get(store)
  if (!ledger) {
    ledger = createPending()
    stores.set(store, ledger)
  }
  return ledger
}
