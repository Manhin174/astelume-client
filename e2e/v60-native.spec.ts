import { test, expect, type Page } from '@playwright/test'
import { button, accessible } from './workspace'
import { navigate } from './navigation'

test.use({ serviceWorkers: 'block', trace: 'off' })
type Inspection = {
  calls: string[]
  content: string
  launches: number
  applied: string[]
  stored: boolean
  encrypted: boolean
  conditional: boolean
  signature: string
  signed?: boolean
  publisher?: string
}
declare global {
  interface Window {
    fixture60: Inspection
  }
}
async function desktop(page: Page) {
  const outgoing: string[] = [],
    errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === 'http://127.0.0.1:4178' && !/^\/(?:hub-api|api|v1)\//.test(url.pathname))
      return route.continue()
    outgoing.push(url.pathname)
    return route.abort()
  })
  await page.addInitScript(() => {
    const status: Inspection = {
      calls: [],
      content: 'one\ntwo\nthree\n',
      launches: 0,
      applied: [],
      stored: false,
      encrypted: false,
      conditional: false,
      signature: 'unsigned',
    }
    window.fixture60 = status
    let i = 0,
      saved = '',
      etag = '',
      previous = '',
      running: ((result: unknown) => void) | undefined
    const checksum = 'c'.repeat(64)
    const hash = async (value: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
        (n) => n.toString(16).padStart(2, '0'),
      ).join('')
    const snapshot = {
      snapshotId: 'local-1',
      files: 1,
      createdAt: Date.now(),
      pending: false,
      changes: [['notes.md', true]],
    }
    const bridge = {
      transformCallback() {
        return ++i
      },
      unregisterCallback() {},
      async invoke(name: string, args: Record<string, unknown> = {}) {
        status.calls.push(name)
        const id = args.id
        if (
          name.startsWith('astelume_workspace_') &&
          name !== 'astelume_workspace_cancel_check' &&
          id !== 'project'
        )
          throw Error('wrong root')
        switch (name) {
          case 'plugin:event|listen':
            return args.handler
          case 'astelume_db_summaries':
            return { items: [], nextCursor: null }
          case 'astelume_db_count':
            return 0
          case 'astelume_db_list_conversations':
          case 'astelume_jobs_list':
            return []
          case 'astelume_db_apply':
            return Number((args.change as { revision: number }).revision) + 1
          case 'astelume_tray_settings':
            return { version: '0.6.0', resident: true, available: true }
          case 'astelume_companion_settings':
            return { enabled: false, screenshot: 'Ctrl+Shift+A', selection: 'Ctrl+Shift+E' }
          case 'astelume_folder_mount':
            return {
              id: 'project',
              workspace: args.workspace,
              name: 'lab',
              truncated: false,
              files: ['notes.md'],
            }
          case 'astelume_folder_read':
            if (id !== 'project' || args.path !== 'notes.md') throw Error('read')
            return status.content
          case 'astelume_workspace_snapshots':
            return previous ? [snapshot] : []
          case 'astelume_workspace_search': {
            if (!(args.searchOptions as { regex: boolean }).regex) throw Error('regex')
            return {
              hits: [{ path: 'notes.md', line: 2, column: 1, preview: 'two' }],
              scanned: 1,
              truncated: false,
            }
          }
          case 'astelume_workspace_apply_patch': {
            const edits = args.edits as { path: string; expectedSha256: string; content: string }[]
            if (
              !args.approved ||
              edits.length !== 1 ||
              edits[0]!.expectedSha256 !== (await hash(status.content))
            )
              throw Error('preimage')
            status.applied = edits.map((e) => e.path)
            previous = status.content
            status.content = edits[0]!.content
            return snapshot
          }
          case 'astelume_workspace_rollback': {
            if (!args.approved || args.snapshotId !== snapshot.snapshotId) throw Error('snapshot')
            status.content = previous
            previous = ''
            return snapshot
          }
          case 'astelume_workspace_run_check': {
            const req = args.request as { approved: boolean; argv: string[] }
            if (!req.approved || req.argv.join(' ') !== 'npm test') throw Error('argv')
            ;(args.output as { onmessage: (e: unknown) => void }).onmessage({
              stream: 'stdout',
              text: 'live check line',
            })
            return new Promise((resolve) => {
              running = resolve
            })
          }
          case 'astelume_workspace_cancel_check':
            running?.({ exitCode: null, cancelled: true, elapsedMs: 15 })
            return
          case 'astelume_sync_token': {
            if (args.action === 'store')
              status.stored = /^astsync_[A-Za-z0-9_-]{43}$/.test(String(args.value))
            if (args.action === 'clear') status.stored = false
            return status.stored
          }
          case 'astelume_sync_vault': {
            if (!status.stored || 'token' in args || 'url' in args) throw Error('unauthorized')
            if (args.body) {
              if (saved) status.conditional = etag === args.expected
              saved = String(args.body)
              status.encrypted =
                JSON.parse(saved).format === 'astelume.sync.v1' &&
                !/astsync_|passphrase|optical/.test(saved)
              etag = '"' + (await hash(saved)) + '"'
            }
            return saved ? { status: 200, etag, body: saved } : { status: 404 }
          }
          case 'astelume_check_update':
            return {
              newer: true,
              version: '0.7.0',
              notes: 'test release',
              checksums: [
                {
                  kind: 'windows-nsis',
                  signed: status.signed ?? false,
                  sha256: checksum,
                  bytes: 512,
                  downloadUrl:
                    'https://github.com/Manhin174/astelume-client/releases/download/v0.7.0/Astelume_0.7.0_x64-setup.exe',
                },
              ],
            }
          case 'astelume_download_update': {
            if (args.sha256 !== checksum || args.version !== '0.7.0' || 'url' in args)
              throw Error('incorrect installer')
            ;(args.progress as { onmessage: (e: unknown) => void }).onmessage({
              received: 256,
              total: 512,
            })
            return {
              id: 'temporary',
              sha256: checksum,
              bytes: 512,
              signature: {
                status: status.signature,
                code: status.signature === 'valid' ? '0x00000000' : '0x800B0100',
                publisher: status.publisher,
              },
              canLaunch: status.signature !== 'invalid',
            }
          }
          case 'astelume_launch_installer':
            if (!args.confirmed || id !== 'temporary' || 'path' in args) throw Error('unconfirmed')
            status.launches++
            return
          default:
            return null
        }
      },
    }
    Object.assign(window, { __TAURI_INTERNALS__: bridge })
  })
  await page.goto('/')
  await expect(button(page, '本地编码工作区')).toBeVisible()
  const calls = await page.evaluate(() => window.fixture60.calls)
  expect(
    calls.filter((c) =>
      /plugin:http|workspace_|check_update|download_update|sync_vault|sync_token|network_route/.test(
        c,
      ),
    ),
  ).toEqual([])
  return async () => {
    expect(errors).toEqual([])
    expect(outgoing).toEqual([])
    expect(
      await page.evaluate(() =>
        window.fixture60.calls.filter((c) => /plugin:http|network_route/.test(c)),
      ),
    ).toEqual([])
  }
}

test('v0.6 · desktop workspace search, hunk selection, explicit approval, rollback and cancellable command', async ({
  page,
}) => {
  const verify = await desktop(page)
  await button(page, '本地编码工作区').click()
  await button(page, '选择并授权工作区').click()
  await button(page, '本地搜索').click()
  await page.getByLabel('工作区搜索内容').fill('tw.')
  await page.getByRole('checkbox', { name: '正则表达式' }).click()
  await button(page, '搜索文件').click()
  await expect(page.locator('.workspace-hits')).toContainText('two')
  await button(page, '差异审阅').click()
  await page
    .getByLabel('Unified Diff')
    .fill(
      [
        '~~~diff',
        '--- a/notes.md',
        '+++ b/notes.md',
        '@@ -1 +1 @@',
        '-one',
        '+ONE',
        '@@ -3 +3 @@',
        '-three',
        '+THREE',
        '--- /dev/null',
        '+++ b/new.md',
        '@@ -0,0 +1 @@',
        '+created',
        '~~~',
      ].join('\n'),
    )
  await button(page, '审阅差异').click()
  await page.getByRole('checkbox', { name: '选择文件 new.md' }).click()
  await page.getByRole('checkbox', { name: '选择差异块 notes.md 2' }).click()
  await expect(page.getByRole('checkbox', { name: '选择文件 notes.md' })).toHaveAttribute(
    'aria-checked',
    'mixed',
  )
  await accessible(page, '差异审阅')
  await button(page, '仅应用所选').click()
  expect(await page.evaluate(() => window.fixture60.applied)).toEqual([])
  await button(page, '确认写入 1 个文件').click()
  await expect(page.locator('.workspace-editor')).toContainText('原始版本已保存')
  expect(await page.evaluate(() => window.fixture60.content)).toBe('ONE\ntwo\nthree\n')
  await button(page, /一键回滚/).click()
  await expect(page.locator('.workspace-editor')).toContainText('已恢复原始文件')
  expect(await page.evaluate(() => window.fixture60.content)).toBe('one\ntwo\nthree\n')
  await button(page, '运行检查').click()
  await page.getByLabel('验证命令', { exact: true }).fill('npm test && cmd')
  await button(page, '审阅并运行').click()
  await expect(page.getByRole('alert')).toContainText('禁止外壳')
  await button(page, 'npm test').click()
  await button(page, '审阅并运行').click()
  await expect(page.getByRole('dialog', { name: '批准单次检查' })).toContainText('["npm","test"]')
  expect(
    await page.evaluate(() => window.fixture60.calls.includes('astelume_workspace_run_check')),
  ).toBe(false)
  await button(page, '批准并运行一次').click()
  await expect(page.locator('.workspace-output')).toContainText('live check line')
  await accessible(page, '工作区验证输出')
  await button(page, '取消检查').click()
  await expect(page.locator('.workspace-editor')).toContainText('已取消')
  await verify()
})
test('v0.6 · desktop updater shows the actual signature status and needs separate installer confirmation', async ({
  page,
}) => {
  const verify = await desktop(page)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await expect(button(page, '检查客户端更新')).toBeVisible()
  expect(await page.evaluate(() => window.fixture60.calls.includes('astelume_check_update'))).toBe(
    false,
  )
  await button(page, '检查客户端更新').click()
  await page.evaluate(() => {
    window.fixture60.signature = 'invalid'
  })
  await button(page, '下载并验证安装包').click()
  await expect(page.locator('.release-details')).toContainText('已阻止启动')
  await expect(button(page, '启动安装程序')).toHaveCount(0)
  await page.evaluate(() => {
    window.fixture60.signature = 'unsigned'
  })
  await button(page, '下载并验证安装包').click()
  await expect(page.locator('.release-details')).toContainText('Authenticode · 未签名')
  await button(page, '启动安装程序').click()
  await expect(page.getByRole('dialog', { name: '安装客户端更新' })).toContainText(
    '无法验证发布者身份',
  )
  await button(page, '取消').click()
  expect(await page.evaluate(() => window.fixture60.launches)).toBe(0)
  await button(page, '启动安装程序').click()
  await button(page, '确认启动安装程序').click()
  await expect.poll(() => page.evaluate(() => window.fixture60.launches)).toBe(1)
  await verify()
})
test('v0.6 · desktop vault keeps token in dedicated storage and sends only AES envelopes and ETags over IPC', async ({
  page,
}) => {
  const verify = await desktop(page)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await page.getByLabel('独立同步口令', { exact: true }).fill('local test passphrase')
  await page.getByText('Astelume 云端加密金库（零知识）', { exact: true }).click()
  const token = page.getByLabel('专用同步令牌', { exact: true })
  await token.fill('astsync_' + 'x'.repeat(43))
  await button(page, '保存到系统密钥链').click()
  await expect(token).toHaveValue('')
  await button(page, '拉取云端金库并合并').click()
  await expect(page.locator('.sync-panel')).toContainText('云端金库为空')
  await button(page, '推送到云端金库').click()
  await expect(page.locator('.sync-panel')).toContainText('已推送云端金库')
  await button(page, '推送到云端金库').click()
  await expect.poll(() => page.evaluate(() => window.fixture60.conditional)).toBe(true)
  expect(await page.evaluate(() => window.fixture60.encrypted)).toBe(true)
  expect(
    await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)),
  ).not.toContain('astsync_')
  await button(page, '移除本机令牌').click()
  await expect.poll(() => page.evaluate(() => window.fixture60.stored)).toBe(false)
  await verify()
})

test('v0.6 · a signed manifest cannot override an unsigned file or another publisher', async ({
  page,
}) => {
  const verify = await desktop(page)
  await page.evaluate(() => {
    window.fixture60.signed = true
  })
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await button(page, '检查客户端更新').click()
  const release = page.locator('.release-details')
  await expect(release).toContainText('清单标记为已签名')
  await button(page, '下载并验证安装包').click()
  await expect(release).toContainText('Authenticode · 未签名')
  await expect(button(page, '启动安装程序')).toHaveCount(0)
  await page.evaluate(() => {
    window.fixture60.signature = 'valid'
    window.fixture60.publisher = 'Different Company'
  })
  await button(page, '下载并验证安装包').click()
  await expect(release).toContainText('证书主体 · Different Company')
  await expect(button(page, '启动安装程序')).toHaveCount(0)
  await page.evaluate(() => {
    window.fixture60.publisher = 'SignPath Foundation'
  })
  await button(page, '下载并验证安装包').click()
  await expect(release).toContainText('证书主体 · SignPath Foundation')
  await button(page, '启动安装程序').click()
  await expect(page.getByRole('dialog', { name: '安装客户端更新' })).toContainText(
    '签名有效 · SignPath Foundation',
  )
  await button(page, '取消').click()
  expect(await page.evaluate(() => window.fixture60.launches)).toBe(0)
  await verify()
})
