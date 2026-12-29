import { textLimit, type Attachment } from '@astelume/core-sdk'

type Snippet = { language: string; lines: number }
export type DraftAttachment = Attachment & { snippet?: Snippet }

// Some WebViews expose a screenshot only through items. Prefer the file
// list when it contains the same image so a single paste never duplicates it.
export function clipboardFiles(data: DataTransfer) {
  const files = Array.from(data.files ?? [])
  if (files.some((f) => f.type.startsWith('image/'))) return files
  const images = Array.from(data.items ?? []).flatMap((item) => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return []
    return item.getAsFile() ?? []
  })
  return images.length ? images : files
}

const hints: [RegExp, string][] = [
  [/^(?:<!doctype html|<html\b|<div\b|<svg\b)/i, 'HTML / SVG'],
  [/^(?:from [\w.]+ import |(?:async )?def \w+\(|import \w+\s*$)/m, 'Python'],
  [/\b(?:interface|type|enum)\s+\w+\s*[<={]|\b(?:const|let) \w+\s*:\s*\w+/, 'TypeScript'],
  [/\b(?:import .+ from |(?:const|let|var) \w+\s*=|function \w+\s*\()|=>/, 'JavaScript'],
  [/^(?:use \w+::|(?:pub )?fn \w+\()/m, 'Rust'],
  [/^(?:package \w+|func \w+\()/m, 'Go'],
  [/^(?:select|insert into|update|create table)\s/i, 'SQL'],
  [/^[[{]\s*"[^"]+"\s*:/, 'JSON'],
  [/^#!.*\b(?:ba|z)?sh\b/, 'Shell'],
  [/^#{1,6} /m, 'Markdown'],
]
export function pastedSnippet(text: string, files: DraftAttachment[]): DraftAttachment | undefined {
  if (text.length < 1800 && (text.match(/\r\n?|\n/g)?.length ?? 0) < 23) return
  if (files.length >= 8) throw new Error('单次最多添加 8 个附件')
  if (text.includes('\0') || new TextEncoder().encode(text).length > textLimit)
    throw new Error('请粘贴不超过 512 KB 的纯文本')
  const sample = text.slice(0, 2000).trimStart()
  const language =
    sample.match(/^```([\w#+.-]{1,24})\s/)?.[1] ??
    hints.find(([pattern]) => pattern.test(sample))?.[1]
  const label = language ? '代码片段' : '文本片段'
  let index = 1
  while (files.some((f) => f.name === label + ' ' + index)) index++
  return {
    kind: 'text',
    name: label + ' ' + index,
    text,
    snippet: { language: language || '纯文本', lines: (text.match(/\r\n?|\n/g)?.length ?? 0) + 1 },
  }
}

// UI hints are ephemeral. Reuse the normal text-attachment path for token
// accounting, preflight, queued sends, redaction, storage and serialization.
export function messageFiles(files: DraftAttachment[]): Attachment[] {
  return files.map(({ snippet: _hint, ...attachment }) => attachment)
}
