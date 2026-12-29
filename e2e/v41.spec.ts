import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { accessible, button, composer, send, start, workspace, selectMode } from './workspace'
import { navigate } from './navigation'

test.use({ serviceWorkers: 'block' })
async function capture(page: Page, label: string) {
  if (process.env.ASTELUME_CAPTURE_V41)
    await page.screenshot({
      path: '.work/verification/v41/' + label + '.png',
      animations: 'disabled',
    })
}
async function command(page: Page, q: string) {
  await page.keyboard.press('Control+k')
  const field = page.getByRole('combobox', { name: /查找模块/ })
  await expect(field).toBeFocused()
  await field.fill(q)
  await field.press('Enter')
}
test('local memory, title policy, context pressure, failover, actual usage, health history, safe sources and continuation', async ({
  page,
}) => {
  test.setTimeout(50000)
  const { calls, external, errors } = await workspace(page, () => '索引建议见文档。', {
    contextWindow: 2000,
    web_search: true,
    failures: [429, 503],
    annotations: [
      { url_citation: { url: 'https://ref.example/guide?lang=zh', title: '指南', end_index: 4 } },
      { url_citation: { url: 'http://ref.example/second', title: '另一份材料' } },
      { url_citation: { url: 'javascript:alert(1)', title: 'bad 1' } },
      { url_citation: { url: 'data:text/html,hello', title: 'bad 2' } },
      { url_citation: { url: 'https://ref.example/?token=blocked', title: 'bad 3' } },
    ],
  })
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await page.getByLabel('全局自定义指令').fill('用中文回答，给出证据')
  await button(page, '保存指令').click()
  await page.getByLabel('记忆内容').fill('偏好 SQL')
  await button(page, '添加记忆').click()
  await button(page, '编辑记忆 1').click()
  await page.getByLabel('记忆内容').fill('偏好 PostgreSQL')
  await button(page, '保存记忆').click()
  await expect(page.locator('.memory-entry')).toContainText('PostgreSQL')
  await page.getByLabel('记忆内容').fill('sk-fixture-do-not-store')
  await button(page, '添加记忆').click()
  await expect(page.getByText('请移除凭据、敏感链接或过长的内容')).toBeVisible()
  await page.getByLabel('记忆内容').fill('')
  await expect(page.locator('.opt-toast')).toHaveCount(0)
  await capture(page, 'preferences')
  await navigate(page, 'workbench')
  await button(page, '联网搜索').click()
  await expect(button(page, '使用记忆与全局指令')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.composer input[type=file]').setInputFiles({
    name: 'task.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('附件不能丢失'),
  })
  await expect(page.locator('.composer .file-chip')).toContainText('task.txt')
  await composer(page).fill('请帮我解释索引。' + '分析'.repeat(850))
  const meter = page.locator('.context-meter')
  await expect(meter).toHaveAttribute('data-high', 'true')
  await expect(meter).toContainText(/\/ 2k · 8\d%/)
  await send(page)
  await expect(page.locator('.failover')).toContainText('HTTP 429')
  await expect(page.locator('.thread-title')).toContainText('新对话')
  await capture(page, 'failover')
  await accessible(page, '限流与分组切换')
  await button(page, /切换下一可用分组并重试 · base/).click()
  await expect(page.locator('.failover')).toContainText('5xx')
  await button(page, /切换下一可用分组并重试 · saving/).click()
  await expect(page.locator('.thread-title')).toHaveText('解释索引')
  await expect(page.locator('.answer')).toHaveCount(1)
  expect(calls.map((c) => c.group)).toEqual(['auto', 'base', 'saving'])
  expect(calls[2]!.body).toEqual(calls[0]!.body)
  expect(calls[1]!.body).toEqual(calls[0]!.body)
  expect(calls[0]?.body).toHaveProperty('web_search_options', {})
  expect(calls[0]?.system).toContain('用中文回答')
  expect(calls[0]?.system).toContain('PostgreSQL')
  expect(JSON.stringify(calls[0]?.messages)).toContain('附件不能丢失')
  await expect(page.locator('.answer .usage')).toContainText('$0.000225')
  await expect(page.locator('.spend-bar')).toContainText(
    /本会话约.*\$0\.000225.*今日约.*\$0\.000225/,
  )
  const badges = page.locator('.citation-badge')
  await expect(badges).toHaveCount(2)
  await expect(badges.first()).toHaveText('[1]')
  await expect(badges.first()).toHaveAttribute('href', 'https://ref.example/guide?lang=zh')
  await badges.first().click()
  await expect(page.locator('.source-list')).toHaveAttribute('open', '')
  await expect(page.locator('.source-card').first()).toBeFocused()
  await expect(page.locator('.source-card').first()).toHaveAttribute('rel', /noopener noreferrer/)
  await expect(page.locator('.source-card')).toHaveCount(2)
  await expect(page.locator('.source-list')).not.toContainText('bad')
  await accessible(page, '搜索来源与已完成回答')
  await capture(page, 'grounding')
  await page.reload()
  await expect(badges.first()).toHaveAttribute('href', 'https://ref.example/guide?lang=zh')
  await button(page, /^分组 saving/).click()
  await expect(page.locator('.group-health:visible').filter({ hasText: '成功 0%' })).toHaveCount(2)
  await expect(page.locator('.group-health:visible').filter({ hasText: '成功 100%' })).toHaveCount(
    1,
  )
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+m')
  await expect(page.locator('.group-health:visible').filter({ hasText: '成功 100%' })).toHaveCount(
    1,
  )
  await capture(page, 'group-health')
  await page.keyboard.press('Escape')
  await button(page, '使用记忆与全局指令').click()
  await composer(page).fill('接着讲')
  await meter.click()
  await expect(page.locator('.thread-title')).toContainText('接续')
  await expect(page.locator('.user-text')).toHaveCount(1)
  await expect(page.locator('.user-text')).toContainText('本地接续摘要')
  await expect(page.locator('.user-text')).toContainText('索引建议')
  await expect(composer(page)).toHaveValue('接着讲')
  await expect(meter).toHaveAttribute('data-high', 'false')
  expect(calls).toHaveLength(3)
  await send(page)
  expect(calls.at(-1)!.system ?? '').not.toMatch(/PostgreSQL|用中文回答/)
  expect(JSON.stringify(calls.at(-1)!.messages)).not.toContain('分析'.repeat(600))
  await button(page, '返回来源会话').click()
  await expect(page.locator('.thread-title')).toHaveText('解释索引')
  await expect(page.locator('.user-text')).toContainText('分析'.repeat(600))
  await expect(page.locator('.user-message .file-chip')).toHaveCount(1)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await page.getByRole('switch', { name: '自动生成会话标题' }).click()
  await button(page, '删除记忆 1').click()
  await expect(page.locator('.memory-entry')).toHaveCount(0)
  await navigate(page, 'workbench')
  await button(page, '新建对话').click()
  await send(page, '不生成标题')
  await expect(page.locator('.thread-title')).toHaveText('新对话')
  expect(calls.at(-1)?.system).toContain('用中文回答')
  expect(calls.at(-1)?.system).not.toContain('PostgreSQL')
  expect(
    await page.evaluate(() =>
      /sk-|access_token|fixture-inference|do-not-store/i.test(JSON.stringify(localStorage)),
    ),
  ).toBe(false)
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

for (const [width, theme] of [
  [390, 'dark'],
  [1440, 'light'],
] as const) {
  test(
    'global command palette, model comparison, favorite bridge, precise group and PNG · ' +
      width +
      ' · ' +
      theme,
    async ({ page }) => {
      test.setTimeout(60000)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.addInitScript((t) => {
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: t }))
      }, theme)
      await start(page)
      await page.keyboard.press('Control+k')
      const input = page.getByRole('combobox', { name: /查找模块/ })
      await expect(input).toBeFocused()
      await input.fill('mlplz')
      await expect(
        page.getByRole('listbox', { name: '命令与搜索结果' }).getByRole('option').first(),
      ).toContainText('模型广场')
      await accessible(page, '命令面板')
      await input.fill('')
      await input.press('ArrowDown')
      await expect(
        page.getByRole('listbox', { name: '命令与搜索结果' }).getByRole('option').nth(1),
      ).toHaveAttribute('aria-selected', 'true')
      await capture(page, 'palette-' + width)
      await input.fill('model plaza')
      await input.press('Enter')
      const first = page.getByRole('article', { name: 'claude-sonnet-4-5' })
      await first.getByRole('button', { name: /^星标 / }).click()
      for (const model of ['claude-sonnet-4-5', 'gpt-5.2'])
        await page.getByRole('checkbox', { name: '加入对比 ' + model, exact: true }).click()
      await button(page, '并排对比').click()
      const grid = page.getByRole('region', { name: '模型横向对比' })
      await expect(page.getByRole('columnheader')).toHaveCount(3)
      expect(await grid.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await capture(page, 'comparison-pair-' + width)
      await page.keyboard.press('Escape')
      await page.getByRole('checkbox', { name: '加入对比 deepseek-reasoner', exact: true }).click()
      await button(page, '并排对比').click()
      await expect(page.getByRole('columnheader')).toHaveCount(4)
      await expect(page.getByRole('table')).toContainText('协议')
      await expect(page.getByRole('table')).toContainText('分组')
      await accessible(page, '模型横向对比')
      await capture(page, 'comparison-' + width)
      if (width === 390) {
        await button(page, '查看完整参数').click()
        const heading = grid.getByRole('rowheader', { name: '供应商' })
        const left = (await heading.boundingBox())!.x
        await grid.evaluate((el) => {
          el.scrollLeft = el.scrollWidth
        })
        await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
        expect((await heading.boundingBox())!.x).toBeCloseTo(left, 0)
        await expect(grid.getByRole('columnheader', { name: 'deepseek-reasoner' })).toBeInViewport({
          ratio: 0.98,
        })
      }
      await page.keyboard.press('Escape')
      await first.getByRole('button', { name: /带入工作台 claude-sonnet-4-5 · plus/ }).click()
      await expect(button(page, '选择模型 claude-sonnet-4-5')).toBeVisible()
      await expect(button(page, /^分组 plus/)).toBeVisible()
      await page.keyboard.press('Control+m')
      await button(page, '取消收藏 claude-sonnet-4-5').click()
      await page.keyboard.press('Escape')
      await command(page, 'models')
      await expect(button(page, '星标 claude-sonnet-4-5')).toHaveAttribute('aria-pressed', 'false')
      await command(page, 'gp52')
      await expect(button(page, '选择模型 gpt-5.2')).toBeVisible()
      await command(page, 'arena')
      await expect(button(page, /^协作模式 .*Arena/)).toBeVisible()
      await page.keyboard.press('Escape')
      await command(page, 'pipeline')
      await expect(page.getByRole('heading', { name: '多 Agent 流水线' }).first()).toBeVisible()
      await page.keyboard.press('Escape')
      await command(page, 'single')
      await expect(button(page, /^协作模式 单对话/)).toBeVisible()
      await command(page, '/debug')
      await expect(composer(page)).toHaveValue(/复现/)
      await send(page, '请整理长图导出。')
      await expect(page.locator('.thread-title')).toHaveText('整理长图导出')
      await command(page, 'fork')
      await expect(button(page, '返回来源会话')).toBeVisible()
      await command(page, 'settings')
      await command(page, '整理长图导出')
      await expect(page.locator('.thread-title')).toHaveText('整理长图导出')
      const requests: string[] = []
      page.on('request', (r) => {
        if (/^https?:/.test(r.url())) requests.push(r.url())
      })
      await button(page, '导出回答长图').click()
      const canvas = page.getByLabel('脱敏后的长图预览')
      await expect(canvas).toBeVisible()
      await expect(canvas).toHaveAttribute('width', '1440')
      const initial = Number(await canvas.getAttribute('height'))
      await page.getByLabel('显示推理过程').check()
      await expect
        .poll(async () => Number(await canvas.getAttribute('height')))
        .toBeGreaterThan(initial)
      await page.getByLabel('显示模型与分组').uncheck()
      await capture(page, 'share-' + width)
      const download = page.waitForEvent('download')
      await button(page, '保存 PNG').click()
      const file = await download
      const png = await readFile(await file.path())
      expect(png.subarray(1, 4).toString()).toBe('PNG')
      expect(png.readUint32BE(16)).toBe(1440)
      expect(png.readUint32BE(20)).toBeGreaterThan(200)
      expect(requests).toEqual([])
      await accessible(page, '长图分享')
      await page.keyboard.press('Escape')
      if (width > 1000) {
        await button(page, '管理会话 整理长图导出').click()
        await button(page, '导出会话长图').click()
        await expect(canvas).toBeVisible()
        await page.keyboard.press('Escape')
      }
      await command(page, 'theme')
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme',
        theme === 'dark' ? 'light' : 'dark',
      )
      await command(page, 'connect hub')
      await expect(page.getByRole('heading', { name: '一键接入中心' })).toBeVisible()
    },
  )
}

test('a timeout after a partial continuation retries only the original prefix and preserves each revision, cost and group', async ({
  page,
}) => {
  const { calls, errors } = await workspace(
    page,
    (_, i) => ['正文开头', '错误的半句', '正确的结尾'][i]!,
    { partialTimeoutAt: 1 },
  )
  await send(page, '续写故障处理')
  await button(page, '继续生成').click()
  await expect(page.locator('.failover')).toContainText('推理请求超时')
  await expect(page.locator('.markdown')).toContainText('正文开头错误的半句')
  await page.reload()
  await button(page, /切换下一可用分组并重试 · base/).click()
  await expect(page.locator('.markdown')).toHaveText('正文开头正确的结尾')
  expect(calls[2]?.body).toEqual(calls[1]?.body)
  expect(calls[2]?.group).toBe('base')
  expect(calls[2]?.messages.at(-2)?.content).toEqual('正文开头')
  await expect(page.locator('.version-nav')).toContainText('3 / 3')
  await expect(page.locator('.spend-bar')).toContainText(/\$0\.00135.*\$0\.00135/)
  await button(page, '上一版本').click()
  await expect(page.locator('.markdown')).toHaveText('正文开头错误的半句')
  await expect(page.locator('.failover')).toContainText('推理请求超时')
  await expect(page.locator('.spend-bar')).toContainText(/\$0\.00135.*\$0\.00135/)
  expect(errors).toEqual([])
})

test('retrying a pipeline node retains upstream work and carries its replacement to later nodes', async ({
  page,
}) => {
  const { calls, errors } = await workspace(
    page,
    (_, i) => ['规划', '失败', '新成果', '最终复核'][i]!,
    { failures: [0, 503], web_search: true },
  )
  await selectMode(page, '多 Agent 流水线')
  await page.getByRole('switch', { name: '步骤 2 联网搜索' }).click()
  await button(page, '关闭分屏').click()
  await send(page, '跨组顺序验证')
  const steps = page.locator('.agent-stage')
  await steps
    .nth(1)
    .getByRole('button', { name: /切换下一可用分组并重试 · base/ })
    .click()
  await expect(steps.last().locator('.markdown')).toHaveText('最终复核')
  expect(calls).toHaveLength(4)
  expect(calls[1]?.body).toEqual(calls[2]?.body)
  expect(calls[2]?.group).toBe('base')
  expect(calls[0]?.body).not.toHaveProperty('web_search_options')
  expect(calls[2]?.body).toHaveProperty('web_search_options', {})
  expect(calls[3]?.body).not.toHaveProperty('web_search_options')
  expect(calls[2]?.messages.at(-2)?.content).toBe('规划')
  expect(calls[3]?.messages.at(-2)?.content).toBe('新成果')
  await expect(steps.nth(1).locator('.answer-model')).toContainText('base')
  expect(errors).toEqual([])
})

test('judging can fail over without repeating candidates or dropping their comparison data', async ({
  page,
}) => {
  const { calls, errors } = await workspace(
    page,
    (req) => (req.system?.includes('独立裁判') ? '综合结论' : req.model + ' 的候选回答'),
    { failures: [0, 0, 429], web_search: true },
  )
  await selectMode(page, '多模型 Arena')
  await page.getByRole('switch', { name: '裁判联网搜索' }).click()
  await button(page, '关闭分屏').click()
  await send(page, '请各自论证')
  await button(page, '裁判汇总 · 2 路').click()
  await button(page, /切换下一可用分组并重试 · base/).click()
  await expect(page.getByText('综合结论', { exact: true })).toBeVisible()
  expect(calls).toHaveLength(4)
  expect(calls[2]?.body).toEqual(calls[3]?.body)
  expect(calls[3]?.group).toBe('base')
  expect(calls[0]?.body).not.toHaveProperty('web_search_options')
  expect(calls[1]?.body).not.toHaveProperty('web_search_options')
  expect(calls[3]?.body).toHaveProperty('web_search_options', {})
  const payload = JSON.stringify(calls[3]?.messages)
  expect(payload).toContain('atlas 的候选回答')
  expect(payload).toContain('lumen 的候选回答')
  expect(errors).toEqual([])
})
