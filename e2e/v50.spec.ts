import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import { navigate } from './navigation'
import { accessible, button, composer, pixel, send, start, workspace } from './workspace'

test.use({ serviceWorkers: 'block' })
async function capture(page: Page, name: string) {
  if (process.env.ASTELUME_CAPTURE_V50)
    await page.screenshot({
      path: '.work/verification/v050/screens/' + name + '-' + page.viewportSize()?.width + '.png',
      animations: 'disabled',
    })
}
for (const width of [1440, 390]) {
  test(
    'composer pastes a screenshot, drops a file, folds code and reuses a filled template · ' +
      width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 880 })
      await page.emulateMedia({ reducedMotion: width === 390 ? 'reduce' : 'no-preference' })
      const outgoing: string[] = []
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url())
        if (
          url.origin === 'http://127.0.0.1:4178' &&
          !/^\/(?:api|v1|astelume)\//.test(url.pathname)
        )
          return route.continue()
        outgoing.push(url.pathname)
        return route.abort()
      })
      await start(page)
      const input = composer(page)
      await input.fill('保留草稿')
      const code = Array.from({ length: 24 }, (_, i) => 'const row' + i + ': number = ' + i).join(
        '\n',
      )
      await input.evaluate((field, text) => {
        const data = new DataTransfer()
        data.setData('text/plain', text)
        field.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
      }, code)
      const toggle = page.locator('.snippet-toggle')
      await expect(toggle).toContainText('TypeScript · 24 行')
      await expect(input).toHaveValue('保留草稿')
      await toggle.click()
      await expect(page.locator('.snippet-body')).toHaveText(code)
      await capture(page, 'code-paste')
      await toggle.click()
      await input.evaluate((field, png) => {
        const data = new DataTransfer()
        data.items.add(
          new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'shot.png', {
            type: 'image/png',
          }),
        )
        field.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
      }, pixel)
      await expect(page.getByAltText('shot.png')).toBeVisible()
      const file = await page.evaluateHandle(() => {
        const data = new DataTransfer()
        data.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }))
        return data
      })
      await input.dispatchEvent('dragenter', { dataTransfer: file })
      await expect(page.getByText('松开以添加图片或文本文件')).toBeVisible()
      await capture(page, 'drop')
      await input.dispatchEvent('drop', { dataTransfer: file })
      await expect(page.locator('.drop-hint')).toHaveCount(0)
      await expect(button(page, '移除 notes.txt')).toBeVisible()
      await accessible(page, '图像与代码卡片')
      await button(page, '放大预览 shot.png').click()
      await expect(page.getByRole('dialog', { name: '图片灯箱' })).toBeVisible()
      await page.keyboard.press('Escape')
      for (const name of ['shot.png', 'notes.txt', '代码片段 1'])
        await button(page, '移除 ' + name).click()
      await navigate(page, 'knowledge')
      const categories = page.getByRole('group', { name: '模板分类' })
      await categories.getByText('翻译分析').click()
      await expect(page.locator('.prompt-library article')).toHaveCount(2)
      await button(page, '使用模板 · 会议纪要提炼').click()
      const dialog = page.getByRole('dialog', { name: '填写预设参数' })
      await dialog.getByLabel('会议记录').fill('周五开会')
      await dialog.getByText('填入对话').click()
      await expect(input).toHaveValue(/^保留草稿\n.*\n\n周五开会$/s)
      await input.fill('分析这条 /sql')
      await button(page, '填写变量 · SQL 性能优化').click()
      await dialog.getByLabel('SQL').fill('select 1')
      await capture(page, 'template')
      await dialog.getByLabel('SQL').press('Control+Enter')
      await expect(input).toHaveValue(/^分析这条 请分析.*select 1$/s)
      await expect(page.locator('.answer')).toHaveCount(0)
      expect(outgoing).toEqual([])
    },
  )
}

test('quick switch pins favorites, matches fuzzy IDs and uses the selected live group quote', async ({
  page,
}) => {
  const { calls, errors, external } = await workspace(page, () => 'ok')
  await button(page, '选择模型 atlas').click()
  await button(page, '收藏 zenith').click()
  await page.keyboard.press('Escape')
  await button(page, /^分组 /).click()
  const menu = page.locator('.quick-group:visible')
  await expect(menu.locator('.quick-candidate').first()).toContainText('zenith')
  await menu.getByLabel('搜索模型或分组').fill('znt')
  await expect(menu.locator('.quick-candidate')).toHaveCount(1)
  await expect(menu.locator('.quick-candidate')).toContainText('0.250×')
  await capture(page, 'quick-model')
  await menu.locator('.quick-candidate').click()
  await menu.getByRole('button', { name: /^saving.*0\.250×/ }).click()
  await expect(button(page, '选择模型 zenith')).toBeVisible()
  await expect(button(page, /^分组 saving/)).toBeVisible()
  expect([...calls, ...errors, ...external]).toEqual([])
})

for (const width of [1440, 390]) {
  test(
    'live split editor renders and restores local revisions in isolated frames · ' + width,
    async ({ page }) => {
      test.setTimeout(60000)
      const { calls, errors, external } = await workspace(page, () =>
        [
          '~~~html',
          '<h1>Original</h1>',
          '~~~',
          '~~~svg',
          '<svg viewBox="0 0 100 100"><text>Original</text></svg>',
          '~~~',
          '~~~mermaid',
          'flowchart LR\nA[Alpha] --> B[Beta]',
          '~~~',
          '~~~markdown',
          '# Original',
          '~~~',
        ].join('\n'),
      )
      await page.setViewportSize({ width, height: 900 })
      await send(page, 'build examples')
      const editor = page.getByLabel('编辑产物源码')
      const pane = page.locator('.artifact-pane')
      const frame = pane.locator('iframe')
      for (const [kind, code] of [
        ['HTML', '<h2>Revised</h2><img src="https://outside.invalid/track" onerror="alert(1)">'],
        [
          'SVG',
          '<svg viewBox="0 0 120 60"><text x="0" y="30">Revised</text><script>bad()</script></svg>',
        ],
        ['Mermaid', 'flowchart LR\n A[Revised] --> B[End]'],
        ['Markdown', '# Revised\n\n**Local**'],
      ] as const) {
        await button(page, new RegExp('^预览 ' + kind))
          .first()
          .click()
        await button(page, '实时分屏').click()
        await editor.fill(code)
        await expect(page.frameLocator('.artifact-pane iframe').locator('body')).toContainText(
          'Revised',
          { timeout: 12000 },
        )
        await expect(frame).toHaveAttribute('sandbox', kind === 'HTML' ? 'allow-scripts' : '')
        await expect(frame).toHaveAttribute('srcdoc', /connect-src 'none'/)
        await expect(frame).not.toHaveAttribute('srcdoc', /outside\.invalid/)
        await expect(pane.locator('.canvas-timeline summary')).toContainText('1 个会话快照')
        if (kind === 'Markdown') {
          await accessible(page, '分屏编辑预览')
          await capture(page, 'split')
          await editor.fill('# Latest')
          await pane.locator('.canvas-timeline summary').click()
          await button(page, '比较快照 1').click()
          await expect(page.getByLabel('逐行差异')).toContainText('Latest')
          await button(page, '恢复到编辑器').click()
          await expect(editor).toHaveValue(code)
          const saved = page.waitForEvent('download')
          await button(page, '下载产物').click()
          const download = await saved
          expect(download.suggestedFilename()).toMatch(/\.md$/)
          expect(await readFile(await download.path(), 'utf8')).toBe(code)
        }
        await button(page, width < 768 ? '关闭' : '关闭分屏').click()
        await expect(pane).toHaveCount(0)
      }
      expect(calls).toHaveLength(1)
      expect([...external, ...errors]).toEqual([])
    },
  )
}
