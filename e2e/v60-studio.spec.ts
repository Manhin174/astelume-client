import { expect, test, type Page } from '@playwright/test'
import { button, start, send, accessible, workspace, gate } from './workspace'
import { navigate, settleMotion } from './navigation'
import { choose } from './controls'

test.use({ serviceWorkers: 'block' })
async function offline(page: Page) {
  const external: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === 'http://127.0.0.1:4178' && !/^\/(?:v1|api|hub-api)\//.test(url.pathname))
      return route.continue()
    external.push(url.pathname)
    return route.abort()
  })
  await start(page)
  return () => {
    expect(errors).toEqual([])
    expect(external).toEqual([])
  }
}
test('v0.6 · local research asks before spending, aborts without a partial turn, saves only the synthesis', async ({
  page,
}) => {
  const verify = await offline(page)
  await button(page, /多智能体工作室/).click()
  const studio = page.getByRole('dialog', { name: '多智能体工作室' })
  await expect(studio.locator('.research-stage')).toHaveCount(3)
  await expect(studio.locator('.research-stage').nth(1).locator('summary')).toHaveCount(2)
  await studio.getByLabel('研究或创作任务').fill('验证能源储存方案')
  await studio.getByLabel('Token 软预算').fill('5')
  await button(page, '运行离线演示').click()
  await expect(page.getByRole('dialog', { name: '确认多阶段预算' })).toContainText('超过软预算')
  await button(page, '返回调整').click()
  await expect(studio.locator('.research-card')).toHaveCount(0)
  await button(page, '运行离线演示').click()
  await button(page, '确认继续执行').click()
  await button(page, '取消执行').click()
  await expect(studio.getByRole('status')).toContainText('已取消')
  await button(page, '运行离线演示').click()
  await button(page, '确认继续执行').click()
  await expect(studio.getByRole('status')).toHaveText('综合结果已保存到当前会话')
  await expect(studio.locator('.research-card[data-state=complete]')).toHaveCount(4)
  await studio.locator('.research-card summary').last().click()
  await expect(studio.locator('.research-card').last()).toContainText('综合结果')
  await accessible(page, '研究工作室')
  await button(page, '返回对话').click()
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('本地演示 · 综合结果')
  await expect(page.locator('.fork-message')).toHaveCount(2)
  await page.reload()
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('验证能源储存方案')
  verify()
})
test('v0.6 · four presets and custom 2–4 editable stages on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const verify = await offline(page)
  await button(page, /多智能体工作室/).click()
  const flow = page.getByRole('combobox', { name: '工作流' })
  for (const [id, title] of [
    ['review', '代码架构评审'],
    ['debate', '多模型辩论'],
    ['polish', '文档精炼'],
    ['research', '深度研究'],
    ['custom', '自定义流水线'],
  ] as const) {
    await choose(flow, id)
    await expect(flow).toContainText(title)
  }
  await expect(page.locator('.research-stage')).toHaveCount(2)
  await button(page, '增加阶段').click()
  await button(page, '增加阶段').click()
  await expect(button(page, '增加阶段')).toBeDisabled()
  await page.locator('.research-stage summary').nth(2).click()
  await page.getByLabel('阶段 3角色提示词').fill('复核证据')
  await expect(
    page
      .locator('.research-stage')
      .nth(2)
      .getByRole('combobox', { name: /推理强度/ }),
  ).toBeVisible()
  await accessible(page, '360px 自定义智能体')
  await button(page, '移除此阶段').last().click()
  await expect(page.locator('.research-stage')).toHaveCount(3)
  verify()
})

test('v0.6 · fork a user turn and an assistant, rename and compare paths, preserve the source on reload', async ({
  page,
}) => {
  const verify = await offline(page)
  await send(page, '最初的项目目标')
  await page.locator('.fork-message').first().click()
  await expect(button(page, '按当前模型重答')).toBeVisible()
  await expect(page.locator('.branch-pager')).toContainText('2 / 2')
  await button(page, '按当前模型重答').click()
  await expect(page.locator('.fork-message')).toHaveCount(2)
  await expect(page.locator('.fork-message').last()).toBeEnabled()
  await page.locator('.fork-message').last().click()
  await expect(page.locator('.branch-pager').last()).toContainText('2 / 2')
  await send(page, '仅在第三条路径出现')
  await button(page, '可视分支树').click()
  const tree = page.getByRole('dialog', { name: '可视分支树' })
  await expect(tree).toContainText('3 条路径')
  await tree
    .locator('li[data-active=true]')
    .getByRole('button', { name: /重命名分支/ })
    .click()
  await tree.getByRole('textbox').fill('项目的另一个方向')
  await tree.getByRole('textbox').press('Enter')
  await expect(tree).toContainText('项目的另一个方向')
  await button(page, '并排比较').click()
  await expect(tree.locator('.branch-compare section')).toHaveCount(2)
  await expect(tree.locator('.branch-compare section').first()).toContainText('仅在第三条路径出现')
  await expect(tree.locator('.branch-compare section').last()).not.toContainText(
    '仅在第三条路径出现',
  )
  await accessible(page, '并排比较')
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('仅在第三条路径出现')
  await button(page, '上一分支').last().click()
  await expect(page.getByRole('log', { name: '对话消息' })).not.toContainText('仅在第三条路径出现')
  await expect(page.getByRole('log', { name: '对话消息' })).toContainText('最初的项目目标')
  await page.setViewportSize({ width: 375, height: 814 })
  await button(page, '可视分支树').click()
  await expect(tree).toContainText('项目的另一个方向')
  await accessible(page, '移动分支树')
  await button(page, /删除分支/)
    .last()
    .click()
  await button(page, '确认删除分支').click()
  await expect(tree).toHaveCount(0)
  await button(page, '可视分支树').click()
  await expect(tree).toContainText('2 条路径')
  verify()
})

test('v0.6 · four theme palettes, base font and glass persist, mobile signals offline', async ({
  page,
  context,
}) => {
  const verify = await offline(page)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '外观与动效' }).click()
  for (const [name, theme, canvas] of [
    ['晴空蓝', 'daybreak', 'rgb(233, 244, 255)'],
    ['暗夜星云', 'nebula', 'rgb(18, 17, 37)'],
    ['羊皮纸护眼', 'parchment', 'rgb(246, 239, 221)'],
    ['极客纯黑', 'obsidian', 'rgb(0, 0, 0)'],
  ] as const) {
    await button(page, name).click()
    await expect(page.locator('html')).toHaveAttribute('data-palette', theme)
    await expect(page.locator('html')).toHaveCSS('background-color', canvas)
    await accessible(page, '外观 ' + theme)
  }
  await page.getByRole('slider', { name: '基础字号' }).press('ArrowRight')
  await page.getByRole('slider', { name: '玻璃模糊强度' }).press('ArrowLeft')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'obsidian')
  await expect(page.locator('html')).toHaveCSS('font-size', '14.5px')
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '外观与动效' }).click()
  await expect(page.getByRole('slider', { name: '玻璃模糊强度' })).toHaveAttribute(
    'aria-valuenow',
    '23',
  )
  await page.setViewportSize({ width: 375, height: 820 })
  await navigate(page, 'workbench')
  await expect(page.locator('.chat-main')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(page.locator('.composer')).toHaveCSS('backdrop-filter', /blur\(23px\)/)
  await context.setOffline(true)
  await settleMotion(page)
  await expect(page.locator('.offline-badge')).toBeVisible()
  await context.setOffline(false)
  verify()
})

test('v0.6 · gateway research joins both live routes, retains four usage records and excludes drafts', async ({
  page,
}) => {
  const hold = gate()
  const { calls, errors, external } = await workspace(
    page,
    async (_, index) => {
      if (index === 1 || index === 2) await hold.wait
      return ['研究规划结果', '第一路查证', '第二路查证', '汇总后的最终交付'][index] ?? ''
    },
    { annotations: [{ url_citation: { url: 'https://ref.example/study', title: '研究资料' } }] },
  )
  await button(page, /多智能体工作室/).click()
  const studio = page.getByRole('dialog', { name: '多智能体工作室' })
  await studio.getByLabel('研究或创作任务').fill('研究储能材料')
  await studio.getByLabel('USD 软预算').fill('0.001')
  await studio.locator('.research-stage summary').nth(1).click()
  await button(page, /^资料研究员模型 /).click()
  await button(page, /查看分组 lumen/).click()
  await page
    .locator('.group-options:visible')
    .getByRole('button', { name: /saving/ })
    .click()
  await expect(button(page, '资料研究员模型 lumen')).toBeVisible()
  await button(page, '开始执行').click()
  await expect(page.getByRole('dialog', { name: '确认多阶段预算' })).toContainText('超过软预算')
  expect(calls).toHaveLength(0)
  await button(page, '确认继续执行').click()
  try {
    await expect.poll(() => calls.length).toBe(3)
    await expect(studio.locator('.research-card[data-state=running]')).toHaveCount(2)
    expect(calls.slice(1).some((c) => c.model === 'lumen' && c.group === 'saving')).toBe(true)
    for (const request of calls.slice(1))
      expect(JSON.stringify(request.messages)).toContain('研究规划结果')
  } finally {
    hold.release()
  }
  await expect(studio.getByRole('status')).toContainText('综合结果已保存')
  await expect(studio.locator('.research-total')).toContainText('200 Tokens')
  expect(calls).toHaveLength(4)
  for (const draft of ['第一路查证', '第二路查证'])
    expect(JSON.stringify(calls[3]!.messages)).toContain(draft)
  await expect(studio.locator('.research-card summary').first()).toContainText('引用 1')
  await button(page, '返回对话').click()
  await page.reload()
  const log = page.getByRole('log', { name: '对话消息' })
  await expect(log).toContainText('汇总后的最终交付')
  await expect(log).not.toContainText('第一路查证')
  await expect(page.locator('.spend-bar')).toContainText('200 Tokens')
  expect(errors).toEqual([])
  expect(external).toEqual([])
})

test('v0.6 · smallest portrait keeps large hit targets and a tappable transcript', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const verify = await offline(page)
  await send(page, '屏幕最窄时的消息')
  await expect(page.locator('.studio-trigger')).toHaveCount(3)
  await settleMotion(page)
  const targets = await page
    .locator('.studio-trigger, .workbench-status > .arena-trigger, .spend-bar')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const { width, height, top, left } = node.getBoundingClientRect()
        return {
          width,
          height,
          top,
          hit: node.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
        }
      }),
    )
  expect(new Set(targets.map((t) => t.top)).size).toBe(1)
  for (const target of targets) {
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
    expect(target.hit).toBe(true)
  }
  expect((await page.locator('.chat-canvas').boundingBox())!.height).toBeGreaterThan(100)
  await page.locator('.fork-message').last().click()
  await expect(page.locator('.branch-pager').last()).toContainText('2 / 2')
  verify()
})

test('v0.6 · edited forks can jump to the original prompt and survive deletion of their parent', async ({
  page,
}) => {
  const verify = await offline(page)
  await send(page, '只在原始路径中的提问')
  await button(page, '编辑并重生成').click()
  await page.getByLabel('编辑消息').fill('另一份重写的提问')
  await button(page, '编辑并重生成').click()
  const log = page.getByRole('log', { name: '对话消息' })
  await expect(log).toContainText('另一份重写的提问')
  await expect(log).not.toContainText('只在原始路径中的提问')
  await expect(button(page, '上一分支')).toBeEnabled()
  await button(page, '可视分支树').click()
  const tree = page.getByRole('dialog', { name: '可视分支树' })
  const original = tree.locator('li[data-active=false]')
  await original.locator('.branch-header > button').first().click()
  await original.locator('.branch-path button').first().click()
  await expect(log).toContainText('只在原始路径中的提问')
  await expect(log.locator('[data-message-id][data-found]')).toContainText('只在原始路径中的提问')
  await expect(log.locator('.user-message').first()).toBeFocused()
  await button(page, '下一分支').click()
  await expect(log).toContainText('另一份重写的提问')
  await button(page, '可视分支树').click()
  await original.getByRole('button', { name: /删除分支/ }).click()
  await button(page, '确认删除分支').click()
  await expect(button(page, '返回来源会话')).toHaveCount(0)
  await expect(page.locator('.branch-pager')).toHaveCount(0)
  await expect(log).toContainText('另一份重写的提问')
  await button(page, '可视分支树').click()
  await expect(tree).toContainText('1 条路径')
  verify()
})
