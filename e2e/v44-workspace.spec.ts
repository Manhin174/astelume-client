import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, pixel, send, start, accessible } from './workspace'
import { navigate } from './navigation'
import { largeWorkspace } from './pricing-fixture'
import { choose } from './controls'
test.use({ serviceWorkers: 'block' })

async function capture(page: Page, name: string) {
  if (process.env.ASTELUME_CAPTURE_V44)
    await page.screenshot({
      path: '.work/verification/screenshots-v44/' + name + '.png',
      animations: 'disabled',
    })
}
for (const width of [390, 1440])
  test(
    'v4.4 draft and sent image lightbox, bounded wheel, keyboard and original download · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await start(page)
      const bytes = Buffer.from(pixel, 'base64')
      await page.getByLabel('上传图片或文本文件').setInputFiles([
        { name: 'one.png', mimeType: 'image/png', buffer: bytes },
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('text attachment') },
        { name: 'two.png', mimeType: 'image/png', buffer: bytes },
      ])
      const thumb = button(page, '放大预览 one.png')
      await thumb.click()
      const box = page.getByRole('dialog', { name: '图片灯箱' })
      await expect(box).toContainText('1 / 2')
      await box.getByRole('button', { name: '下一张' }).click()
      await expect(box.getByAltText('two.png')).toBeVisible()
      await page.keyboard.press('ArrowLeft')
      await expect(box.getByAltText('one.png')).toBeVisible()
      await page.mouse.move(width / 2, 250)
      await page.mouse.wheel(0, -80)
      await expect(box).toContainText('125%')
      await button(page, '缩小').click()
      await expect(box).toContainText('100%')
      for (let i = 0; i < 4; i++) await page.keyboard.press('-')
      await expect(button(page, '缩小')).toBeDisabled()
      await box.getByRole('button', { name: '25%，重置缩放' }).click()
      await expect(box).toContainText('100%')
      const saved = page.waitForEvent('download')
      await button(page, '下载图片').click()
      const download = await saved
      expect(download.suggestedFilename()).toBe('one.png')
      expect(await readFile(await download.path())).toEqual(bytes)
      await accessible(page, '待发图片灯箱')
      await box.locator('.lightbox-stage').click({ position: { x: 10, y: 10 } })
      await expect(box).toHaveCount(0)
      await expect(thumb).toBeFocused()
      await send(page, '只在本地演示图片')
      await expect(page.locator('.composer .file-chip')).toHaveCount(0)
      const sentThumb = page
        .locator('.user-message')
        .getByRole('button', { name: '放大预览 two.png' })
      await sentThumb.click()
      await expect(box).toContainText('2 / 2')
      await page.keyboard.press('ArrowRight')
      await expect(box).toContainText('1 / 2')
      await page.keyboard.press('Escape')
      await expect(box).toHaveCount(0)
      await expect(sentThumb).toBeFocused()
    },
  )

test('v4.4 remembers only directory choices and fully resets units, display and filters', async ({
  page,
}) => {
  test.setTimeout(60000)
  const { calls, errors, external, consoleErrors } = await largeWorkspace(page)
  await navigate(page, 'models')
  const choices = [
    ['按厂商筛选', 'OpenAI'],
    ['按分组筛选', 'saving'],
    ['计费模式', 'tiered_expr'],
    ['端点协议', 'Responses'],
    ['能力标签', '1M+'],
    ['排序方式', 'outputDesc'],
  ] as const
  for (const [label, value] of choices)
    await choose(page.getByRole('combobox', { name: label }), value)
  const warnings = page.getByRole('checkbox', { name: '显示已弃用与警示分组' })
  await warnings.click()
  for (const label of ['1K', '充值折算价', '表格视图']) await button(page, label).click()
  const search = page.getByLabel('搜索模型、厂商、简介、标签或分组')
  await search.fill('private-search-value')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    'private-search-value',
  )
  await navigate(page, 'workbench')
  await navigate(page, 'models')
  async function verify() {
    await expect(search).toHaveValue('')
    for (const [label, value] of choices)
      await expect(page.getByRole('combobox', { name: label })).toHaveAttribute('data-value', value)
    for (const label of ['1K', '充值折算价', '表格视图'])
      await expect(button(page, label)).toHaveAttribute('aria-pressed', 'true')
    await expect(warnings).toBeChecked()
    await expect(page.locator('.model-table tbody tr')).toHaveCount(1)
    await expect(page.locator('.model-table tbody')).toContainText('atlas')
  }
  await verify()
  await page.reload()
  await verify()
  await capture(page, 'plaza-restored')
  await button(page, '清空筛选').click()
  await page.reload()
  await expect(page.locator('.result-caption b')).toHaveText('92')
  for (const [label] of choices)
    await expect(page.getByRole('combobox', { name: label })).toHaveAttribute(
      'data-value',
      label === '排序方式' ? 'default' : '',
    )
  for (const label of ['1M', '标价', '卡片视图'])
    await expect(button(page, label)).toHaveAttribute('aria-pressed', 'true')
  await expect(warnings).not.toBeChecked()
  await expect(button(page, '清空筛选')).toHaveCount(0)
  expect({ calls, errors, external, consoleErrors }).toEqual({
    calls: [],
    errors: [],
    external: [],
    consoleErrors: [],
  })
})

test('v4.4 favorite chips ignore deprecated models, unsafe remembered groups and mixed auto routes', async ({
  page,
}) => {
  const { calls, errors } = await largeWorkspace(page)
  await button(page, '选择模型 atlas').click()
  await button(page, '收藏 atlas').click()
  await page.locator('.model-studio .group-options > button').filter({ hasText: 'saving' }).click()
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(
      (k) => k.startsWith('astelume.workbench.v4.') && k.endsWith('.groups'),
    )!
    localStorage.setItem(key, JSON.stringify({ atlas: 'overpriced' }))
    localStorage.setItem(
      key.replace(/groups$/, 'stars'),
      JSON.stringify(['atlas', 'model-lab-89', 'gpt-image-2-lab']),
    )
    window.dispatchEvent(new Event('astelume:preferences'))
  })
  const shortcuts = page.getByRole('group', { name: '收藏模型快切' }).getByRole('button')
  await expect(shortcuts).toHaveCount(1)
  await expect(shortcuts).toContainText('atlas')
  await expect(shortcuts).not.toContainText(/overpriced|慎用|自动优选/)
  await shortcuts.click()
  await expect(page.locator('.composer .group-capsule')).not.toContainText(
    /overpriced|慎用|自动优选/,
  )
  expect({ calls, errors }).toEqual({ calls: [], errors: [] })
})

test.describe('v4.4 optional offline resources', () => {
  test.use({ serviceWorkers: 'allow' })
  test('first use of the popover, inspector and attachment lightbox works after an offline restart', async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await start(page)
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.reload()
    await navigate(page, 'settings')
    await page.getByRole('tab', { name: '诊断与维护' }).click()
    await button(page, '准备离线渲染资源').click()
    await expect(page.getByText('当前版本的离线渲染资源已就绪')).toBeVisible({ timeout: 15_000 })
    await navigate(page, 'workbench')
    await context.setOffline(true)
    await page.reload()
    await page.locator('.reasoning-capsule').click()
    const slider = page.getByRole('dialog', { name: '思考设置' }).getByRole('slider')
    await slider.press('Home')
    await expect(slider).toHaveAttribute('aria-valuetext', '关闭 Off')
    await page.keyboard.press('Escape')
    await button(page, '会话参数').click()
    await expect(
      page.locator('.inspector').getByRole('slider', { name: '推理等级' }),
    ).toHaveAttribute('data-value', 'off')
    await button(page, '关闭分屏').click()
    await page.getByLabel('上传图片或文本文件').setInputFiles({
      name: 'local.png',
      mimeType: 'image/png',
      buffer: Buffer.from(pixel, 'base64'),
    })
    await button(page, '放大预览 local.png').click()
    await expect(page.getByRole('dialog', { name: '图片灯箱' })).toContainText('local.png')
    await page.keyboard.press('Escape')
    expect(errors).toEqual([])
  })
})

test('v4.4 browser Back dismisses workbench overlays without dropping the image draft', async ({
  page,
}) => {
  await start(page)
  await navigate(page, 'models')
  await navigate(page, 'workbench')
  await page.locator('.reasoning-capsule').click()
  await expect(page.getByRole('dialog', { name: '思考设置' })).toBeVisible()
  await page.goBack()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'models')
  await expect(page.getByRole('dialog', { name: '思考设置' })).toHaveCount(0)
  await page.goForward()
  await page.getByLabel('上传图片或文本文件').setInputFiles({
    name: 'kept.png',
    mimeType: 'image/png',
    buffer: Buffer.from(pixel, 'base64'),
  })
  const thumb = button(page, '放大预览 kept.png')
  await thumb.click()
  await expect(page.getByRole('dialog', { name: '图片灯箱' })).toBeVisible()
  await page.goBack()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'models')
  await expect(page.getByRole('dialog', { name: '图片灯箱' })).toHaveCount(0)
  await page.goForward()
  await expect(thumb).toBeVisible()
  await expect(page.locator('.reasoning-capsule')).toHaveAttribute('aria-expanded', 'false')
})
