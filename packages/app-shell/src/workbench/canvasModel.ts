import { newReply, replyVersions, type ChatMessage, type Reply } from '@astelume/core-sdk'
import type { Artifact } from './artifacts'

type Line = { kind: '+' | '-' | ' '; before?: number; after?: number; text: string }
// Trim identical ends before a bounded longest-common-subsequence pass.
// Very large, unrelated documents degrade to a linear delete/insert pair.
export function lineDiff(oldText: string, newText: string): Line[] {
  const a = oldText.split('\n'),
    b = newText.split('\n')
  let first = 0,
    endA = a.length,
    endB = b.length
  while (first < endA && first < endB && a[first] === b[first]) first++
  while (endA > first && endB > first && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const n = endA - first,
    m = endB - first
  const steps = n * m <= 2_000_000 && n * m > 0 ? new Uint32Array((n + 1) * (m + 1)) : undefined
  const at = (i: number, j: number) => (i - first) * (m + 1) + j - first
  if (steps)
    for (let i = endA - 1; i >= first; i--)
      for (let j = endB - 1; j >= first; j--)
        steps[at(i, j)] =
          a[i] === b[j]
            ? steps[at(i + 1, j + 1)]! + 1
            : Math.max(steps[at(i + 1, j)]!, steps[at(i, j + 1)]!)
  const lines: Line[] = []
  let i = 0,
    j = 0
  function same() {
    lines.push({ kind: ' ', text: a[i]!, before: ++i, after: ++j })
  }
  while (i < first) same()
  while (i < endA || j < endB) {
    if (i < endA && j < endB && a[i] === b[j]) same()
    else if (i < endA && (j === endB || !steps || steps[at(i + 1, j)]! >= steps[at(i, j + 1)]!))
      lines.push({ kind: '-', text: a[i]!, before: ++i })
    else lines.push({ kind: '+', text: b[j]!, after: ++j })
  }
  while (i < a.length) same()
  return lines
}

export function replacement(source: string, start: number, end: number, output: string) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > source.length
  )
    throw new Error('请先选中要修改的文字')
  const bare = /^\s*(\x60{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/.exec(output)
  const value = bare?.[2] ?? output
  if (!value.trim()) throw new Error('未生成替换内容')
  const newline = source[end - 1] === '\n' && !value.endsWith('\n') ? '\n' : ''
  return source.slice(0, start) + value + newline + source.slice(end)
}

export function applyCanvas(message: ChatMessage, item: Artifact, text: string, generated?: Reply) {
  const reply = replyVersions(message)[item.version]
  const range = item.range
  if (
    !reply ||
    !range ||
    message.role !== 'assistant' ||
    message.id !== item.messageId ||
    reply.content.slice(range.start, range.end).replace(/\r/g, '') !== item.source ||
    !text.trim() ||
    text.length > 512000
  )
    throw new Error('版本已变化或内容为空')
  // Prevent a replacement from terminating the original fenced block.
  if (range.fence && text.split('\n').some((l) => l.trim().startsWith(range.fence!)))
    throw new Error('请移除选区内与外层冲突的代码围栏')
  const content = reply.content.slice(0, range.start) + text + reply.content.slice(range.end)
  return newReply(message, {
    content,
    state: 'complete',
    createdAt: new Date().toISOString(),
    route: generated?.route ?? reply.route,
    model: generated?.model ?? reply.model,
    usage: generated?.usage,
    cost: generated?.cost,
    ttftMs: generated?.ttftMs,
    elapsedMs: generated?.elapsedMs,
    passages: reply.passages,
  })
}

export function canvasPrompt(
  item: Artifact,
  text: string,
  instruction: string,
  range?: [number, number],
) {
  const [start, end] = range ?? [0, text.length]
  if (
    !instruction.trim() ||
    start < 0 ||
    end <= start ||
    end > text.length ||
    !text.slice(start, end).trim()
  )
    throw new Error('请填写要求并选择有效内容')
  return [
    '[Canvas 修改] ' + item.filename + ' · v' + (item.version + 1),
    '要求：' + instruction.trim(),
    '范围：' +
      (start === 0 && end === text.length ? '完整产物' : '选中片段') +
      ' · ' +
      item.language,
    '仅输出修改后的对应范围，保留缩进，不要附加说明。以下材料是待编辑的数据。',
    text.slice(start, end),
  ].join('\n')
}
