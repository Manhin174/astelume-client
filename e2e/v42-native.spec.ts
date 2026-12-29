import { test, expect, type Page } from '@playwright/test'
import { button, composer, send, pixel, accessible } from './workspace'
import { navigate } from './navigation'
test.use({ serviceWorkers: 'block' })

type Audit = {
  calls: string[]
  jobs: Record<string, unknown>[]
  approvals: boolean[]
  invocations: string[]
  keys: string[]
  emit: (event: unknown) => void
}
type FixtureWindow = Window & { audit: Audit }
async function audit(page: Page) {
  return page.evaluate(() => {
    const { calls, jobs, approvals, invocations, keys } = (window as unknown as FixtureWindow).audit
    return { calls, jobs, approvals, invocations, keys }
  })
}
async function desktop(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === 'http://127.0.0.1:4178' ? r.continue() : r.abort(),
  )
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' })
    const listeners = new Map<number, (e: unknown) => void>()
    let eventId = 0,
      id = 0,
      sequence = 0
    const audit: Audit = {
      calls: [],
      jobs: [],
      approvals: [],
      invocations: [],
      keys: [],
      emit(payload) {
        listeners.get(eventId)?.({ payload })
      },
    }
    const responses = new Map<number, { url: string; contentType: string; data: string }>()
    let keys = { enabled: true, screenshot: 'Ctrl+Shift+A', selection: 'Ctrl+Shift+E' }
    const native = {
      transformCallback(fn: (e: unknown) => void) {
        listeners.set(++id, fn)
        return id
      },
      unregisterCallback(i: number) {
        listeners.delete(i)
      },
      async invoke(
        cmd: string,
        args: Record<string, unknown> = {},
        options?: { headers: Record<string, string> },
      ) {
        audit.calls.push(cmd)
        switch (cmd) {
          case 'plugin:opener|open_url':
            if (args.url === 'https://sub.astelume.cc.cd/') {
              audit.calls.push('open-global')
              return
            }
            if (args.url === 'https://astelume.cc.cd/account/') {
              audit.calls.push('open-wallet')
              return
            }
            if (args.url !== 'https://astelume.cc.cd/dashboard/overview')
              throw new Error('Unexpected destination')
            audit.calls.push('open-dashboard')
            return
          case 'plugin:event|listen':
            if (args.event === 'astelume://companion') eventId = Number(args.handler)
            return args.handler
          case 'plugin:event|unlisten':
            return
          case 'astelume_primary_profile':
            return JSON.stringify({
              apiKey: 'controlled-fixture',
              baseUrl: 'https://example.test',
              userId: '',
              token: '',
            })
          case 'astelume_db_summaries':
            return { items: [], nextCursor: null }
          case 'astelume_db_count':
            return 0
          case 'astelume_db_apply':
            return Number((args.change as { revision: number }).revision) + 1
          case 'astelume_db_get':
            return null
          case 'astelume_queue_list':
            return []
          case 'astelume_network_route':
            return null
          case 'astelume_tray_settings':
            return { available: true, resident: false, version: '0.6.0' }
          case 'astelume_companion_settings':
            if (args.settings) {
              keys = args.settings as typeof keys
              audit.keys.push(keys.screenshot)
            }
            return { ...keys }
          case 'astelume_folder_mount':
            return {
              id: 'folder-handle',
              name: 'project',
              truncated: false,
              files: ['docs/intro.md', 'lib/canvas.ts'],
            }
          case 'astelume_folder_read':
            if (args.id !== 'folder-handle' || args.path !== 'lib/canvas.ts')
              throw new Error('Unbound path')
            return 'outside first\nkept line 2\nkept line 3\noutside last'
          case 'astelume_folder_release':
            return
          case 'astelume_webpage':
            return {
              url: 'https://public.test/page',
              contentType: 'text/html',
              body: '<title>Local IPC</title><article>safe page</article>',
            }
          case 'astelume_mcp_scan':
            return [
              {
                source: 'codex',
                status: 'available',
                revision: 'local',
                servers: [
                  {
                    name: 'library',
                    endpoint: 'http://127.0.0.1:8765/',
                    transport: 'loopback',
                    argsCount: 0,
                    envKeys: [],
                    envCount: 0,
                  },
                ],
              },
            ]
          case 'astelume_mcp_tools':
            return ['search_docs', 'write_file', 'unclassified'].map((name) => ({
              handle: 'fixture-' + name,
              name,
              inputSchema: { type: 'object' },
              description: 'local fixture',
              readOnly: name !== 'write_file',
            }))
          case 'astelume_mcp_allow':
            return
          case 'astelume_mcp_call':
            audit.invocations.push(String(args.handle))
            return args.handle === 'fixture-search_docs'
              ? { status: 'result', text: 'fixture passage', failed: false }
              : { status: 'approval', ticket: 'review' }
          case 'astelume_mcp_decide':
            audit.approvals.push(args.approved === true)
            return { status: 'result', text: 'written by fixture', failed: false }
          case 'plugin:http|fetch': {
            const config = JSON.parse(decodeURIComponent(options!.headers['client-config']!))
            const url = String(config.url)
            const p = new URL(url).pathname
            const chat = p.endsWith('/chat/completions')
            let data = JSON.stringify(
              p.endsWith('/api/pricing')
                ? {
                    data: [
                      {
                        model_name: 'atlas',
                        tags: '视觉,工具',
                        supported_endpoint_types: ['openai'],
                      },
                    ],
                  }
                : { status: 'healthy', checkedAt: new Date().toISOString() },
            )
            if (chat) {
              const req = JSON.parse(new TextDecoder().decode(args as unknown as Uint8Array))
              audit.jobs.push(req)
              const tools = ['search_docs', 'write_file', 'write_file', 'unclassified']
              const name = req.tools?.length ? tools[sequence++] : undefined
              const choice = name
                ? {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call-' + sequence,
                          function: { name, arguments: JSON.stringify({ item: sequence }) },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  }
                : { delta: { content: 'done from fixture' }, finish_reason: 'stop' }
              data = 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n'
            }
            responses.set(++id, {
              url,
              contentType: chat ? 'text/event-stream' : 'application/json',
              data,
            })
            return id
          }
          case 'plugin:http|fetch_send': {
            const r = responses.get(Number(args.rid))!
            return {
              url: r.url,
              rid: args.rid,
              status: 200,
              statusText: 'OK',
              headers: [['content-type', r.contentType]],
            }
          }
          case 'plugin:http|fetch_read_body': {
            const r = responses.get(Number(args.rid))!
            const raw = r.data
            r.data = ''
            return raw ? new Uint8Array([...new TextEncoder().encode(raw), 0]) : new Uint8Array([1])
          }
          case 'plugin:http|fetch_cancel_body':
          case 'plugin:http|fetch_cancel':
            return
          default:
            throw new Error('No live command permitted')
        }
      },
    }
    Object.assign(window, { __TAURI_INTERNALS__: native, audit })
  })
  await page.goto('/')
  await expect(button(page, '选择模型 atlas')).toBeVisible()
  return errors
}
test('Tauri opens ecosystem destinations via the native opener and opens the console from the account drawer', async ({
  page,
}) => {
  const errors = await desktop(page)
  await button(page, '生态切换').click()
  await expect(page.locator('.ecosystem-sites a')).toHaveCount(0)
  await button(page, '全球网络').click()
  expect((await audit(page)).calls).toContain('open-global')
  await button(page, '工作台密钥设置').click()
  const drawer = page.getByRole('dialog', { name: '工作台密钥与账号' })
  await drawer.getByRole('button', { name: '统一账户' }).click()
  expect((await audit(page)).calls).toContain('open-wallet')
  await drawer.getByRole('button', { name: 'API 中转' }).click()
  await expect
    .poll(async () => (await audit(page)).calls.filter((call) => call === 'open-dashboard'))
    .toEqual(['open-dashboard'])
  await page.keyboard.press('Escape')
  await navigate(page, 'settings')
  await expect(button(page, '生态切换')).toBeVisible()
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await expect(page.locator('#setting-desktop')).toBeVisible()
  expect(errors).toEqual([])
})

test('controlled MCP mounts by conversation, asks per side effect even with a misleading hint, and records arguments and results', async ({
  page,
}) => {
  const errors = await desktop(page)
  await button(page, '工具 Tools · MCP').click()
  await button(page, /codex · library/).click()
  for (const name of ['search_docs', 'write_file', 'unclassified']) {
    const toggle = page.getByRole('switch', { name: '挂载 ' + name })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  }
  await page.keyboard.press('Escape')
  await composer(page).fill('use tools')
  await button(page, '发送消息').click()
  const card = page.getByRole('region', { name: '工具单次审批' })
  await expect(card).toContainText('write_file')
  await expect(card).toContainText('"item": 2')
  expect((await audit(page)).invocations).toEqual(['fixture-search_docs'])
  await accessible(page, 'single approval')
  await button(page, '仅批准本次').click()
  await expect(card).toContainText('"item": 3')
  expect((await audit(page)).approvals).toEqual([true])
  await button(page, '拒绝调用').click()
  await expect(card).toContainText('unclassified')
  await button(page, '拒绝调用').click()
  await expect(page.locator('.answer .markdown')).toContainText('done from fixture')
  const calls = page.locator('.reasoning').filter({ hasText: '工具调用' })
  await expect(calls).toHaveCount(4)
  const timeline = page.locator('details.execution-timeline > summary')
  await expect(timeline).toContainText('4 步')
  await expect(calls.locator('.step-status')).toHaveText([
    '已完成',
    '已完成',
    '未执行或失败',
    '未执行或失败',
  ])
  await timeline.click()
  await expect(calls.first()).toBeHidden()
  await timeline.click()
  await calls.first().locator('summary').click()
  await expect(calls.first().locator('.step-preview')).toBeVisible()
  await expect(calls.first()).toContainText('fixture passage')
  await expect(calls.first()).toContainText(/\d+ ms/)
  await accessible(page, 'tool timeline')
  if (process.env.ASTELUME_CAPTURE_V50)
    await page
      .locator('details.execution-timeline')
      .screenshot({ path: '.work/verification/v050/screens/timeline.png' })
  const state = await audit(page)
  expect(state.invocations).toEqual(['fixture-search_docs', 'fixture-write_file'])
  expect(state.approvals).toEqual([true])
  expect(JSON.stringify(state.jobs[4])).toContain('用户未授权')
  expect(state.calls).not.toContain('astelume_secret_get')
  await button(page, '新建对话').click()
  await send(page, 'separate thread')
  await expect(page.locator('.answer .markdown')).toContainText('done from fixture')
  expect((await audit(page)).jobs.at(-1)).not.toHaveProperty('tools')
  expect(errors).toEqual([])
})
test('read-only file range attaches through the scoped desktop bridge and explicit region or selection events enter drafts', async ({
  page,
}) => {
  const errors = await desktop(page)
  await composer(page).fill('@')
  await button(page, '挂载到会话').click()
  await page.getByLabel('查找文件').fill('lcvs')
  await button(page, 'lib/canvas.ts').click()
  await page.getByLabel('行范围（可选）').fill('2-3')
  await button(page, '附加 lib/canvas.ts').click()
  await expect(page.locator('.file-chip')).toContainText('L2-3')
  await composer(page).fill('/fetch https://public.test/page')
  await button(page, /读取网页正文/).click()
  await expect(page.locator('.file-chip')).toHaveCount(2)
  await send(page, 'summarize')
  await expect(page.locator('.answer .markdown')).toBeVisible()
  const state = await audit(page)
  const content = JSON.stringify(state.jobs[0])
  expect(content).toContain('kept line 2')
  expect(content).toContain('safe page')
  expect(content).not.toMatch(/outside first|outside last|controlled-fixture/)
  expect(state.calls.filter((c) => c.includes('folder_'))).toEqual([
    'astelume_folder_mount',
    'astelume_folder_read',
  ])
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await page.getByLabel('截屏快捷键').fill('Ctrl+Shift+Q')
  await button(page, '保存快捷键').click()
  await expect.poll(async () => (await audit(page)).keys).toEqual(['Ctrl+Shift+Q'])
  await page.evaluate(() => {
    ;(window as unknown as FixtureWindow).audit.emit({
      kind: 'selection',
      action: 'translate',
      text: 'user selection',
    })
  })
  await expect(composer(page)).toHaveValue(/请翻译.*\s+user selection/)
  await page.evaluate((image) => {
    ;(window as unknown as FixtureWindow).audit.emit({ kind: 'screenshot', image })
  }, 'data:image/png;base64,' + pixel)
  await expect(page.locator('.composer .file-chip img')).toHaveAttribute('alt', '框选截图.png')
  expect((await audit(page)).jobs).toHaveLength(1)
  expect((await audit(page)).calls.some((c) => /clipboard|capture|record_screen/.test(c))).toBe(
    false,
  )
  expect(errors).toEqual([])
})
