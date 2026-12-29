import { expect, test, type Page } from '@playwright/test'

async function start(page: Page) {
  await page.goto('/')
  await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}
import { navigate, settleMotion } from './navigation'
for (const width of [320, 390, 768, 1024, 1440]) {
  test('responsive grid, controls and no horizontal overflow at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await start(page)
    const chat = page.locator('.chat-main')
    const bounds = await chat.boundingBox()
    expect(bounds!.width).toBeGreaterThan(width * (width < 1024 ? 0.9 : 0.42))
    await expect(page.getByRole('button', { name: '协作模式 单对话' })).toHaveCount(1)
    await expect(page.locator('.starter-grid button')).toHaveCount(4)
    await expect(page.locator('.chat-heading select')).toHaveCount(0)
    if (width < 1024) {
      const dock = await page.getByRole('navigation').boundingBox()
      const composer = await page.locator('.composer').boundingBox()
      expect(composer!.y + composer!.height).toBeLessThan(dock!.y)
      await page.getByRole('button', { name: '会话列表' }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    for (const key of [
      'workbench',
      'connect',
      'models',
      'keys',
      'settings',
      'network',
      'remote',
      'mcp',
      'knowledge',
      'studio',
      'toolbox',
      'eval',
    ]) {
      await navigate(page, key)
      if (key === 'models' && width < 768) {
        const first = await page.locator('.model-card').first().boundingBox()
        expect(first!.width).toBeGreaterThan(width * 0.88)
        await page.getByRole('button', { name: '分组成本估算器' }).first().click()
      }
      if (key === 'keys' && width < 768) await expect(page.locator('.quick-key')).toBeInViewport()
      const widths = await page.evaluate(() =>
        [document.documentElement, document.querySelector('main')!].map(
          (el) => el.scrollWidth - el.clientWidth,
        ),
      )
      expect(widths).toEqual([0, 0])
      if (width < 768) {
        const small = await page
          .locator('button,summary,input,select,textarea')
          .evaluateAll((elements) =>
            elements
              .filter((el) => {
                const { height, width } = el.getBoundingClientRect()
                return height > 0 && (height < 43.99 || width < 43.99)
              })
              .map((el) => el.getAttribute('aria-label') || el.textContent),
          )
        expect(small).toEqual([])
      }
    }
  })
}
test('independent columns, single-purpose copying, honest pricing, model handoff', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await start(page)
  await navigate(page, 'models')
  const left = page.getByRole('article', { name: 'claude-sonnet-4-5' })
  const neighbor = page.getByRole('article', { name: 'gpt-5.1-codex' })
  const following = page.getByRole('article', { name: 'deepseek-reasoner' })
  // Measure inside the grid. Playwright may scroll the page to reach an expander.
  const layout = (card: typeof neighbor) =>
    card.evaluate((node) => {
      const grid = node.closest('.model-columns')!.getBoundingClientRect()
      const rect = node.getBoundingClientRect()
      return { x: rect.x - grid.x, y: rect.y - grid.y, width: rect.width, height: rect.height }
    })
  const before = await layout(neighbor)
  const below = await layout(following)
  await left.getByRole('button', { name: '复制 ID' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('claude-sonnet-4-5')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await left.getByText('分组成本估算器').click()
  await left.getByRole('button', { name: 'vip', exact: true }).click()
  await expect(left.getByLabel('估算金额')).toHaveText('—')
  expect(await layout(neighbor)).toEqual(before)
  expect(await layout(following)).toEqual(below)
  await following.getByText('分组成本估算器').click()
  await following.getByRole('button', { name: 'vip', exact: true }).click()
  await expect(following.getByLabel('估算金额')).toHaveText('¥0.0000')
  await neighbor.getByText('在工作台试用').click()
  await expect(page.getByRole('button', { name: '选择模型 gpt-5.1-codex' })).toBeVisible()
})

test('demo comparison, stop, export and reload without inference', async ({ page }) => {
  let count = 0
  page.on('request', (req) => {
    if (/\/v1\//.test(req.url())) count++
  })
  await start(page)
  await page.getByRole('button', { name: '新建对话' }).click()
  await page.getByRole('button', { name: '协作模式 单对话' }).click()
  await page.getByRole('button', { name: '多模型 Arena', exact: true }).click()
  await page.getByLabel('消息输入框').fill('本地双模型提问')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('推理过程 · Thinking')).toHaveCount(2)
  await page.getByRole('button', { name: '停止生成' }).click()
  await expect(page.getByText('已停止生成')).toHaveCount(2)
  await page.reload()
  await expect(page.getByText('已停止生成')).toHaveCount(2)
  await navigate(page, 'settings')
  await page.getByRole('button', { name: '烟熏陶黑' }).click()
  await page.getByRole('switch', { name: '减弱透明效果' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-reduced-transparency', 'true')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  for (const name of ['JSON', 'Markdown']) {
    const next = page.waitForEvent('download')
    await page.getByRole('button', { name: '导出 ' + name }).click()
    expect((await next).suggestedFilename()).toMatch(name === 'JSON' ? /\.json$/ : /\.md$/)
  }
  expect(count).toBe(0)
})
test('PWA caches only the app shell and reloads offline', async ({ context, page }) => {
  await start(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect(page.getByText('本地演示模式')).toBeVisible()
  const paths = await page.evaluate(async () => {
    const cache = await caches.open(
      (await caches.keys()).find((k) => k.startsWith('astelume-ui-'))!,
    )
    return (await cache.keys()).map((req) => new URL(req.url).pathname)
  })
  expect(paths).toContain('/index.html')
  expect(paths.some((s) => s.endsWith('.js'))).toBeTruthy()
  expect(paths.some((s) => /^\/(api|v1|astelume)\//.test(s))).toBeFalsy()
  expect(
    paths.some((p) => /ConnectHub|Toolbox|Remote|Formula-|diagram-|preview-|KaTeX_/.test(p)),
  ).toBe(false)
  await navigate(page, 'connect')
  await expect(page.getByLabel('配置差异预览')).toBeVisible()
  await navigate(page, 'workbench')
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
  await navigate(page, 'connect')
  await page.getByRole('button', { name: /Codex CLI/ }).click()
  await expect(page.getByLabel('配置差异预览')).toContainText('model_providers.astelume')
})
test('narrow drawers, client variants and key form retain 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await start(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const verify = async () => {
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await settleMotion(dialog)
    const problems = await dialog.evaluate((el) => {
      const body = el.querySelector('.dialog-body')!
      const small = [...el.querySelectorAll('button,input,summary,select,textarea')].filter(
        (control) => {
          const rect = control.getBoundingClientRect()
          return rect.height > 0 && (rect.height < 43.99 || rect.width < 43.99)
        },
      )
      return {
        overflow: body.scrollWidth - body.clientWidth,
        small: small.map((c) => c.textContent || c.getAttribute('aria-label')),
      }
    })
    expect(problems).toEqual({ overflow: 0, small: [] })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  await button('会话参数').click()
  await verify()
  await button('会话列表').click()
  await verify()
  await button('选择模型 claude-sonnet-4-5').click()
  await verify()
  await navigate(page, 'connect')
  await page.getByRole('button', { name: /Cursor \/ Cline/ }).click()
  await button('Cline').click()
  await expect(page.getByLabel('配置差异预览')).toContainText('providers.astelume.provider.baseUrl')
  await expect(page.locator('.diff-path')).toHaveText('~/.cline/data/settings/models.json')
  await navigate(page, 'models')
  await button('模型详情').first().click()
  await verify()
  await navigate(page, 'keys')
  await button('新建密钥').click()
  await verify()
})
