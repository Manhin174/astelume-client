import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { inspectWave4 } from './wave4'
test.use({ serviceWorkers: 'block' })
for (const width of [1440, 390, 320])
  test('本地工坊参数、恢复、取消和可访问性 · ' + width, async ({ page }) => {
    const outside: string[] = []
    page.on('request', (r) => {
      if (!r.url().startsWith('http://127.0.0.1:4178/') && !r.url().startsWith('blob:'))
        outside.push(r.url())
    })
    await page.setViewportSize({ width, height: 900 })
    if (width === 390)
      await page.addInitScript(() =>
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: 'dark' })),
      )
    await page.goto('/#studio')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await expect(button('实时网关')).toBeDisabled()
    await choose(page.getByLabel('图像质量'), 'high')
    await page.getByLabel('创作提示词').fill('烟熏陶瓷与白色瓷面')
    await button('提交演示任务').click()
    await expect(page.locator('.studio-task')).toContainText('20%')
    await page.reload()
    await expect(page.locator('.studio-task')).toContainText('20%')
    await button('查询一次').click()
    await expect(page.locator('.studio-task')).toContainText('65%')
    await button('恢复轮询').click()
    await expect(button('导出参数')).toBeVisible()
    const download = page.waitForEvent('download')
    await button('导出参数').click()
    const file = await download
    expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toMatchObject({
      demo: true,
      request: { quality: 'high' },
    })
    await button('视频').click()
    await choose(page.getByLabel('视频时长'), '8')
    await page.getByLabel('创作提示词').fill('测试视频参数预览')
    await button('提交演示任务').click()
    await button('取消任务').click()
    await expect(page.locator('.studio-task').first()).toContainText('已取消')
    await page.evaluate(() => document.querySelector('.content-main')?.scrollTo(0, 0))
    await inspectWave4(page, 'studio-' + width)
    expect(outside).toEqual([])
  })
test('Responses 入口显式提交持续思考，演示任务只导入一次', async ({ page }) => {
  await page.goto('/')
  await page.locator('.model-capsule').first().click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /查看分组 gpt-5\.2/ })
    .click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /自动优选/ })
    .click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByLabel('消息输入框').fill('请检查本地队列')
  await button('异步持续思考').click()
  await choose(page.getByLabel('持续思考格式'), 'openai')
  await button('提交演示任务').click()
  await expect(page.locator('.studio-task')).toContainText('持续思考')
  await button('恢复轮询').click()
  await button('导入对话').click({ timeout: 10000 })
  await expect(page.locator('.message-flow')).toContainText('持续思考任务已完成')
  await expect(page.locator('.message-flow')).toContainText('请检查本地队列')
})
function mediaData(path: string) {
  if (path === '/api/pricing')
    return {
      group_ratio: { 'do not use': 1, steep: 5, studio: 2, saver: 0.5 },
      data: [
        {
          model_name: 'gpt-image-2',
          vendor_name: 'Fixture',
          billing_mode: 'tiered_expr',
          billing_expr: 'tier("image", fixed(0.04)) * image_count',
          enable_groups: ['do not use', 'steep', 'studio', 'saver'],
        },
        {
          model_name: 'grok-imagine-video',
          vendor_name: 'Fixture',
          quota_type: 1,
          model_price: 0.14,
          enable_groups: ['studio', 'saver'],
          billing_usage_examples: [{ label: '短视频', facts: { seconds: 6 } }],
        },
        {
          model_name: 'sora-2',
          vendor_name: 'Fixture',
          quota_type: 1,
          model_price: 1,
          enable_groups: ['studio'],
        },
      ],
    }
  if (path === '/api/status')
    return { data: { price: 1, quota_per_unit: 500000, usd_exchange_rate: 1 } }
  if (path.endsWith('/service-status.json'))
    return { status: 'healthy', checkedAt: new Date().toISOString() }
}

test('实时图片仅在确认后发到注入网关，预览和保存二进制不访问第三方', async ({ page, context }) => {
  const origin = 'https://media.example'
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const calls: string[] = []
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type,accept,x-astelume-group',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    expect(new URL(req.url()).origin).toBe(origin)
    const dataResponse = mediaData(new URL(req.url()).pathname)
    if (dataResponse) {
      expect(req.headers().authorization).toBeUndefined()
      return route.fulfill({ headers, json: dataResponse })
    }
    calls.push(req.url())
    expect(req.postDataJSON().model).toBe('gpt-image-2')
    expect(req.headers()['x-astelume-group']).toBe('saver')
    expect(req.url()).toBe(origin + '/v1/images/generations')
    expect(req.headers().authorization).toBe('Bearer mock-key')
    return route.fulfill({ headers, json: { data: [{ b64_json: data }] } })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin)
  await page.getByLabel('推理密钥 · API Key').fill('mock-key')
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await page.goto('/#studio')
  await expect(page.getByLabel('图像模型')).toHaveAttribute('data-value', 'gpt-image-2')
  await expect(page.getByLabel('请求分组')).toHaveAttribute('data-value', 'studio')
  await page.getByLabel('请求分组').click()
  await expect(page.getByRole('option')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await choose(page.getByLabel('请求分组'), 'saver')
  await expect(page.locator('.studio-price')).toContainText('$0.02 / 张')
  await page.getByLabel('创作提示词').fill('测试图片')
  await button('实时网关').click()
  await button('核对实时请求').click()
  expect(calls).toEqual([])
  await button('确认提交可能计费的生成任务').click()
  await expect(page.getByAltText('生成的图像')).toBeVisible()
  const download = page.waitForEvent('download')
  await button('导出结果').click()
  const file = await download
  expect((await readFile(await file.path())).toString('base64')).toBe(data)
  expect(calls).toEqual([origin + '/v1/images/generations'])
})
test('刷新工坊只轮询原图片回执，保留无凭据的本地结果与原图', async ({ page, context }) => {
  const origin = 'https://media.example'
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const calls: string[] = []
  await page.clock.install()
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type,accept,x-astelume-group',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    const url = new URL(req.url())
    expect(url.origin).toBe(origin)
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const publicData = mediaData(url.pathname)
    if (publicData) {
      expect(req.headers().authorization).toBeUndefined()
      return route.fulfill({ headers, json: publicData })
    }
    expect(req.headers().authorization).toBe('Bearer mock-key')
    calls.push(req.method() + ' ' + url.pathname)
    if (req.method() === 'POST')
      return route.fulfill({
        headers,
        json: { id: 'receipt_500', status: 'pending', secret: 'never-save' },
      })
    return route.fulfill({
      headers,
      json: {
        id: 'receipt_500',
        status: 'completed',
        data: [{ b64_json: data, seed: 27 }],
        cost_cny: 0.035,
        secret: 'never-save',
      },
    })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin)
  await page.getByLabel('推理密钥 · API Key').fill('mock-key')
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await page.goto('/#studio')
  await expect(page.getByLabel('图像模型')).toHaveAttribute('data-value', 'gpt-image-2')
  await page.getByLabel('创作提示词').fill('恢复图片')
  await button('实时网关').click()
  await button('核对实时请求').click()
  await button('确认提交可能计费的生成任务').click()
  await expect(page.getByText('ID · receipt_500')).toBeVisible()
  await expect(button('暂停轮询')).toBeVisible()
  expect(calls).toEqual(['POST /v1/images/generations'])
  await page.reload()
  await expect(button('暂停轮询')).toBeVisible()
  await expect(page.getByText('已保存轮询偏好，等待原网关和密钥。')).toBeHidden()
  await page.clock.fastForward(11000)
  await expect(page.getByAltText('生成的图像')).toBeVisible()
  await page.reload()
  await expect(page.getByAltText('生成的图像')).toBeVisible()
  await page.clock.fastForward(22000)
  const stored = await page.evaluate(
    async () =>
      new Promise<string>((resolve, reject) => {
        const request = indexedDB.open('astelume.client.v1')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const jobs = db.transaction('async_jobs').objectStore('async_jobs').getAll()
          jobs.onsuccess = () => resolve(JSON.stringify(jobs.result))
          jobs.onerror = () => reject(jobs.error)
          db.close()
        }
      }),
  )
  expect(stored).not.toMatch(/mock-key|never-save/)
  expect(JSON.parse(stored)).toMatchObject([
    { status: 'completed', result: { seed: 27, cost: { currency: 'CNY', value: 0.035 } } },
  ])
  const download = page.waitForEvent('download')
  await button('导出结果').click()
  expect((await readFile(await (await download).path())).toString('base64')).toBe(data)
  expect(calls).toEqual(['POST /v1/images/generations', 'GET /v1/images/generations/receipt_500'])
})
test('注入式 Responses 网关在重开后只查询一次，可导入结果并单独取消后续任务', async ({
  page,
  context,
}) => {
  const model = 'gpt-6-3-astra'
  const origin = 'https://thinking.example'
  const requests: string[] = []
  let submitted = 0
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const { pathname, origin: host } = new URL(req.url())
    expect(host).toBe(origin)
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type,accept,x-astelume-group',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const reply = (json: unknown) => route.fulfill({ headers, json })
    if (pathname === '/api/pricing')
      return reply({
        data: [
          {
            model_name: model,
            vendor_name: 'Fixture',
            supported_endpoint_types: ['openai-response'],
          },
        ],
      })
    if (pathname.endsWith('service-status.json'))
      return reply({ status: 'healthy', checkedAt: new Date().toISOString() })
    if (!pathname.startsWith('/v1/')) return reply({ success: true })
    expect(req.headers().authorization).toBe('Bearer fixture-key')
    if (pathname === '/v1/models') return reply({ data: [{ id: model }] })
    requests.push(req.method() + ' ' + pathname)
    if (pathname === '/v1/responses') {
      submitted++
      expect(req.postDataJSON()).toEqual({
        model,
        background: true,
        input: '验证回执 ' + submitted,
        reasoning: { effort: 'persistent', summary: 'auto' },
      })
      return reply({ id: 'resp_' + submitted, status: 'in_progress' })
    }
    if (pathname === '/v1/responses/resp_1')
      return reply({ id: 'resp_1', status: 'completed', output_text: '仅来自注入端点的结果' })
    if (pathname === '/v1/responses/resp_2/cancel')
      return reply({ id: 'resp_2', status: 'cancelled' })
    return route.fulfill({ headers, status: 400 })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin)
  await page.getByLabel('推理密钥 · API Key').fill('fixture-key')
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await button('AI 对话工作台').click()
  await expect(button('选择模型 ' + model)).toBeVisible()
  if (!(await button('Responses').isVisible())) await button('会话参数').click()
  await button('Responses').click()
  async function submit(n: number) {
    await page.getByLabel('消息输入框').fill('验证回执 ' + n)
    await button('异步持续思考').click()
    expect(submitted).toBe(n - 1)
    await button('确认提交可能计费的持续思考').click()
    await expect(page.getByText('ID · resp_' + n)).toBeVisible()
  }
  await submit(1)
  await page.reload()
  await expect(page.getByText('ID · resp_1')).toBeVisible()
  await button('对话工作台').click()
  await page.locator('.thread-pill').click()
  await page
    .locator('.thread-row')
    .filter({ hasText: '持续思考 · 待查询' })
    .locator('button')
    .click()
  await expect(page.locator('.studio-task')).toBeFocused()
  expect(requests).toEqual(['POST /v1/responses'])
  await button('查询一次').click()
  await button('导入对话').click()
  await expect(page.locator('.message-flow')).toContainText('仅来自注入端点的结果')
  await submit(2)
  await button('取消任务').click()
  await expect(page.locator('.studio-task').filter({ hasText: 'resp_2' })).toContainText('已取消')
  expect(requests).toEqual([
    'POST /v1/responses',
    'GET /v1/responses/resp_1',
    'POST /v1/responses',
    'POST /v1/responses/resp_2/cancel',
  ])
})

test('错开恢复两个任务时，刷新队列不重置其他任务的轮询时钟', async ({ page }) => {
  const start = new Date('2026-12-27T01:00:00Z')
  await page.clock.install({ time: start })
  await page.goto('/#studio')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const add = async (name: string) => {
    await page.getByLabel('创作提示词').fill(name)
    await button('提交演示任务').click()
    const card = page.getByRole('article', { name: '图像任务' }).filter({ hasText: name })
    await expect(card).toContainText('20%')
    await card.getByRole('button', { name: '恢复轮询' }).click()
    await expect(card.getByRole('button', { name: '暂停轮询' })).toBeVisible()
    return card
  }
  await expect(button('提交演示任务')).toBeVisible()
  await page.clock.pauseAt(new Date(start.getTime() + 60000))
  const first = await add('先提交')
  await page.clock.runFor(750)
  const second = await add('后提交')
  await page.clock.runFor(750)
  await expect(first).toContainText('65%')
  await expect(second).toContainText('20%')
  await page.clock.runFor(750)
  await expect(second).toContainText('65%')
  await page.clock.runFor(750)
  await expect(first).toContainText('已完成')
  await page.clock.runFor(750)
  await expect(second).toContainText('已完成')
})

test('仅显式恢复的工坊任务可跨模块轮询，线程总览可暂停并定位未读结果', async ({ page }) => {
  const start = new Date('2026-12-27T01:00:00Z')
  await page.clock.install({ time: start })
  await page.goto('/#studio')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByLabel('创作提示词').fill('跨页测试')
  await button('提交演示任务').click()
  await expect(button('恢复轮询')).toBeVisible()
  await page.clock.pauseAt(new Date(start.getTime() + 60000))
  await button('恢复轮询').click()
  await button('对话工作台').click()
  const threads = page.locator('.thread-pill')
  await threads.click()
  await button('暂停轮询 跨页测试').click()
  const row = page.locator('.thread-row').filter({ hasText: '跨页测试' })
  await expect(row).toContainText('图像工坊 · 待查询')
  await row.locator('button').first().click()
  await expect(page.locator('.studio-task')).toBeFocused()
  await button('恢复轮询').click()
  await button('对话工作台').click()
  await threads.click()
  await page.clock.runFor(1500)
  await expect(row).toContainText('图像工坊 · 生成中')
  await page.clock.runFor(1500)
  await expect(row).toContainText('图像工坊 · 已完成未读', { timeout: 9000 })
  await row.locator('button').first().click()
  await expect(page.locator('.studio-task')).toBeFocused()
  await button('对话工作台').click()
  await expect(threads).toHaveAccessibleName('活跃线程总览 · 线程 0')
  await page.reload()
  await expect(threads).toHaveAccessibleName('活跃线程总览 · 线程 0')
})

// Two locally generated VP9 frames. ffmpeg -f lavfi -i color=c=0x1e63d5:s=32x32:r=2:d=1
// -threads 1 -c:v libvpx-vp9 -an -pix_fmt yuv420p -map_metadata -1
// -fflags +bitexact -flags:v +bitexact -movflags +faststart cobalt.mp4
test('异步视频使用表单、显式回取原网关内容，浏览器可播放并逐字节导出', async ({
  page,
  context,
}) => {
  const origin = 'https://video.example'
  const bytes = await readFile('e2e/fixtures/cobalt.mp4')
  const calls: string[] = []
  await context.route('https://**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    expect(url.origin).toBe(origin)
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization,content-type,accept,x-astelume-group',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const dataResponse = mediaData(url.pathname)
    if (dataResponse) {
      expect(req.headers().authorization).toBeUndefined()
      return route.fulfill({ headers, json: dataResponse })
    }
    expect(req.headers().authorization).toBe('Bearer mock-key')
    calls.push(req.method() + ' ' + url.pathname)
    if (url.pathname === '/v1/videos') {
      const contentType = req.headers()['content-type']!
      expect(contentType).toMatch(/^multipart\/form-data; boundary=/)
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), {
        headers: { 'Content-Type': contentType },
      }).formData()
      expect(Object.fromEntries(form)).toEqual({
        model: 'sora-2',
        size: '1280x720',
        seconds: '8',
        prompt: '视频回环测试',
      })
      return route.fulfill({ headers, json: { id: 'vid_1', status: 'queued', progress: 10 } })
    }
    if (url.pathname === '/v1/videos/vid_1')
      return route.fulfill({
        headers,
        json: { id: 'vid_1', status: 'completed', url: 'https://other.example/result.mp4' },
      })
    if (url.pathname === '/v1/videos/vid_1/content')
      return route.fulfill({ headers, contentType: 'video/mp4', body: bytes })
    return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.getByLabel('网关地址 · Base URL').fill(origin)
  await page.getByLabel('推理密钥 · API Key').fill('mock-key')
  await button('保存设置').click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  await page.goto('/#studio')
  await button('视频').click()
  await expect(page.getByLabel('视频模型')).toHaveAttribute('data-value', 'grok-imagine-video')
  await expect(page.locator('.studio-price')).toContainText('短视频 · 按次参考 $0.28')
  await choose(page.getByLabel('视频模型'), 'sora-2')
  await choose(page.getByLabel('视频时长'), '8')
  await page.getByLabel('创作提示词').fill('视频回环测试')
  await button('实时网关').click()
  await button('核对实时请求').click()
  expect(calls).toEqual([])
  await button('确认提交可能计费的生成任务').click()
  await expect(page.getByText('ID · vid_1')).toBeVisible()
  await button('查询一次').click()
  await expect(button('从原网关加载 MP4')).toBeVisible()
  expect(calls).toEqual(['POST /v1/videos', 'GET /v1/videos/vid_1'])
  await button('从原网关加载 MP4').click()
  const video = page.getByLabel('视频产物')
  await expect(video).toHaveAttribute('src', /^blob:/)
  await expect(video).toHaveJSProperty('videoWidth', 32)
  await video.evaluate(async (v: HTMLVideoElement) => {
    v.muted = true
    await v.play()
  })
  await expect(video).toHaveJSProperty('ended', true)
  const download = page.waitForEvent('download')
  await button('导出结果').click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.mp4$/)
  expect(await readFile(await file.path())).toEqual(bytes)
  expect(calls).toEqual(['POST /v1/videos', 'GET /v1/videos/vid_1', 'GET /v1/videos/vid_1/content'])
})
