import { expect, test } from '@playwright/test'
import { button, composer, gate, send, workspace } from './workspace'
for (const outcome of ['complete', 'cancel', 'stop', 'error'] as const) {
  test('queued prompt is bound to one streamed turn · ' + outcome, async ({ page }) => {
    const hold = gate()
    const { calls, errors } = await workspace(page, async (_, i) => {
      if (i === 0) await hold.wait
      return i === 0 && outcome === 'error' ? '' : '本地回复 ' + i
    })
    await composer(page).fill('first')
    await button(page, '发送消息').click()
    await expect.poll(() => calls.length).toBe(1)
    await composer(page).fill('second')
    if (outcome === 'complete') await composer(page).press('Enter')
    else await button(page, '排队发送').click()
    const queue = page.getByRole('region', { name: '待发消息' })
    await expect(queue).toContainText('second')
    await expect(composer(page)).toHaveValue('')
    await button(page, '编辑排队').click()
    await page.getByLabel('编辑待发内容').fill('edited')
    await button(page, '保存排队').click()
    await composer(page).fill('third draft')
    expect(calls).toHaveLength(1)
    if (outcome === 'cancel') await button(page, '取消排队').click()
    if (outcome === 'stop') await button(page, '停止生成').click()
    hold.release()
    if (outcome === 'stop' || outcome === 'error') {
      await expect(queue).toContainText('已暂停')
      expect(calls).toHaveLength(1)
      await button(page, '继续发送').click()
    }
    await expect(queue).toHaveCount(0)
    await expect(button(page, '发送消息')).toBeVisible()
    await expect(composer(page)).toHaveValue('third draft')
    expect(calls).toHaveLength(outcome === 'cancel' ? 1 : 2)
    if (outcome !== 'cancel') expect(calls[1]?.messages.at(-1)?.content).toBe('edited')
    expect(errors).toEqual([])
  })
}

test('navigation finds early text, expands 24 at a time, outlines questions and preserves markdown', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const { errors } = await workspace(page, (_, i) =>
    i === 0 ? '**alpha** 原始答案' : '第 ' + (i + 1) + ' 答',
  )
  for (let i = 0; i < 14; i++) await send(page, i === 0 ? 'Alpha 起点' : '问题 ' + (i + 1))
  const rendered = page.locator('[data-message-id]')
  await expect(rendered).toHaveCount(24)
  await expect(button(page, '加载更早 24 条')).toBeVisible()
  await page.keyboard.press('Control+f')
  await page.getByLabel('会话关键词').fill('alpha')
  await expect(page.locator('.conversation-search [role=status]')).toHaveText('1 / 2')
  await expect(rendered).toHaveCount(28)
  await expect(page.locator('.located-message .user-text')).toHaveText('Alpha 起点')
  await button(page, '下一处').click()
  await expect(page.locator('.located-message .markdown strong')).toHaveText('alpha')
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('astelume-current')?.size)).toBe(1)
  await page
    .locator('.located-message')
    .getByRole('button', { name: '复制 Markdown', exact: true })
    .click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('**alpha** 原始答案')
  await button(page, '上一处').click()
  await expect(page.locator('.conversation-search [role=status]')).toHaveText('1 / 2')
  await page.keyboard.press('Escape')
  await expect(rendered).toHaveCount(24)
  await button(page, '对话大纲').click()
  const outline = page.getByRole('complementary', { name: '对话大纲' })
  await outline.getByText('Alpha 起点').click()
  await expect(rendered).toHaveCount(28)
  await expect(page.locator('.located-message .user-text')).toBeInViewport()
  await page.reload()
  await expect(rendered).toHaveCount(24)
  await button(page, '加载更早 24 条').click()
  await expect(rendered).toHaveCount(28)
  await page.keyboard.press('Control+/')
  await expect(page.getByRole('dialog', { name: '快捷键速查' })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

test('protocol and balance recovery cards never resend on their own', async ({ page }) => {
  const { calls } = await workspace(page, () => 'local answer', { failures: [405, 0, 402] })
  await send(page, '换协议测试')
  await expect(page.locator('.failover')).toContainText('请求协议不匹配')
  expect(calls).toHaveLength(1)
  await button(page, /切换协议重试/).click()
  await expect(page.getByText('local answer')).toBeVisible()
  expect(calls.map((c) => c.path)).toEqual(['/v1/chat/completions', '/v1/responses'])
  await send(page, '检查额度')
  await expect(page.locator('.failover')).toContainText('可用额度不足')
  await button(page, '去充值').click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-page', 'keys')
  expect(calls).toHaveLength(3)
})
