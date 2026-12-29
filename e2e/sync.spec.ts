import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { inspectWave4 } from './wave4'

test.use({ serviceWorkers: 'block' })
const pass = 'local sample independent passphrase'
const note = (page: Page, text: string) =>
  page.evaluate(
    (text) =>
      localStorage.setItem(
        'astelume.knowledge.v1:preset',
        JSON.stringify({ id: 'preset', type: 'prompt', name: '离线条目', text }),
      ),
    text,
  )
const contents = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('astelume.knowledge.v1:'))
      .map((k) => JSON.parse(localStorage.getItem(k)!).text)
      .sort(),
  )
for (const width of [1440, 390, 320])
  test('离线加密包校验和冲突选择 · ' + width, async ({ page }) => {
    const outgoing: string[] = []
    page.on('request', (r) => {
      if (!r.url().startsWith('http://127.0.0.1:4178/') && !r.url().startsWith('blob:'))
        outgoing.push(r.url())
    })
    await page.setViewportSize({ width, height: 900 })
    if (width === 390)
      await page.addInitScript(() =>
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: 'dark' })),
      )
    await page.goto('/#settings')
    await page.getByRole('tab', { name: '数据、备份与同步' }).click()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const input = page.getByLabel('独立同步口令', { exact: true })
    await note(page, 'previous')
    await expect(button('导出加密同步包')).toBeDisabled()
    await input.fill(pass)
    await expect(page.getByLabel('同步当前工作区会话历史')).not.toBeChecked()
    if (width === 1440) await page.getByLabel('同步当前工作区会话历史').check()
    const download = page.waitForEvent('download')
    await button('导出加密同步包').click()
    const file = await download
    const buffer = await readFile(await file.path())
    expect(file.suggestedFilename()).toBe('astelume-sync-v1.json')
    expect(buffer.toString()).not.toMatch(/previous|离线条目|passphrase|demo-prism|preset/)
    expect(JSON.parse(buffer.toString())).toMatchObject({
      format: 'astelume.sync.v1',
      iterations: 600000,
    })
    await expect(page.locator('.sync-panel')).toContainText('已导出加密同步包')
    await page.locator('.sync-panel').scrollIntoViewIfNeeded()
    await inspectWave4(page, 'sync-' + width)
    await note(page, 'current')
    const upload = () =>
      page
        .getByLabel('导入加密同步包', { exact: true })
        .setInputFiles({ name: 'sync.json', mimeType: 'application/json', buffer })
    await input.fill(pass + '!')
    await upload()
    await expect(page.locator('.sync-panel [role="alert"]')).toContainText('无法验证同步包')
    expect(await contents(page)).toEqual(['current'])
    await input.fill(pass)
    await upload()
    const dialog = page.getByRole('dialog', { name: '逐条解决同步冲突' })
    await expect(dialog).toContainText('previous')
    await expect(dialog).toContainText('current')
    await expect(button('应用合并')).toBeDisabled()
    await inspectWave4(page, 'sync-conflicts-' + width)
    const choice = width === 1440 ? '保留两份' : width === 390 ? '采用远端' : '保留本地'
    await button(choice).click()
    await button('应用合并').click()
    await expect(dialog).not.toBeVisible()
    await expect(page.locator('.sync-panel')).toContainText('已验证并合并')
    expect(await contents(page)).toEqual(
      width === 1440 ? ['current', 'previous'] : width === 390 ? ['previous'] : ['current'],
    )
    await button('清除本页口令和授权').click()
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      pass,
    )
    expect(outgoing).toEqual([])
  })
test('同步口令出现在自由文本中时，即使带引号和反斜杠也拒绝导出', async ({ page }) => {
  const secret = 'test-only-"slash\\quotes"'
  let downloads = 0
  page.on('download', () => downloads++)
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await note(page, '误粘贴的测试值 ' + secret)
  await page.getByLabel('独立同步口令', { exact: true }).fill(secret)
  await page.getByRole('button', { name: '导出加密同步包' }).click()
  const alert = page.locator('.sync-panel [role="alert"]')
  await expect(alert).toContainText('检测到凭据')
  await expect(alert).not.toContainText(secret)
  expect(downloads).toBe(0)
})

test('在独立浏览器工作区导入会话须单独选择，重开后历史与消息仍可读取', async ({
  page,
  browser,
}) => {
  const content = '仅授权迁移的测试消息'
  await page.goto('/')
  const origin = new URL(page.url()).origin
  await page.getByRole('button', { name: '新建对话' }).click()
  await page.getByLabel('消息输入框').fill(content)
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.locator('.message-flow')).toContainText(content)
  await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.message-flow')).toContainText(content)
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await page.getByLabel('全局自定义指令').fill('回答时先列约束条件')
  await page.getByRole('button', { name: '保存指令' }).click()
  await page.getByLabel('记忆内容').fill('我的本机记忆条目')
  await page.getByRole('button', { name: '添加记忆' }).click()
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await page.getByLabel('独立同步口令', { exact: true }).fill(pass)
  await page.getByLabel('同步当前工作区会话历史').check()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出加密同步包' }).click()
  const file = await download
  const buffer = await readFile(await file.path())
  expect(buffer.toString()).not.toContain(content)
  expect(buffer.toString()).not.toMatch(/回答时先列约束条件|我的本机记忆条目|access_token|sk-/i)
  const other = await browser.newPage({ serviceWorkers: 'block' })
  try {
    await other.addInitScript(() => localStorage.setItem('astelume.demo.conversations.v1', 'true'))
    await other.goto(origin + '/#settings')
    await other.getByRole('tab', { name: '数据、备份与同步' }).click()
    await other.getByLabel('独立同步口令', { exact: true }).fill(pass)
    const upload = () =>
      other.getByLabel('导入加密同步包', { exact: true }).setInputFiles({
        name: 'sync.json',
        mimeType: 'application/json',
        buffer,
      })
    const settings = other.locator('.sync-panel')
    await upload()
    await expect(settings).toContainText('未处理会话历史')
    await other.getByRole('tab', { name: '对话、语音与预算' }).click()
    await expect(other.getByLabel('全局自定义指令')).toHaveValue('回答时先列约束条件')
    await expect(other.locator('.memory-entry')).toContainText('我的本机记忆条目')
    await other.getByRole('button', { name: 'AI 对话工作台', exact: true }).click()
    await expect(other.getByText('你好，今天想探索什么？')).toBeVisible()
    await other.goto(origin + '/#settings')
    await other.getByRole('tab', { name: '数据、备份与同步' }).click()
    await other.getByLabel('独立同步口令', { exact: true }).fill(pass)
    await other.getByLabel('同步当前工作区会话历史').check()
    await upload()
    await expect(settings).toContainText('已包含当前工作区会话')
    await other.getByRole('button', { name: 'AI 对话工作台', exact: true }).click()
    await expect(other.locator('.message-flow')).toContainText(content)
    await other.reload()
    await expect(other.locator('.message-flow')).toContainText(content)
  } finally {
    await other.close()
  }
})

test('自托管同步只发送密文，冲突后须重新拉取，授权仅驻留页面', async ({ page, context }) => {
  const endpoint = 'https://sync.example/box'
  let tag = '"v1"'
  let payload = ''
  const requests: {
    url: string
    method: string
    auth?: string
    match?: string
    create?: string
  }[] = []
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type,accept,if-match,if-none-match',
      'Access-Control-Allow-Methods': 'GET,PUT,OPTIONS',
      'Access-Control-Expose-Headers': 'ETag',
      ETag: tag,
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const h = req.headers()
    requests.push({
      url: req.url(),
      method: req.method(),
      auth: h.authorization,
      match: h['if-match'],
      create: h['if-none-match'],
    })
    if (req.method() === 'GET') return route.fulfill({ headers, status: 200, body: payload })
    if (payload && h['if-match'] !== tag)
      return route.fulfill({ headers, status: 412, body: 'private server detail' })
    payload = req.postData() ?? ''
    return route.fulfill({ headers, status: 204 })
  })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await note(page, 'preview-only')
  const panel = page.locator('.sync-panel')
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  await panel.getByLabel('独立同步口令').fill(pass)
  await panel.getByText('自托管 HTTPS 端点').click()
  await panel.getByLabel('同步端点', { exact: true }).fill(endpoint)
  await panel.getByLabel('专用 Bearer（可选）').fill('session-fixture')
  await button('推送加密快照').click()
  await expect(panel).toContainText('已推送加密快照')
  expect(payload).not.toMatch(/preview-only|session-fixture|passphrase/)
  expect(JSON.parse(payload)).toMatchObject({ format: 'astelume.sync.v1' })
  tag = '"v2"'
  await button('推送加密快照').click()
  await expect(panel).toContainText('版本冲突')
  await expect(panel).not.toContainText('private server detail')
  await button('拉取并合并').click()
  await expect(panel).toContainText('已验证并合并')
  await button('推送加密快照').click()
  await expect(panel).toContainText('已推送加密快照')
  expect(requests.map((r) => [r.method, r.match ?? r.create])).toEqual([
    ['PUT', '*'],
    ['PUT', '"v1"'],
    ['GET', undefined],
    ['PUT', '"v2"'],
  ])
  expect(requests.every((r) => r.url === endpoint && r.auth === 'Bearer session-fixture')).toBe(
    true,
  )
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /session-fixture|passphrase|sync.example/,
  )
  await page.reload()
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await expect(panel.getByLabel('独立同步口令')).toHaveValue('')
  await expect(panel.getByLabel('专用 Bearer（可选）')).toHaveValue('')
})
