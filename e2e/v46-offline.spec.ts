import { expect, test } from '@playwright/test'
import { button, composer, start } from './workspace'

test.use({ serviceWorkers: 'block' })

test('v4.6 offline answers stay readable without repetitive export alerts', async ({ page }) => {
  const missing = new Set<string>()
  await page.route(/\/assets\/(?:MarkdownBody|Share)-[\w-]+\.js$/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!.split('-')[0]!
    missing.add(name)
    return route.abort('internetdisconnected')
  })
  await start(page)
  await page.getByText('流式响应与事件解析', { exact: true }).click()
  await expect(
    page.locator('.stream-text').filter({ hasText: 'delta.reasoning_content' }),
  ).toBeVisible()
  await expect(button(page, /长图导出暂不可用/).first()).toBeDisabled()
  expect([...missing].sort()).toEqual(['MarkdownBody', 'Share'])
  await expect(page.locator('.message-flow').getByRole('alert')).toHaveCount(0)
  await composer(page).fill('离线编辑的草稿')
  await expect(button(page, '发送消息')).toBeEnabled()
})
