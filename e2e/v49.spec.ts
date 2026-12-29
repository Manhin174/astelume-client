import { test, expect, type Page } from '@playwright/test'
import { choose } from './controls'
import { navigate, settleMotion } from './navigation'
import { largeWorkspace } from './pricing-fixture'
import { accessible, button, composer, send, start, workspace } from './workspace'

test.use({ serviceWorkers: 'block' })
const enter = (page: Page) => button(page, '多模型并行竞技（2–3 路）')
const winner = '设为胜出并继续主对话'
const lanes = (page: Page) => page.locator('.arena-lane')
const roster = (page: Page) => page.getByRole('group', { name: '并行竞技模型与分组' })
const telemetry = (page: Page) => page.getByRole('dialog', { name: '会话用量与费用' })

async function check(page: Page, label: string) {
  await settleMotion(page)
  const nodes = page.locator(
    'html,body,main,.chat-canvas,.chat-main,.message-flow,.workbench-status,.arena-roster,.arena-route,.arena-tabs,.arena-lane,.compared,.arena-heading,.arena-badges,.arena-reference,.telemetry-popover,.budget-form,.budget-progress,.composer',
  )
  expect(
    await nodes.evaluateAll((els) =>
      els
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    ),
    label,
  ).toEqual([])
  await expect(
    page.locator('select,input[type=range],input[type=checkbox],input[type=radio]'),
  ).toHaveCount(0)
  if (process.env.ASTELUME_CAPTURE_V49) {
    await page.mouse.move(1, 1)
    await page.locator('.opt-toast').last().waitFor({ state: 'hidden' })
    await page.screenshot({
      path: '.work/verification/v49/screens/' + label + '-' + page.viewportSize()!.width + '.png',
    })
  }
}

async function setGroup(page: Page, index: number, name: string) {
  const route = roster(page).locator('.arena-route').nth(index)
  await route.locator('.group-capsule').click()
  await page
    .locator('.quick-group:visible')
    .getByRole('button', { name: new RegExp(name) })
    .click()
  await expect(route.locator('.group-capsule')).toContainText(name)
}

type Call = {
  model: string
  group: string
  messages: { role: string; content: string }[]
  aborted: boolean
}
type Source = Window & { fixture: { calls: Call[]; finish: (index: number) => void } }

// A response stream is deliberately left open between frames. The app still
// builds the request, dispatches through its web transport and decodes real SSE.
async function streams(page: Page) {
  const state = await workspace(page, () => {
    throw Error('Inference must use the local stream')
  })
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    const calls: Call[] = []
    const finish: (() => void)[] = []
    ;(window as unknown as Source).fixture = { calls, finish: (i) => finish[i]!() }
    window.fetch = async (resource, init) => {
      const url = String(resource)
      if (url !== 'https://workbench.test/v1/chat/completions') return native(resource, init)
      const { model, messages } = JSON.parse(String(init?.body))
      const call: Call = {
        model,
        group: new Headers(init?.headers).get('x-astelume-group') ?? 'auto',
        messages,
        aborted: false,
      }
      calls.push(call)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (frame: unknown) =>
            controller.enqueue(
              new TextEncoder().encode(
                'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n\n',
              ),
            )
          const stop = () => {
            call.aborted = true
            controller.error(new DOMException('Stopped', 'AbortError'))
          }
          init?.signal?.addEventListener('abort', stop, { once: true })
          send({ choices: [{ delta: { reasoning_content: '思考片段' } }] })
          send({ choices: [{ delta: { content: '候选正文 ' + model } }] })
          finish.push(() => {
            if (call.aborted) return
            init?.signal?.removeEventListener('abort', stop)
            send({ choices: [{ delta: { content: ' · **第二段**' } }] })
            send({
              choices: [],
              usage: {
                prompt_tokens: 100,
                completion_tokens: 20,
                total_tokens: 120,
                prompt_tokens_details: { cached_tokens: 60 },
              },
            })
            send('[DONE]')
            controller.close()
          })
        },
      })
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
    }
  })
  return {
    state,
    calls: () => page.evaluate(() => (window as unknown as Source).fixture.calls),
    finish: (...indexes: number[]) =>
      page.evaluate((indices) => {
        const { fixture } = window as unknown as Source
        indices.forEach((i) => fixture.finish(i))
      }, indexes),
  }
}

for (const width of [1440, 390]) {
  const viewport = { width, height: width === 390 ? 844 : 900 }
  test(
    'v0.4.6 lazy three-way demo, tab navigation and a retained winner · ' + width,
    async ({ page }) => {
      await page.setViewportSize(viewport)
      const lazy: string[] = []
      const remote: string[] = []
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (/\/(LiveArena|TelemetryPopover)-.*\.js$/.test(url.pathname)) lazy.push(url.pathname)
        if (request.method() === 'POST') remote.push(url.pathname)
      })
      await start(page)
      await check(page, 'welcome')
      await expect(page.locator('.prism-mark')).toBeInViewport({ ratio: 1 })
      await expect(page.locator('.starter-grid')).toBeInViewport({ ratio: 1 })
      await expect
        .poll(() =>
          page.locator('.chat-canvas').evaluate((el) => el.scrollHeight - el.clientHeight),
        )
        .toBe(0)
      expect(lazy).toEqual([])
      await composer(page).fill('保留草稿，比较实现细节')
      await enter(page).click()
      await expect(roster(page).locator('.arena-route')).toHaveCount(2)
      await expect(composer(page)).toHaveValue('保留草稿，比较实现细节')
      expect(lazy).toHaveLength(1)
      expect(lazy[0]).toContain('/LiveArena-')
      await button(page, '添加第三路').click()
      await expect(roster(page).locator('.arena-route')).toHaveCount(3)
      await check(page, 'demo-roster')
      await button(page, '发送消息').click()
      await expect(lanes(page).locator('.stream-caret')).toHaveCount(3)
      await expect(lanes(page).locator('.arena-heading [data-state=complete]')).toHaveCount(3)
      await expect(lanes(page).locator('.markdown')).toHaveCount(3)
      if (width === 390) {
        const tabs = page.getByRole('tablist', { name: '切换竞技候选' }).getByRole('tab')
        await expect(tabs).toHaveCount(3)
        await expect(lanes(page).first()).toBeVisible()
        await tabs.first().press('ArrowLeft')
        await expect(tabs.last()).toHaveAttribute('aria-selected', 'true')
        await expect(lanes(page).last()).toBeVisible()
        await tabs.nth(1).click()
        await expect(page.getByRole('tabpanel')).toHaveCount(1)
        await expect(lanes(page).first()).toBeHidden()
      } else {
        const rects = await lanes(page).evaluateAll((els) =>
          els.map((el) => el.getBoundingClientRect().toJSON()),
        )
        expect(new Set(rects.map((r) => r.x)).size).toBe(3)
        expect(new Set(rects.map((r) => r.y)).size).toBe(1)
        expect(rects.every((r) => r.width > 230)).toBe(true)
      }
      const middle = lanes(page).nth(1)
      const body = await middle.locator('.markdown').textContent()
      await expect(middle.locator('.arena-badges')).toContainText(
        /\d+ ms.*\d+\.\d tok\/s.*\d+\.\d\d s/,
      )
      await expect(middle.locator('.arena-badges')).toContainText(/[¥$]/)
      await check(page, 'demo-columns')
      await accessible(page, '本地演示竞技')
      await middle.getByRole('button', { name: winner }).click()
      await expect(enter(page)).toBeVisible()
      await expect(page.locator('.answer.adopted .markdown')).toHaveText(body!)
      const refs = page.locator('details.arena-references')
      await expect(refs).not.toHaveAttribute('open', '')
      await expect(refs.locator(':scope > summary')).toContainText('2 条参考')
      await page.reload()
      await expect(page.locator('.answer.adopted .markdown')).toHaveText(body!)
      await refs.locator(':scope > summary').click()
      await expect(refs.locator('.arena-reference .markdown')).toHaveCount(2)
      await check(page, 'demo-references')
      await refs.locator(':scope > summary').click()
      await page.locator('.spend-bar').click()
      await expect(telemetry(page)).toBeVisible()
      expect(lazy.filter((l) => l.includes('TelemetryPopover'))).toHaveLength(1)
      await expect(telemetry(page).locator('.telemetry-models li')).toHaveCount(3)
      await expect(telemetry(page)).toContainText('本地演示')
      await expect(telemetry(page).getByRole('link')).toHaveAttribute(
        'href',
        'https://astelume.cc.cd/account/wallet/',
      )
      await check(page, 'demo-telemetry')
      await accessible(page, '会话费用明细')
      await page.keyboard.press('Escape')
      await expect(telemetry(page)).toBeHidden()
      await expect(page.locator('.spend-bar')).toBeFocused()
      expect(remote).toEqual([])
    },
  )

  test(
    'v0.4.6 continuous stream, per-group cache prices, dismissible budget and single follow-up · ' +
      width,
    async ({ page }) => {
      await page.setViewportSize(viewport)
      const stream = await streams(page)
      await navigate(page, 'settings')
      await page.getByRole('tab', { name: '对话、语音与预算' }).click()
      const session = page.getByLabel('单会话软预算（美元）')
      await expect(session).toHaveValue('0')
      await session.fill('0.0014')
      await page.getByLabel('每日软预算（美元）').fill('0.001')
      await button(page, '保存预算').click()
      await expect(page.getByText('费用与上下文提醒已保存')).toBeVisible()
      await check(page, 'budget-settings')
      await navigate(page, 'workbench')
      await enter(page).click()
      await setGroup(page, 0, 'base')
      await setGroup(page, 1, 'saving')
      await composer(page).fill('同一条提示')
      await button(page, '发送消息').click()
      await expect(lanes(page).locator('.stream-text')).toHaveCount(2)
      await expect(lanes(page).locator('.stream-caret')).toHaveCount(2)
      const first = await stream.calls()
      expect(first).toHaveLength(2)
      expect(first.map((c) => [c.model, c.group]).sort()).toEqual([
        ['atlas', 'base'],
        ['lumen', 'saving'],
      ])
      expect(first[0]!.messages.at(-1)?.content).toBe('同一条提示')
      expect(first[1]!.messages).toEqual(first[0]!.messages)
      await expect(page.locator('.spend-bar')).toContainText('≈')
      await expect(lanes(page).first().locator('.arena-badges')).toContainText(/ms.*tok\/s.*\$/)
      await check(page, 'streaming')
      await stream.finish(0, 1)
      await expect(lanes(page).first().locator('.arena-badges')).toContainText('$0.00112')
      await expect(lanes(page).last().locator('.arena-badges')).toContainText('$0.00028')
      const warning = page.locator('.budget-progress')
      await expect(warning).toContainText('本会话预算 $0.0014 已达 100%')
      await expect(warning).toContainText('今日预算 $0.001 已达 100%')
      await expect(page.locator('.spend-bar')).toContainText('240 Tokens')
      await check(page, 'budget')
      await page.locator('.spend-bar').click()
      const panel = telemetry(page)
      await expect(panel.locator('.telemetry-tokens dd')).toHaveText(['200', '40', '120', '—'])
      await expect(panel.locator('.telemetry-periods dd')).toHaveText(['$0.0014', '$0.0014'])
      await expect(panel.locator('.telemetry-models li b')).toHaveText(['$0.00112', '$0.00028'])
      await check(page, 'live-telemetry')
      await button(page, '关闭费用明细').click()
      await button(page, '忽略预算提醒').click()
      await expect(warning).toBeHidden()
      if (width === 390) await page.getByRole('tab', { name: /lumen/ }).click()
      await lanes(page).last().getByRole('button', { name: winner }).click()
      await expect(page.locator('.answer.adopted .markdown')).toContainText(
        '候选正文 lumen · 第二段',
      )
      await expect(page.locator('.composer .group-capsule')).toContainText('saving')
      await composer(page).fill('接着说')
      await button(page, '发送消息').click()
      await expect.poll(async () => (await stream.calls()).length).toBe(3)
      const next = (await stream.calls())[2]!
      expect(next).toMatchObject({ model: 'lumen', group: 'saving' })
      expect(next.messages.filter((m) => m.role === 'assistant')).toEqual([
        { role: 'assistant', content: '候选正文 lumen · **第二段**' },
      ])
      expect(JSON.stringify(next.messages)).not.toContain('思考片段')
      await stream.finish(2)
      await expect(page.locator('.spend-bar')).toContainText('360 Tokens')
      await expect(warning).toBeHidden()
      await check(page, 'continued')
      expect(stream.state.errors).toEqual([])
      expect(stream.state.external).toEqual([])
    },
  )

  test(
    'v0.4.6 comparison drawer carries the draft, selected models and groups without dispatch · ' +
      width,
    async ({ page }) => {
      await page.setViewportSize(viewport)
      const ws = await largeWorkspace(page)
      await composer(page).fill('保留在工作台中的草稿')
      await navigate(page, 'models')
      for (const id of ['atlas', 'claude-fable-5-pro'])
        await page.getByRole('checkbox', { name: '加入对比 ' + id, exact: true }).click()
      await button(page, '并排对比').click()
      const cards = page.locator('.compare-card')
      await choose(cards.first().getByRole('combobox'), 'base')
      await choose(cards.last().getByRole('combobox'), 'saving')
      await button(page, '启动并行竞技 · 2 路').click()
      await expect(roster(page).locator('.model-capsule')).toHaveText([
        /atlas/,
        /claude-fable-5-pro/,
      ])
      await expect(roster(page).locator('.group-capsule')).toHaveText([/base/, /saving/])
      await expect(composer(page)).toHaveValue('保留在工作台中的草稿')
      expect(ws.calls).toHaveLength(0)
      await check(page, 'plaza-handoff')
      await send(page)
      await expect(lanes(page).locator('.markdown')).toHaveCount(2)
      expect(ws.calls.find((c) => c.model === 'atlas')).toMatchObject({
        group: 'base',
        path: '/v1/chat/completions',
      })
      expect(ws.calls.find((c) => c.model === 'claude-fable-5-pro')).toMatchObject({
        group: 'saving',
        path: '/v1/messages',
      })
      expect(ws.external).toEqual([])
      expect(ws.errors).toEqual([])
    },
  )
}

test('v0.4.6 stopping one lane never aborts peers, early win retains partial streams and stop-all cancels every pending call', async ({
  page,
}) => {
  const stream = await streams(page)
  await enter(page).click()
  await button(page, '添加第三路').click()
  await composer(page).fill('独立取消')
  await button(page, '发送消息').click()
  await expect(lanes(page).locator('.stream-text')).toHaveCount(3)
  await button(page, '停止候选 A').click()
  await expect(lanes(page).first().locator('.arena-heading')).toContainText('已停止')
  await expect(lanes(page).locator('.stream-caret')).toHaveCount(2)
  const first = await stream.calls()
  expect(first.filter((c) => c.aborted).map((c) => c.model)).toEqual(['atlas'])
  await stream.finish(first.findIndex((c) => c.model === 'lumen'))
  await lanes(page).nth(1).getByRole('button', { name: winner }).click()
  await expect(page.locator('.answer.adopted .markdown')).toContainText('候选正文 lumen')
  expect(
    (await stream.calls())
      .filter((c) => c.aborted)
      .map((c) => c.model)
      .sort(),
  ).toEqual(['atlas', 'zenith'])
  await page.locator('.arena-references summary').click()
  await expect(page.locator('.arena-reference .markdown')).toHaveText([
    '候选正文 atlas',
    '候选正文 zenith',
  ])
  await enter(page).click()
  await composer(page).fill('全部取消')
  await button(page, '发送消息').click()
  await expect(lanes(page).locator('.stream-text')).toHaveCount(2)
  await button(page, '全部停止').click()
  await expect(lanes(page).locator('[data-state=stopped]')).toHaveCount(2)
  await expect(button(page, '发送消息')).toBeVisible()
  expect((await stream.calls()).slice(3).map((c) => c.aborted)).toEqual([true, true])
  expect(stream.state.errors).toEqual([])
})

test('v0.4.6 a failed reference can be retried and found without changing the winning route', async ({
  page,
}) => {
  let attempts = 0
  const ws = await workspace(page, (req) => {
    if (req.model === 'atlas') return attempts++ === 0 ? '' : '重新补齐的参考'
    return '继续使用的主回答'
  })
  await enter(page).click()
  await setGroup(page, 0, 'base')
  await setGroup(page, 1, 'saving')
  await send(page, '失败隔离')
  await expect(lanes(page).first().locator('.failover')).toContainText('网关服务异常')
  await lanes(page).last().getByRole('button', { name: winner }).click()
  const refs = page.locator('.arena-references')
  await refs.locator(':scope > summary').click()
  await refs.getByRole('button', { name: /切换下一可用分组并重试/ }).click()
  await expect(refs.locator('.markdown')).toContainText('重新补齐的参考')
  expect(ws.calls).toHaveLength(3)
  expect(ws.calls[2]).toMatchObject({ model: 'atlas', group: 'saving' })
  await expect(page.locator('.composer .model-capsule')).toHaveText('lumen')
  await refs.locator(':scope > summary').click()
  await send(page, '继续主线')
  await expect(page.locator('.answer .markdown').last()).toContainText('继续使用的主回答')
  expect(ws.calls[3]).toMatchObject({ model: 'lumen', group: 'saving' })
  expect(JSON.stringify(ws.calls[3]?.messages)).not.toContain('重新补齐')
  await page.keyboard.press('Control+f')
  await page.getByLabel('会话关键词').fill('重新补齐')
  await expect(refs.locator('.located-message .markdown')).toContainText('重新补齐的参考')
  await expect(refs.locator('.located-message .markdown')).toBeInViewport()
  await page.keyboard.press('Escape')
  await refs.getByRole('button', { name: '改设此路胜出' }).click()
  await expect(page.locator('.answer.adopted .markdown')).toContainText('重新补齐的参考')
  expect(ws.calls).toHaveLength(4)
  expect(ws.errors).toEqual([])
})

test('v0.4.6 mobile dark CNY soft limits remain local and can be ignored for the next message', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('astelume.theme', 'dark'))
  await start(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await page.getByLabel('每日软预算（人民币）').fill('0.000001')
  await page.getByLabel('单会话软预算（人民币）').fill('0.000001')
  await page.getByLabel('单会话软预算（美元）').fill('0.000001')
  await button(page, '保存预算').click()
  await navigate(page, 'workbench')
  await enter(page).click()
  await send(page, '深色竞技')
  const warning = page.locator('.budget-progress')
  await expect(warning.locator('strong')).toHaveCount(2)
  await expect(warning).not.toContainText('$')
  await expect(lanes(page).first().locator('.markdown')).toBeInViewport()
  await accessible(page, '深色竞技与软预算')
  await check(page, 'dark-guard')
  await page.locator('.spend-bar').click()
  await expect(telemetry(page).getByRole('progressbar')).toHaveCount(3)
  await accessible(page, '深色遥测')
  await check(page, 'dark-wallet')
  await page.keyboard.press('Escape')
  await button(page, '忽略预算提醒').click()
  await lanes(page).first().getByRole('button', { name: winner }).click()
  await send(page, '继续发送')
  await expect(page.locator('.answer .markdown')).toHaveCount(2)
  await expect(warning).toBeHidden()
  await page.reload()
  await expect(warning.locator('strong')).toHaveCount(2)
  await page.locator('.spend-bar').click()
  await expect(telemetry(page).locator('.telemetry-periods dd')).toHaveText([/¥/, /¥/])
})

test('a late Arena import reveals the first response below the budget warnings', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() =>
    localStorage.setItem(
      'astelume.options.v1',
      JSON.stringify({
        dailyBudgetCny: 0.000001,
        sessionBudgetCny: 0.000001,
        sessionBudget: 0.000001,
      }),
    ),
  )
  let release!: () => void
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/assets/Message-*.js', async (route) => {
    await barrier
    await route.continue()
  })
  try {
    await start(page)
    await enter(page).click()
    await send(page, '延迟装入对比面板')
    await expect(page.locator('.budget-progress strong')).toHaveCount(2)
    await expect(lanes(page)).toHaveCount(0)
  } finally {
    release()
  }
  await expect(lanes(page).first().locator('.markdown')).toBeInViewport()
  await expect(roster(page)).toBeHidden()
  await button(page, '2 路竞技').click()
  await expect(roster(page)).toBeVisible()
})

test('scrolling back to the question cancels Arena auto-follow during streaming', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const stream = await streams(page)
  await enter(page).click()
  await expect(roster(page)).toBeVisible()
  await composer(page).fill('请保留我正在阅读的问题位置。'.repeat(100))
  await button(page, '发送消息').click()
  await expect(lanes(page).locator('.stream-caret')).toHaveCount(2)
  const canvas = page.locator('.chat-canvas')
  const top = () => canvas.evaluate((el) => el.scrollTop)
  await expect.poll(top).toBeGreaterThan(0)
  await canvas.hover()
  await page.mouse.wheel(0, -4000)
  await expect.poll(top).toBe(0)
  await stream.finish(0, 1)
  await expect(lanes(page).first().locator('.markdown')).toContainText('第二段')
  await expect.poll(top).toBe(0)
  await expect(button(page, '滚动到底部')).toBeVisible()
})

test.describe('prepared offline shell', () => {
  test.use({ serviceWorkers: 'allow' })
  test('v0.4.6 offline renderers include Arena and telemetry without fetching inference software on startup', async ({
    page,
    context,
  }) => {
    test.setTimeout(60000)
    await start(page)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller)
    const cached = () =>
      page.evaluate(async () => {
        const cache = await caches.open(
          (await caches.keys()).find((key) => key.startsWith('astelume-ui-'))!,
        )
        return (await cache.keys()).map((request) => new URL(request.url).pathname)
      })
    const cold = await cached()
    expect(
      cold.some((p) =>
        /\/(LiveArena|TelemetryPopover|stream-response|runner|audio|GroupOptions)-/.test(p),
      ),
    ).toBe(false)
    const prepared = await page.evaluate(async () => {
      const channel = new MessageChannel()
      const result = new Promise<boolean>((resolve) => {
        channel.port1.onmessage = (e) => resolve(e.data.ok)
      })
      navigator.serviceWorker.controller!.postMessage('astelume:prepare-renderers', [channel.port2])
      return await result
    })
    expect(prepared).toBe(true)
    const warm = await cached()
    for (const name of ['LiveArena', 'TelemetryPopover', 'GroupOptions'])
      expect(warm.some((p) => p.startsWith('/assets/' + name + '-') && p.endsWith('.js'))).toBe(
        true,
      )
    expect(
      warm.some(
        (p) => /^\/(api|v1|astelume)\//.test(p) || /\/(stream-response|audio|runner)-/.test(p),
      ),
    ).toBe(false)
    await context.setOffline(true)
    await page.reload()
    await enter(page).click()
    await send(page, '离线本地对比')
    await expect(lanes(page).locator('.markdown')).toHaveCount(2)
    await lanes(page).first().getByRole('button', { name: winner }).click()
    await expect(page.locator('.answer.adopted')).toBeVisible()
    await page.locator('.spend-bar').click()
    await expect(telemetry(page).locator('.telemetry-models li')).toHaveCount(2)
  })
})
