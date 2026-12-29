import { parseDocument, stringify as yaml } from 'yaml'
import { parse as toml, stringify as serializeToml } from 'smol-toml'
export type Format = 'JSON' | 'YAML' | 'TOML'
export function parseSource(format: Format, text: string): unknown {
  if (text.length > 200000 || !text.trim()) throw new Error('请输入不超过 200,000 字符的内容')
  if (format === 'JSON') return JSON.parse(text)
  if (format === 'TOML') return toml(text)
  const doc = parseDocument(text, { schema: 'core', merge: false, uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) throw new Error('YAML 解析失败')
  return doc.toJS({ maxAliasCount: 0 })
}
export function formatSource(format: Format, text: string) {
  const data = parseSource(format, text)
  if (format === 'JSON') return JSON.stringify(data, null, 2)
  if (format === 'TOML') return serializeToml(data as ReturnType<typeof toml>)
  return yaml(data)
}

export function structuralDiff(a: unknown, b: unknown) {
  const out: string[] = []
  let count = 0
  const container = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !(v instanceof Date)
  function compare(left: unknown, right: unknown, path: string, depth: number) {
    if (++count > 30000 || depth > 64) throw new Error('结构过大')
    if (Object.is(left, right)) return
    if (container(left) && container(right) && Array.isArray(left) === Array.isArray(right)) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)])
      for (const key of keys)
        compare(
          Object.hasOwn(left, key) ? left[key] : undefined,
          Object.hasOwn(right, key) ? right[key] : undefined,
          path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'),
          depth + 1,
        )
      return
    }
    if (left instanceof Date && right instanceof Date && String(left) === String(right)) return
    const prefix = (path || '/') + '  '
    if (left !== undefined) out.push('- ' + prefix + JSON.stringify(left))
    if (right !== undefined) out.push('+ ' + prefix + JSON.stringify(right))
  }
  compare(a, b, '', 0)
  return out
}
export function tokenEstimate(text: string) {
  const wide =
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)
      ?.length ?? 0
  return wide + Math.ceil((text.length - wide) / 4)
}
