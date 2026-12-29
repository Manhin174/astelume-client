import { redactCredentials } from '@astelume/core-sdk'
import { expand, importCases, variables, type Variables, type Cell, success, rate } from './bench'

export type Target = { model: string; group: string }
export type SuiteDraft = { template: string; cases: Variables[]; targets: Target[] }
export type Suite = SuiteDraft & { name: string }
export const suiteKey = (scope: string, name = '') =>
  'astelume.suites.v1:' + encodeURIComponent(scope) + ':' + encodeURIComponent(name)

// The suite file is user-controlled data. Retain neither unknown properties nor prior result text.
export function validateSuite(source: unknown, secret: (text: string) => boolean): Suite {
  const data = source as Partial<Suite> | null
  if (
    !data ||
    typeof data.name !== 'string' ||
    !data.name.trim() ||
    data.name.length > 64 ||
    typeof data.template !== 'string' ||
    data.template.length > 16000 ||
    !Array.isArray(data.cases) ||
    !Array.isArray(data.targets) ||
    !data.targets.length ||
    data.targets.length > 4
  )
    throw new Error('请检查名称、模板和目标数量。')
  const { template } = data
  const names = variables(template)
  if (!names.length || names.length > 32) throw new Error('请检查模板变量。')
  const cases = importCases(JSON.stringify(data.cases))
  const targets = data.targets.map(({ model, group }) => {
    if (
      typeof model !== 'string' ||
      !model.trim() ||
      model.length > 160 ||
      typeof group !== 'string' ||
      !group.trim() ||
      group.length > 200 ||
      /[\u0000-\u001f\u007f]/.test(model + group)
    )
      throw new Error('请检查模型和分组。')
    return { model, group }
  })
  let size = 0
  for (const row of cases) size += expand(template, row).length * targets.length
  if (size > 2_000_000) throw new Error('样例展开后过大。')
  const result = { name: data.name.trim(), template, cases, targets }
  const raw = JSON.stringify(result)
  if (redactCredentials(raw) !== raw || secret(raw)) throw new Error('无法保存含凭据的评测套件。')
  return result
}
export function listSuites(scope: string, secret: (text: string) => boolean) {
  const rows: Suite[] = []
  try {
    const prefix = suiteKey(scope)
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      try {
        const suite = validateSuite(JSON.parse(localStorage.getItem(key) ?? 'null'), secret)
        if (key === suiteKey(scope, suite.name)) rows.push(suite)
      } catch {
        /* corrupt records stay out of previews */
      }
    }
  } catch {
    /* storage is optional */
  }
  return rows
}

export function saveSuite(scope: string, suite: Suite, secret: (text: string) => boolean) {
  const next = validateSuite(suite, secret)
  const key = suiteKey(scope, next.name)
  if (localStorage.getItem(key) !== null) throw new Error('此名称已有套件，请另取名称。')
  localStorage.setItem(key, JSON.stringify(next))
  return listSuites(scope, secret)
}
export function deleteSuite(scope: string, name: string, secret: (text: string) => boolean) {
  localStorage.removeItem(suiteKey(scope, name))
  return listSuites(scope, secret)
}
const average = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined
export function summaries(cells: Cell[], width: number) {
  if (width < 1 || width > 4 || !Number.isInteger(width)) return []
  return cells.slice(0, width).map(({ model, group }, i) => {
    const lane = cells.filter((_, j) => j % width === i)
    const done = lane.filter((c) => c.state !== '排队' && c.state !== '运行中')
    const ok = done.filter((c) => c.state === '成功')
    const totals = new Map<string, number>()
    let minimum = false,
      missing = 0
    for (const { message } of ok) {
      const cost = message?.cost
      if (cost && Number.isFinite(cost.total)) {
        totals.set(cost.currency, (totals.get(cost.currency) ?? 0) + cost.total)
        minimum ||= !!cost.minimum
      } else missing++
    }
    return {
      model,
      group,
      done: done.length,
      count: lane.length,
      success: done.length ? success(done) : undefined,
      ttft: average(ok.flatMap((c) => (c.message?.ttftMs == null ? [] : [c.message.ttftMs]))),
      throughput: average(
        ok.flatMap((c) => {
          const speed = rate(c.message)
          return speed === '' ? [] : [Number(speed)]
        }),
      ),
      totals,
      minimum,
      missing,
    }
  })
}
