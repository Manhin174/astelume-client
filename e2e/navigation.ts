import { expect, type Locator, type Page } from '@playwright/test'

// Sample the painted controls at their final scale and contrast. Never disable animations
// or wait on the always-running dust, status indicators and streaming model icon.
export async function settleMotion(target: Page | Locator) {
  const surface = 'viewportSize' in target ? target.locator('html') : target
  await surface.evaluate(async (el) => {
    await document.fonts.ready
    await Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter(
          (a) =>
            a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime),
        )
        .map((a) => a.finished.catch(() => undefined)),
    )
  })
}

export async function navigate(page: Page, id: string) {
  const direct = page.locator('.nav-' + id)
  if (await direct.count()) {
    if (!(await direct.isVisible())) await page.getByRole('button', { name: '网络与远控' }).click()
    await direct.click()
  } else {
    await page.getByRole('button', { name: '更多', exact: true }).click()
    const option = page.locator('.option-' + id)
    if ((await option.count()) && !(await option.isVisible()))
      await page.locator('.mobile-native summary').click()
    await option.click()
  }
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', id)
  if (id === 'workbench') await expect(page.locator('.chat-main')).toBeVisible()
  else await expect(page.locator('.content-page h1')).toBeVisible()
  if (await direct.count()) await expect(direct).toHaveAttribute('aria-current', 'page')
  else await expect(page.locator('.mobile-dock .selected')).toHaveText('更多')
}
