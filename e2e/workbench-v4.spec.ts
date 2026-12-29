import { test, expect } from '@playwright/test'
import { accessible, button, composer, send, start } from './workspace'

for (const width of [320, 390, 768, 1024, 1440]) {
  test('欢迎画布、双栏模型与分组、输入岛与分屏可访问 · ' + width, async ({ page }) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width, height: width === 320 ? 640 : width < 768 ? 844 : 900 })
    if (width === 390 || width === 1024)
      await page.addInitScript(() =>
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: 'dark' })),
      )
    await start(page)
    const heading = page.locator('.chat-heading')
    await expect(heading.locator('select')).toHaveCount(0)
    await expect(page.getByRole('combobox', { name: /密钥/ })).toHaveCount(0)
    await expect(page.locator('.starter-grid button')).toHaveCount(4)
    await accessible(page, '欢迎画布')
    await button(page, '工作台密钥设置').click()
    await expect(page.getByRole('dialog', { name: '工作台密钥与账号' })).toBeVisible()
    await accessible(page, '账号抽屉')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+m')
    const query = page.getByRole('searchbox', { name: '搜索模型' })
    await expect(query).toBeFocused()
    await accessible(page, '模型与分组')
    const studio = page.getByRole('dialog')
    await studio.getByRole('button', { name: /^OpenAI\s+2$/ }).click()
    await studio.getByRole('button', { name: '视觉', exact: true }).click()
    await studio.getByRole('button', { name: '推理', exact: true }).click()
    await page.keyboard.press('/')
    await expect(query).toBeFocused()
    await query.fill('gp52')
    await button(page, /查看分组 gpt-5\.2/).click()
    await expect(page.locator('.route-choices h3')).toHaveText('gpt-5.2')
    await expect(page.locator('.group-options:visible button').first()).toContainText('自动优选')
    const vip = studio.getByRole('button', { name: /vip 0\.750×/ })
    await expect(vip).toContainText('输入 ¥9 · 输出 ¥72')
    await expect(vip).toContainText('Responses')
    await button(page, '收藏 gpt-5.2').click()
    await vip.click()
    await expect(studio).toHaveCount(0)
    await expect(button(page, '选择模型 gpt-5.2')).toBeVisible()
    await button(page, '分组 vip · 0.750×').click()
    const quickGroup = page.locator('.quick-group:popover-open')
    const plus = quickGroup.getByRole('button', { name: /plus 0\.900×/ })
    await expect(plus).toBeVisible()
    // The mobile sheet initially slides in from below the viewport. Check the
    // target's final hit area, including when reduced motion skips the animation.
    await quickGroup.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
    })
    await expect(plus).toBeInViewport({ ratio: 1 })
    expect(await plus.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(
      44,
    )
    await accessible(page, '快捷分组')
    await plus.click()
    await expect(button(page, '分组 plus · 0.900×')).toBeVisible()
    await button(page, '会话参数').click()
    await expect(page.locator('.split-inner')).toBeVisible()
    if (width >= 1024) {
      const handle = page.getByRole('separator', { name: '调整分屏宽度' })
      await handle.press('ArrowLeft')
      await expect(handle).toHaveAttribute('aria-valuenow', '37')
      await button(page, '切换分屏比例').click()
      await expect(handle).toHaveAttribute('aria-valuenow', '48')
    }
    await accessible(page, '会话参数')
    await page.keyboard.press('Escape')
    await expect(page.locator('.split-inner')).toHaveCount(0)
    await button(page, /^前端组件原型/).click()
    await expect(composer(page)).toHaveValue(/交互式前端原型/)
    await send(page)
    await page.locator('.artifact-card').first().click()
    await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
    await accessible(page, '产物预览')
  })
}

test('逐模型记住分组，收藏和专注模式跨重开保留', async ({ page }) => {
  await start(page)
  const studio = page.getByRole('dialog')
  await button(page, /^选择模型/).click()
  await page.getByRole('searchbox', { name: '搜索模型' }).press('ArrowDown')
  await expect(studio.locator('.route-choices h3')).toHaveText('gpt-5.2')
  await button(page, '收藏 gpt-5.2').click()
  await button(page, /vip 0\.750×/).click()
  await button(page, /^选择模型/).click()
  await button(page, /查看分组 claude-sonnet/).click()
  await button(page, /plus 0\.850×/).click()
  await button(page, '收起导航').click()
  await expect(page.locator('.side-slot')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-focus', 'true')
  await button(page, '展开导航').click()
  await expect(page.locator('.side-slot')).toBeVisible()
  await button(page, /^选择模型/).click()
  await studio.getByRole('button', { name: '收藏', exact: true }).click()
  await expect(studio.locator('.studio-row')).toHaveCount(1)
  await expect(button(page, '取消收藏 gpt-5.2')).toBeVisible()
  await expect(button(page, /vip 0\.750×/)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('searchbox', { name: '搜索模型' }).press('Enter')
  await expect(button(page, '分组 vip · 0.750×')).toBeVisible()
  await button(page, /^选择模型/).click()
  await button(page, /查看分组 claude-sonnet/).click()
  await expect(button(page, /plus 0\.850×/)).toHaveAttribute('aria-pressed', 'true')
})
test('older pinned and starred summaries are discoverable before paging, and do not duplicate after paging', async ({
  page,
}) => {
  await start(page)
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const op = indexedDB.open('astelume.client.v1')
        op.onerror = () => reject(op.error)
        op.onsuccess = () => {
          const db = op.result
          const tx = db.transaction('conversations', 'readwrite')
          const store = tx.objectStore('conversations')
          const row = store.openCursor()
          row.onsuccess = () => {
            const base = row.result!.value
            for (let i = 0; i < 43; i++)
              store.put({
                ...base,
                id: 'history-' + i,
                title: '旧会话 ' + i,
                updatedAt: new Date(Date.UTC(2030, 0, 1 + i)).toISOString(),
                nextPosition: 0,
                pinned: i === 0,
                starred: i === 1,
              })
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      }),
  )
  await page.reload()
  await expect(button(page, '旧会话 0')).toBeVisible()
  await expect(button(page, '旧会话 2')).toHaveCount(0)
  await button(page, '仅星标会话').click()
  await expect(button(page, '旧会话 1')).toBeVisible()
  await expect(button(page, '旧会话 0')).toHaveCount(0)
  await button(page, '仅星标会话').click()
  await button(page, '载入更多会话').click()
  for (const i of [0, 1, 2]) await expect(button(page, '旧会话 ' + i)).toHaveCount(1)
})
