import { replyRate as rate } from '@astelume/core-sdk'
import type { ChatMessage } from '@astelume/core-sdk'
import { tableData } from '../workbench/artifacts'

export type Variables = Record<string, string>
const pattern = /\{\{\s*([\p{L}_][\p{L}\p{N}_.-]{0,63})\s*\}\}/gu
export function variables(template: string) {
  return [...new Set(Array.from(template.matchAll(pattern), (m) => m[1]!))]
}
export function expand(template: string, row: Variables) {
  let length = template.length
  return template.replace(pattern, (_, name: string) => {
    if (!Object.hasOwn(row, name) || !row[name]?.trim()) throw new Error('缺少变量 ' + name)
    length += row[name]!.length
    if (length > 100000) throw new Error('单个样例过长')
    return row[name]!
  })
}

function csv(text: string) {
  const rows: string[][] = []
  let row: string[] = [],
    value = '',
    quoted = false,
    end = false
  function field() {
    row.push(value)
    value = ''
    end = false
    if (row.length > 32) throw new Error('最多 32 列')
  }
  function newline() {
    field()
    if (row.some((cell) => cell.trim())) rows.push(row)
    row = []
    if (rows.length > 101) throw new Error('一次最多 100 个样例')
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') value += c
      else if (text[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        end = true
      }
    } else if (c === ',') field()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      newline()
    } else if (end) throw new Error('CSV 引号后有多余内容')
    else if (c === '"') {
      if (value) throw new Error('CSV 引号位置不正确')
      quoted = true
    } else value += c
  }
  if (quoted) throw new Error('CSV 引号未闭合')
  newline()
  const header = rows.shift()?.map((h) => h.trim())
  if (!header?.length || new Set(header).size !== header.length)
    throw new Error('CSV 缺少表头或列名重复')
  return rows.map((cells) => {
    if (cells.length !== header.length) throw new Error('CSV 列数不一致')
    return Object.fromEntries(header.map((h, i) => [h, cells[i]]))
  })
}
export function importCases(source: string): Variables[] {
  const text = source.replace(/^\uFEFF/, '').trim()
  if (!text || text.length > 2_000_000) throw new Error('文件为空或大于 2 MB')
  const json = /^[\[{]/.test(text) ? JSON.parse(text) : csv(text)
  const rows = Array.isArray(json) ? json : (json?.cases ?? json?.tests)
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw new Error('请提供 1 至 100 条记录')
  return rows.map((entry) => {
    const row = entry?.vars && typeof entry.vars === 'object' ? entry.vars : entry
    if (!row || Array.isArray(row) || typeof row !== 'object') throw new Error('样例必须为对象')
    const pairs = Object.entries(row)
    if (!pairs.length || pairs.length > 32) throw new Error('每个样例须有 1 至 32 个变量')
    return Object.fromEntries(
      pairs.map(([name, value]) => {
        if (
          !/^[\p{L}_][\p{L}\p{N}_.-]{0,63}$/u.test(name) ||
          ['constructor', 'prototype', '__proto__'].includes(name) ||
          !['number', 'boolean', 'string'].includes(typeof value) ||
          String(value).length > 30000
        )
          throw new Error('请检查列名和单元格内容')
        return [name, String(value)]
      }),
    )
  })
}

// Allocate work by index, publish each cell independently, and never start
// another paid request after cancellation.
export async function pool(
  size: number,
  concurrency: number,
  signal: AbortSignal,
  run: (i: number) => Promise<void>,
) {
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    size > 400 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 4
  )
    throw new Error('无效的批量设置')
  let next = 0
  async function worker() {
    while (next < size && !signal.aborted) {
      const index = next++
      await run(index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, concurrency) }, worker))
}
export type Cell = {
  prompt: string
  model: string
  group: string
  protocol: string
  state: '排队' | '运行中' | '成功' | '失败' | '已停止'
  message?: ChatMessage
  score?: string
}
export { rate }
export function success(cells: Cell[]) {
  return cells.length
    ? Math.round((1000 * cells.filter((c) => c.state === '成功').length) / cells.length) / 10
    : 0
}
export function csvReport(
  cells: Cell[],
  width: number,
  demo: boolean,
  sensitive?: (text: string) => boolean,
) {
  return (
    '\ufeff' +
    tableData(
      [
        [
          '来源',
          '样例',
          '输入',
          '模型',
          '分组',
          '协议',
          '状态',
          '输出',
          'TTFT (ms)',
          '总耗时 (ms)',
          '输入 Token',
          '输出 Token',
          'tok/s',
          '估算费用',
          '币种',
          '按最低价',
          '分组成功率 (%)',
          '人工评分 (1-5)',
        ],
        ...cells.map(({ prompt, model, group, protocol, state, message: m, score }, i) =>
          [
            demo ? '本地演示' : '网关',
            String(Math.floor(i / width) + 1),
            prompt,
            model,
            group,
            protocol,
            state,
            m?.content ?? '',
            m?.ttftMs,
            m?.elapsedMs,
            m?.usage?.inputTokens,
            m?.usage?.outputTokens,
            rate(m),
            m?.cost?.total,
            m?.cost?.currency,
            m?.cost?.minimum ? '是' : '',
            success(cells.filter((_, j) => j % width === i % width)),
            score,
          ].map((x) => (x == null ? '' : String(x))),
        ),
      ],
      true,
      sensitive,
    )
  )
}
