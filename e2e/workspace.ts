import { expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { settleMotion } from './navigation'

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
export const composer = (page: Page) => page.getByLabel('消息输入框')
export const welcome = (page: Page) => page.getByRole('heading', { name: '你好，今天想探索什么？' })
export async function start(page: Page) {
  await page.goto('/')
  await expect(welcome(page)).toBeVisible()
}
export async function send(page: Page, prompt?: string) {
  if (prompt !== undefined) await composer(page).fill(prompt)
  await button(page, '发送消息').click()
  await expect(button(page, '发送消息')).toBeVisible({ timeout: 12_000 })
}
export async function selectMode(page: Page, name: '多模型 Arena' | '单对话' | '多 Agent 流水线') {
  await button(page, /^协作模式/).click()
  await button(page, name).click()
}
export async function accessible(page: Page, state: string) {
  await settleMotion(page)
  const violations = (
    await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
  ).violations
  expect
    .soft(
      violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
      state,
    )
    .toEqual([])
  const overflow = await page
    .locator(
      'html,main,.chat-main,.chat-canvas,.composer,.message-flow,.split-inner,.dialog-body,.model-studio,.artifact-content',
    )
    .evaluateAll((els) =>
      els
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    )
  expect.soft(overflow, state).toEqual([])
  const arrows = await page.locator('button.opt-select:visible').evaluateAll((list) =>
    list
      .filter((item) => {
        const css = getComputedStyle(item)
        const icons = item.querySelectorAll(':scope > svg.opt-chevron')
        return (
          css.appearance !== 'none' ||
          css.backgroundImage !== 'none' ||
          icons.length !== 1 ||
          getComputedStyle(icons[0]!).pointerEvents !== 'none'
        )
      })
      .map((el) => el.getAttribute('aria-label')),
  )
  expect.soft(arrows, state).toEqual([])
}
export type Inference = {
  group: string
  path: string
  model: string
  messages: { role: string; content: unknown }[]
  system?: string
  body: Record<string, unknown>
}
export function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}
export const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

// The only upstream permitted in these tests is an intercepted fixture.
// Other origins never reach the network, including attempted iframe traffic.
export async function workspace(
  page: Page,
  response: (req: Inference, i: number) => string | Promise<string>,
  fixture?: {
    contextWindow?: number
    web_search?: boolean
    failures?: number[]
    annotations?: unknown[]
    partialTimeoutAt?: number
  },
) {
  const origin = 'https://workbench.test'
  const calls: Inference[] = []
  const external: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.context().route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === 'http://127.0.0.1:4178' && !/^\/(?:api|v1|astelume)\//.test(url.pathname))
      return route.continue()
    if (url.origin !== origin) {
      external.push(url.origin)
      return route.abort()
    }
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers':
        'authorization,x-api-key,anthropic-version,content-type,accept,x-astelume-group',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = url.pathname
    const json = (data: unknown) => route.fulfill({ headers, json: data })
    if (path === '/api/status')
      return json({
        data: { price: 1, quota_per_unit: 500000, usd_exchange_rate: 1, display_in_currency: true },
      })
    if (path === '/api/pricing')
      return json({
        group_ratio: { base: 1, saving: 0.25 },
        usable_group: { base: '标准', saving: '节省费用' },
        data: ['atlas', 'lumen', 'zenith', 'prism'].map((model_name, i) => ({
          model_name,
          context_length: fixture?.contextWindow,
          web_search: fixture?.web_search,
          vendor_name: ['OpenAI', 'Anthropic', 'Google', 'DeepSeek'][i],
          tags: i === 0 ? '推理' : '视觉,推理,长上下文',
          supported_endpoint_types: ['openai', 'openai-response', 'anthropic'],
          quota_type: 0,
          model_ratio: 5,
          completion_ratio: 3,
          cache_ratio: 0.2,
          enable_groups: ['base', 'saving'],
        })),
      })
    if (path.endsWith('/service-status.json'))
      return json({ status: 'healthy', checkedAt: new Date().toISOString() })
    if (!['/v1/chat/completions', '/v1/responses', '/v1/messages'].includes(path)) {
      errors.push('unexpected path ' + path)
      return route.abort()
    }
    const body = request.postDataJSON()
    const call: Inference = {
      body,
      path,
      model: body.model,
      group: request.headers()['x-astelume-group'] ?? 'auto',
      system:
        body.system ??
        body.instructions ??
        body.messages?.find((m: { role: string }) => m.role === 'system')?.content,
      messages: body.messages ?? body.input,
    }
    const index = calls.push(call) - 1
    const result = await response(call, index)
    if (!result || fixture?.failures?.[index])
      return route.fulfill({
        status: fixture?.failures?.[index] || 502,
        headers,
        json: { error: { message: 'fixture failure' } },
      })
    const events =
      path === '/v1/messages'
        ? [
            { type: 'message_start', message: { usage: { input_tokens: 30, output_tokens: 0 } } },
            { type: 'content_block_delta', delta: { type: 'text_delta', text: result } },
            { type: 'message_delta', usage: { output_tokens: 20 } },
            { type: 'message_stop' },
          ]
        : path === '/v1/responses'
          ? [
              { type: 'response.output_text.delta', delta: result },
              {
                type: 'response.completed',
                response: { usage: { input_tokens: 30, output_tokens: 20 } },
              },
            ]
          : [
              { choices: [{ delta: { reasoning_content: '本地测试思考' } }] },
              { choices: [{ delta: { content: result, annotations: fixture?.annotations } }] },
              {
                choices: [],
                usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
              },
              '[DONE]',
            ]
    return route.fulfill({
      headers,
      contentType: 'text/event-stream',
      body: (fixture?.partialTimeoutAt === index
        ? [...events.slice(0, -1), { type: 'error', error: { type: 'timeout_error' } }]
        : events
      )
        .map((e) => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n')
        .join(''),
    })
  })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin)
  await page.getByLabel('推理密钥 · API Key').fill('fixture-inference')
  await button(page, '保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await button(page, 'AI 对话工作台').click()
  await expect(button(page, '选择模型 atlas')).toBeVisible()
  await expect(welcome(page)).toBeVisible()
  return { calls, external, errors }
}
