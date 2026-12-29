import { expect, test } from '@playwright/test'
import { button, composer, gate, selectMode, send, workspace } from './workspace'
import { navigate } from './navigation'
test.use({ serviceWorkers: 'block' })

test('four independent streams start together, vote only on demand and use the adopted route for the next turn', async ({
  page,
}) => {
  const barrier = gate()
  const { calls, errors, external } = await workspace(page, async (req, i) => {
    if (i < 4) {
      await barrier.wait
      return '回答来自 ' + req.model
    }
    return i === 4 ? '对比点评与综合答案' : '延续已采纳的回答'
  })
  await selectMode(page, '多模型 Arena')
  await button(page, '添加通道').click()
  await button(page, '添加通道').click()
  await expect(button(page, '添加通道')).toBeDisabled()
  const lanes = page.locator('.lane-panel')
  await expect(lanes).toHaveCount(5)
  await lanes.nth(1).getByRole('button', { name: 'Responses', exact: true }).click()
  await lanes.nth(2).getByRole('button', { name: 'Messages', exact: true }).click()
  await lanes.nth(3).getByRole('slider', { name: /温度/ }).press('Home')
  await lanes.nth(3).locator('.group-capsule').click()
  await page
    .locator('.quick-group:visible')
    .getByRole('button', { name: /saving/ })
    .click()
  await button(page, '关闭分屏').click()
  await composer(page).fill('并发提问')
  await button(page, '发送消息').click()
  try {
    await expect.poll(() => calls.length).toBe(4)
    await expect(page.locator('.compared .stream-caret')).toHaveCount(4)
    expect(calls.map((req) => req.model).sort()).toEqual(['atlas', 'lumen', 'prism', 'zenith'])
    expect(calls.find((req) => req.model === 'lumen')?.path).toBe('/v1/responses')
    expect(calls.find((req) => req.model === 'zenith')?.path).toBe('/v1/messages')
    expect(calls.find((req) => req.model === 'prism')).toMatchObject({
      group: 'saving',
      body: { temperature: 0 },
    })
    expect(calls.every((req) => req.messages.at(-1)?.content === '并发提问')).toBe(true)
  } finally {
    barrier.release()
  }
  await expect(page.locator('.compared .markdown')).toHaveCount(4)
  await expect(page.locator('.compared .usage').filter({ hasText: 'TTFT' })).toHaveCount(4)
  await expect(page.locator('.compared .usage').filter({ hasText: '入 30 · 出 20' })).toHaveCount(4)
  await page.locator('.council .model-capsule').click()
  await button(page, /查看分组 zenith/).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /saving/ })
    .click()
  expect(calls).toHaveLength(4)
  await button(page, '裁判汇总 · 4 路').click()
  await expect(page.getByText('对比点评与综合答案', { exact: true })).toBeVisible()
  expect(calls[4]).toMatchObject({ model: 'zenith', group: 'saving' })
  expect(calls[4]?.system).toContain('独立裁判')
  const input = JSON.parse(String(calls[4]?.messages.at(-1)?.content))
  expect(input.question).toBe('并发提问')
  expect(input.answers.map((a: { model: string }) => a.model)).toEqual([
    'atlas',
    'lumen',
    'zenith',
    'prism',
  ])
  expect(JSON.stringify(input)).not.toContain('本地测试思考')
  await button(page, '采纳裁判').click()
  await expect(button(page, '协作模式 单对话')).toBeVisible()
  await expect(page.locator('.composer .model-capsule')).toHaveText('zenith')
  await send(page, '请接着说')
  expect(calls[5]).toMatchObject({ model: 'zenith', group: 'saving' })
  expect(calls[5]?.messages.map((m) => m.content)).toEqual([
    '并发提问',
    '对比点评与综合答案',
    '请接着说',
  ])
  await page.reload()
  await expect(page.locator('.answer.adopted .markdown')).toHaveText('对比点评与综合答案')
  await button(page, '采纳此路').nth(1).click()
  await send(page, '改为第二路')
  expect(calls[6]?.model).toBe('lumen')
  expect(calls[6]?.messages[1]?.content).toBe('回答来自 lumen')
  expect(errors).toEqual([])
  expect(external).toEqual([])
})

test('custom pipeline creation, reordering, model routes, failed stage retry and persisted versions', async ({
  page,
}) => {
  const { calls, errors } = await workspace(
    page,
    (_, i) => ['第一份成果', '', '完整交付', '复核交付'][i] ?? 'done',
  )
  await selectMode(page, '多 Agent 流水线')
  for (const name of ['软件工程闭环', '深度研判辩论', '写作精修流水线'])
    await expect(page.locator('.template-options').getByText(name)).toBeVisible()
  await button(page, '新建模板').click()
  await page.getByLabel('模板名称').fill('校验流水线')
  await page.getByLabel('角色名称').fill('校对')
  await page.getByLabel('角色系统提示词').fill('只负责最终校对')
  await button(page, '添加步骤').click()
  await page.getByLabel('角色名称').last().fill('起草')
  await page.getByLabel('角色系统提示词').last().fill('产出第一版')
  await button(page, '步骤 2 模型 atlas').click()
  await button(page, /查看分组 lumen/).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /saving/ })
    .click()
  await button(page, '上移步骤 2').click()
  await expect(page.getByLabel('角色名称').first()).toHaveValue('起草')
  await button(page, '保存模板').click()
  await expect(page.getByText('已保存流水线模板')).toBeVisible()
  await page.reload()
  await expect(button(page, '选择模型 atlas')).toBeVisible()
  await selectMode(page, '多 Agent 流水线')
  await button(page, /校验流水线/).click()
  await expect(page.locator('.lane-panel').first().locator('.group-capsule')).toHaveText(
    'saving · 0.250×',
  )
  await button(page, '关闭分屏').click()
  await send(page, '协作交付')
  const steps = page.locator('.agent-stage')
  await expect(steps).toHaveCount(2)
  await expect(steps.first().locator('summary').first()).toContainText('起草')
  await expect(steps.last().locator('summary').first()).toContainText('失败')
  expect(calls[0]).toMatchObject({ model: 'lumen', group: 'saving', system: '产出第一版' })
  expect(calls[1]).toMatchObject({ model: 'atlas', system: '只负责最终校对' })
  expect(calls[1]?.messages.some((m) => m.role === 'assistant' && m.content === '第一份成果')).toBe(
    true,
  )
  await button(page, '重试此步').click()
  await expect(steps.last().locator('.markdown')).toHaveText('完整交付')
  expect(calls[2]?.messages).toEqual(calls[1]?.messages)
  await steps.first().locator('summary').first().click()
  await expect(steps.first()).not.toHaveAttribute('open')
  await steps.last().getByRole('button', { name: '从此步重跑' }).click()
  await expect(steps.last().locator('.markdown')).toHaveText('复核交付')
  await page.reload()
  await expect(steps.last().locator('.version-nav')).toContainText('3 / 3')
  await steps.last().getByRole('button', { name: '上一版本' }).click()
  await expect(steps.last().locator('.markdown')).toHaveText('完整交付')
  expect(calls).toHaveLength(4)
  await steps.first().getByRole('button', { name: '切换模型或分组重答' }).click()
  await button(page, /查看分组 prism/).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /base 1\.000×/ })
    .click()
  await expect.poll(() => calls.length).toBe(6)
  await expect(steps.last().locator('.markdown')).toHaveText('done')
  expect(calls[4]).toMatchObject({ model: 'prism', group: 'base', system: '产出第一版' })
  expect(calls[5]?.messages.at(-2)).toMatchObject({ role: 'assistant', content: 'done' })
  await steps.first().getByRole('button', { name: '上一版本' }).click()
  await expect(steps.first().locator('.answer-model')).toHaveText('lumen · saving')
  await steps.first().getByRole('button', { name: '继续生成' }).click()
  await expect.poll(() => calls.length).toBe(8)
  expect(calls[6]).toMatchObject({ model: 'lumen', group: 'saving', system: '产出第一版' })
  expect(calls[6]?.messages.at(-2)).toMatchObject({ role: 'assistant', content: '第一份成果' })
  expect(calls[7]?.messages.at(-2)).toMatchObject({ role: 'assistant', content: '第一份成果done' })
  expect(errors).toEqual([])
})

test('a stopped pipeline never starts queued work and can resume at the interrupted step', async ({
  page,
}) => {
  const hold = gate()
  const { calls, errors } = await workspace(page, async (_, i) => {
    if (i === 1) await hold.wait
    return '成果 ' + i
  })
  await selectMode(page, '多 Agent 流水线')
  await button(page, '关闭分屏').click()
  await composer(page).fill('流水线中止')
  await button(page, '发送消息').click()
  const steps = page.locator('.agent-stage')
  try {
    await expect.poll(() => calls.length).toBe(2)
    await expect(steps.last().locator('summary').first()).toContainText('排队')
    await button(page, '停止生成').click()
    await expect(steps.nth(1).locator('summary').first()).toContainText('已停止')
  } finally {
    hold.release()
  }
  expect(calls).toHaveLength(2)
  await steps.nth(1).locator('summary').first().click()
  await steps.nth(1).getByRole('button', { name: '从此步重跑' }).click()
  await expect(steps.last().locator('.markdown')).toHaveText('成果 3')
  expect(calls).toHaveLength(4)
  expect(calls[2]?.messages.at(-2)?.content).toBe('成果 0')
  expect(calls[3]?.messages.at(-2)?.content).toBe('成果 2')
  expect(JSON.stringify(calls[3]?.messages)).not.toContain('成果 0')
  expect(errors).toEqual([])
})

test('independent conversations continue across navigation, expose unread completions and maintain each draft', async ({
  page,
}) => {
  const first = gate()
  const second = gate()
  const { calls, errors } = await workspace(page, async (_, i) => {
    await (i === 0 ? first : second).wait
    return i === 0 ? '后台一完成' : '后台二完成'
  })
  try {
    await composer(page).fill('第一线程')
    await button(page, '发送消息').click()
    await expect.poll(() => calls.length).toBe(1)
    await composer(page).fill('第一条草稿')
    await button(page, '新建对话').click()
    await expect(composer(page)).toHaveValue('')
    await composer(page).fill('第二线程')
    await button(page, '发送消息').click()
    await expect.poll(() => calls.length).toBe(2)
    await expect(page.locator('.thread-pill b')).toHaveText('2')
    await navigate(page, 'settings')
    first.release()
    await navigate(page, 'workbench')
    await page.locator('.thread-pill').click()
    const rows = page.locator('.thread-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.filter({ hasText: '第一线程' })).toContainText('已完成未读')
    await rows.filter({ hasText: '第一线程' }).getByRole('button').first().click()
    await expect(page.locator('.message-flow .markdown')).toHaveText('后台一完成')
    await expect(composer(page)).toHaveValue('第一条草稿')
    await expect(page.locator('.thread-pill b')).toHaveText('1')
    await page.locator('.thread-pill').click()
    await rows.filter({ hasText: '第二线程' }).getByRole('button').first().click()
    await expect(button(page, '停止生成')).toBeVisible()
    second.release()
    await expect(page.locator('.message-flow .markdown')).toHaveText('后台二完成')
    await expect(page.locator('.thread-pill b')).toHaveText('0')
    expect(calls.map((c) => c.messages.map((m) => m.content))).toEqual([['第一线程'], ['第二线程']])
    await page.reload()
    await button(page, '第一线程').click()
    await expect(page.locator('.message-flow .markdown')).toHaveText('后台一完成')
    expect(errors).toEqual([])
  } finally {
    first.release()
    second.release()
  }
})
