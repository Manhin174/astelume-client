import type { ConversationSummary, Conversation } from './types'

/** A path is a full snapshot. Missing parents (deleted, paged out, or a
 * partial import) must not make a sibling unreachable. Never follow a link
 * across a gateway/account boundary or recurse through untrusted edges. */
export function branchFamily(current: ConversationSummary, rows: ConversationSummary[]) {
  const byId = new Map(
    rows
      .filter((r) => r.gateway === current.gateway && r.source === current.source)
      .map((r) => [r.id, r]),
  )
  byId.set(current.id, current)
  const edges = new Map<string, Set<string>>()
  function connect(a: string, b: string) {
    const links = edges.get(a) ?? new Set<string>()
    links.add(b)
    edges.set(a, links)
  }
  for (const row of byId.values()) {
    for (const id of [row.parentId, row.branchRootId]) {
      if (id && id !== row.id) {
        connect(row.id, id)
        connect(id, row.id)
      }
    }
  }
  const seen = new Set([current.id])
  for (const id of seen) for (const next of edges.get(id) ?? []) seen.add(next)
  const family = [...byId.values()].filter((row) => seen.has(row.id))
  const children = new Map<string, ConversationSummary[]>()
  for (const row of family) {
    if (!row.parentId || !byId.has(row.parentId)) continue
    const list = children.get(row.parentId) ?? []
    list.push(row)
    children.set(row.parentId, list)
  }
  const order: { row: ConversationSummary; depth: number }[] = []
  const visited = new Set<string>()
  const roots = family.filter((row) => !row.parentId || !byId.has(row.parentId))
  for (const root of [...roots, ...family]) {
    const stack = [{ row: root, depth: 0 }]
    while (stack.length) {
      const node = stack.pop()!
      if (visited.has(node.row.id)) continue
      visited.add(node.row.id)
      order.push(node)
      for (const child of children.get(node.row.id) ?? [])
        stack.push({ row: child, depth: node.depth + 1 })
    }
  }
  return order
}

/** Derive live sibling links from the summaries, so undo/deletion never
 * requires editing an existing message in another tab. */
export function branchPagers(current: Conversation, rows: ConversationSummary[] = []) {
  const pages = new Map<string, string[]>()
  const groups = new Map<string, Map<string, string[]>>()
  const visible = new Set([current.id])
  const childOf = new Map<string, string>()
  for (const row of rows) {
    if (row.source !== current.source || row.gateway !== current.gateway) continue
    visible.add(row.id)
    const { parentId: parent, parentMessageId: pivot, id } = row
    if (!parent || !pivot) continue
    childOf.set(id, pivot)
    const links = groups.get(pivot) ?? new Map<string, string[]>()
    groups.set(pivot, links)
    for (const [a, b] of [
      [id, parent],
      [parent, id],
    ] as const) {
      const peers = links.get(a) ?? []
      peers.push(b)
      links.set(a, peers)
    }
  }
  for (const [point, links] of groups) {
    if (!links.has(current.id)) continue
    const family = new Set([current.id])
    for (const id of family) for (const neighbor of links.get(id) ?? []) family.add(neighbor)
    const pivot =
      current.parentMessageId === point
        ? (current.messages.find(
            (m) => current.parentId && m.siblingBranchIds?.includes(current.parentId),
          )?.id ?? point)
        : point
    const sorted = [...family].filter((id) => visible.has(id))
    sorted.sort(
      (a, b) =>
        Number(childOf.get(a) === point) - Number(childOf.get(b) === point) || a.localeCompare(b),
    )
    if (sorted.length > 1) pages.set(pivot, sorted)
  }
  return pages
}
