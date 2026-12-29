import { expect, test, type Page } from '@playwright/test'
import { navigate } from './navigation'

function observe(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  return errors
}

async function arrows(page: Page) {
  const bad = await page.locator('button.opt-select:visible').evaluateAll((controls) =>
    controls
      .filter((el) => {
        const css = getComputedStyle(el)
        const icons = el.querySelectorAll(':scope > svg.opt-chevron')
        const icon = icons.item(0)
        return (
          css.appearance !== 'none' ||
          css.getPropertyValue('-webkit-appearance') !== 'none' ||
          css.backgroundImage !== 'none' ||
          icons.length !== 1 ||
          !icon ||
          icon.getBoundingClientRect().width === 0 ||
          getComputedStyle(icon).pointerEvents !== 'none'
        )
      })
      .map((el) => el.outerHTML.slice(0, 160)),
  )
  expect(bad).toEqual([])
}

test('four groups, compact rail, keyboard palette and on-demand chunks', async ({ page }) => {
  const errors = observe(page)
  const js: string[] = []
  page.on('request', (r) => {
    if (r.resourceType() === 'script') js.push(new URL(r.url()).pathname)
  })
  await page.goto('/')
  await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
  expect(
    js.some((p) =>
      /\/(?:Network|Remote|Mcp|Toolbox|Eval|Canvas|LibrarySearch|runner|pyodideAssets|Knowledge|KeysBalance|Formula|diagram|preview)-/.test(
        p,
      ),
    ),
  ).toBeFalsy()
  await expect(page.locator('.nav-rail.compact')).toBeVisible()
  await page.getByLabel('收起导航').click()
  await expect(page.locator('.side-slot')).toHaveCount(0)
  await expect(page.locator('.chat-main')).toBeVisible()
  expect((await page.locator('.chat-main').boundingBox())!.width).toBeGreaterThan(1440 * 0.85)
  await page.reload()
  await page.getByLabel('展开导航').click()
  await expect(page.locator('.side-slot')).toBeVisible()
  await navigate(page, 'settings')
  const groups = page.locator('.group-toggle')
  await expect(groups).toHaveText(['AI 创作', '开发与接入', '网络与远控', '资产与系统'])
  for (let i = 0; i < 4; i++) {
    const group = groups.nth(i)
    if (i === 2) {
      await expect(group).toHaveAttribute('aria-expanded', 'false')
      await group.click()
    }
    await group.click()
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('#group-' + i)).toBeHidden()
    await group.click()
    await expect(page.locator('#group-' + i)).toBeVisible()
  }
  await page.getByLabel('收起导航').click()
  await expect(page.locator('.nav-rail.compact nav .nav-entry')).toHaveCount(12)
  const switcher = page.locator('.nav-rail.compact .ecosystem-trigger')
  await switcher.focus()
  await expect(page.getByRole('tooltip')).toHaveText('生态切换')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  const sites = page.getByRole('navigation', { name: '生态切换' })
  await expect(sites.getByRole('link', { name: '生态总站' })).toBeFocused()
  await expect(sites.getByRole('link', { name: 'API 中转' })).toHaveAttribute(
    'href',
    'https://astelume.cc.cd/dashboard/overview',
  )
  await page.keyboard.press('Escape')
  await expect(switcher).toBeFocused()
  await page.reload()
  await page.getByLabel('展开导航').click()
  await page.keyboard.press('Control+k')
  const search = page.getByRole('dialog').getByLabel('查找模块')
  await expect(search).toBeFocused()
  await search.fill('工具箱')
  await search.press('Enter')
  await expect(page.locator('.content-page h1')).toHaveText('开发者工具箱')
  expect(js.some((p) => /\/Toolbox-/.test(p))).toBe(true)
  expect(js.some((p) => /\/Remote-/.test(p))).toBe(false)
  expect(errors).toEqual([])
})

test('linear transcript, dynamic thinking and independent parameters', async ({ page }) => {
  const errors = observe(page)
  await page.goto('/')
  const primary = page.locator('.reasoning-capsule')
  const second = page.getByRole('slider', { name: '通道 2 推理等级' })
  await page.getByText('流式响应与事件解析', { exact: true }).click()
  await expect(page.locator('.message-flow .user-message')).toBeVisible()
  await expect(page.locator('.answer-body .reasoning')).not.toHaveAttribute('open')
  await expect(page.locator('.inspector')).toHaveCount(0)
  await expect(primary).toHaveAttribute('data-value', 'budget')
  await arrows(page)
  await primary.click()
  await page.getByRole('switch', { name: '手动预算' }).click()
  await page.getByRole('slider', { name: '推理等级' }).press('Home')
  await page.keyboard.press('Escape')
  await expect(primary).toHaveAttribute('data-value', 'off')
  await page.getByRole('button', { name: '协作模式 单对话' }).click()
  await page.getByRole('button', { name: '多模型 Arena', exact: true }).click()
  await expect(second).toHaveAttribute('aria-valuemax', '5')
  await primary.click()
  await expect(page.getByRole('dialog', { name: '思考设置' }).getByRole('slider')).toHaveAttribute(
    'aria-valuemax',
    '1',
  )
  await page.keyboard.press('Escape')
  await expect(page.locator('.lane-panel')).toHaveCount(3)
  const lanes = page.locator('.lane-panel')
  const mainSlider = lanes.first().getByRole('slider', { name: /温度/ })
  const altSlider = lanes.nth(1).getByRole('slider', { name: /温度/ })
  await mainSlider.press('Home')
  await altSlider.press('End')
  await expect(mainSlider).toHaveAttribute('aria-valuenow', '0')
  await expect(altSlider).toHaveAttribute('aria-valuenow', '2')
  await second.press('End')
  await expect(altSlider).toBeDisabled()
  await expect(primary).toHaveAttribute('data-value', 'off')
  await lanes.first().getByText('Chat', { exact: true }).click()
  await expect(primary).toHaveAttribute('data-value', 'default')
  await lanes
    .first()
    .getByRole('switch', { name: /解锁网关扩展/ })
    .click()
  await lanes
    .first()
    .getByRole('checkbox', { name: /中 Medium/ })
    .click()
  await lanes
    .first()
    .getByRole('slider', { name: /推理等级/ })
    .press('End')
  await expect(second).toHaveAttribute('data-value', 'xhigh')
  await expect(lanes.nth(1).getByText('Responses', { exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await second.press('Home')
  await expect(mainSlider).toHaveAttribute('aria-valuenow', '0')
  await expect(altSlider).toHaveAttribute('aria-valuenow', '2')
  await expect(primary).toHaveAttribute('data-value', 'medium')
  await arrows(page)
  expect(errors).toEqual([])
})

for (const width of [320, 390, 1440]) {
  test(
    'theme and custom select styles across cached routes offline · ' + width,
    async ({ page, context }) => {
      const errors = observe(page)
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
      })
      await page.reload()
      await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
      const pages = [
        'models',
        'knowledge',
        'toolbox',
        'keys',
        'network',
        'remote',
        'mcp',
        'settings',
        'workbench',
      ]
      for (const theme of ['light', 'dark']) {
        if (theme === 'dark') {
          await context.setOffline(true)
          await page.reload()
          await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
          await navigate(page, 'settings')
          await page.getByRole('button', { name: '烟熏陶黑' }).click()
        }
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        for (const id of pages) {
          await navigate(page, id)
          await expect(page.getByText('此模块暂不可用')).toHaveCount(0)
          if (id === 'keys' || id === 'network')
            await expect(page.getByText('Xboard 付费套餐')).toBeVisible()
          if (id === 'workbench') {
            await page.locator('.reasoning-capsule').click()
            const slider = page.getByRole('slider', { name: '推理等级' })
            await expect(slider).toHaveAttribute('aria-valuetext', '默认 Default')
            await slider.press('Home')
            await expect(slider).toHaveAttribute('aria-valuetext', '关闭 Off')
            await slider.press('End')
            await slider.press('Escape')
            await expect(page.locator('.reasoning-capsule')).toBeFocused()
          }
          await arrows(page)
        }
      }
      await navigate(page, 'settings')
      await page.getByRole('button', { name: '日光瓷白' }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      expect(errors).toEqual([])
    },
  )
}
