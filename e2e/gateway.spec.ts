import { expect, test } from '@playwright/test'

// Every request to this host is fulfilled within the browser test.
// An arbitrary key is safe because there is no upstream server.
test.use({ serviceWorkers: 'block' })
test('gateway profile persists, all three protocols stream, removing the key restores demo', async ({
  page,
  context,
}) => {
  const origin = 'https://gateway.test'
  const key = 'test-inference-placeholder'
  const paths: string[] = []
  const endpointInputs: unknown[][] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    expect(url.origin).toBe(origin)
    const path = url.pathname
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers':
        'authorization,x-api-key,anthropic-version,content-type,accept',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    paths.push(path)
    const auth = req.headers().authorization
    const anthropic = req.headers()['x-api-key']
    const data = (json: unknown) => route.fulfill({ headers, json })
    if (!path.startsWith('/v1/')) {
      expect(auth).toBeUndefined()
      expect(anthropic).toBeUndefined()
      if (path === '/api/pricing')
        return data({
          data: [
            {
              model_name: 'studio-test',
              vendor_name: 'Fixture',
              supported_endpoint_types: ['openai', 'openai-response', 'anthropic'],
            },
          ],
        })
      if (path.endsWith('/service-status.json'))
        return data({ status: 'healthy', checkedAt: new Date().toISOString() })
      return data({ success: true })
    }
    if (path === '/v1/messages') {
      expect(anthropic).toEqual(key)
      expect(auth).toBeUndefined()
    } else {
      expect(auth).toBe('Bearer ' + key)
      expect(anthropic).toBeUndefined()
    }
    if (path === '/v1/models') return data({ data: [{ id: 'studio-test' }] })
    const body = req.postDataJSON()
    expect(body.stream).toBe(true)
    expect(body.model).toBe('studio-test')
    endpointInputs.push(body.messages ?? body.input)
    const events =
      path === '/v1/messages'
        ? [
            { type: 'message_start', message: { usage: { input_tokens: 4, output_tokens: 1 } } },
            { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '第三步' } },
            { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Messages 回答' } },
            { type: 'message_delta', usage: { output_tokens: 3 } },
            { type: 'message_stop' },
          ]
        : path === '/v1/responses'
          ? [
              { type: 'response.reasoning_summary_text.delta', delta: '第二步' },
              { type: 'response.output_text.delta', delta: 'Responses 回答' },
              {
                type: 'response.completed',
                response: { usage: { input_tokens: 2, output_tokens: 3 } },
              },
            ]
          : [
              { choices: [{ delta: { reasoning_content: '第一步', content: 'Chat 回答' } }] },
              { choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } },
              '[DONE]',
            ]
    return route.fulfill({
      headers,
      contentType: 'text/event-stream',
      body: events
        .map((e) => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\r\n\r\n')
        .join(''),
    })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin + '/v1')
  await page.getByLabel('推理密钥 · API Key').fill(key)
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await button('运行无计费检测').click()
  await expect(page.getByText('鉴权通过 200')).toBeVisible()
  expect(paths.sort()).toEqual(['/api/status', '/v1/models'])
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await page.reload()
  await button('AI 对话工作台').click()
  await expect(button('选择模型 studio-test')).toBeVisible()
  await button('会话参数').click()
  await expect(page.getByText('网关正常')).toBeVisible()
  for (const [protocol, total] of [
    ['Chat', 3],
    ['Responses', 5],
    ['Messages', 7],
  ] as const) {
    if (!(await button(protocol).isVisible())) await button('会话参数').click()
    await button(protocol).click()
    await page.getByLabel('消息输入框').fill('测试 ' + protocol)
    await button('发送消息').click()
    await expect(page.getByText(protocol + ' 回答', { exact: true })).toBeVisible()
    await expect(page.locator('.usage').last()).toContainText(total + ' Tokens')
  }
  expect(endpointInputs.map((m) => m.length)).toEqual([1, 3, 5])
  expect(JSON.stringify(endpointInputs)).not.toMatch(/第一步|第二步|第三步|本地演示|placeholder/)
  expect(paths.filter((p) => p.startsWith('/v1/') && p !== '/v1/models')).toEqual([
    '/v1/chat/completions',
    '/v1/responses',
    '/v1/messages',
  ])
  await expect(page.getByText('推理过程 · Thinking')).toHaveCount(3)
  await page.getByText('推理过程 · Thinking').last().click()
  await expect(page.getByText('第三步')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(key)
  await button('系统设置与诊断').click()
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await button('移除推理密钥').click()
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await button('AI 对话工作台').click()
  await expect(page.getByText('本地演示模式')).toBeVisible()
  await expect(page.getByText('Messages 回答')).toHaveCount(0)
  expect(errors).toEqual([])
})
