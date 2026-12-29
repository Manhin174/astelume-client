import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { button, send, workspace, accessible } from './workspace'
test.use({ serviceWorkers: 'block' })
test('HTML viewport and structured conversational edits produce a reviewable version and rollback', async ({
  page,
}) => {
  const { calls, errors, external } = await workspace(page, (_, i) =>
    i === 0 ? '~~~html\n<h1>draft</h1>\n<p>old</p>\n~~~' : '~~~html\n<p>new</p>\n~~~',
  )
  await send(page, 'write HTML')
  await button(page, /^预览 HTML/).click()
  const preview = page.locator('.artifact-pane iframe')
  await expect(preview).toHaveAttribute('sandbox', 'allow-scripts')
  for (const [label, width] of [
    ['平板 768px', 768],
    ['手机 390px', 390],
  ] as const) {
    await button(page, label).click()
    await expect.poll(() => preview.evaluate((el) => el.clientWidth)).toBe(width)
  }
  await button(page, '桌面自适应').click()
  await button(page, '编辑').click()
  const editor = page.getByLabel('编辑产物源码')
  await editor.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    el.setSelectionRange(el.value.indexOf('<p>'), el.value.length)
    el.dispatchEvent(new Event('select', { bubbles: true }))
  })
  await expect(page.locator('.canvas-assist')).toContainText('修改选区')
  await button(page, '自定义指令').click()
  await page.getByLabel('Canvas 修改指令').fill('更换正文')
  await button(page, '发送至对话').click()
  await expect(page.locator('.canvas-diff [data-change="+"]')).toContainText('<p>new</p>')
  expect(calls).toHaveLength(2)
  const prompt = String(calls[1]?.messages.at(-1)?.content)
  expect(prompt).toContain('更换正文')
  expect(prompt).toContain('<p>old</p>')
  expect(prompt).not.toContain('<h1>')
  await expect(page.locator('.message-flow .user-text').last()).toContainText('[Canvas 修改]')
  await button(page, '应用更改').click()
  await expect(preview.contentFrame().locator('p')).toHaveText('new')
  await expect(preview.contentFrame().locator('h1')).toHaveText('draft')
  await page.locator('.canvas-timeline summary').click()
  await button(page, '恢复回答 v1').click()
  await expect(preview.contentFrame().locator('p')).toHaveText('old')
  await accessible(page, 'Canvas AI timeline')
  expect(external).toEqual([])
  expect(errors).toEqual([])
})
test('isolated SVG supports zoom, pan, safe vector export and exact 2x PNG', async ({ page }) => {
  const { external, errors } = await workspace(page, () =>
    [
      '~~~svg',
      '<svg viewBox="0 0 160 90" onload="window.bad=1"><image href="https://outside.invalid/pic"/><path d="M0 0L160 90" stroke="red"/></svg>',
      '~~~',
    ].join('\n'),
  )
  await send(page, 'SVG')
  await button(page, /^预览 SVG/).click()
  await button(page, '放大图表').click()
  const view = page.locator('.svg-viewport')
  await expect(page.locator('.diagram-toolbar output')).toHaveText('125%')
  await view.hover()
  await page.mouse.wheel(0, -20)
  await expect(page.locator('.diagram-toolbar output')).toHaveText('135%')
  const box = (await view.boundingBox())!
  await page.mouse.move(box.x + 55, box.y + 70)
  await page.mouse.down()
  await page.mouse.move(box.x + 100, box.y + 130)
  await page.mouse.up()
  await expect(view.locator('div')).toHaveAttribute('style', /translate\(45px, 60px\)/)
  await button(page, '重置视图').click()
  await expect(page.locator('.diagram-toolbar output')).toHaveText('100%')
  const get = async (name: string) => {
    const file = page.waitForEvent('download')
    await button(page, name).click()
    return readFile(await (await file).path())
  }
  const svg = (await get('导出 SVG')).toString()
  expect(svg).toContain('<path')
  expect(svg).not.toMatch(/onload|https:\/\/outside|<image/)
  const png = await get('导出 PNG 2×')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([320, 180])
  expect(external).toEqual([])
  expect(errors).toEqual([])
})
