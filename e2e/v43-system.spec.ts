import { test, expect, type Page } from '@playwright/test'
import { button, workspace, gate, start, accessible } from './workspace'
import { navigate } from './navigation'
async function command(page: Page, query: string, title?: RegExp) {
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: /查找模块/ })
  await search.fill(query)
  if (title)
    await page
      .getByRole('listbox', { name: '命令与搜索结果' })
      .getByRole('option', { name: title })
      .click()
  else await search.press('Enter')
}

test.describe('unprivileged commands', () => {
  test.use({ serviceWorkers: 'block' })
  test('Ctrl+K handles model ID lookup, safe route handoff, appearance, shortcuts and concurrent health checks', async ({
    page,
  }) => {
    const { calls, external, errors } = await workspace(page, () => 'no billable call')
    await command(page, '切换界面密度')
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact')
    await command(page, '松青绿')
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'pine')
    await command(page, '打开快捷键速查')
    await expect(page.getByRole('dialog', { name: '快捷键速查' })).toBeVisible()
    await page.keyboard.press('Escape')
    await command(page, 'atlas', /查价 · atlas/)
    await expect(page.getByRole('dialog', { name: '模型详情' })).toContainText('atlas')
    await page.keyboard.press('Escape')
    await command(page, 'lumen', /查价 · lumen/)
    await expect(page.getByRole('dialog', { name: '模型详情' })).toContainText('lumen')
    await page.keyboard.press('Escape')
    await command(page, 'lumen saving', /lumen · saving/)
    await expect(button(page, '选择模型 lumen')).toBeVisible()
    await expect(button(page, /^分组 saving/)).toBeVisible()
    const hold = gate()
    const requests: string[] = []
    await page.route('https://workbench.test/api/*', async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      expect(req.headers()['authorization']).toBeUndefined()
      expect(req.method()).toBe('GET')
      requests.push(path)
      await hold.wait
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        json:
          path === '/api/status'
            ? { data: { price: 1 } }
            : {
                data: [{ model_name: 'atlas', quota_type: 0, model_ratio: 3 }],
                group_ratio: { g1: 1, g2: 2, g3: 3 },
              },
      })
    })
    await command(page, '系统自检')
    try {
      await expect.poll(() => [...requests].sort()).toEqual(['/api/pricing', '/api/status'])
    } finally {
      hold.release()
    }
    const report = page.locator('.system-report')
    await expect(report).toContainText(/1 个模型 · 3 个分组 · \d+ ms/)
    await expect(report).toContainText(/已连接 · \d+ ms/)
    await expect(report).toContainText('v0.6.0')
    await expect(report).toContainText('IndexedDB')
    await expect(report).toContainText('localStorage')
    await expect(report).toContainText('https://workbench.test')
    await expect(report).not.toContainText('fixture-inference')
    await accessible(page, '健康自检报告')
    expect({ calls, external, errors }).toEqual({ calls: [], external: [], errors: [] })
  })
})
test('the registered PWA responds with its version and a confirmed refresh preserves unrelated local data', async ({
  page,
}) => {
  const requests: string[] = []
  await page.route('https://**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json:
        path === '/api/status'
          ? { data: { price: 1 } }
          : { data: [{ model_name: 'x' }], group_ratio: { one: 1 } },
    })
  })
  await page.addInitScript(() => {
    const unregister = ServiceWorkerRegistration.prototype.unregister
    ServiceWorkerRegistration.prototype.unregister = async function () {
      const result = await unregister.call(this)
      sessionStorage.setItem('fixture.unregister', this.scope)
      return result
    }
  })
  await start(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await button(page, '一键系统健康自检').click()
  await expect(page.locator('.system-report')).toContainText('已注册 · v0.6.0')
  expect(requests.sort()).toEqual(['/api/pricing', '/api/status'])
  await page.evaluate(() => {
    for (const key of ['astelume.catalog.v1', 'astelume.catalog.v2', 'fixture.preserve'])
      localStorage.setItem(key, 'stored')
  })
  await button(page, '清除目录缓存并刷新客户端').click()
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('astelume.catalog.v2'))).toBe('stored')
  await button(page, '清除目录缓存并刷新客户端').click()
  const reloaded = page.waitForEvent('framenavigated', {
    predicate: (frame) => frame === page.mainFrame(),
  })
  await button(page, '确认刷新客户端').click()
  await reloaded
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await expect(button(page, '一键系统健康自检')).toBeVisible()
  const result = await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    return [
      sessionStorage.getItem('fixture.unregister'),
      localStorage.getItem('astelume.catalog.v1'),
      localStorage.getItem('astelume.catalog.v2'),
      localStorage.getItem('fixture.preserve'),
    ]
  })
  expect(result).toEqual(['http://127.0.0.1:4178/', null, null, 'stored'])
})
