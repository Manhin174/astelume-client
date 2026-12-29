import { expect, it } from 'vitest'
import { inspectMcp, mcpCatalog, mcpEndpoint } from '../src'

it('isolates environment values, command strings, auth headers and signed endpoints from portable metadata', () => {
  const catalog = inspectMcp({
    other: 'private-field',
    mcpServers: {
      remote: { url: 'https://example.test/mcp', headers: { Authorization: 'private-auth' } },
      plain: { type: 'http', url: 'https://public.test/mcp' },
      signed: { url: 'https://example.test/mcp?token=private-url' },
      unknown: { url: 'https://example.test/private-path' },
      tool: {
        command: 'private-exe',
        args: ['private-argument'],
        env: {
          API_KEY: 'private-key',
          TOKEN: 'private-token',
          SECRET: 'private-secret',
          PASSWORD: 'private-password',
          LOG_LEVEL: 'private-option',
        },
      },
    },
  })
  expect(JSON.stringify(catalog)).not.toMatch(/private-/)
  expect(catalog.servers.filter((s) => !s.protected).map((s) => s.name)).toEqual(['plain'])
  expect(catalog.servers.at(-1)?.envKeys).toEqual([
    'API_KEY',
    'LOG_LEVEL',
    'PASSWORD',
    'SECRET',
    'TOKEN',
  ])
  expect(catalog.servers.at(-1)?.argsCount).toBe(1)
  expect(mcpCatalog(catalog)).toEqual(catalog)
  expect(
    inspectMcp({ mcp_servers: { docs: { url: 'https://example.test/mcp' } } }).servers,
  ).toHaveLength(1)
})
it('fails closed for mixed schema, duplicate servers, untrusted or signed URLs', () => {
  for (const v of [
    null,
    { mcpServers: [] },
    { mcp_servers: {}, mcpServers: {} },
    { mcpServers: { constructor: {} } },
    { mcpServers: { '../proxy': {} } },
  ]) {
    expect(() => inspectMcp(v)).toThrow()
  }
  for (const raw of [
    'http://example.test/mcp',
    'https://example.test/mcp#fragment',
    'https://example.test/opaque',
    'https://guest@example.test/mcp',
    'https://127.0.0.1/mcp',
    'https://10.0.0.1',
    'https://host.internal/mcp',
    'https://169.254.169.254/',
    'https://localhost/mcp',
    'https://0x7f000001/mcp',
    'file:///thing',
  ]) {
    expect(mcpEndpoint(raw)).toBeNull()
  }
  const row = inspectMcp({ mcpServers: { docs: { url: 'https://example.test/mcp' } } }).servers[0]!
  expect(() => mcpCatalog({ source: 'file', servers: [row, row] })).toThrow()
  expect(() =>
    mcpCatalog({ source: 'file', servers: [{ ...row, endpoint: 'https://localhost/' }] }),
  ).toThrow()
})
it('keeps preconfigured loopback endpoints read-only in a portable catalog', () => {
  const catalog = inspectMcp({
    mcp_servers: {
      local: { url: 'http://127.0.0.1:8585/mcp' },
      invalid: { url: 'http://127.0.0.1:8585/debug' },
    },
  })
  expect(catalog.servers[0]).toMatchObject({ protected: true, transport: 'loopback' })
  expect(catalog.servers[1]?.endpoint).toBeNull()
  expect(mcpCatalog(catalog)).toEqual(catalog)
})
