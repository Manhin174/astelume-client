import { test, expect, type Page } from '@playwright/test'
import { button, accessible, send } from './workspace'
import { largeWorkspace } from './pricing-fixture'
import { navigate, settleMotion } from './navigation'

const skins = [
  { width: 1440, theme: 'light', accent: 'cobalt', density: 'comfortable', size: 'standard' },
  { width: 1440, theme: 'dark', accent: 'pine', density: 'compact', size: 'small' },
  { width: 390, theme: 'light', accent: 'amber', density: 'compact', size: 'standard' },
  { width: 390, theme: 'dark', accent: 'slate', density: 'comfortable', size: 'large' },
] as const

async function capture(page: Page, slug: string, screen: string) {
  await settleMotion(page)
  const excess = await page
    .locator(
      'html,body,main,.chat-main,.composer,.filters,.dialog-body,.model-studio,.model-table,.opt-menu,.detail-model,.plaza-compare,.page-heading',
    )
    .evaluateAll((els) =>
      els
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    )
  expect.soft(excess, slug + ' ' + screen).toEqual([])
  if (process.env.ASTELUME_CAPTURE === '1') {
    await page.screenshot({
      path: '.work/verification/screenshots-v43/' + slug + '-' + screen + '.png',
      animations: 'disabled',
    })
  }
}
for (const { width, theme, accent, density, size } of skins) {
  const mobile = width < 1024
  const slug = [width, theme, accent, density].join('-')
  test.describe(slug, () => {
    test.use({ serviceWorkers: 'block', hasTouch: mobile })
    test('optical theme, keyboard focus, model routing, popup placement and no client errors', async ({
      page,
    }) => {
      test.setTimeout(90_000)
      const { errors, external, calls, consoleErrors } = await largeWorkspace(page)
      const close = button(page, '关闭通知')
      if (await close.count()) await close.first().click()
      await page.setViewportSize({ width, height: mobile ? 844 : 900 })
      if (mobile) {
        await expect(page.locator('.mobile-dock nav button')).toHaveText([
          '对话',
          '模型广场',
          '多模态',
          '资产',
          '更多',
        ])
        await button(page, '更多').tap()
        await expect(page.locator('.mobile-native')).not.toHaveAttribute('open', '')
        await expect(page.locator('.mobile-native summary')).toContainText('桌面版专属')
        await page.keyboard.press('Escape')
      }
      await navigate(page, 'settings')
      if (!mobile) {
        await expect(button(page, '网络与远控')).toHaveAttribute('aria-expanded', 'false')
        await expect(page.locator('.nav-network')).toBeHidden()
      }
      const panel = page.locator('.appearance')
      const byName = (name: string) => panel.getByRole('button', { name, exact: true })
      await byName(theme === 'light' ? '日光瓷白' : '烟熏陶黑').click()
      await byName(density === 'compact' ? '紧凑' : '舒适').click()
      await byName({ small: '小 · 14', standard: '标准 · 15', large: '大 · 16.5' }[size]).click()
      await panel.locator('[data-color="' + accent + '"]').click()
      await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      for (const [key, value] of Object.entries({ theme, accent, density, 'font-size': size }))
        await expect(page.locator('html')).toHaveAttribute('data-' + key, value)
      expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem('astelume.appearance.v2')!)),
      ).toMatchObject({ theme, accent, density, fontSize: size })
      await capture(page, slug, 'settings')
      await accessible(page, slug + ' settings')
      await navigate(page, 'workbench')
      await page.mouse.move(1, 1)
      await expect(page.locator('.reasoning-capsule')).toHaveAccessibleName('思考 · 默认 Default')
      expect(
        await page
          .locator('.reasoning-capsule')
          .first()
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1)
      await capture(page, slug, 'welcome')
      const capsule = button(page, '选择模型 atlas')
      await capsule.focus()
      const tooltip = page.getByRole('tooltip')
      await expect(tooltip).toContainText('Ctrl M')
      await expect(tooltip).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(tooltip).toHaveCount(0)
      if (mobile) await capsule.tap()
      else await capsule.press('Enter')
      const studio = page.locator('.model-studio')
      await expect(studio.locator('.studio-vendors button')).toHaveCount(47)
      await expect(studio.locator('.studio-vendors button').nth(2)).toHaveText('最近常用')
      await expect(studio.locator('.studio-row.selected')).toContainText('1.1M')
      await expect(studio.locator('.route-warnings')).not.toHaveAttribute('open', '')
      await expect(studio.locator('.group-options>button').first()).toContainText('缓存读')
      await capture(page, slug, 'studio')
      await accessible(page, slug + ' studio')
      await studio.locator('.route-warnings summary').click()
      await expect(studio.locator('.route-warnings button')).toHaveCount(2)
      await expect(studio.locator('.route-warnings button').first()).toBeDisabled()
      await studio.locator('.group-options>button').filter({ hasText: 'saving' }).click()
      await expect(button(page, /^分组 saving/)).toBeVisible()
      await send(page, '请帮我设计一份简短的验证清单。')
      await expect(page.locator('.syntax-keyword').first()).toHaveText('const')
      await capture(page, slug, 'reply')
      await accessible(page, slug + ' reply')
      await navigate(page, 'models')
      await expect(page.locator('.result-caption b')).toHaveText('92')
      await page.mouse.move(1, 1)
      if (mobile) expect((await button(page, '筛选').boundingBox())!.height).toBeLessThanOrEqual(48)
      await capture(page, slug, 'plaza')
      if (mobile) await button(page, '筛选').tap()
      const input = page.getByLabel('搜索模型、厂商、简介、标签或分组')
      await input.fill('atlas')
      const combo = page.getByRole('combobox', { name: '按分组筛选' })
      await combo.press('ArrowDown')
      await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 0.98 })
      await capture(page, slug, 'popup')
      await accessible(page, slug + ' combobox')
      await page.keyboard.press('End')
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await expect(combo).toHaveAttribute('data-value', 'base')
      if (mobile) await button(page, '筛选').tap()
      await button(page, '表格视图').click()
      await capture(page, slug, 'table')
      await accessible(page, slug + ' table')
      await button(page, 'atlas').click()
      const dialog = page.getByRole('dialog', { name: '模型详情' })
      await expect(dialog.getByText('分层阶梯价')).toBeVisible()
      await capture(page, slug, 'detail')
      const inside = dialog.getByRole('combobox', { name: '详情计价分组' })
      await inside.click()
      await expect(dialog.getByRole('listbox')).toBeInViewport({ ratio: 0.98 })
      await page.keyboard.press('Escape')
      await expect(inside).toBeFocused()
      await accessible(page, slug + ' detail')
      await page.keyboard.press('Escape')
      await page.getByRole('checkbox', { name: '加入对比 atlas', exact: true }).click()
      await input.fill('claude-fable')
      await page.getByRole('checkbox', { name: '加入对比 claude-fable-5-pro', exact: true }).click()
      await input.fill('gemini-4')
      await page.getByRole('checkbox', { name: '加入对比 gemini-4-carbon', exact: true }).click()
      await button(page, '并排对比').click()
      await expect(page.getByRole('dialog', { name: '模型对比' })).toBeVisible()
      await capture(page, slug, 'compare')
      await accessible(page, slug + ' comparison')
      expect(calls.map((c) => [c.model, c.group])).toEqual([['atlas', 'saving']])
      expect({ external, errors, consoleErrors }).toEqual({
        external: [],
        errors: [],
        consoleErrors: [],
      })
    })
  })
}

test('all eight theme and accent combinations meet AA for text and controls', async ({ page }) => {
  const { errors, external, calls, consoleErrors } = await largeWorkspace(page)
  await navigate(page, 'settings')
  const panel = page.locator('.appearance')
  for (const theme of ['日光瓷白', '烟熏陶黑']) {
    await panel.getByRole('button', { name: theme, exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      theme === '日光瓷白' ? 'light' : 'dark',
    )
    for (const accent of ['cobalt', 'pine', 'amber', 'slate']) {
      await panel.locator('[data-color="' + accent + '"]').click()
      await expect(page.locator('html')).toHaveAttribute('data-accent', accent)
      // Read the cascade after the actual settings change, including inherited defaults.
      const contrast = await page.evaluate(() => {
        const styles = getComputedStyle(document.documentElement)
        function luminance(property: string) {
          const hex = styles.getPropertyValue('--' + property).trim()
          if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('Invalid swatch ' + property)
          return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
            const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255
            return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
          }, 0)
        }
        const pairs = [
          ['opt-action', 'opt-action-ink'],
          ['opt-action-container', 'opt-action-container-ink'],
          ...['canvas', 'ceramic', 'inset'].map((bg) => ['opt-action', 'opt-' + bg]),
          ...['keyword', 'function', 'string', 'number', 'type', 'property'].map((fg) => [
            'syntax-' + fg,
            'opt-inset',
          ]),
          ['opt-muted', 'opt-inset'],
        ]
        return pairs.map(([fg, bg]) => {
          const a = luminance(fg!),
            b = luminance(bg!)
          return { fg, bg, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
        })
      })
      expect(
        contrast.filter((c) => c.ratio < 4.5),
        theme + ' / ' + accent,
      ).toEqual([])
    }
  }
  expect({ errors, external, calls, consoleErrors }).toEqual({
    errors: [],
    external: [],
    calls: [],
    consoleErrors: [],
  })
})
