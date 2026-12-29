import { test, expect, type Page } from '@playwright/test'
import { choose } from './controls'
import { navigate } from './navigation'
import { button, gate } from './workspace'
import { largeWorkspace } from './pricing-fixture'
test.use({ serviceWorkers: 'block' })

const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const article = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const count = (page: Page) => page.locator('.result-caption b')
test('live-shaped catalog, all filters, keyboard listbox, warning isolation, units, tiers and cache invalidation', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const { changeVersion, requests, external, calls, errors, consoleErrors } =
    await largeWorkspace(page)
  await navigate(page, 'models')
  await expect(count(page)).toHaveText('92')
  await expect(article(page, 'atlas').locator('.model-prices')).toContainText('$0.5')
  await expect(article(page, 'atlas').locator('.plaza-quote')).toHaveText('saving · 0.25×')
  await expect(article(page, 'atlas')).toContainText('1.1M')
  await expect(select(page, '按厂商筛选')).toContainText('44')
  await select(page, '按厂商筛选').click()
  await expect(page.getByRole('option')).toHaveCount(45)
  const find = page.getByRole('searchbox', { name: '筛选按厂商筛选' })
  await expect(find).toBeFocused()
  await find.fill('Lab 44')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(count(page)).toHaveText('2')
  await expect(select(page, '按厂商筛选')).toBeFocused()
  await button(page, '清空筛选').click()
  await choose(select(page, '按分组筛选'), 'base')
  await choose(select(page, '计费模式'), 'tiered_expr')
  await expect(count(page)).toHaveText('81')
  await choose(select(page, '端点协议'), 'Responses')
  await choose(select(page, '能力标签'), '1M+')
  await expect(count(page)).toHaveText('1')
  await expect(article(page, 'atlas').locator('.model-prices')).toContainText('$2')
  await button(page, '1K').click()
  await button(page, '充值折算价').click()
  await expect(article(page, 'atlas').locator('.model-prices')).toContainText('$0.001')
  await button(page, '星标 atlas').click()
  await page.getByRole('checkbox', { name: '仅看收藏' }).press('Space')
  await expect(count(page)).toHaveText('1')
  await button(page, '清空筛选').click()
  await expect(page.locator('.model-card').first()).toHaveAttribute('aria-label', 'atlas')
  await select(page, '按分组筛选').click()
  await expect(page.getByRole('option')).toHaveCount(32)
  await expect(page.getByRole('option', { name: /慎用|overpriced/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('checkbox', { name: '显示已弃用与警示分组' }).click()
  await expect(count(page)).toHaveText('93')
  await expect(
    article(page, 'model-lab-89').getByRole('button', { name: '在工作台试用' }),
  ).toBeDisabled()
  await select(page, '按分组筛选').click()
  await expect(page.getByRole('option')).toHaveCount(34)
  await expect(page.getByRole('option', { name: /警示/ })).toHaveCount(2)
  await page.keyboard.press('End')
  await expect(page.locator('[role=option][data-active=true]')).toHaveAttribute(
    'data-warning',
    'true',
  )
  await page.keyboard.press('Enter')
  await expect(count(page)).toHaveText('1')
  await expect(article(page, 'atlas').getByRole('button', { name: '在工作台试用' })).toBeDisabled()
  await page.getByRole('checkbox', { name: '显示已弃用与警示分组' }).click()
  await expect(select(page, '按分组筛选')).toHaveAttribute('data-value', '')
  await button(page, '标价').click()
  await button(page, '1M').click()
  const search = page.getByLabel('搜索模型、厂商、简介、标签或分组')
  for (const query of ['多轮工具调用', '1.1M', 'pool-28', 'OpenAI', 'atlas']) {
    await search.fill(query)
    await expect(article(page, 'atlas')).toBeVisible()
  }
  await button(page, 'atlas').click()
  const detail = page.getByRole('dialog', { name: '模型详情' })
  const tiers = detail.getByRole('region', { name: '全部阶梯价格' })
  await expect(tiers.locator('tbody tr')).toHaveCount(2)
  await expect(tiers).toContainText('写 12h')
  await expect(
    detail.getByRole('region', { name: '分组最终价表' }).locator('tbody tr'),
  ).toHaveCount(31)
  await choose(select(page, '详情计价分组'), 'base')
  await expect(tiers.locator('tbody tr').nth(1)).toContainText('$16')
  await detail.getByLabel('输入 Token').fill('272001')
  await detail.getByLabel('输出 Token').fill('0')
  await detail.getByLabel('其中缓存读').fill('10000')
  await expect(detail.getByLabel('估算金额')).toContainText('1.052')
  await expect(detail).toContainText('/v1/chat/completions')
  await page.keyboard.press('Escape')
  const wait = gate()
  await page.route(
    'https://workbench.test/api/pricing',
    async (route) => {
      await wait.wait
      await route.fallback()
    },
    { times: 1 },
  )
  changeVersion()
  await button(page, '刷新报价').click()
  try {
    await expect(page.getByRole('status', { name: '正在加载模型目录' })).toBeVisible()
  } finally {
    wait.release()
  }
  await expect(page.getByText(/定价版本已更新/)).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('astelume.catalog.v2')!).data.pricingVersion,
      ),
    )
    .toBe('fixture-r2')
  expect(requests).toContain('/api/pricing')
  expect(requests).toContain('/api/status')
  expect({ external, calls, errors, consoleErrors }).toEqual({
    external: [],
    calls: [],
    errors: [],
    consoleErrors: [],
  })
})

test('one to three model comparison includes cache and tasks, table sorting hands a safe route to studio', async ({
  page,
}) => {
  const { calls, external, errors, consoleErrors } = await largeWorkspace(page)
  await navigate(page, 'models')
  await page.getByRole('checkbox', { name: '加入对比 atlas', exact: true }).click()
  await button(page, '并排对比').click()
  const comparison = page.getByRole('region', { name: '模型横向对比' })
  await expect(comparison.locator('table')).toHaveAttribute('data-models', '1')
  await expect(comparison).toContainText('缓存写 5m · 1h · 12h')
  await expect(comparison).toContainText('272000')
  await page.keyboard.press('Escape')
  await page.getByRole('checkbox', { name: '加入对比 claude-fable-5-pro', exact: true }).click()
  await page
    .getByRole('checkbox', { name: '加入对比 grok-imagine-video-draft', exact: true })
    .click()
  await expect(
    page.getByRole('checkbox', { name: '加入对比 gpt-6-research', exact: true }),
  ).toBeDisabled()
  await button(page, '并排对比').click()
  await expect(comparison.locator('table')).toHaveAttribute('data-models', '3')
  await expect(comparison).toContainText('480p 8s · 按次参考 $0.2')
  await page.keyboard.press('Escape')
  await button(page, '表格视图').click()
  await choose(select(page, '排序方式'), 'requestDesc')
  await expect(page.locator('.model-table tbody tr').first()).toContainText('按次计费')
  await choose(select(page, '按分组筛选'), 'saving')
  await choose(select(page, '端点协议'), '视频')
  await expect(page.locator('.model-table tbody tr')).toHaveCount(2)
  await button(page, 'grok-imagine-video-draft').click()
  const dialog = page.getByRole('dialog', { name: '模型详情' })
  await expect(dialog).toContainText('未提供分场景计价规则')
  await dialog.getByRole('button', { name: '前往多模态工坊' }).click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'studio')
  await expect(page.locator('main')).toContainText('grok-imagine-video-draft')
  await expect(page.locator('.opt-select[data-value="saving"]')).toBeVisible()
  expect({ external, calls, errors, consoleErrors }).toEqual({
    external: [],
    calls: [],
    errors: [],
    consoleErrors: [],
  })
})

test('workbench sends a media model and the chosen group to studio without transmitting a prompt', async ({
  page,
}) => {
  const { calls, external, errors, consoleErrors } = await largeWorkspace(page)
  await button(page, '选择模型 atlas').click()
  const picker = page.locator('.model-studio')
  await picker.getByLabel('搜索模型').fill('gpt-image-2-lab')
  await expect(picker).toContainText('前往多模态工坊')
  await picker.locator('.group-options>button').filter({ hasText: 'saving' }).click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'studio')
  await expect(page.locator('main')).toContainText('gpt-image-2-lab')
  await expect(page.locator('.opt-select[data-value="saving"]')).toBeVisible()
  expect({ external, calls, errors, consoleErrors }).toEqual({
    external: [],
    calls: [],
    errors: [],
    consoleErrors: [],
  })
})
