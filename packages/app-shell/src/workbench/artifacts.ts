import { redactCredentials, replyVersions, type ChatMessage } from '@astelume/core-sdk'
import { codeFences } from './fences'

const extensions = {
  html: 'html',
  css: 'css',
  javascript: 'js',
  svg: 'svg',
  mermaid: 'mmd',
  markdown: 'md',
  diff: 'diff',
  code: 'txt',
} as const
const labels = {
  html: 'HTML',
  css: 'CSS',
  javascript: 'JavaScript',
  svg: 'SVG',
  mermaid: 'Mermaid',
  markdown: 'Markdown',
  diff: 'Diff',
  code: '代码',
} as const
export type ArtifactKind = keyof typeof extensions
export type Artifact = {
  id: string
  source: string
  kind: ArtifactKind
  title: string
  language: string
  filename: string
  messageId: string
  version: number
  // Whole-document edits or a specific *closed* fence in a reply.
  range?: { start: number; end: number; fence?: string }
}
const aliases: Record<string, ArtifactKind> = {
  htm: 'html',
  js: 'javascript',
  md: 'markdown',
  mmd: 'mermaid',
  patch: 'diff',
  udiff: 'diff',
  'unified-diff': 'diff',
}
export function artifactKind(lang: string, source: string): ArtifactKind | undefined {
  const key = lang.toLowerCase()
  if (Object.hasOwn(extensions, key)) return key as ArtifactKind
  if (Object.hasOwn(aliases, key)) return aliases[key]
  if (/^[\w+-]+$/.test(key) || source.split('\n').length > 30) return 'code'
}

/** Reuse closed fences for immutable replies. A changed prefix can shift the
 * displayed filenames, even when the reply itself didn't change. */
export function createArtifactReader() {
  const cache = new WeakMap<ChatMessage, { offset: number; items: Artifact[] }>()
  return (messages: ChatMessage[]) => {
    const items: Artifact[] = []
    for (const message of messages) {
      if (message.role !== 'assistant') continue
      let row = cache.get(message)
      if (!row || row.offset !== items.length) {
        row = { offset: items.length, items: artifacts([message], items.length) }
        cache.set(message, row)
      }
      for (const item of row.items) items.push(item)
    }
    return items
  }
}
export function artifacts(messages: ChatMessage[], offset = 0) {
  const items: Artifact[] = []
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const versions = replyVersions(m)
    const document = versions.some(
      ({ content }) =>
        content.length > 1500 || content.split('\n').length > 35 || /^\s*#{1,6} .+\n/.test(content),
    )
    versions.forEach((reply, version) => {
      if (reply.state === 'queued') return
      const body = reply.content
      let count = 0
      function add(lang: string, source: string, range?: Artifact['range']) {
        const kind = artifactKind(lang, source)
        if (!kind || !source.trim()) return
        const id = m.id + '-' + version + '-' + count++
        items.push({
          id,
          source,
          range,
          kind,
          messageId: m.id,
          version,
          language: lang,
          title: labels[kind],
          filename:
            'astelume-' +
            (offset + items.length + 1) +
            '.' +
            (kind === 'code' && /^[a-z0-9]{1,10}$/i.test(lang) ? lang : extensions[kind]),
        })
      }
      // Accept matching fences only, including tilde fences. Never execute a
      // partially streamed block, or treat ordinary inline markup as a program.
      for (const block of codeFences(body)) {
        if (!block.closed) continue
        const { start, end, fence } = block
        add(block.language, body.slice(start, end).replace(/\r/g, ''), { start, end, fence })
      }
      if (reply.state === 'streaming') return
      for (const step of reply.steps ?? []) if (step.kind === 'diff') add('diff', step.content)
      const whole = { start: 0, end: body.length }
      if (/^\s*<svg\b/i.test(body)) add('svg', body, whole)
      else if (/^\s*(?:<!doctype html|<html\b)/i.test(body)) add('html', body, whole)
      else if (document) add('markdown', body, whole)
    })
  }
  return items
}
// Check the original prefix before flattening TSV. A leading tab or return is
// unsafe on its own, even when the following text is not a formula.
const spreadsheetPrefix =
  /^[\p{Z}\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f"]*[=+\-@\t\r\n＝＋－＠]/u

export function tableData(rows: string[][], csv: boolean, sensitive?: (text: string) => boolean) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const clean = sensitive?.(cell) ? '[已隐藏凭据]' : redactCredentials(cell)
          const text = spreadsheetPrefix.test(clean) ? "'" + clean : clean
          return csv
            ? '"' + text.replaceAll('"', '""') + '"'
            : text.replace(/[\r\n\t\u2028\u2029]+/g, ' ')
        })
        .join(csv ? ',' : '\t'),
    )
    .join(csv ? '\r\n' : '\n')
}
