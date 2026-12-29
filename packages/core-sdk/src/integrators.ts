import { applyEdits, modify, parse, visit, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import manifest from './tools.json'
import { asRecord } from './health'
import { maskKey, normalizeBaseUrl } from './security'
import type { ConfigPreview, ToolConfig, ToolDefinition, ToolId } from './types'

const definitions = manifest.integrations
export const TOOL_GUIDES = manifest.guides
export const TOOL_TARGETS: readonly ToolDefinition[] = definitions as ToolDefinition[]
// Cursor and Cline share a visual row but have distinct, allowlisted file targets.
export const TOOLS = TOOL_TARGETS.filter((t) => t.id !== 'cline')
export function toolDefinition(id: ToolId): ToolDefinition {
  const tool = TOOL_TARGETS.find((t) => t.id === id)
  if (!tool) throw new Error('未知工具')
  return tool
}
export function gatewayFields(config: ToolConfig, legacy = false): Record<string, string> {
  const base = normalizeBaseUrl(config.baseUrl)
  const spec = definitions.find((t) => t.id === config.tool)
  if (!spec) throw new Error('未知工具')
  const fields = legacy && spec.legacyFields ? spec.legacyFields : spec.fields
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value === '$BASE'
        ? base
        : value === '$V1'
          ? base + '/v1'
          : value === '$MODELS'
            ? base + '/v1/models'
            : value,
    ]),
  )
}

function recordAt(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((memo, key) => asRecord(memo)[key], root)
}

const invalid = '原配置格式异常或存在冲突，已停止写入'
function parseConfig(text: string, toml: boolean): Record<string, unknown> {
  try {
    const errors: ParseError[] = []
    if (!toml) {
      // Duplicated names make a human preview disagree with some JSON readers.
      const stack: Set<string>[] = []
      visit(
        text,
        {
          onObjectBegin: () => {
            stack.push(new Set())
          },
          onObjectEnd: () => {
            stack.pop()
          },
          onObjectProperty: (name) => {
            const keys = stack.at(-1)!
            if (keys.has(name)) throw new Error(invalid)
            keys.add(name)
          },
        },
        { allowTrailingComma: true },
      )
    }
    const original: unknown = toml
      ? parseToml(text)
      : parse(text, errors, { allowTrailingComma: true })
    if (errors.length || !original || Array.isArray(original) || typeof original !== 'object')
      throw new Error()
    return original as Record<string, unknown>
  } catch {
    throw new Error(invalid)
  }
}

function updateToml(text: string, fields: Record<string, string>): string {
  // Limit changes to plain string assignments in the intended table. Reparse and
  // compare below so quoted tables, inline objects and multiline literals fail closed.
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const section = 'model_providers.astelume'
  for (const [path, value] of Object.entries(fields)) {
    const key = path.split('.').at(-1)!
    let start = 0
    if (path.includes('.')) {
      const i = lines.findIndex((l) => /^\s*\[model_providers\.astelume\]\s*(?:#.*)?$/.test(l))
      if (i === -1) {
        lines.push('[' + section + ']')
        start = lines.length
      } else start = i + 1
    }
    let cursor = start
    while (cursor < lines.length && !/^\s*\[/.test(lines[cursor]!)) {
      const m = lines[cursor]!.match(/^(\s*(\w+)\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*')(\s*(?:#.*)?)$/)
      if (m && m[2] === key) {
        lines[cursor] = m[1] + JSON.stringify(value) + m[4]
        break
      }
      cursor++
    }
    if (cursor === lines.length || /^\s*\[/.test(lines[cursor]!))
      lines.splice(start, 0, key + ' = ' + JSON.stringify(value))
  }
  return lines.join(eol)
}

function validateTarget(input: Record<string, unknown>, fields: Record<string, string>) {
  for (const key of Object.keys(fields)) {
    const path = key.split('.')
    let parent = input
    for (const part of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, part)) break
      const next = parent[part]
      if (next === null || typeof next !== 'object' || Array.isArray(next)) throw new Error(invalid)
      parent = asRecord(next)
    }
    const current = recordAt(input, key)
    if (current !== undefined && typeof current !== 'string') throw new Error(invalid)
  }
}

/** The returned config is for local application only. Only preview.lines goes into UI or clipboard. */
export function patchToolConfig(config: ToolConfig, original = ''): string {
  const tool = toolDefinition(config.tool)
  const toml = tool.id === 'codex'
  const text = original.trim() ? original : toml ? '' : '{}'
  const before = parseConfig(text, toml)
  if (
    tool.id === 'opencode' &&
    Object.hasOwn(before, 'provider') &&
    Object.hasOwn(before, 'providers')
  )
    throw new Error(invalid)
  const fields = gatewayFields(config, Object.hasOwn(before, 'provider'))
  validateTarget(before, fields)
  if (
    tool.id === 'claude' &&
    ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some((key) =>
      Object.hasOwn(asRecord(before.env), key),
    )
  )
    throw new Error('已有鉴权变量，请先在 Claude Code 清除冲突')
  if (toml) {
    const entry = asRecord(recordAt(before, 'model_providers.astelume'))
    if (
      ['auth', 'experimental_bearer_token', 'requires_openai_auth'].some((k) =>
        Object.hasOwn(entry, k),
      )
    )
      throw new Error(invalid)
  }
  if (tool.id === 'cline' && Object.hasOwn(before, 'version') && before.version !== 1)
    throw new Error(invalid)
  if (
    (tool.id !== 'cline' || before.version === 1) &&
    Object.entries(fields).every(([key, value]) => recordAt(before, key) === value)
  )
    return text
  if (toml) {
    const updated = updateToml(text, fields)
    const expected = parseConfig(text, true)
    for (const [path, value] of Object.entries(fields)) {
      const parts = path.split('.')
      let parent = expected
      for (const part of parts.slice(0, -1)) {
        parent[part] ??= {}
        parent = asRecord(parent[part])
      }
      parent[parts.at(-1)!] = value
    }
    if (canonical(parseConfig(updated, true)) !== canonical(expected)) throw new Error(invalid)
    return updated
  }
  let updated = text
  const edits = tool.id === 'cline' ? { version: 1, ...fields } : fields
  for (const [path, value] of Object.entries(edits)) {
    updated = applyEdits(
      updated,
      modify(updated, path.split('.'), value, {
        formattingOptions: {
          insertSpaces: true,
          tabSize: 2,
          eol: text.includes('\r\n') ? '\r\n' : '\n',
        },
      }),
    )
  }
  const after = parseConfig(updated, false)
  if (!Object.entries(edits).every(([key, value]) => recordAt(after, key) === value))
    throw new Error(invalid)
  return updated
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )
}

export function previewPatch(config: ToolConfig, original = '', key?: string): ConfigPreview {
  const tool = toolDefinition(config.tool)
  const before = original.trim() ? parseConfig(original, tool.id === 'codex') : {}
  const fields = gatewayFields(config, Object.hasOwn(before, 'provider'))
  const lines: string[] = []
  if (tool.id === 'cline') lines.push((before.version === 1 ? '  ' : '+ ') + 'version = 1')
  for (const [path, value] of Object.entries(fields)) {
    const previous = recordAt(before, path)
    if (previous !== undefined && previous !== value) lines.push('- ' + path + ' = [原值已隐藏]')
    lines.push((previous === value ? '  ' : '+ ') + path + ' = ' + JSON.stringify(value))
  }
  const credential = tool.credential + (key ? ' · ' + maskKey(key) : '')
  return {
    path: tool.path,
    lines,
    credential,
    changed: patchToolConfig(config, original) !== original,
  }
}
