import { choose } from './controls'
import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { navigate, settleMotion } from './navigation'
import { accessible, button } from './workspace'

// Only these local fixture responses exist. No system proxy, core, vault,
// external service or application config is accessed by browser automation.
async function desktop(page: Page, dark: boolean, tunFixture = false, launch = false) {
  await page.addInitScript(
    ({ dark, tunFixture, launch }) => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32' })
      localStorage.setItem(
        'astelume.appearance.v2',
        JSON.stringify({ theme: dark ? 'dark' : 'light' }),
      )
      const calls: string[] = []
      let pending = launch
      let synced = false
      const netPlan = {
        origin: 'https://sub.astelume.cc.cd',
        name: '星光套餐',
        snapshot: true,
        quota: 2147483648,
        used: 1073741824,
        expiresAt: Math.floor(Date.now() / 1000) + 172800 + 3600,
        resetAt: null,
      }
      const unsupported = { state: 'unsupported', guidance: '', destinations: [], conflicts: [] }
      const network = {
        privileges: {
          windowsTun: {
            ...unsupported,
            state: 'permission_required',
            guidance: '请手动检查权限',
            conflicts: ['Tailscale'],
          },
          macosNetworkExtension: unsupported,
          linuxNetAdmin: unsupported,
        },
        selected: 'mihomo',
        core: { name: 'mihomo', version: 'v1.19.2', sha256: '9'.repeat(64) },
        degraded: false,
        adapters: [],
        pid: 411,
        nodes: [
          {
            id: 'node-abcdefgh',
            server: 'front.example',
            port: 443,
            type: 'trojan',
            authenticated: true,
          },
        ],
        landing: {
          id: 'exit-abcdefgh',
          server: 'exit.example',
          port: 1080,
          type: 'socks5',
          authenticated: true,
        },
        running: { frontId: 'node-abcdefgh', landingId: 'exit-abcdefgh', mixedPort: 7890 } as
          object | null,
        inference: 'direct',
        outbound: null as string | null,
        ownership: {
          state: 'external',
          revision: 'review',
          canRelease: false,
          canDisable: false,
          lastEvent: null as string | null,
        },
        report: {
          accepted: 1,
          rejected: 0,
          warnings: [{ code: 'blocked-control-field', field: 'external-controller', index: null }],
        },
      }
      if (tunFixture) {
        network.running = null
        network.pid = 0
        network.ownership.state = 'unmanaged'
        Object.assign(network.privileges.windowsTun, {
          state: 'available',
          guidance: '仅限已确认的公网目标',
          conflicts: [],
        })
      }
      const mcp = {
        source: 'codex',
        status: 'available',
        revision: 'review',
        servers: [
          {
            name: 'docs',
            transport: 'https',
            endpoint: 'https://docs.test/mcp',
            envKeys: [],
            envCount: 0,
            argsCount: 0,
            protected: false,
          },
          {
            name: 'editor',
            transport: 'stdio',
            endpoint: null,
            envKeys: ['API_KEY'],
            envCount: 1,
            argsCount: 2,
            protected: true,
          },
        ],
        snapshots: [{ id: 'prior', createdAt: '2026-12-20T10:00:00Z' }],
      }
      const approval = {
        approval_id: 'approval-id',
        intent_hash: 'd'.repeat(64),
        summary: '仅替换 project / docs/readme.md',
        action: 'apply_patch',
        diff: '@@ -1 +1 @@\n-before\n+after\n',
        status: 'pending',
        expires_at: Math.floor(Date.now() / 1000) + 240,
        result: null,
      }
      const task = {
        task_id: 'example-task',
        mode: 'workspace-write',
        agent: 'local',
        workspace: 'project',
        description: '更新说明文件',
        path: 'docs/readme.md',
        approvals: [approval],
      }
      let streamEnd: () => void = () => {}
      const native = {
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          calls.push(command)
          switch (command) {
            case 'plugin:event|listen':
              return 1
            case 'plugin:event|unlisten':
              return
            case 'astelume_primary_profile':
            case 'astelume_secret_get':
              return null
            case 'astelume_db_summaries':
              return { items: [], nextCursor: null }
            case 'astelume_db_count':
              return 0
            case 'astelume_tools_scan':
              return { shortcut: 'Alt+Space', tools: [] }
            case 'astelume_network_capabilities':
              return structuredClone(network.privileges)
            case 'astelume_network_status':
              return structuredClone(network)
            case 'plugin:opener|open_url':
              if (args.url === 'https://astelume.cc.cd/account/network/') calls.push('open-network')
              else if (args.url === 'https://astelume.cc.cd/account/') calls.push('open-wallet')
              else throw new Error('Unexpected external navigation')
              return
            case 'astelume_xboard_sync_status':
              if (args.discard) pending = false
              return { origin: 'https://astelume.cc.cd', pending }
            case 'astelume_xboard_plan':
              if (args.profile !== null || args.snapshotOnly !== true)
                throw new Error('Unexpected live plan read')
              return synced ? netPlan : null
            case 'astelume_xboard_sync_with_code':
              if (Object.keys(args).join() !== 'code') throw new Error('Unexpected IPC argument')
              if (pending && args.code === null) pending = false
              else if (args.code === 'expired-fixture'.padEnd(32, 'a')) throw 'expired'
              else if (args.code === 'invalidated-fixture'.padEnd(32, 'a')) throw 'invalidated'
              else if (args.code === 'timed-out-fixture'.padEnd(32, 'a')) throw 'timed_out'
              else if (args.code === 'unknown-fixture'.padEnd(32, 'a'))
                throw new Error('private-failure-detail')
              else if (args.code !== 'manual-fixture'.padEnd(32, 'a'))
                throw new Error('Unexpected code')
              if (synced) throw 'already_saved'
              synced = true
              return netPlan
            case 'astelume_network_sync':
              if (!synced || args.external !== null) throw new Error('No signed URL in WebView')
              network.nodes[0]!.server = 'fresh.example'
              return structuredClone(network)
            case 'astelume_network_apply': {
              const tun = args.tun as { revision: string; confirm: boolean; targets: string[] }
              if (
                !tunFixture ||
                args.reload !== false ||
                !tun.confirm ||
                tun.revision !== 'review' ||
                tun.targets.join(',') !== '1.1.1.1,9.9.9.9'
              )
                throw new Error('Wrong TUN review')
              network.running = args.plan as object
              network.pid = 532
              Object.assign(network.privileges.windowsTun, {
                state: 'running',
                destinations: tun.targets,
              })
              return structuredClone(network)
            }
            case 'astelume_network_manage': {
              const req = args.request as {
                action: string
                kind?: string
                revision?: string
                takeover?: boolean
                route?: string
                outbound?: string
              }
              if (req.action === 'enable' && req.takeover && req.revision === 'review') {
                network.ownership.state = 'managed'
                network.ownership.lastEvent = 'acquired'
              } else if (req.action === 'select-core' && req.kind && !network.running) {
                network.selected = req.kind
                network.core.name = req.kind
              } else if (req.action === 'stop' && tunFixture) {
                network.running = null
                network.pid = 0
                Object.assign(network.privileges.windowsTun, {
                  state: 'available',
                  destinations: [],
                })
              } else if (req.action === 'emergency') {
                network.ownership.state = 'external'
                network.ownership.lastEvent = 'emergency-restored'
                network.running = null
                network.pid = 0
              } else if (req.action === 'inference' && req.route) {
                network.inference = req.route
                network.outbound = req.outbound ?? null
              } else throw new Error('Unexpected management request')
              return structuredClone(network)
            }
            case 'astelume_mcp_scan':
              return [mcp]
            case 'astelume_mcp_probe':
              if (args.name !== 'docs' || !(args.request as { confirmed?: boolean }).confirmed)
                throw new Error('Missing target')
              return { status: 405, elapsedMs: 45, snapshotId: 'temporary', timedOut: false }
            case 'astelume_remote_hosts':
              return [
                {
                  id: 'pair',
                  device_id: 'device',
                  address: 'ws://127.0.0.1:8976/astelume/v1',
                  label: '本机',
                },
              ]
            case 'astelume_remote_overview':
              return {
                workspaces: ['project'],
                agents: ['local'],
                sessions: [],
                tasks: [task],
                devices: [{ label: '本机', id: 'device', paired_at: 1 }],
              }
            case 'astelume_remote_watch': {
              const channel = args.channel as { onmessage: (items: unknown[]) => void }
              queueMicrotask(() =>
                channel.onmessage([
                  { time: 42, seq: 1, session_id: 'audit', kind: 'audit', summary: '等待单次审批' },
                ]),
              )
              return new Promise<void>((resolve) => {
                streamEnd = resolve
              })
            }
            case 'astelume_remote_unwatch':
              streamEnd()
              return
            case 'astelume_remote_decide':
              throw new Error('Simulated lost acknowledgement')
            case 'astelume_remote_reconcile':
              return {
                ...task,
                approvals: [{ ...approval, status: 'completed', result: '已完成对账' }],
              }
            default:
              throw new Error('Unexpected fixture IPC ' + command)
          }
        },
      }
      Object.assign(window, { __TAURI_INTERNALS__: native, fixtureCalls: calls })
    },
    { dark, tunFixture, launch },
  )
}
const commands = (page: Page) =>
  page.evaluate(
    () => (window as Window & typeof globalThis & { fixtureCalls: string[] }).fixtureCalls,
  )

for (const width of [320, 390, 1440]) {
  test(
    'v4.6 desktop single-use sync, safe external links and isolated failures · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 900 })
      await desktop(page, width < 768, true)
      await page.goto('/#network')
      const panel = page.getByRole('region', { name: '统一账户订阅同步' })
      const code = panel.getByLabel('一次性同步码')
      const sync = button(page, '同步最新订阅')
      await expect(code).toBeEnabled()
      await expect(code).toHaveAttribute('type', 'password')
      await button(page, '打开账户网络中心').click()
      if (width < 768) await button(page, '更多').click()
      await button(page, '生态切换').click()
      await button(page, '统一账户').click()
      if (width < 768) await page.keyboard.press('Escape')
      await expect(page.locator('.ecosystem-sites')).toHaveCount(0)
      const count = async () =>
        (await commands(page)).filter((v) => v === 'astelume_xboard_sync_with_code').length
      await code.fill('astelume://net/sync?code=unsafe-fixture')
      await sync.click()
      await expect(panel.getByRole('alert')).toContainText('格式')
      await expect(code).toHaveValue('')
      await code.fill('SK-'.padEnd(32, 'Z'))
      await sync.click()
      await expect(panel.getByRole('alert')).toContainText('API 密钥，已拦截且未发送')
      await expect(code).toHaveValue('')
      expect(await count()).toBe(0)
      for (const [value, error] of [
        ['expired-fixture'.padEnd(32, 'a'), '已过期'],
        ['invalidated-fixture'.padEnd(32, 'a'), '已失效（409），可能已使用'],
        ['timed-out-fixture'.padEnd(32, 'a'), '网络超时，无法确认同步结果'],
        ['unknown-fixture'.padEnd(32, 'a'), '无法确认同步结果'],
      ] as const) {
        await code.fill(value)
        await code.press('Enter')
        await expect(panel.getByRole('alert')).toContainText(error)
        await expect(code).toHaveValue('')
      }
      expect(await count()).toBe(4)
      expect(await commands(page)).not.toContain('astelume_network_sync')
      await code.fill('manual-fixture'.padEnd(32, 'a'))
      await sync.click()
      await expect(panel.getByRole('status')).toContainText('已保存到系统密钥链')
      await expect(page.locator('.xboard-panel')).toContainText('1.00 GiB / 2.00 GiB')
      await expect(page.locator('.xboard-panel')).toContainText('上次同步时')
      await expect(code).toHaveValue('')
      await code.fill('manual-fixture'.padEnd(32, 'a'))
      await sync.click()
      await expect(panel.getByRole('alert')).toContainText('无需重复提交')
      await accessible(page, 'network summary and safe duplicate feedback')
      const calls = await commands(page)
      expect(calls.filter((v) => v.startsWith('open-'))).toEqual(['open-network', 'open-wallet'])
      expect(calls.filter((v) => v === 'astelume_network_sync')).toHaveLength(1)
      expect(calls).not.toContain('astelume_network_apply')
      expect(calls).not.toContain('astelume_network_manage')
      expect(await count()).toBe(6)
      const remaining = page.getByRole('progressbar', { name: '套餐剩余流量' })
      await expect(remaining).toHaveAttribute('aria-valuenow', '50')
      await expect(page.locator('.net-expiry[data-soon=true]')).toContainText('剩余 2 天')
      if (process.env.ASTELUME_CAPTURE_V47) {
        await page.locator('.xboard-panel').scrollIntoViewIfNeeded()
        await page.screenshot({ path: '.work/verification/v47/screens/network-' + width + '.png' })
      }
      await navigate(page, 'settings')
      await page.getByRole('tab', { name: '网关与账号' }).click()
      await expect(remaining).toHaveAttribute('aria-valuetext', '1.00 GiB · 50%')
      if (process.env.ASTELUME_CAPTURE_V47) {
        await remaining.scrollIntoViewIfNeeded()
        await page.screenshot({ path: '.work/verification/v47/screens/gateway-' + width + '.png' })
      }
      await button(page, '续费 / 升级 / 重置订阅').click()
      expect((await commands(page)).filter((v) => v === 'open-network')).toHaveLength(2)
      expect(await count()).toBe(6)
      await accessible(page, 'v4.7 gateway uses a local subscription summary')
      expect(
        await page.evaluate(() =>
          JSON.stringify([location.href, document.body.innerHTML, localStorage, sessionStorage]),
        ),
      ).not.toMatch(
        /(?:expired|invalidated|unknown|manual|unsafe|timed-out)-fixture|private-failure-detail|SK-ZZZZ/,
      )
    },
  )
}
for (const confirm of [false, true]) {
  test(
    'v4.6 native deep link stays pending until explicit ' +
      (confirm ? 'confirmation' : 'dismissal'),
    async ({ page }) => {
      await desktop(page, false, true, true)
      await page.goto('/')
      await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'network')
      await expect(page.getByText(/请确认由你本人发起/)).toBeVisible()
      expect(await commands(page)).not.toContain('astelume_xboard_sync_with_code')
      await button(page, confirm ? '确认同步订阅' : '忽略请求').click()
      await expect(page.getByLabel('一次性同步码')).toBeEnabled()
      if (confirm) await expect(page.locator('.xboard-panel')).toContainText('星光套餐')
      const calls = await commands(page)
      expect(calls.filter((c) => c === 'astelume_xboard_sync_with_code')).toHaveLength(
        Number(confirm),
      )
      expect(calls.filter((c) => c === 'astelume_network_sync')).toHaveLength(Number(confirm))
      expect(page.url()).not.toContain('code=')
    },
  )
}

for (const [width, dark] of [
  [1440, false],
  [390, true],
  [320, false],
] as const) {
  test(
    'desktop fixture · ownership, scoped MCP and signed approval reconciliation · ' + width,
    async ({ page }) => {
      test.setTimeout(45000)
      await desktop(page, dark)
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text())
      })
      page.on('request', (req) => {
        if (!req.url().startsWith('http://127.0.0.1:4178/')) errors.push(req.url())
      })
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      const inspect = async (route: string) => {
        const content = page.locator('.content-page')
        const overflow = await content.evaluate((el) => el.scrollWidth - el.clientWidth)
        expect.soft(overflow, route).toBeLessThanOrEqual(1)
        expect
          .soft(
            await page
              .locator('button.opt-select:visible')
              .evaluateAll((selectors) =>
                selectors.every(
                  (el) =>
                    getComputedStyle(el).appearance === 'none' &&
                    getComputedStyle(el).backgroundImage === 'none' &&
                    el.querySelectorAll(':scope>svg.opt-chevron').length === 1,
                ),
              ),
          )
          .toBe(true)
        if (process.env.ASTELUME_CAPTURE)
          await page.screenshot({
            path: '.work/verification/screenshots-wave4/native-' + route + '-' + width + '.png',
          })
        await settleMotion(page)
        const axe = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze()
        expect
          .soft(
            axe.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
            route,
          )
          .toEqual([])
      }
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.goto('/#network')
      await expect(page.getByText('检测到其他系统代理')).toBeVisible()
      await inspect('network')
      await expect(page.getByRole('button', { name: 'sing-box', exact: true })).toBeDisabled()
      await expect(page.getByText(/冲突 · Tailscale/)).toBeVisible()
      await click('手动接管')
      expect(await commands(page)).not.toContain('astelume_network_manage')
      await click('确认备份并接管')
      await expect(page.getByText('正在托管 Windows 系统代理')).toBeVisible()
      await choose(page.getByLabel('工作台推理路由'), 'specific-outbound')
      await expect(page.getByText('已固定 · exit-abcdefgh')).toBeVisible()
      await click('紧急恢复系统网络')
      await expect(page.getByText('检测到其他系统代理')).toBeVisible()
      await expect(page.getByRole('button', { name: '验证并启动' })).toBeVisible()
      await click('sing-box')
      await expect(page.getByText('sing-box · detour')).toBeVisible()
      await expect(page.getByRole('button', { name: '导出 JSON' })).toBeEnabled()
      await navigate(page, 'mcp')
      await expect(page.getByLabel('选择 editor')).toBeVisible()
      await inspect('mcp')
      const choices = page.getByRole('radiogroup', { name: '本机 MCP 服务' })
      const docs = choices.getByRole('radio', { name: '选择 docs' })
      const editor = choices.getByRole('radio', { name: '选择 editor' })
      await expect(docs).toHaveAttribute('tabindex', '0')
      await editor.check()
      await expect(editor).toBeChecked()
      await expect(docs).toHaveAttribute('tabindex', '-1')
      await expect(page.getByRole('button', { name: '探测所选服务' })).toBeDisabled()
      await editor.press('ArrowDown')
      await expect(docs).toBeFocused()
      await expect(docs).toBeChecked()
      await expect(editor).not.toBeChecked()
      await expect(docs).toHaveAttribute('tabindex', '0')
      await click('探测所选服务')
      expect(await commands(page)).not.toContain('astelume_mcp_probe')
      await click('确认授权单次探测')
      await expect(page.getByText('docs · HTTP 405')).toBeVisible()
      await navigate(page, 'remote')
      await click('连接并观察')
      await expect(page.getByText('等待单次审批')).toBeVisible()
      await inspect('remote')
      await navigate(page, 'workbench')
      await page.locator('.thread-pill').click()
      await page
        .locator('.thread-row')
        .filter({ hasText: 'BYO 远控 · 待审批' })
        .locator('button')
        .click()
      await expect(page.locator('.remote-task')).toBeFocused()
      expect(await commands(page)).not.toContain('astelume_remote_decide')
      await click('核对并批准')
      await expect(page.getByRole('dialog')).toContainText('approval-id')
      await expect(page.getByRole('dialog')).toContainText('+after')
      expect(await commands(page)).not.toContain('astelume_remote_decide')
      await click('签署一次授权')
      await expect(page.getByText('已完成对账')).toBeVisible()
      expect((await commands(page)).filter((c) => /remote_(decide|reconcile)/.test(c))).toEqual([
        'astelume_remote_decide',
        'astelume_remote_reconcile',
      ])
      expect(errors).toEqual([])
    },
  )
}
test('受控 TUN 必须二次核对目标，运行时互斥并允许安全停机', async ({ page }) => {
  await desktop(page, false, true)
  await page.goto('/#network')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByText('受控 TUN · 指定公网 IPv4').click()
  const input = page.getByLabel('TUN 目标地址')
  const review = button('核对 TUN 路由')
  await input.fill('100.64.0.10')
  await expect(review).toBeDisabled()
  await expect(page.getByText(/排除代理节点/)).toBeVisible()
  await input.fill('1.1.1.1')
  await review.click()
  await expect(button('确认接管这些目标并启动')).toBeEnabled()
  await input.fill('1.1.1.1,9.9.9.9')
  await review.click()
  expect(await commands(page)).not.toContain('astelume_network_apply')
  await button('确认接管这些目标并启动').click()
  await expect(page.getByText('1.1.1.1 · 9.9.9.9')).toBeVisible()
  await expect(button('启用系统代理')).toBeDisabled()
  await expect(button('校验并热重载')).toBeDisabled()
  await expect(button('sing-box')).toBeDisabled()
  await button('停止内核').click()
  await expect(button('sing-box')).toBeEnabled()
  expect((await commands(page)).filter((c) => c === 'astelume_network_apply')).toHaveLength(1)
})
