import { expect, test, type Page } from '@playwright/test'
import { workspace, button, accessible } from './workspace'
import { navigate } from './navigation'
import { choose } from './controls'

test.use({ serviceWorkers: 'block' })
async function addTarget(page: Page, model: string, group: string) {
  await navigate(page, 'models')
  await page
    .getByRole('article', { name: model, exact: true })
    .getByRole('button', { name: '模型详情' })
    .click()
  await choose(page.getByLabel('详情计价分组'), group)
  await button(page, '加入批量评测').click()
}
test('model plaza adds two routes to a named suite, explicit rerun computes totals without a judge', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, (_req, i) => 'response ' + i, {
    failures: [0, 503],
  })
  await addTarget(page, 'atlas', 'saving')
  await expect(page.getByLabel('评测模型 1')).toHaveAttribute('data-value', 'atlas')
  await expect(page.getByLabel('评测分组 1')).toHaveAttribute('data-value', 'saving')
  await page.getByLabel('样例 1 · topic').fill('术语')
  await addTarget(page, 'lumen', 'base')
  await expect(page.getByLabel('评测模型 2')).toHaveAttribute('data-value', 'lumen')
  await expect(page.getByLabel('评测分组 2')).toHaveAttribute('data-value', 'base')
  await expect(page.getByLabel('样例 1 · topic')).toHaveValue('术语')
  await page.getByLabel('套件名称').fill('双路对照')
  await button(page, '保存套件').click()
  await expect(page.getByLabel('已保存套件')).toContainText('双路对照')
  await page.reload()
  await button(page, '加载套件').click()
  await expect(page.getByLabel('样例 1 · topic')).toHaveValue('术语')
  await expect(page.getByLabel('评测分组 2')).toHaveAttribute('data-value', 'base')
  expect(calls).toHaveLength(0)
  await choose(page.getByLabel('评测并发数'), '1')
  await button(page, '运行评测').click()
  await expect(page.getByText('2 / 2 · 成功率 50%')).toBeVisible()
  const metrics = page.getByRole('region', { name: '各线路综合指标' })
  await expect(metrics.getByRole('article').first()).toContainText('100%')
  await expect(metrics.getByRole('article').first()).toContainText('平均 TTFT')
  await expect(metrics.getByRole('article').first()).toContainText('$0.000225')
  await expect(metrics.getByRole('article').last()).toContainText('0%')
  expect(calls.map((c) => [c.model, c.group])).toEqual([
    ['atlas', 'saving'],
    ['lumen', 'base'],
  ])
  await button(page, '删除套件').click()
  await button(page, '确认删除套件').click()
  await expect(button(page, '加载套件')).toBeDisabled()
  await page.reload()
  await expect(page.getByLabel('已保存套件')).toBeDisabled()
  expect(errors).toEqual([])
})

test('cache calculator compares per-call and bulk estimates through local slider changes', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, () => 'never transmit')
  await navigate(page, 'toolbox')
  const cost = page.getByRole('region', { name: '本地费用对比' })
  await choose(page.getByLabel('估算模型'), 'atlas')
  await choose(page.getByLabel('计费分组'), 'base')
  await page.getByLabel('输入文本').fill('本文仅在本地处理')
  await expect(cost).toContainText('8 Tokens')
  await button(page, '手动 Token 数').click()
  await page.getByLabel('输入 Token 数').fill('100000')
  await page.getByLabel('预期输出 Tokens').fill('0')
  const slider = page.getByRole('slider', { name: '缓存命中率' })
  await slider.press('Home')
  await expect(cost).toContainText('节省比例0.00%')
  await slider.scrollIntoViewIfNeeded()
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect(slider).toHaveAttribute('aria-valuenow', '50')
  await expect(cost).toContainText('节省比例40.00%')
  await slider.press('End')
  await expect(cost).toContainText('标准无缓存费用$1')
  await expect(cost).toContainText('缓存后预估实付$0.2')
  await expect(cost).toContainText('千次节省$800')
  await expect(cost).toContainText('节省比例80.00%')
  await choose(page.getByLabel('计费分组'), 'saving')
  await expect(cost).toContainText('千次节省$200')
  await page.setViewportSize({ width: 390, height: 844 })
  await accessible(page, 'cache calculator')
  expect({ calls, errors }).toEqual({ calls: [], errors: [] })
})
