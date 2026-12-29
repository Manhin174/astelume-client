import { redactPrivate } from '@astelume/core-sdk'

export type Snapshot = {
  source: string
  createdAt: string
  generated: boolean
}
export type SnapshotBook = Map<string, Snapshot[]>

// Snapshots have no storage adapter. Bound both the number of retained drafts
// for one fence and the total text retained across conversations in this tab.
export function checkpoint(
  book: SnapshotBook,
  key: string,
  source: string,
  generated: boolean,
  sensitive: (value: string) => boolean,
) {
  const rows = book.get(key) ?? []
  if (
    !source.trim() ||
    source.length > 512000 ||
    rows[0]?.source === source ||
    sensitive(source) ||
    redactPrivate(source) !== source
  )
    return false
  const next = [{ source, generated, createdAt: new Date().toISOString() }, ...rows].slice(0, 24)
  book.delete(key)
  book.set(key, next)
  if (book.size > 32) book.delete(book.keys().next().value!)
  let remaining = 2_000_000
  for (const [id, items] of [...book].reverse()) {
    let end = 0
    for (const row of items) {
      if (row.source.length > remaining) break
      remaining -= row.source.length
      end++
    }
    if (!end) book.delete(id)
    else if (end < items.length) book.set(id, items.slice(0, end))
  }
  return true
}
