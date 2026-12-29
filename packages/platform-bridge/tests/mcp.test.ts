import { expect, it, vi } from 'vitest'
import { inspectMcp } from '@astelume/core-sdk'
import { encryptMcpBackup, decryptMcpBackup, WebPlatformAdapter } from '../src'
import { nativeMcp } from '../src/mcp'
import type { Invoke } from '../src/network'

const pass = 'test-only passphrase'
const catalog = inspectMcp({
  mcpServers: {
    docs: { url: 'https://public.test/mcp' },
    app: { command: 'fixture', args: ['private-args'], env: { API_KEY: 'private-value' } },
  },
})

it('generates independently salted, authenticated packages of a fresh redacted projection', async () => {
  const data = {
    ...catalog,
    headers: 'private-header',
    servers: catalog.servers.map((row) => ({
      ...row,
      args: ['private-argument'],
      env: { SECRET: 'private-other' },
    })),
  }
  const one = await encryptMcpBackup(data, pass)
  const two = await encryptMcpBackup(data, pass)
  expect(JSON.parse(one).salt).not.toBe(JSON.parse(two).salt)
  expect(JSON.parse(one).iv).not.toBe(JSON.parse(two).iv)
  expect(one).not.toMatch(/public\.test|private-|fixture|API_KEY|test-only/)
  const view = await decryptMcpBackup(one, pass)
  expect(view).toEqual(catalog)
  expect(JSON.stringify(view)).not.toMatch(/private-|fixture/)
})
it('rejects a bad passphrase, changes to the authenticated backup and unexpected versions', async () => {
  const data = await encryptMcpBackup(catalog, pass)
  const parts = JSON.parse(data)
  await expect(encryptMcpBackup(catalog, 'short')).rejects.toThrow()
  await expect(decryptMcpBackup(data, 'incorrect passphrase')).rejects.toThrow()
  for (const mod of [
    { format: 'legacy' },
    { salt: 'bad' },
    { iv: [] },
    { extra: true },
    { encrypted: (parts.encrypted.startsWith('A') ? 'B' : 'A') + parts.encrypted.slice(1) },
  ]) {
    await expect(decryptMcpBackup(JSON.stringify({ ...parts, ...mod }), pass)).rejects.toThrow()
  }
  await expect(decryptMcpBackup('x'.repeat(1048577), pass)).rejects.toThrow()
})
it('keeps scan, one-server probe, snapshot, apply and rollback on separate native commands', async () => {
  const call = vi.fn().mockResolvedValue([])
  const service = nativeMcp(call as Invoke)
  await service.scan()
  expect(call.mock.calls).toEqual([['astelume_mcp_scan']])
  const request = { source: 'codex', revision: 'expected', confirmed: true } as const
  await service.probe(request, 'docs')
  await service.snapshot(request)
  await service.apply(request, { action: 'remove', name: 'docs' })
  await service.rollback(request, 'backup')
  expect(call.mock.calls.slice(1)).toEqual([
    ['astelume_mcp_probe', { request, name: 'docs' }],
    ['astelume_mcp_snapshot', { request }],
    ['astelume_mcp_apply', { request, change: { action: 'remove', name: 'docs' } }],
    ['astelume_mcp_rollback', { request, id: 'backup' }],
  ])
  expect(new WebPlatformAdapter().capabilities.mcp.service).toBeUndefined()
})
