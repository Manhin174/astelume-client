import { describe, expect, it } from 'vitest'
import { parse } from 'smol-toml'
import { parse as parseJson } from 'jsonc-parser'
import { TOOL_TARGETS, backupScript, patchToolConfig, previewPatch, type ToolConfig } from '../src'
const config: ToolConfig = {
  tool: 'claude',
  group: 'default',
  keyId: 'key-reference',
  baseUrl: 'https://gateway.test/v1/',
}
describe('only gateway settings change', () => {
  it('patches JSONC, preserving nested env, comments, MCP and plugin data', () => {
    const existing =
      '{\n// keep\n"env":{"OLD":"test","ANTHROPIC_BASE_URL":"https://old"},\n"mcpServers":{"db":{"command":"db"}}, "plugins":[1],\n}'
    const result = patchToolConfig(config, existing)
    expect(result).toContain('// keep')
    expect(parseJson(result)).toMatchObject({
      env: { OLD: 'test', ANTHROPIC_BASE_URL: 'https://gateway.test' },
      mcpServers: { db: { command: 'db' } },
      plugins: [1],
    })
    expect(patchToolConfig(config, result)).toBe(result)
  })
  it('patches correct TOML sections, keeps unrelated tables and comments', () => {
    const existing =
      'model_provider = "alt" # prefer\n[mcp_servers.docs]\nname = "docs"\n[model_providers.astelume]\nbase_url = "old" # endpoint\nother = true\n[projects."C:/path"]\ntrust_level = "trusted"'
    const result = patchToolConfig({ ...config, tool: 'codex' }, existing)
    expect(result).toContain('# prefer')
    expect(result).toContain('# endpoint')
    expect(parse(result)).toMatchObject({
      model_provider: 'astelume',
      mcp_servers: { docs: { name: 'docs' } },
      model_providers: {
        astelume: {
          other: true,
          base_url: 'https://gateway.test/v1',
          env_key: 'ASTELUME_API_KEY',
          wire_api: 'responses',
        },
      },
      projects: { 'C:/path': { trust_level: 'trusted' } },
    })
    expect(patchToolConfig({ ...config, tool: 'codex' }, result)).toBe(result)
  })
  it('registers Cline metadata without touching other providers or credentials', () => {
    const c = { ...config, tool: 'cline' as const }
    const text = patchToolConfig(
      c,
      '{"version":1,"providers":{"mine":{"models":{"a":{"name":"test"}}}}}',
    )
    expect(JSON.parse(text)).toMatchObject({
      version: 1,
      providers: {
        mine: { models: { a: { name: 'test' } } },
        astelume: {
          provider: {
            baseUrl: 'https://gateway.test/v1',
            modelsSourceUrl: 'https://gateway.test/v1/models',
          },
        },
      },
    })
    expect(() => patchToolConfig(c, '{"version":2}')).toThrow()
  })
  it.each(TOOL_TARGETS)(
    'creates idempotent $id settings and redacts previews and scripts',
    ({ id }) => {
      const c = { ...config, tool: id }
      const key = 'sk-as' + 'never-export-this9f2a'
      const result = patchToolConfig(c)
      const preview = previewPatch(c, '', key)
      expect(preview.credential).toContain('sk-as...9f2a')
      expect(patchToolConfig(c, result)).toBe(result)
      expect(previewPatch(c, result).changed).toBe(false)
      expect(preview.lines.join('')).toContain('gateway.test')
      for (const shell of ['bash', 'powershell'] as const) {
        const script = backupScript(c, shell)
        expect(script).toContain('sha256')
        expect(script).toContain('os.replace')
        expect(script).not.toContain(c.keyId)
        expect(result + JSON.stringify(preview) + script).not.toContain(key)
      }
    },
  )
  it('never prints old command or credentials', () => {
    const p = previewPatch(
      config,
      '{"apiKeyHelper":"private","env":{"ANTHROPIC_BASE_URL":"https://bad/?token=reallybad"}}',
    )
    expect(p.lines.join('')).not.toMatch(/private|reallybad/)
  })
  it('keeps the installed OpenCode schema and fails closed on mixed formats', () => {
    const c = { ...config, tool: 'opencode' as const }
    const current = parseJson(patchToolConfig(c))
    expect(current.providers.astelume).toMatchObject({
      discovery: { format: 'openai' },
      settings: { baseURL: 'https://gateway.test/v1' },
    })
    const old = patchToolConfig(c, '{"provider":{"other":{"name":"preserved"}}}')
    expect(parseJson(old).provider).toMatchObject({
      other: { name: 'preserved' },
      astelume: { options: { apiKey: '{env:ASTELUME_API_KEY}' } },
    })
    expect(() => patchToolConfig(c, '{"provider":{},"providers":{}}')).toThrow()
  })
  it.each([
    '{',
    '[]',
    '{"env":42}',
    '{"env":{},"env":{}}',
    '{"env":{"ANTHROPIC_AUTH_TOKEN":"present"}}',
  ])('rejects unsafe structure %s', (text) => {
    expect(() => patchToolConfig(config, text)).toThrow()
  })
})
