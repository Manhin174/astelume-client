import { expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { settleMotion } from './navigation'

export async function inspectWave4(page: Page, name: string) {
  await settleMotion(page)
  const overflow = await page
    .locator('.content-page')
    .evaluate((el) => el.scrollWidth - el.clientWidth)
  expect.soft(overflow, name).toBeLessThanOrEqual(1)
  const invalid = await page.locator('button.opt-select:visible').evaluateAll((list) =>
    list
      .filter((el) => {
        const css = getComputedStyle(el)
        const icons = el.querySelectorAll(':scope > svg.opt-chevron')
        return (
          css.appearance !== 'none' ||
          css.getPropertyValue('-webkit-appearance') !== 'none' ||
          css.backgroundImage !== 'none' ||
          icons.length !== 1 ||
          getComputedStyle(icons[0]!).pointerEvents !== 'none' ||
          icons[0]!.getBoundingClientRect().width < 1
        )
      })
      .map((el) => el.getAttribute('aria-label')),
  )
  expect.soft(invalid).toEqual([])
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect
    .soft(
      results.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
      name,
    )
    .toEqual([])
  if (process.env.ASTELUME_CAPTURE)
    await page.screenshot({ path: '.work/verification/screenshots-wave4/' + name + '.png' })
}
