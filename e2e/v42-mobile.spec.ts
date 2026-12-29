import { expect, test, type Page } from '@playwright/test'
import { accessible, button, composer, send, start, workspace } from './workspace'

test.use({ hasTouch: true, serviceWorkers: 'block' })

async function swipe(page: Page, from: number, to: number) {
  const session = await page.context().newCDPSession(page)
  const touches = (x: number) => [{ x, y: 243, id: 1, radiusX: 2, radiusY: 2 }]
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touches(from) })
  for (let i = 1; i <= 6; i++)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: touches(from + ((to - from) * i) / 6),
    })
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await session.detach()
}

async function sheet(page: Page, css: string) {
  const el = page.locator(css)
  await expect(el).toBeVisible()
  await expect
    .poll(() => el.evaluate((node) => Math.abs(node.getBoundingClientRect().bottom - innerHeight)))
    .toBeLessThan(2)
  await expect
    .poll(() => el.evaluate((node) => Math.abs(node.getBoundingClientRect().width - innerWidth)))
    .toBeLessThan(2)
  await accessible(page, css)
  await page.keyboard.press('Escape')
  await expect(el).toBeHidden()
}

for (const width of [320, 390])
  for (const theme of ['light', 'dark']) {
    test('mobile tools and touch gestures at ' + width + ' in ' + theme, async ({ page }) => {
      await page.addInitScript((theme) => {
        if (window === top)
          localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme }))
      }, theme)
      const { errors, external, calls } = await workspace(page, () =>
        [
          '### Long results',
          '',
          '| First column | Second column | Third column | Fourth column |',
          '|---|---|---|---|',
          '| ' + Array(4).fill('very-long-table-value').join(' | ') + ' |',
          '',
          '```js',
          'console.log("' + 'X'.repeat(150) + '")',
          '```',
        ].join('\n'),
      )
      await page.setViewportSize({ width, height: width === 320 ? 680 : 810 })
      await page.keyboard.press('Control+m')
      await sheet(page, 'dialog:has(.model-studio)')
      await page.locator('.composer .group-capsule').tap()
      await sheet(page, '.quick-group:visible')
      await swipe(page, 8, 155)
      const drawer = page.locator('dialog.dialog-left')
      await expect(drawer).toBeVisible()
      await accessible(page, 'drawer')
      await swipe(page, 188, 22)
      await expect(drawer).toBeHidden()
      await composer(page).fill('Review 13900139000 before sending')
      await button(page, '发送消息').tap()
      await expect(page.getByRole('region', { name: '发送前核对' })).toBeVisible()
      await accessible(page, 'mobile privacy')
      await button(page, '返回修改').tap()
      expect(calls).toHaveLength(0)
      await send(page, 'Show a really wide table and a long JS program')
      for (const css of ['.md-table', '.code-frame pre']) {
        const block = page.locator(css).first()
        await expect(block).toBeVisible()
        await expect
          .poll(() => block.evaluate((n) => n.scrollWidth - n.clientWidth))
          .toBeGreaterThan(10)
        await block.evaluate((n) => (n.scrollLeft = 50))
        await expect.poll(() => block.evaluate((n) => n.scrollLeft)).toBeGreaterThan(10)
      }
      await accessible(page, 'mobile reader')
      await page.keyboard.press('Control+k')
      await button(page, '全库搜索').click()
      await page.getByLabel('代码片段').fill('console.log')
      await expect(page.locator('dialog mark').first()).toBeVisible()
      await accessible(page, 'mobile search')
      expect(errors).toEqual([])
      expect(external).toEqual([])
    })
  }

test('cold 320×568 home keeps starter actions above the composer, with a sheet up to 768px inclusive', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await start(page)
  await page.evaluate(() => document.fonts.ready)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ceiling = document.querySelector('.compose-base')!.getBoundingClientRect().top
        return [...document.querySelectorAll('.starter-grid button')].filter(
          (b) => b.getBoundingClientRect().bottom <= ceiling,
        ).length
      }),
    )
    .toBe(4)
  await accessible(page, 'small phone cold shell')
  await page.setViewportSize({ width: 768, height: 960 })
  await page.keyboard.press('Control+m')
  await sheet(page, 'dialog:has(.model-studio)')
  await page.locator('.composer .group-capsule').tap()
  await sheet(page, '.quick-group:visible')
})
