import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { it, expect, vi } from 'vitest'
import {
  androidVpnTransition,
  vpnAlternatives,
  CompanionClient,
  projectCompanion,
  sampleCatalog,
  demoLedger,
  type VpnEvent,
  type VpnProbe,
  type VpnState,
  type CompanionChat,
  type CompanionModel,
} from '../src'

function read(file: string) {
  return readFileSync(new URL('../../../apps/' + file, import.meta.url), 'utf8').replaceAll(
    '\r\n',
    '\n',
  )
}
const android = 'android-companion/app/src/'
const kotlin = android + 'main/java/dev/astelume/companion/'
const matrix = read(android + 'test/resources/vpn-policy.tsv')
  .trim()
  .split('\n')
  .slice(1)
it('matches the same 26 lifecycle cases consumed by the Kotlin JUnit test', () => {
  expect(matrix.length).toBeGreaterThanOrEqual(26)
  const policy = read(kotlin + 'VpnPolicy.kt')
  const test = read(android + 'test/java/dev/astelume/companion/VpnPolicyTest.kt')
  expect(test).toContain('vpn-policy.tsv')
  for (const row of matrix) {
    const [state, event, probe, next, action, reason] = row.split('\t')
    for (const word of row.split('\t')) expect(policy).toContain(word.toUpperCase())
    expect(
      androidVpnTransition(state as VpnState, event as VpnEvent, probe as VpnProbe),
      row,
    ).toEqual({ state: next, action, reason })
  }
})
it('makes every grant and establishment gate fail closed for conflicts and stale callbacks', () => {
  const probes: VpnProbe[] = ['unknown', 'occupied', 'remote_active', 'no_engine']
  for (const state of [
    'idle',
    'awaiting_consent',
    'ready',
    'starting',
    'running',
    'blocked',
    'failed',
    'revoked',
  ] as VpnState[]) {
    for (const event of [
      'request',
      'approved',
      'establish',
      'attached',
      'stop',
      'denied',
      'failure',
      'revoke',
    ] as VpnEvent[]) {
      for (const probe of probes)
        expect(['none', 'close']).toContain(androidVpnTransition(state, event, probe).action)
      if (event === 'revoke' || event === 'stop' || event === 'failure')
        expect(androidVpnTransition(state, event).action).toBe('close')
    }
  }
  expect(androidVpnTransition('idle', 'request').state).toBe('blocked')
  expect(vpnAlternatives(true, 'socks5://127.0.0.1:1055')).toEqual([
    'keep_existing',
    'tailscale_exit_node',
    'loopback_only',
  ])
  expect(vpnAlternatives(false, 'http://127.0.0.1:9000')).toEqual([
    'keep_existing',
    'loopback_only',
  ])
  for (const unsafe of [
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://name:pass@127.0.0.1:80',
    'http://0.0.0.0:80',
    'socks5://100.64.0.1:1234',
  ])
    expect(vpnAlternatives(false, unsafe)).toEqual(['keep_existing'])
})
it('ships only a guarded, non-sticky Android validation service without an injected engine', () => {
  const manifest = read(android + 'main/AndroidManifest.xml')
  expect(manifest).toContain('android.permission.BIND_VPN_SERVICE')
  expect(manifest).toContain('android.net.VpnService.SUPPORTS_ALWAYS_ON" android:value="false"')
  expect(manifest).toContain('android:foregroundServiceType="systemExempted"')
  const runtime = read(kotlin + 'VpnRuntime.kt')
  expect(runtime).toContain('NetworkCapabilities.TRANSPORT_VPN')
  expect(runtime).toContain('allNetworks')
  expect(runtime).toContain('engineFactory: (() -> PacketEngine)? = null')
  const service = read(kotlin + 'CompanionVpnService.kt')
  expect(service).toContain('START_NOT_STICKY')
  expect(service).toContain('onRevoke()')
  expect(service).toContain('protect(socket)')
  expect(service).toContain('addAllowedApplication(packageName)')
  expect(service).toContain('.addRoute("198.51.100.27", 32)')
  expect(service).not.toMatch(/0\.0\.0\.0|addDnsServer|allowBypass/)
  expect(service.indexOf('VpnEvent.ESTABLISH, runtime.probe()')).toBeLessThan(
    service.indexOf('.establish()'),
  )
})
it('projects only ledger amounts, chat models and non-actionable approval state, without credential or host fields', async () => {
  const model = { ...sampleCatalog.models[1]!, source: 'live' as const }
  const overview = projectCompanion(
    { ...demoLedger(), source: 'live' },
    {
      source: 'live',
      models: [
        model,
        model,
        { ...model, id: 'sk-secret-fixture' },
        { ...model, id: 'private', protocols: ['openai-responses'] },
        ...sampleCatalog.models,
      ],
    },
    [
      {
        approval_id: 'private-approval',
        intent_hash: 'private-hash',
        summary: 'private-path',
        action: 'apply_patch',
        expires_at: 1750000000,
        status: 'pending',
        diff: 'private-diff',
        result: 'private-result',
      },
    ],
  )
  expect(overview.models).toEqual([{ id: model.id, provider: model.provider }])
  expect(overview.approvals).toEqual([
    { action: 'apply_patch', expiresAt: 1750000000, status: 'pending' },
  ])
  expect(JSON.stringify(overview)).not.toMatch(/masked|keys|private|sk-secret|quotaLimit|pricing/)
  expect(() => projectCompanion(demoLedger(), sampleCatalog, [])).toThrow()
  const chat = vi.fn(async (_body: CompanionChat) => 'reply')
  const client = new CompanionClient({ read: async () => overview, chat })
  expect(await client.submit(model.id, 'hello', true)).toMatch(/^本地预览/)
  await client.refresh()
  await expect(client.submit(model.id, 'hello', false)).rejects.toThrow('确认')
  await expect(client.submit(model.id, 'sk-secret-fixture', true)).rejects.toThrow('凭据')
  await expect(client.submit('unlisted', 'hello', true)).rejects.toThrow()
  expect(chat).not.toHaveBeenCalled()
  const live = client.submit(model.id, 'hello', true)
  await expect(client.submit(model.id, 'hello', true)).rejects.toThrow()
  expect(await live).toBe('reply')
  expect(chat).toHaveBeenCalledExactlyOnceWith({
    model: model.id,
    stream: false,
    messages: [{ role: 'user', content: 'hello' }],
  })
})
it('loads the Harmony Stage entry and binds both IDE projects to the same Optical v3 assets', () => {
  const ark = 'harmony-companion/entry/src/main/'
  const config = JSON.parse(read(ark + 'module.json5')).module
  expect(config.requestPermissions).toBeUndefined()
  expect(read(ark + config.abilities[0].srcEntry)).toContain("loadContent('pages/Index')")
  const page = read(ark + 'ets/pages/Index.ets')
  expect(page).toContain("from '../common/CompanionGenerated'")
  expect(page).not.toMatch(/\.decide\(|\.pair\(|\.revoke\(|\.cancel\(/)
  for (const mode of ['base', 'dark']) {
    const resources = JSON.parse(read(ark + 'resources/' + mode + '/element/color.json')).color as {
      name: string
      value: string
    }[]
    for (const [, name] of page.matchAll(/app\.color\.(\w+)/g))
      expect(resources.some((item) => item.name === name)).toBe(true)
    expect(resources.find((item) => item.name === 'opt_canvas')?.value).toBe(
      mode === 'base' ? '#F4F7FC' : '#0E121B',
    )
  }
  const wx = 'wechat-miniprogram/'
  expect(JSON.parse(read(wx + 'project.config.json')).setting.urlCheck).toBe(true)
  expect(JSON.parse(read(wx + 'miniprogram/app.json')).darkmode).toBe(true)
  expect(read(wx + 'miniprogram/tokens.generated.wxss')).toMatch(/Geist Mono/)
})
it('runs the actual mini-program Page handlers and generated client offline', async () => {
  const root = 'wechat-miniprogram/miniprogram/'
  const library = {}
  runInNewContext(read(root + 'lib/companion.generated.js'), { exports: library })
  interface Page {
    data: { live: boolean; balance: string; result: string; models: CompanionModel[] }
    setData(patch: object): void
    onLoad(): void
    search(event: { detail: { value: string } }): void
    selectModel(event: { currentTarget: { dataset: { model: string } } }): void
    compose(event: { detail: { value: string } }): void
    request(): Promise<void>
  }
  let page!: Page
  runInNewContext(read(root + 'pages/home/index.js'), {
    require: () => library,
    Page: (p: Page) => {
      page = p
    },
  })
  page.setData = (patch) => {
    Object.assign(page.data, patch)
  }
  page.onLoad()
  expect(page.data).toMatchObject({ live: false, balance: '—' })
  page.search({ detail: { value: 'Anthropic' } })
  expect(page.data.models).toHaveLength(1)
  page.selectModel({ currentTarget: { dataset: { model: page.data.models[0]!.id } } })
  page.compose({ detail: { value: '预览测试' } })
  await page.request()
  expect(page.data.result).toContain('本地预览 · POST /v1/chat/completions')
  expect(page.data.result).toContain('预览测试')
  expect(read(root + 'pages/home/index.wxml')).toContain('BYO 远控审批 · 仅查看')
})
