import { test, expect } from '@playwright/test'
import { navigate, settleMotion } from './navigation'
import { AxeBuilder } from '@axe-core/playwright'

for (const width of [320, 390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test('WCAG A and AA checks on all screens · ' + width + ' · ' + theme, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.goto('/')
      await expect(page.getByText('你好，今天想探索什么？')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      if (theme === 'dark') {
        await navigate(page, 'settings')
        await page.getByRole('button', { name: '烟熏陶黑' }).click()
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const screen of [
        'workbench',
        'connect',
        'models',
        'keys',
        'settings',
        'studio',
        'knowledge',
        'toolbox',
        'eval',
        'network',
        'remote',
        'mcp',
      ]) {
        await navigate(page, screen)
        if (screen === 'connect') await expect(page.getByLabel('配置差异预览')).toBeVisible()
        await settleMotion(page)
        const result = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze()
        const failures = result.violations.map((v) => ({
          id: v.id,
          elements: v.nodes.map((n) => [n.target, n.failureSummary]),
        }))
        expect.soft(failures, screen).toEqual([])
      }
    })
  }
}
