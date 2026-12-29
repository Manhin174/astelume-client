import { expect, test } from '@playwright/test'
import { navigate, settleMotion } from './navigation'
import { button, workspace } from './workspace'
import { directory, largeWorkspace } from './pricing-fixture'

test.use({ serviceWorkers: 'block' })

test('v4.6 mobile model filtering preserves keyboard order, estimates and retained cards', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const ws = await largeWorkspace(page)
  await navigate(page, 'models')
  await button(page, '筛选').click()
  await page.getByRole('checkbox', { name: '显示已弃用与警示分组' }).click()
  const count = page.locator('.result-caption b')
  await expect(count).toHaveText('93')
  const cards = page.locator('.model-card')
  await expect(cards).toHaveCount(93)
  await settleMotion(page)
  // Tab follows DOM order. The old interleaved desktop columns skipped every
  // other card on narrow screens, even though their visual order was correct.
  const positions = await cards.evaluateAll((items) =>
    items.slice(0, 6).map((e) => e.getBoundingClientRect().top),
  )
  expect(positions.every((y, i) => !i || y > positions[i - 1]!)).toBe(true)
  const id = await cards.nth(1).getAttribute('aria-label')
  expect(id).toBeTruthy()
  const kept = page.getByRole('article', { name: id!, exact: true })
  const expand = kept.getByRole('button', { name: '分组成本估算器' })
  await expand.click()
  const original = await kept.elementHandle()
  const field = page.getByLabel('搜索模型、厂商、简介、标签或分组')
  await field.fill(id!)
  await expect(count).not.toHaveText('93')
  await expect(expand).toHaveAttribute('aria-expanded', 'true')
  await field.clear()
  await expect(count).toHaveText('93')
  expect(await original!.evaluate((element) => element.isConnected)).toBe(true)
  await expect(expand).toHaveAttribute('aria-expanded', 'true')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.model-column')).toHaveCount(2)
  expect(ws.errors).toEqual([])
  expect(ws.external).toEqual([])
  expect(ws.calls).toHaveLength(0)
})

test('v4.6 desktop search keeps model cards across column swaps and empty results', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const ws = await largeWorkspace(page)
  await navigate(page, 'models')
  await page.getByRole('checkbox', { name: '显示已弃用与警示分组' }).click()
  const input = page.getByLabel('搜索模型、厂商、简介、标签或分组')
  const grid = page.locator('.model-columns')
  await expect(grid.locator('.model-card')).toHaveCount(93)
  const target = page.getByRole('article', { name: 'model-lab-8', exact: true })
  // Most cards can keep their DOM node, but the first match changes sides
  // when the intervening 71 matches disappear. Its custom estimate must follow.
  const stable = page.getByRole('article', { name: 'model-lab-80', exact: true })
  const original = await stable.elementHandle()
  await target.getByRole('button', { name: '分组成本估算器' }).click()
  const inputTokens = target.getByRole('spinbutton', { name: '输入 Token' })
  await inputTokens.fill('52137')
  for (const [query, count] of [
    ['mo', 83],
    ['mod', 82],
    ['model-lab-8', 11],
  ] as const) {
    await input.fill(query)
    await expect(grid.locator('.model-card')).toHaveCount(count)
    await expect(grid.getByRole('article')).toHaveCount(count)
    await expect(inputTokens).toHaveValue('52137')
    expect(await original!.evaluate((el) => el.isConnected)).toBe(true)
    await expect(target.getByRole('button', { name: '分组成本估算器' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  }
  await input.fill('unmatched-input')
  await expect(button(page, '重置筛选')).toBeVisible()
  await expect(target).toHaveCount(0)
  expect(await original!.evaluate((el) => el.isConnected && !el.getClientRects().length)).toBe(true)
  await input.clear()
  await expect(grid.getByRole('article')).toHaveCount(93)
  await expect(inputTokens).toHaveValue('52137')
  await expect(target.getByRole('button', { name: '分组成本估算器' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await page.getByRole('checkbox', { name: '显示已弃用与警示分组' }).click()
  await expect(page.locator('article[aria-label="model-lab-89"]')).toHaveCount(0)
  expect(ws.errors).toEqual([])
  expect(ws.external).toEqual([])
  expect(ws.calls).toHaveLength(0)
})

for (const width of [320, 390, 1440]) {
  test(
    'v4.6 long model and group labels reveal full keyboard tooltips · ' + width,
    async ({ page }) => {
      const group = 'verified-' + 'very-long-group-'.repeat(8) + 'v2'
      const model = 'vendor/' + 'extended-context-reasoning-'.repeat(4) + '2026'
      const data = directory()
      data.data[1]!.model_name = model
      data.data[1]!.enable_groups = [group]
      data.group_ratio[group] = 1
      data.usable_group[group] = '本地测试'
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.route('https://workbench.test/api/*', (route) =>
        route.fulfill({
          headers: { 'Access-Control-Allow-Origin': '*' },
          json: route.request().url().endsWith('/pricing') ? data : { data: {} },
        }),
      )
      const ws = await workspace(page, () => {
        throw Error('No inference expected')
      })
      await navigate(page, 'models')
      const card = page.getByRole('article', { name: model, exact: true })
      const label = card.locator('.model-name button')
      const badge = card.locator('.route-name')
      await expect(label).toHaveText(model)
      await expect(badge).toHaveText(group)
      await settleMotion(page)
      const size = await label.evaluate((el) => ({
        width: el.clientWidth,
        height: el.clientHeight,
        full: el.scrollHeight,
        line: parseFloat(getComputedStyle(el).lineHeight),
      }))
      expect
        .soft(size.height, JSON.stringify(size))
        .toBeLessThanOrEqual(Math.max(44, Math.ceil(size.line * 2) + 1))
      expect(await badge.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      await page.mouse.move(1, 1)
      await page.keyboard.press('Tab')
      for (const [target, text] of [
        [label, model],
        [card.locator('.plaza-routes button'), group],
      ] as const) {
        await target.focus()
        const tip = page.getByRole('tooltip')
        await expect(tip).toContainText(text)
        await expect(tip).toBeInViewport({ ratio: 1 })
        await expect(target).toBeFocused()
        expect(await target.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none')
        await page.keyboard.press('Escape')
        await expect(tip).toHaveCount(0)
      }
      expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      expect(ws.external).toEqual([])
      expect(ws.errors).toEqual([])
    },
  )
}
