import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { accessible, button, send, workspace } from './workspace'
test.use({ serviceWorkers: 'block' })

test('Canvas applies just the selected lines, rejects drafts, restores historical versions and isolates previews', async ({
  page,
}) => {
  const { calls, external, errors } = await workspace(page, (_, i) =>
    i ? 'return a + b;' : 'intro\n~~~js\nfunction sum(a,b){\nreturn a - b;\n}\n~~~\nend',
  )
  await send(page, 'write code')
  await button(page, /^预览 JavaScript/).click()
  await button(page, '编辑').click()
  const field = page.getByLabel('编辑产物源码')
  await expect(field).toHaveValue(/return a - b/)
  await field.evaluate((el: HTMLTextAreaElement) => {
    el.focus()
    const start = el.value.indexOf('return')
    el.setSelectionRange(start, start + 'return a - b;'.length)
    el.dispatchEvent(new Event('select', { bubbles: true }))
  })
  await button(page, '修复错误').click()
  await button(page, '改写选区').click()
  await expect(page.locator('.canvas-diff [data-change="+"]')).toContainText('return a + b;')
  expect(calls).toHaveLength(2)
  expect(JSON.stringify(calls[1]?.messages)).toContain('return a - b;')
  expect(JSON.stringify(calls[1]?.messages)).not.toContain('function sum')
  await accessible(page, 'canvas diff')
  await button(page, '应用更改').click()
  await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()
  await expect(page.locator('.message-flow .markdown code').first()).toContainText('return a + b;')
  await expect(page.locator('.message-flow .markdown')).toContainText('end')
  await expect(page.locator('.artifact-pane iframe')).toHaveAttribute('sandbox', 'allow-scripts')
  await button(page, '编辑').click()
  await field.fill('manual draft')
  await button(page, '全屏预览').click()
  await expect(field).toHaveValue('manual draft')
  await button(page, '退出全屏').click()
  await expect(field).toHaveValue('manual draft')
  await button(page, '查看差异').click()
  await button(page, '拒绝更改').click()
  await expect(field).toHaveValue(/return a \+ b/)
  await choose(page.getByLabel('产物版本'), { index: 0 })
  await button(page, '回退到此版本').click()
  await expect(page.getByText('1 / 2', { exact: true })).toBeVisible()
  await page.locator('.canvas-timeline summary').click()
  await expect(button(page, '恢复回答 v2')).toBeVisible()
  await accessible(page, 'canvas history')
  await expect(page.locator('.message-flow .markdown code').first()).toContainText('return a - b;')
  await button(page, '恢复回答 v2').click()
  await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()
  await expect(page.locator('.message-flow .markdown code').first()).toContainText('return a + b;')
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('JS and Python are isolated and click-only with bounded execution and local visual output', async ({
  page,
}) => {
  test.setTimeout(60000)
  const resources: string[] = []
  page.on('request', (req) => {
    if (/pyodide|python_stdlib/.test(req.url())) resources.push(req.url())
  })
  const { external, errors } = await workspace(page, () =>
    [
      '~~~js',
      'console.log(typeof parent,typeof window,typeof document,typeof localStorage,typeof fetch,typeof indexedDB); chart([3,7,5]);',
      '~~~',
      '~~~python',
      'print(sum(range(8)))',
      'chart([5,2,9])',
      '~~~',
      '~~~js',
      'while(true){}',
      '~~~',
      '~~~html',
      '<canvas width="40" height="30" id="plot"></canvas><script>document.getElementById("plot").getContext("2d").fillRect(0,0,30,30); console.log("plotted");</script>',
      '~~~',
    ].join('\n'),
  )
  await send(page, 'sample')
  const play = button(page, '在沙箱运行')
  await expect(play).toHaveCount(4)
  expect(resources).toEqual([])
  await play.nth(0).click()
  await expect(page.locator('.sandbox-result')).toContainText(Array(6).fill('undefined').join(' '))
  await expect(page.getByRole('img', { name: '沙箱图表 3, 7, 5' })).toBeVisible()
  expect(resources).toEqual([])
  await play.nth(1).click()
  await expect(page.locator('.sandbox-result').nth(1)).toContainText('28', { timeout: 24000 })
  await expect(page.getByRole('img', { name: '沙箱图表 5, 2, 9' })).toBeVisible()
  expect(resources.some((p) => p.endsWith('.wasm'))).toBe(true)
  await play.nth(2).click()
  await expect(page.getByText('运行超时，已终止')).toBeVisible({ timeout: 7000 })
  await play.nth(3).click()
  const doc = page.frameLocator('iframe[title="沙箱视觉输出"]')
  await expect(doc.locator('pre')).toHaveText('plotted')
  expect(
    await doc
      .locator('#plot')
      .evaluate((el: HTMLCanvasElement) => el.getContext('2d')?.getImageData(3, 3, 1, 1).data[3]),
  ).toBe(255)
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('missing Python runtime is recoverable without falling back to a CDN', async ({ page }) => {
  const { external } = await workspace(page, () => '~~~python\nprint(42)\n~~~')
  await send(page, 'sample')
  await page.route('**/*.wasm', (r) => r.abort())
  await button(page, '在沙箱运行').click()
  await expect(page.getByText(/本地 Pyodide 尚未缓存/)).toBeVisible()
  await page.unroute('**/*.wasm')
  await button(page, '在沙箱运行').click()
  await expect(page.locator('.sandbox-result pre')).toHaveText('42', { timeout: 24000 })
  expect(external).toEqual([])
})
