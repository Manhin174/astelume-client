import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { button, start } from './workspace'
import { navigate } from './navigation'

async function importDemo(page: Page) {
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await page.getByLabel('选择会话文件').setInputFiles({
    name: 'notebook.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# Standalone notebook\n## User\ncalculate\n## Assistant\n~~~python\nprint(17 * 3)\n~~~\n~~~js\nconsole.log(typeof document)\n~~~',
    ),
  })
  await button(page, '确认导入本机').click()
  await expect(page.getByText('已导入 1 个会话')).toBeVisible()
  await navigate(page, 'workbench')
  await page
    .locator('.history-line')
    .getByRole('button', { name: /Standalone notebook/ })
    .first()
    .click()
  await expect(button(page, '在沙箱运行')).toHaveCount(2)
}
async function python(page: Page) {
  await button(page, '在沙箱运行').first().click()
  await expect(page.locator('.sandbox-result pre').first()).toHaveText('51', { timeout: 26000 })
}

test('PWA keeps Python out of the cold cache then reruns from the local service worker after an offline restart', async ({
  page,
  context,
}) => {
  test.setTimeout(75000)
  const urls: string[] = []
  context.on('request', (r) => {
    if (/pyodide|python_stdlib/.test(r.url())) urls.push(r.url())
  })
  await start(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await importDemo(page)
  const cached = () =>
    page.evaluate(async () => {
      const cache = await caches.open(
        (await caches.keys()).find((n) => n.startsWith('astelume-ui-'))!,
      )
      return (await cache.keys()).map((r) => r.url).filter((n) => /pyodide|python_stdlib/.test(n))
    })
  expect(await cached()).toEqual([])
  expect(urls).toEqual([])
  await python(page)
  await expect
    .poll(async () => (await cached()).filter((path) => /\.(?:wasm|zip)$/.test(path)).length)
    .toBe(2)
  expect(urls.every((url) => new URL(url).origin === 'http://127.0.0.1:4178')).toBe(true)
  await context.setOffline(true)
  await page.reload()
  await page
    .locator('.history-line')
    .getByRole('button', { name: /Standalone notebook/ })
    .first()
    .click()
  await python(page)
})

test('the desktop build executes local workers with the inherited Tauri CSP and no remote assets', async ({
  page,
}) => {
  test.setTimeout(50000)
  const dir = resolve('apps/tauri-app/dist')
  const csp = JSON.parse(await readFile('apps/tauri-app/src-tauri/tauri.conf.json', 'utf8')).app
    .security.csp
  const remote: string[] = []
  await page.route('**/*', (r) => {
    const url = new URL(r.request().url())
    if (url.origin !== 'http://127.0.0.1:4178') {
      remote.push(url.origin)
      return r.abort()
    }
    const file = url.pathname.slice(1) || 'index.html'
    if (!/^(assets\/)?[\w.-]+$/.test(file)) return r.abort()
    return r.fulfill({ path: resolve(dir, file), headers: { 'Content-Security-Policy': csp } })
  })
  await start(page)
  await importDemo(page)
  await python(page)
  await button(page, '在沙箱运行').last().click()
  await expect(page.locator('.sandbox-result pre').last()).toHaveText('undefined')
  expect(remote).toEqual([])
})
