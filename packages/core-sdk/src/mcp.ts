export type McpSource = 'claude' | 'codex' | 'cursor'
export interface McpServer {
  name: string
  transport: 'https' | 'loopback' | 'stdio' | 'unsupported'
  endpoint: string | null
  envKeys: string[]
  envCount: number
  argsCount: number
  protected: boolean
}
export interface McpCatalog {
  source: McpSource | 'file'
  servers: McpServer[]
}
export const mcpError = '无法安全解析 MCP 配置'
function fail(): never {
  throw new Error(mcpError)
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function mcpName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[a-z0-9_.-]{1,64}$/i.test(name) &&
    !['constructor', '__proto__', 'prototype'].includes(name)
  )
}
function envName(key: unknown): key is string {
  return typeof key === 'string' && /^[a-z_][a-z0-9_]{0,63}$/i.test(key)
}

/** Only portable, credential-free HTTPS endpoints with well-known MCP paths. */
export function mcpEndpoint(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 300) return null
  try {
    const url = new URL(raw)
    const host = url.hostname
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      ![url.href, url.href.replace(/\/$/, '')].includes(raw) ||
      !['/', '/sse', '/mcp', '/api/mcp', '/v1/mcp'].includes(url.pathname) ||
      !host.includes('.') ||
      host.length > 253 ||
      /\.(?:local|internal|localhost)$/.test(host) ||
      host
        .split('.')
        .some(
          (s) =>
            !s || s.length > 63 || s.startsWith('-') || s.endsWith('-') || /[^a-z0-9-]/.test(s),
        )
    )
      return null
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a = 0, b = 0, c = 0] = host.split('.').map(Number)
      if (
        [0, 10, 127].includes(a) ||
        a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))) ||
        (a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113)
      )
        return null
    }
    return url.href
  } catch {
    return null
  }
}

function loopback(raw: unknown) {
  if (typeof raw !== 'string') return null
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/(?:mcp|sse)$/.exec(raw)
  const port = Number(match?.[1])
  return port >= 1024 && port <= 65535 ? raw : null
}

export function inspectMcp(input: unknown): McpCatalog {
  if (!object(input) || ('mcp_servers' in input && 'mcpServers' in input)) return fail()
  const entries = 'mcp_servers' in input ? input.mcp_servers : input.mcpServers
  if (!object(entries) || Object.keys(entries).length > 128) return fail()
  const servers = Object.entries(entries).map(([name, raw]): McpServer => {
    if (!mcpName(name) || !object(raw) || Object.keys(raw).length > 128) return fail()
    const stdio = 'command' in raw || raw.type === 'stdio'
    const local = stdio ? null : loopback(raw.url)
    const endpoint = stdio ? null : (local ?? mcpEndpoint(raw.url))
    const env = object(raw.env) ? Object.keys(raw.env) : []
    return {
      name,
      transport: stdio ? 'stdio' : local ? 'loopback' : endpoint ? 'https' : 'unsupported',
      endpoint,
      envKeys: env.filter(envName).slice(0, 64).sort(),
      envCount: env.length,
      argsCount: Array.isArray(raw.args) ? raw.args.length : 0,
      protected:
        !endpoint ||
        !!local ||
        Object.keys(raw).some((key) => key !== 'url' && key !== 'type') ||
        ('type' in raw && raw.type !== 'http'),
    }
  })
  return { source: 'file', servers }
}

function count(n: unknown): number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 2_097_152 ? n : fail()
}
// A fresh projection is mandatory on both sides of the encrypted envelope.
// Never serialize a caller's extra fields (headers, env, args, tokens, paths).
export function mcpCatalog(data: unknown): McpCatalog {
  if (!object(data) || !Array.isArray(data.servers) || data.servers.length > 128) return fail()
  const source = data.source
  if (source !== 'claude' && source !== 'cursor' && source !== 'codex' && source !== 'file')
    return fail()
  const seen = new Set<string>()
  const servers = data.servers.map((row): McpServer => {
    if (
      !object(row) ||
      !mcpName(row.name) ||
      seen.has(row.name) ||
      !Array.isArray(row.envKeys) ||
      !row.envKeys.every(envName) ||
      row.envKeys.length > 64 ||
      row.envKeys.length > count(row.envCount) ||
      typeof row.protected !== 'boolean'
    )
      return fail()
    const transport = row.transport
    if (
      transport !== 'stdio' &&
      transport !== 'https' &&
      transport !== 'loopback' &&
      transport !== 'unsupported'
    )
      return fail()
    const endpoint = transport === 'loopback' ? loopback(row.endpoint) : mcpEndpoint(row.endpoint)
    if (
      transport === 'https' || transport === 'loopback'
        ? !endpoint || endpoint !== row.endpoint
        : row.endpoint !== null
    )
      return fail()
    seen.add(row.name)
    return {
      name: row.name,
      transport,
      endpoint,
      envKeys: [...row.envKeys],
      envCount: count(row.envCount),
      argsCount: count(row.argsCount),
      protected:
        row.protected || transport !== 'https' || !endpoint || !!row.envCount || !!row.argsCount,
    }
  })
  return { source, servers }
}
