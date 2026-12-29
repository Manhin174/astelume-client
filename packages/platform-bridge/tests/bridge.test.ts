// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { demoConversations, type ToolConfig } from '@astelume/core-sdk'
import { externalUrl } from '../src/web'
import {
  WebPlatformAdapter,
  TauriPlatformAdapter,
  detectPlatformAdapter,
  validSyncCode,
} from '../src'

const config: ToolConfig = {
  tool: 'codex',
  baseUrl: 'https://gateway.test',
  keyId: 'primary',
  group: 'default',
}
beforeEach(() => localStorage.clear())
it('opens only the literal public network root and rejects subscription paths before IPC', async () => {
  const root = 'https://sub.astelume.cc.cd/'
  expect(externalUrl(root)).toBe(root)
  const desktop = new TauriPlatformAdapter('tauri-desktop', vi.fn())
  for (const url of [
    root.slice(0, -1),
    root + '?',
    root + '#',
    root + '?code=test',
    root + 'account/',
    root + 's/private',
    root + 's/../',
    root + '%73/private',
    'https://sub.astelume.cc.cd:443/',
    'https://sub.astelume.cc.cd./',
    'https://astelume.cc.cd/s/private',
    'https://astelume.cc.cd/%2573%252Fprivate',
    'https://astelume.cc.cd/api/v1/client/subscribe',
    'https://astelume.cc.cd/hub-api/subscription/private',
  ]) {
    await expect(desktop.shell.openExternal(url)).rejects.toThrow('链接不安全')
  }
})
it('exposes Hub exchange to desktop only and never copies a launch code or accepts IPC origin overrides', async () => {
  const call = vi.fn(async () => ({
    origin: 'https://sub.astelume.cc.cd',
    name: 'Net',
    quota: 1024,
    used: 0,
    expiresAt: null,
    resetAt: null,
    snapshot: true,
  }))
  const desktop = new TauriPlatformAdapter(
    'tauri-desktop',
    call as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  )
  const sync = desktop.capabilities.xboard.service!.sync!
  expect(new WebPlatformAdapter().capabilities.xboard.service?.sync).toBeUndefined()
  expect(
    new TauriPlatformAdapter('tauri-android').capabilities.xboard.service?.sync,
  ).toBeUndefined()
  for (const bad of [
    '12345',
    'sk-invalid',
    'SK-example',
    'fixture\n',
    'with space',
    'a'.repeat(31),
    'a'.repeat(33),
    'SK-'.padEnd(32, 'z'),
    'a'.repeat(31) + '\r',
    'astelume://net/sync?code=fixture',
    'https://host.test/feed?token=fixture',
    'abc123&code=x',
    'abc123%00',
  ]) {
    expect(validSyncCode(bad)).toBe(false)
    await expect(sync.withCode(bad)).rejects.toBe('invalid_code')
  }
  expect(call).not.toHaveBeenCalled()
  expect(validSyncCode('123456')).toBe(false)
  expect(validSyncCode('_'.repeat(32))).toBe(true)
  await sync.status()
  await sync.status(true)
  await expect(sync.snapshot()).resolves.toMatchObject({ name: 'Net', quota: 1024 })
  await sync.withCode()
  await sync.withCode('manual-fixture'.padEnd(32, 'a'))
  expect(call.mock.calls).toEqual([
    ['astelume_xboard_sync_status', { discard: false }],
    ['astelume_xboard_sync_status', { discard: true }],
    ['astelume_xboard_plan', { profile: null, snapshotOnly: true }],
    ['astelume_xboard_sync_with_code', { code: null }],
    ['astelume_xboard_sync_with_code', { code: 'manual-fixture'.padEnd(32, 'a') }],
  ])
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(
    'manual-fixture'.padEnd(32, 'a'),
  )
})
it('falls back to memory without leaking plaintext and allows deletion', async () => {
  const web = new WebPlatformAdapter()
  await web.secureStore.setSecret('primary', 'example')
  expect(web.secureStore.protection).toBe('memory')
  expect(await web.secureStore.getSecret('primary')).toBe('example')
  expect(JSON.stringify(localStorage)).not.toContain('example')
  await web.secureStore.deleteSecret('primary')
  expect(await web.secureStore.getSecret('primary')).toBeNull()
})
it('serializes CRUD across reloads, exports Markdown and JSON, redacts credentials', async () => {
  const a = new WebPlatformAdapter().localDb
  const c = { ...demoConversations()[0]!, messages: [] }
  await a.saveConversation(c)
  const b = new WebPlatformAdapter().localDb
  const first = {
    id: 'one',
    role: 'user' as const,
    content: 'sk-as' + 'sensitive-string',
    createdAt: c.updatedAt,
  }
  const second = { ...first, id: 'two', content: 'abc' }
  await Promise.all([b.saveMessage(c.id, first, 1), b.saveMessage(c.id, second, 2)])
  expect(await b.listMessages(c.id)).toHaveLength(2)
  expect(JSON.stringify(localStorage)).not.toContain('sensitive-string')
  await b.saveMessage(c.id, { ...second, content: 'xyz' }, 3)
  expect((await b.listMessages(c.id))[1]?.content).toBe('xyz')
  expect(await b.exportConversations('markdown')).toContain('## 我')
  expect(JSON.parse(await b.exportConversations('json'))).toHaveLength(1)
  await b.deleteMessage(c.id, 'one', 4)
  expect(await b.listMessages(c.id)).toEqual([{ ...second, content: 'xyz' }])
  await b.deleteConversation(c.id, 5)
  expect(await a.listConversations()).toEqual([])
  await expect(b.saveMessage(c.id, first, 5)).rejects.toThrow()
})
it('provides real scripts without manufacturing local files or backups', async () => {
  const tools = new WebPlatformAdapter().toolIntegrator
  expect((await tools.scanTools()).map((tool) => tool.id)).toEqual([
    'claude',
    'codex',
    'cursor',
    'cline',
    'cherry',
    'opencode',
  ])
  expect((await tools.previewPatch(config)).lines.join('')).toContain('model_providers.astelume')
  expect(await tools.applyPatchWithBackup(config, 'bash')).toMatchObject({
    kind: 'script',
    script: expect.stringContaining('os.replace'),
  })
  expect(await tools.listBackups()).toEqual([])
  await expect(tools.rollbackBackup('fiction')).rejects.toThrow()
})
it('drops unknown credential fields in imported records and redacts signed paths in both export formats', async () => {
  const db = new WebPlatformAdapter().localDb
  const c = demoConversations()[0]!
  const extra = {
    ...c,
    auth_data: 'private-a',
    messages: [
      {
        id: 'm',
        role: 'user' as const,
        content: 'safe\nsubscription_token=private-b',
        createdAt: c.updatedAt,
        metadata: { sid: 'private-c', refreshToken: 'private-d', token_count: 3 },
        attachments: [
          {
            kind: 'text' as const,
            name: 'token=private-e',
            text: encodeURIComponent('https://sub.astelume.cc.cd/s/private-f'),
          },
        ],
      },
    ],
  }
  await db.saveConversation(extra)
  const json = await db.exportConversations('json', c.id)
  expect(JSON.parse(json)[0].messages[0].metadata).toEqual({ token_count: 3 })
  for (const text of [
    json,
    await db.exportConversations('markdown', c.id),
    JSON.stringify(localStorage),
  ])
    expect(text).not.toContain('private-')
})
it('detects web, installed PWA, native, and Android with native precedence', () => {
  expect(detectPlatformAdapter().runtime).toBe('web')
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  expect(detectPlatformAdapter().runtime).toBe('pwa')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  expect(detectPlatformAdapter().runtime).toBe('tauri-desktop')
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  expect(detectPlatformAdapter().runtime).toBe('tauri-android')
})
it('does not send a key to info endpoints or follow an unsafe link', async () => {
  const transport = vi.fn(async () => Response.json({ success: true }))
  const web = new WebPlatformAdapter('web', transport)
  expect((await web.gatewayProbe(config.baseUrl)).authenticated).toBeNull()
  expect(transport).toHaveBeenCalledTimes(1)
  await expect(web.shell.openExternal('javascript:alert(1)')).rejects.toThrow()
})
it('matches the native payloads and requires an up-to-date preview', async () => {
  const call = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'astelume_tools_scan') return { tools: [], shortcut: 'Ctrl+Space' }
    if (cmd === 'astelume_tools_apply')
      return args?.previewOnly ? { revision: 'abc' } : { id: 'backup' }
    if (cmd === 'astelume_db_list_conversations') return []
    return null
  })
  const native = new TauriPlatformAdapter(
    'tauri-desktop',
    call as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  )
  await native.secureStore.setSecret('primary', 'x')
  await native.secureStore.getSecret('primary')
  await native.secureStore.deleteSecret('primary')
  await native.localDb.saveConversation(demoConversations()[0]!)
  await native.localDb.listConversations()
  await native.localDb.deleteConversation('id', 1)
  const profile = { baseUrl: config.baseUrl, keyId: 'token.42' }
  await native.toolIntegrator.scanTools(profile)
  expect(call).toHaveBeenCalledWith('astelume_tools_scan', { profile, shortcutOnly: false })
  await expect(native.toolIntegrator.applyPatchWithBackup(config)).rejects.toThrow()
  const preview = await native.toolIntegrator.previewPatch(config)
  await native.toolIntegrator.applyPatchWithBackup(config, 'powershell', preview.revision)
  await native.toolIntegrator.listBackups()
  await native.toolIntegrator.rollbackBackup('backup')
  await native.gatewayProbe(config.baseUrl)
  expect(call).toHaveBeenCalledWith('astelume_tools_apply', {
    config,
    previewOnly: false,
    revision: 'abc',
  })
  expect(call).toHaveBeenCalledWith('astelume_probe_gateway', {
    baseUrl: config.baseUrl,
    apiKey: null,
  })
  expect(new Set(call.mock.calls.map(([cmd]) => cmd)).size).toBe(11)
  expect(await native.shell.getQuickAskShortcut()).toBe('Ctrl+Space')
  expect(call).toHaveBeenLastCalledWith('astelume_tools_scan', {
    profile: null,
    shortcutOnly: true,
  })
  expect(
    (await new TauriPlatformAdapter('tauri-android').toolIntegrator.applyPatchWithBackup(config))
      .kind,
  ).toBe('script')
})
