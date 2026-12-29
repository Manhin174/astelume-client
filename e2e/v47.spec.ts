import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { choose } from './controls'
import { navigate, settleMotion } from './navigation'
import { seedLongConversation } from './long-conversation'
import { button, composer, send, start, workspace } from './workspace'
import { largeWorkspace } from './pricing-fixture'

test.use({ serviceWorkers: 'block' })
async function capture(page: Page, name: string) {
  if (process.env.ASTELUME_CAPTURE_V47)
    await page.screenshot({ path: '.work/verification/v47/screens/' + name + '.png' })
}
async function fit(page: Page) {
  await settleMotion(page)
  const overflow = await page
    .locator(
      'html,body,main,.dialog-body,.plaza-compare,.compare-picks,.compare-card,.chat-canvas,.message-flow,.table-frame,.net-plan',
    )
    .evaluateAll((els) =>
      els
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    )
  expect(overflow).toEqual([])
  await expect(
    page.locator('select,input[type=range],input[type=checkbox],input[type=radio]'),
  ).toHaveCount(0)
}
for (const width of [1440, 390]) {
  const height = width === 1440 ? 900 : 844
  test(
    'v4.7 lazy comparison, independent routes, tier price and chat handoff · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const requested: string[] = []
      page.on('request', (req) => {
        if (/\/ModelComparison-.*\.js$/.test(req.url())) requested.push(req.url())
      })
      const ws = await largeWorkspace(page)
      await navigate(page, 'models')
      const pick = (id: string) =>
        page.getByRole('checkbox', { name: '加入对比 ' + id, exact: true })
      const bar = page.getByRole('region', { name: '模型对比栏' })
      await pick('atlas').click()
      await button(page, '表格视图').click()
      await expect(pick('atlas')).toBeChecked()
      await pick('claude-fable-5-pro').click()
      await pick('grok-imagine-video-draft').click()
      await expect(pick('gemini-4-carbon')).toBeDisabled()
      await expect(bar).toBeInViewport({ ratio: 1 })
      expect(
        await bar.evaluate((el) => {
          const top = el.getBoundingClientRect().top
          return [...document.querySelectorAll('.opt-toast')].every(
            (t) => t.getBoundingClientRect().bottom <= top,
          )
        }),
      ).toBe(true)
      expect((await bar.boundingBox())!.y).toBeGreaterThan(height * 0.55)
      await fit(page)
      await capture(page, 'compare-bar-' + width)
      expect(requested).toHaveLength(0)
      await button(page, '并排对比').click()
      const drawer = page.getByRole('dialog', { name: '模型对比' })
      await expect(drawer).toHaveClass(/dialog-drawer/)
      expect(requested).toHaveLength(1)
      const cards = drawer.locator('.compare-card')
      await expect(cards).toHaveCount(3)
      const x = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))
      expect(new Set(x).size).toBe(width === 390 ? 1 : 3)
      if (width === 1440) {
        const y = await cards.evaluateAll((els) =>
          els.map(
            (el) => el.querySelector('dl > div:nth-child(3) dt')!.getBoundingClientRect().top,
          ),
        )
        expect(Math.max(...y) - Math.min(...y)).toBeLessThanOrEqual(1)
        for (const card of await cards.all())
          await expect(card.locator('dl > div:nth-child(3) dt')).toContainText('输入')
      }
      const card = cards.first()
      await expect(card).toContainText('1.1M')
      await expect(card).toContainText('OpenAI')
      await expect(card).toContainText('动态分层')
      const cost = card.locator('.compare-cost strong')
      await expect(cost).toHaveText('$0.009')
      await expect(cards.last().locator('.compare-cost strong')).toHaveText('$0.2')
      await expect(drawer.getByLabel('输入 Token')).toHaveValue('10000')
      await expect(drawer.getByLabel('输出 Token')).toHaveValue('2000')
      await choose(card.getByRole('combobox'), 'base')
      await expect(cost).toHaveText('$0.036')
      await drawer.getByLabel('输入 Token').fill('300000')
      await expect(cost).toHaveText('$1.224')
      await expect(card.locator('dl')).toContainText('$0.4')
      await expect(card.locator('dl')).toContainText('$5')
      await expect(cards.last().locator('.compare-cost strong')).toHaveText('$0.2')
      await fit(page)
      await capture(page, 'compare-drawer-' + width)
      await button(page, '恢复默认').click()
      await expect(cost).toHaveText('$0.036')
      await card.getByRole('button', { name: '选用该模型开聊' }).click()
      await expect(button(page, '选择模型 atlas')).toBeVisible()
      await expect(button(page, /^分组 base/)).toBeVisible()
      expect(ws.calls).toEqual([])
      expect(ws.external).toEqual([])
      expect(ws.errors).toEqual([])
    },
  )
  test(
    'v4.7 TSV clipboard and BOM CSV handle all cell prefixes, quotes, rich text and multiple tables · ' +
      width,
    async ({ page, context }) => {
      await page.setViewportSize({ width, height })
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      const ws = await workspace(page, () =>
        [
          '| 项目 | 结果 |',
          '| --- | --- |',
          '|**中文**|=1+1|',
          '|+1|-2|',
          '|@func|&#9;tab|',
          '|&#13;cr|a,"b"|',
          '|$x^2$|[链接](javascript:alert)|',
          '',
          '| B |',
          '|---|',
          '|第二张|',
          '',
          '- [x] 本地任务',
          '',
          '[非法](data:text/html,bad) ![图片](https://outside.invalid/pixel)',
        ].join('\n'),
      )
      await send(page, '生成两张本地表格')
      await expect(page.locator('.table-frame')).toHaveCount(2)
      await expect(page.locator('.markdown .katex annotation')).toHaveText('x^2')
      await expect(page.locator('.markdown a,.markdown img')).toHaveCount(0)
      await page.locator('.table-frame').first().scrollIntoViewIfNeeded()
      await capture(page, 'table-' + width)
      await button(page, '复制 TSV').first().click()
      // The Windows system clipboard translates LF into CRLF.
      const clipboard = () =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
      await expect
        .poll(clipboard)
        .toBe("项目\t结果\n中文\t'=1+1\n'+1\t'-2\n'@func\t' tab\n' cr\ta,\"b\"\nx^2\t链接")
      const download = page.waitForEvent('download')
      await button(page, '下载 CSV').first().click()
      const file = await download
      expect(file.suggestedFilename()).toBe('astelume-table.csv')
      const bytes = await readFile(await file.path())
      expect([...bytes.subarray(0, 3)]).toEqual([239, 187, 191])
      expect(bytes.toString('utf8')).toBe(
        '\ufeff"项目","结果"\r\n"中文","\'=1+1"\r\n"\'+1","\'-2"\r\n"\'@func","\'\ttab"\r\n"\'\rcr","a,""b"""\r\n"x^2","链接"',
      )
      await button(page, '复制 TSV').last().click()
      await expect.poll(clipboard).toBe('B\n第二张')
      await fit(page)
      expect(ws.external).toEqual([])
      expect(ws.errors).toEqual([])
    },
  )
  test(
    'v4.7 large conversation defers historic answers, preserves navigation and full exports · ' +
      width,
    async ({ page }) => {
      test.setTimeout(60_000)
      await page.setViewportSize({ width, height })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await start(page)
      await page.evaluate(seedLongConversation, 72)
      await page.reload()
      const log = page.getByRole('log', { name: '对话消息' })
      await expect(log.locator('[data-message-id]')).toHaveCount(24)
      await expect(log.locator('[data-message-id="row-143"] .katex')).toHaveCount(2)
      await button(page, '全部展开').click()
      await expect(log.locator('[data-message-id]')).toHaveCount(144)
      expect(await log.locator('.history-preview').count()).toBeGreaterThan(36)
      const field = composer(page)
      const fieldHeight = () => field.evaluate((el) => el.clientHeight)
      const collapsed = await fieldHeight()
      await field.fill('第一行\n第二行\n第三行\n第四行\n第五行\n第六行')
      expect(await fieldHeight()).toBeGreaterThan(collapsed)
      expect(await fieldHeight()).toBeLessThanOrEqual(width === 390 ? 106 : 150)
      await field.fill('')
      expect(await fieldHeight()).toBe(collapsed)
      await field.pressSequentially('123456abcdef')
      if (await page.evaluate(() => CSS.supports('field-sizing: content')))
        expect(await field.evaluate((el) => el.style.height)).toBe('')
      await expect(composer(page)).toHaveValue('123456abcdef')
      await page.keyboard.press('Control+f')
      await page.getByLabel('会话关键词').fill('实验结论 003')
      const matched = log.locator('.located-message')
      await expect(matched.locator('strong').filter({ hasText: '实验结论 003' })).toBeInViewport()
      await expect(button(page, '滚动到底部')).toBeVisible()
      expect((await button(page, '滚动到底部').boundingBox())!.x).toBeGreaterThan(width * 0.65)
      await expect
        .poll(() => page.evaluate(() => CSS.highlights.get('astelume-current')?.size))
        .toBe(1)
      await capture(page, 'long-search-' + width)
      await page.keyboard.press('Escape')
      await button(page, '对话大纲').click()
      await page.getByRole('complementary', { name: '对话大纲' }).getByText('实验问题 042').click()
      await expect(matched.locator('.user-text')).toBeInViewport()
      await button(page, '滚动到底部').click()
      await expect(log.locator('[data-message-id="row-143"] .answer-actions')).toBeInViewport()
      await expect(composer(page)).toHaveValue('123456abcdef')
      await fit(page)
      if (width === 1440) {
        await page.reload()
        await expect(log.locator('[data-message-id]')).toHaveCount(24)
        await page.keyboard.press('Control+k')
        await button(page, '全库搜索').click()
        await page.getByLabel('搜索消息正文').fill('实验结论 002')
        await page.locator('.library-results > button').first().click()
        await expect(
          log.locator('.answer[data-found] strong').filter({ hasText: '实验结论 002' }),
        ).toBeInViewport()
        for (const format of ['Markdown', 'JSON']) {
          await button(page, '管理会话 长会话压测').click()
          const download = page.waitForEvent('download')
          await button(page, '导出单会话 ' + format).click()
          const text = await readFile(await (await download).path(), 'utf8')
          for (const label of ['001', '036', '072']) expect(text).toContain('实验结论 ' + label)
        }
      }
      expect(errors).toEqual([])
    },
  )
}
