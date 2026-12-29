import type { WorkspaceEdit } from '@astelume/platform-bridge'
import { codeFences } from './fences'
import type { Artifact } from './artifacts'

/** One reply may contain a closed code fence for each file. Preserve the
 * writer's order and never combine different turns, versions or tool traces. */
export function patchChoices(items: Artifact[]) {
  const groups = new Map<string, Artifact[]>()
  for (const item of items) {
    if (item.kind !== 'diff' || !item.range) continue
    const key = JSON.stringify([item.messageId, item.version])
    const list = groups.get(key) ?? []
    list.push(item)
    groups.set(key, list)
  }
  return [...groups.values()].reverse().flatMap((list) => {
    const first = list[0]!
    if (list.length === 1) return list
    return [
      {
        ...first,
        id: first.id + '-set',
        filename: '本次回答的 ' + list.length + ' 个补丁',
        source: list.map((a) => a.source).join('\n'),
      },
      ...list,
    ]
  })
}

export interface DiffLine {
  op: '+' | '-' | ' '
  text: string
  noNewline?: boolean
}
export interface Hunk {
  header: string
  index: number
  remove: number
  lines: DiffLine[]
}
export interface FileDiff {
  path: string
  kind: 'create' | 'delete' | 'modify'
  hunks: Hunk[]
}
export interface ReviewedDiff {
  file: FileDiff
  original: string | null
  sha256: string | null
}

function invalid(): never {
  throw new Error('差异格式或路径不安全，请提供完整的文本 Unified Diff。')
}
function stale(): never {
  throw new Error('差异上下文不匹配，请重新读取工作区文件并生成补丁。')
}
function filename(header: string, side: 'a' | 'b') {
  const name = header.slice(4).split('\t')[0]!
  if (name === '/dev/null') return null
  const path = name.startsWith(side + '/') ? name.slice(2) : name
  if (
    path.length > 1024 ||
    path.split('/').length > 32 ||
    /[\\:*?"<>|\u0000-\u001F\u007f\u202a-\u202e\u2066-\u2069]/u.test(path) ||
    path
      .split('/')
      .some(
        (p) =>
          !p ||
          /[ .]$/.test(p) ||
          /^(?:\.git(?:ignore)?|node_modules|\.ssh|\.aws|\.env.*|id_(?:rsa|ed25519).*|.*\.(?:pem|pfx|key|p12)|(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\..*)?)$/i.test(
            p,
          ),
      )
  )
    invalid()
  return path
}
export function extractDiff(source: string) {
  if (source.length > 2 * 1024 * 1024) invalid()
  if (/^(?:diff --git |--- )/.test(source.trimStart())) return source.trimStart()
  const parts: string[] = []
  for (const f of codeFences(source)) {
    if (!/^(diff|patch|udiff|unified-diff)$/i.test(f.language)) continue
    if (!f.closed) invalid()
    parts.push(source.slice(f.start, f.end))
  }
  return parts.length ? parts.join('\n') : source
}
export function parseUnifiedDiff(source: string): FileDiff[] {
  const rows = extractDiff(source).replaceAll('\r\n', '\n').split('\n')
  if (rows.length > 40000) invalid()
  const files: FileDiff[] = []
  const seen = new Set<string>()
  let i = 0,
    total = 0
  while (i < rows.length) {
    if (rows[i] === '') {
      i++
      continue
    }
    if (rows[i]!.startsWith('diff --git ')) i++
    while (
      /^(?:index [\da-f]+\.\.[\da-f]+(?: 100(?:644|755))?|(?:new|deleted) file mode 100(?:644|755))$/i.test(
        rows[i] ?? '',
      )
    )
      i++
    if (!rows[i]?.startsWith('--- ') || !rows[i + 1]?.startsWith('+++ ')) invalid()
    const from = filename(rows[i++]!, 'a'),
      to = filename(rows[i++]!, 'b')
    const path = from ?? to
    if (!path || (from && to && from !== to) || seen.has(path.toLowerCase()) || files.length >= 64)
      invalid()
    seen.add(path.toLowerCase())
    const kind = !from ? 'create' : !to ? 'delete' : 'modify'
    const hunks: Hunk[] = []
    let end = 0,
      offset = 0
    while (rows[i]?.startsWith('@@')) {
      const header = rows[i++]!
      const match = /^@@ -(\d{1,8})(?:,(\d{1,8}))? \+(\d{1,8})(?:,(\d{1,8}))? @@(?: .*)?$/.exec(
        header,
      )
      if (!match || ++total > 1000) invalid()
      const remove = Number(match[2] ?? 1),
        insert = Number(match[4] ?? 1)
      const index = Number(match[1]) - (remove ? 1 : 0)
      if (
        index < end ||
        index + offset !== Number(match[3]) - (insert ? 1 : 0) ||
        (!remove && !insert)
      )
        invalid()
      if ((!from && (remove || index)) || (!to && insert)) invalid()
      const lines: DiffLine[] = []
      let oldCount = 0,
        newCount = 0,
        changed = false
      while (oldCount < remove || newCount < insert) {
        const row = rows[i++],
          op = row?.[0]
        if (!row || !(op === '+' || op === '-' || op === ' ')) invalid()
        if (op !== '-') newCount++
        if (op !== '+') oldCount++
        if (op !== ' ') changed = true
        const line: DiffLine = { op, text: row.slice(1) }
        if (rows[i] === '\\ No newline at end of file') {
          line.noNewline = true
          i++
        }
        lines.push(line)
      }
      if (oldCount !== remove || newCount !== insert || !changed) invalid()
      end = index + remove
      offset += insert - remove
      hunks.push({ header, index, remove, lines })
    }
    if (!hunks.length || (kind !== 'modify' && hunks.length !== 1)) invalid()
    files.push({ path, kind, hunks })
  }
  if (!files.length) invalid()
  return files
}

/** Only exact, zero-fuzz matches are accepted. Keep untouched line endings,
 * the original BOM and explicit missing-newline markers byte-for-byte. */
export function applyHunks(file: FileDiff, original: string | null, chosen?: ReadonlySet<number>) {
  if ((file.kind === 'create') !== (original === null)) stale()
  const value = original ?? ''
  const bom = value.startsWith('\ufeff') ? '\ufeff' : ''
  const text = value.slice(bom.length)
  const eol = text.match(/\r?\n/)?.[0] ?? '\n'
  const source = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const result: string[] = []
  let cursor = 0
  for (const [id, hunk] of file.hunks.entries()) {
    if (chosen && !chosen.has(id)) continue
    if (hunk.index < cursor || hunk.index > source.length) stale()
    while (cursor < hunk.index) result.push(source[cursor++]!)
    for (const line of hunk.lines) {
      if (line.op === '+') {
        result.push(line.text + (line.noNewline ? '' : eol))
      } else {
        const raw = source[cursor++]
        if (
          raw === undefined ||
          raw.replace(/\r?\n$/, '') !== line.text ||
          !raw.endsWith('\n') !== !!line.noNewline
        )
          stale()
        if (line.op === ' ') result.push(raw)
      }
    }
  }
  while (cursor < source.length) result.push(source[cursor++]!)
  if (result.some((line, i) => i < result.length - 1 && !line.endsWith('\n'))) invalid()
  if (file.kind === 'delete') {
    if (result.length) stale()
    return null
  }
  const after = bom + result.join('')
  if (new TextEncoder().encode(after).length > 512 * 1024) invalid()
  return after
}
export async function reviewFile(
  file: FileDiff,
  read: (path: string) => Promise<string>,
): Promise<ReviewedDiff> {
  const original = file.kind === 'create' ? null : await read(file.path)
  applyHunks(file, original)
  const digest =
    original === null
      ? null
      : await crypto.subtle.digest('SHA-256', new TextEncoder().encode(original))
  const sha256 =
    digest && Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return { file, original, sha256 }
}
export function selectedEdits(
  review: ReviewedDiff[],
  selected?: ReadonlyMap<string, ReadonlySet<number>>,
): WorkspaceEdit[] {
  return review.flatMap(({ file, original, sha256 }) => {
    const chosen = selected?.get(file.path)
    if (selected && !chosen?.size) return []
    return [
      { path: file.path, expectedSha256: sha256, content: applyHunks(file, original, chosen) },
    ]
  })
}
