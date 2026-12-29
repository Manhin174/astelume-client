import { expect, test } from '@playwright/test'
import { accessible, button, composer, start, welcome } from './workspace'
import { navigate, settleMotion } from './navigation'

test.use({ serviceWorkers: 'block', trace: 'off' })

for (const width of [320, 390, 1440]) {
  test(
    'v4.6 Web shell, wallet and account-only subscription guidance · ' + width,
    async ({ page }) => {
      const requests: string[] = [],
        errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (e) => {
        if (/ResizeObserver loop/i.test(e.text())) errors.push(e.text())
      })
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url())
        if (
          url.origin !== 'http://127.0.0.1:4178' ||
          !/^\/(?:assets\/|manifest\.webmanifest$|favicon\.svg$|prism-[\w-]+\.png$|$)/.test(
            url.pathname,
          )
        ) {
          errors.push('unexpected request')
          return route.abort()
        }
        if (url.pathname.endsWith('.js')) requests.push(url.pathname)
        return route.continue()
      })
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.goto(
        '/?subscribe_url=fixture-feed&xboard_token=fixture-account&code=fixture-short&sid=fixture-session&csrf=fixture-csrf&sessionId=fixture-login#network?session_cookie=fixture-cookie',
      )
      await expect(welcome(page)).toBeVisible()
      await settleMotion(page)
      expect(page.url()).not.toContain('fixture-')
      // Browser request evidence complements the static Rollup graph. A dynamic
      // import in a mount effect must not silently reintroduce these dependencies.
      expect(requests.join(' ')).not.toMatch(
        /\/(?:tauri|tool-config|[mM]arkdown|Canvas|Panels|ModelChooser|ModelPlaza|CommandPalette|SettingsPage|Studio|Eval|documents|pdf|diagram|syntax|Share|ProjectEditor|PersistentDialog)[.-]/,
      )
      expect(requests.length).toBeLessThanOrEqual(3)
      if (width < 1024) await button(page, '更多').click()
      await button(page, '生态切换').click()
      const sites = page.getByRole('navigation', { name: '生态切换' })
      const network = sites.getByRole('link', { name: '全球网络' })
      await expect(network).toHaveAttribute('href', 'https://sub.astelume.cc.cd/')
      await expect(network).toHaveAttribute('referrerpolicy', 'no-referrer')
      await expect(network).toHaveAttribute('rel', 'noopener noreferrer')
      await expect(sites.getByRole('link', { name: '客户端下载' })).toHaveAttribute(
        'href',
        'https://astelume.cc.cd/downloads/client/',
      )
      const wallet = sites.getByRole('link', { name: '统一账户' })
      await expect(wallet).toHaveAttribute('href', 'https://astelume.cc.cd/account/')
      await expect(wallet).toHaveAttribute('referrerpolicy', 'no-referrer')
      await accessible(page, 'Ecosystem switcher')
      await page.keyboard.press('Escape')
      if (width < 1024) await page.keyboard.press('Escape')
      await button(page, '工作台密钥设置').click()
      await expect(
        page.getByRole('dialog').getByRole('link', { name: '统一账户' }),
      ).toHaveAttribute('href', 'https://astelume.cc.cd/account/')
      await page.keyboard.press('Escape')
      await navigate(page, 'network')
      const panel = page.getByRole('region', { name: '统一账户订阅同步' })
      await expect(panel.getByRole('link', { name: '打开账户网络中心' })).toHaveAttribute(
        'href',
        'https://astelume.cc.cd/account/network/',
      )
      await expect(panel.locator('input')).toHaveCount(0)
      await expect(panel).toContainText('浏览器不接收同步码')
      await accessible(page, 'Web account guidance')
      expect(
        await page
          .locator('html,main,.content-page,.net-workspace,.account-sync')
          .evaluateAll((list) =>
            list.map((el) => el.scrollWidth - el.clientWidth).filter((x) => x > 0),
          ),
      ).toEqual([])
      expect(
        await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage, document.body.textContent]),
        ),
      ).not.toContain('fixture-')
      expect(errors).toEqual([])
    },
  )
}

test('v4.6 unavailable lazy panel preserves active draft and leaves the shell usable', async ({
  page,
}) => {
  await page.route('**/assets/ModelChooser-*.js', (route) => route.abort())
  await start(page)
  await composer(page).fill('保留未发送草稿')
  await page.locator('.composer .model-capsule').click()
  await expect(page.getByRole('dialog', { name: '模块暂不可用' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(composer(page)).toHaveValue('保留未发送草稿')
  await expect(button(page, '发送消息')).toBeEnabled()
})
