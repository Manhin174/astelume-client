import { expect, test, type Locator, type Page } from '@playwright/test'
import { seedLongConversation } from './long-conversation'
import { settleMotion } from './navigation'
import { button, composer, start } from './workspace'

test.use({ serviceWorkers: 'block', isMobile: true, hasTouch: true })

async function targets(page: Page, region: Locator) {
  await expect(region).toBeVisible()
  await settleMotion(region)
  // Touch release can briefly hold :active after the tap promise resolves.
  const undersized = () =>
    region.locator('button:visible,input:visible').evaluateAll((elements) =>
      elements
        .filter((el) => {
          const box = el.getBoundingClientRect()
          return box.width < 43.99 || box.height < 43.99
        })
        .map((el) => [
          el.getAttribute('aria-label') || el.textContent,
          el.getBoundingClientRect().width,
          el.getBoundingClientRect().height,
          getComputedStyle(el).transform,
        ]),
    )
  await expect.poll(undersized).toEqual([])
  const overflow = await page
    .locator(
      'html,.dialog-body,.library-search,.library-kinds,.code-head,.slash-panel,.batch-history',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((el) => el.scrollWidth > el.clientWidth)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    )
  expect(overflow).toEqual([])
}

for (const width of [320, 390]) {
  test(
    'touch targets and single-tap slash insertion, filters and code canvas · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: width === 320 ? 740 : 844 })
      await start(page)
      const input = composer(page)
      await input.tap()
      await input.fill('/sql')
      await targets(page, page.locator('.slash-panel'))
      await page.getByRole('option', { name: /SQL 性能优化/ }).tap()
      await expect(input).toBeFocused()
      await page.keyboard.insertText('select 1')
      await expect(input).toHaveValue(/\n\nselect 1$/)
      await button(page, '会话列表').tap()
      await button(page, '批量管理').tap()
      await expect(button(page, '反选')).toBeVisible()
      await targets(page, page.locator('.history-panel:visible'))
      await button(page, '退出批量').tap()
      await button(page, '全局搜索').tap()
      await page.getByLabel('搜索消息正文').fill('输入待查内容')
      await targets(page, page.locator('.library-search'))
      await button(page, '仅代码块').tap()
      await expect(button(page, '仅代码块')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await page.evaluate(seedLongConversation, 2)
      await page.reload()
      const head = page.locator('[data-message-id="row-3"] .code-head')
      await targets(page, head)
      await head.getByRole('button', { name: '发送至画布' }).tap()
      await expect(page.getByLabel('编辑产物源码')).toHaveValue(/const value0/)
    },
  )
}
