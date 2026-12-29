import { createHash } from 'node:crypto'
import { choose } from './controls'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { decryptSync } from '../packages/core-sdk/src/sync'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { accessible, gate } from './workspace'
import { navigate, settleMotion } from './navigation'

const origin = 'https://astelume.cc.cd'
const output = resolve('.work/session-e2e')
test.use({ serviceWorkers: 'block', trace: 'off' })
test.beforeAll(() => {
  test.setTimeout(90000)
  // Keep the standalone preview intact. Serve this build entirely from local files.
  execFileSync(
    process.execPath,
    [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', output],
    {
      cwd: resolve('apps/web-pwa'),
      env: { ...process.env, VITE_PUBLIC_BASE: '/client/', VITE_ASTELUME_SAME_ORIGIN: 'true' },
    },
  )
})
test('v0.6.0 Hub visitor hydrates the public catalog, scrubs the URL and stays on local inference', async ({
  page,
}) => {
  const requests: string[] = []
  const errors: string[] = []
  const modules: string[] = []
  const model = 'lab/model-92'
  const group = '创作组'
  const query =
    '?model=' +
    encodeURIComponent(model) +
    '&group=' +
    encodeURIComponent(group) +
    '&tokenId=1&unknown=private'
  await page
    .context()
    .addCookies([{ url: origin, name: 'fixture', value: 'yes', httpOnly: true, secure: true }])
  await page.context().route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (url.origin !== origin) {
      errors.push('external')
      return route.abort()
    }
    if (path.startsWith('/client/')) {
      const file = path.slice('/client/'.length) || 'index.html'
      if (!/^(assets\/)?[\w.-]+$/.test(file)) return route.abort()
      if (file.endsWith('.js')) modules.push(file)
      return route.fulfill({ path: resolve(output, file) })
    }
    requests.push(req.method() + ' ' + path)
    const headers = await req.allHeaders()
    if (
      headers.authorization ||
      headers['new-api-user'] ||
      headers['x-auth-session'] ||
      headers.referer ||
      url.search
    )
      errors.push('unexpected headers ' + path)
    if (path === '/api/user/auth/refresh') return route.fulfill({ status: 401 })
    if (headers.cookie || req.method() !== 'GET') errors.push('private request ' + path)
    if (path === '/api/status')
      return route.fulfill({
        json: {
          success: true,
          data: { quota_display_type: 'CNY', price: 5, usd_exchange_rate: 7 },
        },
      })
    if (path === '/api/pricing')
      return route.fulfill({
        json: {
          group_ratio: { base: 1, [group]: 0.5 },
          data: Array.from({ length: 93 }, (_, i) => ({
            model_name: 'lab/model-' + i,
            enable_groups: ['base', group],
            supported_endpoint_types: ['openai'],
            quota_type: 0,
            model_ratio: 37.5,
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("base", p * 3 + c * 4)',
          })),
        },
      })
    errors.push(path)
    return route.abort()
  })
  await page.goto(origin + '/client/' + query + '#models')
  const detail = page.getByRole('dialog', { name: '模型详情' })
  await expect(detail).toBeVisible()
  await expect(page).toHaveURL(origin + '/client/#models')
  await expect(detail).toContainText(model)
  await expect(detail).toContainText('¥10.5')
  await expect(detail.getByLabel('详情计价分组')).toHaveAttribute('data-value', group)
  expect(modules.some((name) => name.startsWith('assets/Workbench-'))).toBe(false)
  expect(modules.some((name) => name.startsWith('assets/syntax-'))).toBe(false)
  if (process.env.ASTELUME_CAPTURE_V50)
    await page.screenshot({
      path: '.work/verification/v050/screens/hub.png',
      animations: 'disabled',
    })
  const example = detail.getByRole('group', { name: 'json 代码', exact: true })
  await expect(example).toContainText(model)
  await example.scrollIntoViewIfNeeded()
  await expect(example.locator('.token').first()).toBeVisible()
  expect(modules.some((name) => name.startsWith('assets/syntax-'))).toBe(true)
  await detail.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByText('推理 · 本地演示模式')).toBeVisible()
  await page.evaluate((query) => {
    history.pushState(null, '', '/client/' + query + '#chat')
    dispatchEvent(new HashChangeEvent('hashchange'))
  }, query)
  await expect(page).toHaveURL(origin + '/client/#chat')
  await expect(page.getByLabel('选择模型 ' + model, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^分组 创作组/ })).toBeVisible()
  await expect(page.getByText('本地演示模式', { exact: true })).toBeVisible()
  await page.getByLabel('消息输入框').fill('演示访客')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  await expect(page.locator('.answer')).toContainText('未向网关发送请求')
  expect(requests.sort()).toEqual(
    ['GET /api/pricing', 'GET /api/status', 'POST /api/user/auth/refresh'].sort(),
  )
  expect(errors).toEqual([])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private')
})

async function fixture(page: Page, query = '', dedicated = true, polish = false) {
  const models = ['one', 'two', 'three', ...(polish ? ['gpt-image-1'] : [])]
  const images: Record<string, unknown>[] = []
  let online = true
  const auth = { refreshes: 0, logouts: 0, hubLogouts: 0, hubChecks: 0 }
  const reveals: string[] = []
  const chats: string[] = []
  const routes: { model: string; header: string; group: unknown; order: unknown; mode: unknown }[] =
    []
  const errors: string[] = []
  const billing = { logs: [] as Record<string, string>[], posts: 0, weeks: 0 }
  const user = { username: 'Ada', id: 8, group: 'base', quota: polish ? 90000 : 3420000 }
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = []
  let tokens: Record<string, unknown>[] = [
    {
      id: 1,
      group: dedicated ? 'auto' : 'base',
      auto_groups_mode: 'inherit',
      auto_groups: [],
      cross_group_retry: true,
      name: dedicated ? 'Astelume Web 工作台' : '标准',
      status: 1,
      unlimited_quota: true,
      expired_time: -1,
    },
    {
      id: 2,
      group: 'plus',
      name: '代码',
      status: 1,
      model_limits_enabled: true,
      model_limits: 'two',
    },
    {
      id: 3,
      group: 'plus',
      name: '写作',
      status: 1,
      model_limits_enabled: true,
      model_limits: ['three'],
    },
    { id: 4, group: 'plus', name: '停用', status: 2 },
  ]
  await page
    .context()
    .addCookies([{ url: origin, name: 'fixture', value: 'yes', httpOnly: true, secure: true }])
  await page.context().route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname
    if (url.origin !== origin) return route.abort()
    if (path.startsWith('/client/')) {
      const file = path.slice('/client/'.length) || 'index.html'
      if (!/^(assets\/)?[\w.-]+$/.test(file)) return route.abort()
      return route.fulfill({ path: resolve(output, file) })
    }
    const headers = await req.allHeaders()
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } })
    if (path === '/api/user/auth/refresh') {
      auth.refreshes++
      if (req.method() !== 'POST' || headers.cookie !== 'fixture=yes') errors.push('refresh')
      return online
        ? ok({ access_token: 'memory-access', session: { sid: 'first' }, user })
        : route.fulfill({ status: 401 })
    }
    if (path === '/hub-api/auth/session') {
      auth.hubChecks++
      if (
        req.method() !== 'GET' ||
        headers.cookie !== 'fixture=yes' ||
        headers.authorization ||
        headers['x-auth-session'] ||
        headers.referer ||
        url.search
      )
        errors.push('hub session')
      return route.fulfill({ json: { user, csrf: 'hub-challenge' } })
    }
    if (path === '/hub-api/auth/logout') {
      auth.hubLogouts++
      if (
        req.method() !== 'POST' ||
        headers.cookie !== 'fixture=yes' ||
        headers.authorization ||
        headers['x-auth-session'] ||
        headers.referer ||
        req.postData() !== '{}' ||
        url.search ||
        headers.origin !== origin ||
        headers['x-csrf-token'] !== 'hub-challenge' ||
        !/^[a-f0-9-]{36}$/.test(headers['idempotency-key'] ?? '')
      )
        errors.push('hub logout')
      return route.fulfill({ status: 404 })
    }
    if (path === '/api/user/auth/logout') {
      auth.logouts++
      if (
        req.method() !== 'POST' ||
        headers.cookie !== 'fixture=yes' ||
        headers.authorization ||
        headers['x-auth-session'] !== 'first' ||
        req.postData() ||
        url.search
      )
        errors.push('logout')
      online = false
      return ok({})
    }
    if (headers.cookie) errors.push('cookie:' + path)
    if (path.startsWith('/astelume/') && headers.authorization) errors.push('public credential')
    if (path === '/astelume/service-status.json') return route.fulfill({ json: {} })
    if (path === '/api/status' && !headers.authorization)
      return ok({ price: 1, usd_exchange_rate: 1, quota_per_unit: 100000 })
    if (path === '/api/pricing') {
      if (headers.authorization) errors.push('pricing credential')
      return route.fulfill({
        json: {
          group_ratio: { base: 0.8, plus: 1.5, 'not-allowed': 1 },
          data: models.map((id) => ({
            model_name: id,
            supported_endpoint_types: ['openai'],
            enable_groups: id === 'three' ? ['plus'] : ['base', 'plus', 'not-allowed'],
            tags: id === 'gpt-image-1' ? '生图' : '推理',
            vendor_name: id === 'two' ? 'OpenAI' : 'Google',
            ...(id === 'two' ? { quota_type: 0, model_ratio: 1.25 / 3, completion_ratio: 4 } : {}),
          })),
        },
      })
    }
    if (polish && path === '/v1/images/generations') {
      if (req.method() !== 'POST' || headers.authorization !== 'Bearer sk-memory-dedicated')
        errors.push('image credentials')
      images.push(req.postDataJSON())
      const picture = await page.evaluate(landscape, images.length)
      return route.fulfill({
        json: {
          data: [{ b64_json: picture, seed: 100 + images.length }],
          cost_cny: 0.25 * images.length,
        },
      })
    }
    if (path === '/v1/chat/completions') {
      const model = req.postDataJSON().model
      if (
        headers.authorization !== 'Bearer sk-memory-' + model &&
        headers.authorization !== 'Bearer sk-memory-dedicated'
      )
        errors.push('inference')
      const key = tokens.find((t) => t.id === (dedicated ? 1 : 5))
      const header = headers['x-astelume-group'] ?? 'auto'
      if (headers.authorization === 'Bearer sk-memory-dedicated') {
        const first = Array.isArray(key?.auto_groups) && key?.auto_groups[0]
        if (
          !key ||
          (header === 'auto'
            ? key.group !== 'auto' || key.auto_groups_mode !== 'inherit'
            : key.cross_group_retry
              ? key.group !== 'auto' || key.auto_groups_mode !== 'custom' || first !== header
              : key.group !== header)
        )
          errors.push('route')
      }
      routes.push({
        model,
        header,
        group: key?.group,
        order: key?.auto_groups,
        mode: key?.auto_groups_mode,
      })
      chats.push(model)
      user.quota -= 10000
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"choices":[{"delta":{"content":"回复 ' + model + '"}}]}\n\ndata: [DONE]\n\n',
      })
    }
    if (headers.authorization !== 'Bearer memory-access' || headers['new-api-user'])
      errors.push('account:' + path)
    if (path === '/api/status') return ok({ quota_per_unit: 100000 })
    if (path === '/api/user/self') return ok(user)
    if (path === '/api/data/self') {
      billing.weeks++
      return ok([
        { created_at: Math.trunc(Date.now() / 1000) - 1, quota: 240000, token_used: 2036 },
      ])
    }
    if (path === '/api/log/self') {
      billing.logs.push(Object.fromEntries(url.searchParams))
      return ok({
        total: 21,
        items: [
          {
            created_at: Math.trunc(Date.now() / 1000),
            type: 2,
            model_name: url.searchParams.get('p') === '2' ? 'second-page' : 'one',
            group: url.searchParams.get('model_name') === 'blocked' ? '慎用归档' : 'plus',
            prompt_tokens: 60,
            completion_tokens: 21,
            use_time: 3,
            quota: 15,
            content: 'private-log-data',
            other: JSON.stringify({
              cache_tokens: 42,
              cache_creation_tokens: 7,
              status_code: 200,
              private: 'private-log-data',
            }),
            token_name: 'private-log-data',
          },
        ],
      })
    }
    if (path === '/api/user/topup') {
      billing.posts++
      if (req.method() !== 'POST' || url.search || Object.keys(req.postDataJSON()).join() !== 'key')
        errors.push('wrong redemption request')
      if (req.postDataJSON().key !== 'fixture-credit')
        return route.fulfill({ status: 401, json: { message: 'fixture-failure' } })
      user.quota += 100000
      return ok(100000)
    }
    if (path === '/api/user/models') return ok(models)
    if (path === '/api/user/self/groups')
      return ok({ base: { ratio: 0.8 }, plus: { desc: '增强', ratio: 1.5 }, empty: { ratio: 1 } })
    if (path === '/api/token/auto-groups') return ok(['base', 'plus'])
    if (path === '/api/token/' && req.method() === 'GET')
      return ok({ items: tokens, total: tokens.length })
    if (path === '/api/token/' || path === '/api/token/5/') {
      const method = req.method()
      const body = method === 'DELETE' ? {} : req.postDataJSON()
      writes.push({ method, path: path + url.search, body })
      if (method === 'POST') tokens.push({ ...body, id: 5, status: 1 })
      if (method === 'PUT') tokens = tokens.map((t) => (t.id === body.id ? { ...t, ...body } : t))
      if (method === 'DELETE') tokens = tokens.filter((t) => t.id !== 5)
      return route.fulfill({ json: { success: true } })
    }
    if (path.endsWith('/key')) {
      if (req.method() !== 'POST') errors.push('reveal')
      const id = path.split('/')[3]!
      reveals.push(id)
      return ok({
        key:
          'memory-' +
          [
            '',
            dedicated ? 'dedicated' : 'one',
            'two',
            'three',
            '',
            polish ? 'fixture-tool' : 'dedicated',
          ][Number(id)],
      })
    }
    return route.abort()
  })
  await page.goto(origin + '/client/' + query)
  if (dedicated) await expect(page.getByText('实时会话', { exact: true })).toBeVisible()
  else await expect(page.getByRole('button', { name: '直接启用' })).toBeVisible()
  return {
    images,
    billing,
    writes,
    reveals,
    chats,
    routes,
    errors,
    auth,
    logout: () => {
      online = false
    },
  }
}
for (const width of [1440, 390]) {
  test(
    'v4.6 wallet and dual logout clear both tabs despite a missing Hub · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      const { auth, errors } = await fixture(page)
      const capture = async (name: string) => {
        if (process.env.ASTELUME_CAPTURE_V45)
          await page.screenshot({
            path: '.work/verification/screenshots-v45/' + width + '-' + name + '.png',
            animations: 'disabled',
          })
      }
      const second = await page.context().newPage()
      await second.goto(origin + '/client/')
      await expect(second.getByText('实时会话', { exact: true })).toBeVisible()
      await second.evaluate(() => {
        const channel = new BroadcastChannel('new-api:auth-session')
        channel.onmessage = (e) => {
          Object.assign(window, { observedLogout: e.data })
          channel.close()
        }
      })
      if (width === 390) {
        await navigate(page, 'settings')
        await page.getByRole('tab', { name: '网关与账号' }).click()
        await expect(page.locator('.settings-account')).toContainText('Ada')
        await expect(
          page.locator('.settings-account').getByRole('link', { name: 'API 中转' }),
        ).toHaveAttribute('href', origin + '/dashboard/overview')
      } else await openKeys(page)
      const account = width === 390 ? page.locator('.settings-account') : page.getByRole('dialog')
      await expect(account.getByRole('link', { name: '统一账户' })).toHaveAttribute(
        'href',
        origin + '/account/',
      )
      const logout = button(page, '退出登录')
      await logout.scrollIntoViewIfNeeded()
      await capture('signed-in')
      await logout.click()
      const confirmation = page.getByRole('dialog', { name: '退出登录？' })
      await expect(confirmation).toBeVisible()
      await confirmation.getByRole('button', { name: '取消' }).click()
      await expect(confirmation).toHaveCount(0)
      expect(auth.logouts).toBe(0)
      expect(auth.hubLogouts).toBe(0)
      expect(auth.hubChecks).toBe(0)
      await logout.click()
      await capture('confirm')
      const pending = await holdPost(page, '/api/user/auth/logout')
      try {
        await confirmation.getByRole('button', { name: '确认退出登录' }).click()
        await pending.wait()
        await expect.poll(() => auth.hubLogouts).toBe(1)
        await expect
          .poll(() => second.evaluate(() => Reflect.get(window, 'observedLogout')))
          .toEqual({ kind: 'signed_out' })
        for (const tab of [page, second]) {
          await expect(tab.getByRole('dialog')).toHaveCount(0)
          await expect(tab.getByRole('button', { name: /账号与余额 Ada/ })).toHaveCount(0)
          await expect(tab).toHaveURL(/^https:\/\/astelume\.cc\.cd\/client\//)
        }
        if (width === 390) {
          await expect(page.locator('.settings-account')).toContainText('未登录')
          await expect(logout).toHaveCount(0)
          await navigate(page, 'workbench')
        }
        for (const tab of [page, second]) {
          const bar = tab.locator('.chat-main .session-bar')
          await expect(bar.getByRole('link', { name: /登录中转站/ })).toHaveAttribute(
            'href',
            '/sign-in?redirect=%2Fclient%2F',
          )
          await expect(bar.getByRole('link', { name: 'API 中转' })).toHaveAttribute(
            'href',
            origin + '/dashboard/overview',
          )
          await expect(tab.getByText('本地演示模式', { exact: true })).toBeVisible()
          expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        }
      } finally {
        pending.release()
      }
      await expect(page.getByText('已退出登录', { exact: true })).toBeVisible()
      await capture('signed-out')
      await second.close()
      expect(auth.logouts).toBe(1)
      expect(auth.hubLogouts).toBe(1)
      expect(auth.hubChecks).toBe(1)
      expect(errors).toEqual([])
    },
  )
}

test('v4.6 Hub logout can remain pending while primary logout completes without retries', async ({
  page,
}) => {
  const { auth, errors } = await fixture(page)
  const pending = await holdPost(page, '/hub-api/auth/logout')
  await openKeys(page)
  await button(page, '退出登录').click()
  await button(page, '确认退出登录').click()
  try {
    await pending.wait()
    await expect.poll(() => auth.logouts).toBe(1)
    await expect(
      page.locator('.chat-main .session-bar').getByRole('link', { name: /登录中转站/ }),
    ).toBeVisible()
    expect(auth.hubLogouts).toBe(0)
  } finally {
    pending.release()
  }
  await expect.poll(() => auth.hubLogouts).toBe(1)
  expect(auth.logouts).toBe(1)
  expect(auth.hubChecks).toBe(1)
  expect(errors).toEqual([])
})
test('v4.5 a failed logout stays local, warns and never retries or silently refreshes', async ({
  page,
}) => {
  const { auth } = await fixture(page)
  let posts = 0
  await page.route(origin + '/api/user/auth/logout', (route) => {
    posts++
    return route.fulfill({ status: 503 })
  })
  await openKeys(page)
  await button(page, '退出登录').click()
  const count = auth.refreshes
  await button(page, '确认退出登录').click()
  await expect(page.getByText(/未能确认中转站会话已注销/)).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(
    page.locator('.chat-main .session-bar').getByRole('link', { name: /登录中转站/ }),
  ).toBeVisible()
  expect(posts).toBe(1)
  await expect.poll(() => auth.hubLogouts).toBe(1)
  expect(auth.refreshes).toBe(count)
})
test('command palette focuses scoped logs and voucher input and runs a read-only system check', async ({
  page,
}) => {
  const { billing, writes, chats } = await fixture(page)
  async function command(query: string) {
    await page.keyboard.press('Control+k')
    const search = page.getByRole('combobox', { name: /查找模块/ })
    await search.fill(query)
    await search.press('Enter')
  }
  await command('查看近期调用日志')
  await expect(page.getByRole('region', { name: '近期调用明细日志' })).toBeFocused()
  await command('核销兑换码充值')
  await expect(page.getByLabel('兑换码充值', { exact: true })).toBeFocused()
  await command('运行系统健康自检')
  await expect(page.locator('.system-report')).toContainText('已登录')
  await expect(page.locator('.system-report')).toContainText('已启用')
  expect(billing.posts).toBe(0)
  expect(writes).toHaveLength(0)
  expect(chats).toHaveLength(0)
})

test('v4.4 log details are redacted, reject unsafe reuse and open a fresh route without charging', async ({
  page,
}) => {
  const { errors, chats, writes } = await fixture(page)
  await navigate(page, 'keys')
  const logs = page.getByRole('region', { name: '近期调用明细日志' })
  const drawer = page.getByRole('dialog', { name: '调用日志详情' })
  await logs.getByLabel('日志模型').fill('blocked')
  await logs.getByText('筛选日志').click()
  await logs.getByText('慎用归档').click()
  const reuse = drawer.getByRole('button', { name: '用此模型与分组开启新对话' })
  await reuse.click()
  await expect(drawer.getByRole('alert')).toContainText('已拦截复用')
  await expect(page).toHaveURL(/#keys$/)
  await page.keyboard.press('Escape')
  await logs.getByLabel('日志模型').fill('one')
  await logs.getByText('筛选日志').click()
  await expect(logs.locator('tbody')).toContainText('plus')
  await logs.getByRole('button', { name: /查看调用日志详情/ }).press('Enter')
  await expect(drawer).toContainText('成功 · HTTP 200')
  await expect(drawer).toContainText('$0.000150')
  for (const field of [
    '缓存读取 Token42',
    '缓存写入 Token7',
    '输入 Token60',
    '输出 Token21',
    '耗时3 s',
    '模型one',
    '分组plus',
  ])
    await expect(drawer).toContainText(field)
  await expect(drawer).not.toContainText(/private-log-data|memory-access|token_name|sk-memory/)
  await accessible(page, '调用日志详情')
  if (process.env.ASTELUME_CAPTURE_V44)
    await page.screenshot({
      path: '.work/verification/screenshots-v44/log-details.png',
      animations: 'disabled',
    })
  await reuse.click()
  await expect(page.locator('.composer .model-capsule')).toHaveText('one')
  await expect(page.locator('.composer .group-capsule')).toContainText('plus')
  await expect(page.getByLabel('消息输入框')).toHaveValue('')
  expect({ errors, chats, writes }).toEqual({ errors: [], chats: [], writes: [] })
})
test('same-origin ledger, filtered paginated logs and single-submit voucher clear and refresh', async ({
  page,
}) => {
  const { billing, errors } = await fixture(page)
  await navigate(page, 'keys')
  await expect(page.locator('.chart-caption')).toContainText('$2.40')
  await page.getByRole('button', { name: '按 Token' }).click()
  await expect(page.locator('.chart-caption')).toContainText('2,036')
  const panel = page.getByRole('region', { name: '近期调用明细日志' })
  await expect(panel).toContainText('60 / 21')
  await expect(panel).not.toContainText('private-log-data')
  await page.getByLabel('日志模型').fill('memory-access')
  await panel.getByText('筛选日志').click()
  await expect(page.getByLabel('日志模型')).toHaveValue('')
  await expect(page.getByText(/已阻止查询/)).toBeVisible()
  expect(billing.logs).toHaveLength(1)
  await page.getByLabel('日志模型').fill('one')
  await choose(page.getByLabel('日志分组'), 'plus')
  await choose(page.getByLabel('日志类型'), '2')
  await panel.getByText('筛选日志').click()
  await expect
    .poll(() => billing.logs.at(-1))
    .toEqual({ p: '1', page_size: '20', type: '2', model_name: 'one', group: 'plus' })
  await panel.getByText('下一页').click()
  await expect(panel).toContainText('second-page')
  await expect(panel.getByText('下一页')).toBeDisabled()
  await panel.getByText('上一页').click()
  await expect(panel).not.toContainText('second-page')
  await page.getByLabel('刷新日志').click()
  await expect.poll(() => billing.logs.length).toBe(5)
  const input = page.getByLabel('兑换码充值', { exact: true })
  await input.fill('memory-access')
  await page.getByText('确认核销').click()
  await expect(input).toHaveValue('')
  await expect(page.getByText(/阻止核销/)).toBeVisible()
  expect(billing.posts).toBe(0)
  await input.fill('fixture-failure')
  await page.getByText('确认核销').click()
  await expect(input).toHaveValue('')
  await expect(page.getByText(/未能确认到账/)).toBeVisible()
  expect(billing.posts).toBe(1)
  await input.fill('  fixture-credit  ')
  await page.getByText('确认核销').click()
  await expect(input).toHaveValue('')
  await expect(page.getByText(/核销成功，已到账/)).toBeVisible()
  await expect(page.locator('.asset-summary .balance')).toHaveText('$35.20')
  await expect.poll(() => billing.logs.length).toBe(6)
  expect(billing.weeks).toBe(2)
  expect(billing.posts).toBe(2)
  await expect(page.locator('body')).not.toContainText('fixture-failure')
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href])),
  ).not.toMatch(/fixture-failure|fixture-credit|private-log-data|memory-access/)
  expect(errors).toEqual([])
})
test('a one-shot voucher remains locked and updates the balance across navigation', async ({
  page,
}) => {
  const { billing, errors } = await fixture(page)
  const pending = gate()
  let submitted = 0
  await page.route('**/api/user/topup', async (route) => {
    submitted++
    await pending.wait
    await route.fallback()
  })
  await navigate(page, 'keys')
  const code = page.getByLabel('兑换码充值', { exact: true })
  try {
    await code.fill('fixture-credit')
    await page.getByText('确认核销').click()
    await expect.poll(() => submitted).toBe(1)
    await expect(code).toHaveValue('')
    await navigate(page, 'workbench')
    await navigate(page, 'keys')
    await expect(code).toBeDisabled()
    await expect(page.getByText('核销中…')).toBeDisabled()
    await navigate(page, 'models')
  } finally {
    pending.release()
  }
  await expect(page.getByText(/核销成功，已到账/)).toBeVisible()
  await navigate(page, 'keys')
  await expect(page.locator('.asset-summary .balance')).toHaveText('$35.20')
  await expect(code).toBeEnabled()
  await expect(code).toHaveValue('')
  expect(billing.posts).toBe(1)
  expect(submitted).toBe(1)
  expect(errors).toEqual([])
})

async function openKeys(page: Page) {
  await page.getByRole('button', { name: '工作台密钥设置' }).click()
  const drawer = page.getByRole('dialog', { name: '工作台密钥与账号' })
  await expect(drawer).toBeVisible()
  return drawer
}
async function ordinary(page: Page, id?: string) {
  const drawer = await openKeys(page)
  await drawer.getByText('手动切换其他普通密钥').click()
  const select = drawer.getByLabel('当前密钥')
  if (id) await choose(select, id)
  return select
}
test('manual key switching is confined to the drawer, preserves model limits and never rewrites ordinary keys', async ({
  page,
}) => {
  const { reveals, chats, errors, writes, routes } = await fixture(page)
  const bar = page.locator('.chat-main .session-bar')
  await expect(bar.getByRole('button', { name: /账号与余额 Ada/ })).toContainText('$34.20')
  await expect(bar.locator('select')).toHaveCount(0)
  await expect(page.getByLabel('当前密钥')).toHaveCount(0)
  for (const [id, model] of [
    ['2', 'two'],
    ['3', 'three'],
  ] as const) {
    const select = await ordinary(page, id)
    await expect(select).toHaveAttribute('data-value', id)
    await expect(page.getByRole('link', { name: '管理密钥' })).toHaveAttribute('href', '/keys')
    await button(page, '取消').click()
    await button(page, '选择模型 ' + model).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('受当前密钥模型白名单限制')).toBeVisible()
    await expect(dialog.locator('.studio-row')).toHaveCount(1)
    await dialog.getByRole('button', { name: new RegExp('查看分组 ' + model) }).click()
    await expect(dialog.locator('.group-options button')).toHaveCount(1)
    await dialog.locator('.group-options button').filter({ hasText: 'plus' }).click()
    await page.getByLabel('消息输入框').fill('hello')
    await button(page, '发送消息').click()
    await expect(page.getByText('回复 ' + model)).toBeVisible()
  }
  await expect(bar).toContainText('$34.00')
  expect(chats).toEqual(['two', 'three'])
  expect(reveals).toEqual(['1', '2', '3'])
  expect(writes).toEqual([])
  expect(routes.map((r) => r.header)).toEqual(['plus', 'plus'])
  expect(errors).toEqual([])
})
test('one dedicated key follows the chosen model and group through Arena, judge and automatic routing', async ({
  page,
}) => {
  const { reveals, routes, writes, errors } = await fixture(page)
  await expect(page.locator('.session-bar select')).toHaveCount(0)
  await page.keyboard.press('Control+m')
  const studio = page.getByRole('dialog', { name: /Model & Group Studio/ })
  await expect(studio.getByLabel('搜索模型')).toBeFocused()
  await studio.getByLabel('搜索模型').fill('tw')
  await studio.getByRole('button', { name: /查看分组 two/ }).click()
  await expect(studio.locator('.group-options button')).toHaveCount(3)
  await expect(studio.getByText('not-allowed')).toHaveCount(0)
  const plus = studio.locator('.group-options button').filter({ hasText: 'plus' })
  await expect(plus).toContainText('1.500×')
  await expect(plus).toContainText('输入 $1.25 · 输出 $5')
  await expect(plus).toContainText('Chat')
  await plus.click()
  await expect(page.locator('.composer .group-capsule')).toContainText('plus · 1.500×')
  expect(writes).toEqual([])
  await button(page, '协作模式 单对话').click()
  await button(page, '多模型 Arena').click()
  const alt = page.locator('.lane-panel').nth(1)
  await expect(alt.locator('.model-capsule')).toContainText('one')
  await alt.locator('.group-capsule').click()
  await page.locator('.quick-group:visible button').filter({ hasText: 'base' }).click()
  await button(page, '关闭分屏').click()
  await page.getByLabel('消息输入框').fill('compare fixture')
  await button(page, '发送消息').click()
  await expect(page.locator('.compared .answer .markdown')).toHaveCount(2)
  await expect(page.getByRole('button', { name: '裁判汇总 · 2 路' })).toBeEnabled()
  expect(routes).toEqual([
    { model: 'two', header: 'plus', group: 'auto', order: ['plus', 'base'], mode: 'custom' },
    { model: 'one', header: 'base', group: 'auto', order: ['base', 'plus'], mode: 'custom' },
  ])
  await page.locator('.council .group-capsule').click()
  await page.locator('.quick-group:visible button').filter({ hasText: '自动优选' }).click()
  await button(page, '裁判汇总 · 2 路').click()
  await button(page, '采纳裁判').click()
  expect(routes[2]).toEqual({
    model: 'two',
    header: 'auto',
    group: 'auto',
    order: [],
    mode: 'inherit',
  })
  expect(writes.map((w) => [w.method, w.body.id, w.body.group, w.body.auto_groups])).toEqual([
    ['PUT', 1, 'auto', ['plus', 'base']],
    ['PUT', 1, 'auto', ['base', 'plus']],
    ['PUT', 1, 'auto', []],
  ])
  expect(reveals).toEqual(['1'])
  await expect(page.locator('.session-bar')).toContainText('$33.90')
  expect(errors).toEqual([])
})
test('deep-link selection, in-memory credentials and BroadcastChannel sign-out', async ({
  page,
}) => {
  const { logout, reveals, errors } = await fixture(page, '?tokenId=3&group=plus&model=three')
  await expect(page).toHaveURL(origin + '/client/')
  await expect(page.getByLabel('选择模型 three')).toBeVisible()
  await expect(await ordinary(page)).toHaveAttribute('data-value', '3')
  await button(page, '取消').click()
  expect(reveals).toEqual(['3'])
  expect(
    await page.evaluate(() =>
      /memory-access|sk-memory-/.test(
        document.documentElement.outerHTML +
          JSON.stringify(localStorage) +
          JSON.stringify(sessionStorage),
      ),
    ),
  ).toBe(false)
  logout()
  await page.evaluate(() => {
    const channel = new BroadcastChannel('new-api:auth-session')
    channel.postMessage({ kind: 'signed_out' })
    channel.close()
  })
  await expect(page.getByRole('link', { name: '登录中转站自动同步密钥' })).toHaveAttribute(
    'href',
    '/sign-in?redirect=%2Fclient%2F',
  )
  await expect(page.getByText('本地演示模式', { exact: true })).toBeVisible()
  await expect(page.getByLabel('当前密钥')).toHaveCount(0)
  await expect(page.getByText('Ada', { exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})
test('same-origin primary stays locked across a separate Gemini profile and resumes account sync on return', async ({
  page,
}) => {
  const { errors, chats } = await fixture(page)
  const url = 'https://gemini.test'
  const calls: { url: string; body: string; headers: Record<string, string> }[] = []
  await page
    .context()
    .addCookies([{ url, name: 'unrelated', value: 'foreign', httpOnly: true, secure: true }])
  await page.route(url + '/**', async (route) => {
    const req = route.request()
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'x-goog-api-key,content-type,accept',
      'Access-Control-Allow-Methods': 'POST,OPTIONS',
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    calls.push({ url: req.url(), headers: await req.allHeaders(), body: req.postData()! })
    const part = {
      candidates: [
        { content: { role: 'model', parts: [{ text: 'isolated reply' }] }, finishReason: 'STOP' },
      ],
    }
    return route.fulfill({
      headers,
      contentType: 'text/event-stream',
      body: 'data: ' + JSON.stringify(part) + '\n\n',
    })
  })
  await page.getByLabel('消息输入框').fill('primary-only')
  await page.getByLabel('发送消息').click()
  await expect(page.getByText('回复 one')).toBeVisible()
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await expect(page.getByLabel('网关地址 · Base URL')).toBeDisabled()
  await page.getByRole('button', { name: '新增网关' }).click()
  await page.getByLabel('配置名称').fill('Test Gemini')
  await page.getByLabel('独立网关地址').fill(url)
  await choose(page.getByLabel('兼容协议', { exact: true }), 'gemini')
  await page.getByLabel('模型列表').fill('gemini-demo')
  await page.getByLabel('独立密钥').fill('mock-extra-credential')
  await page.getByRole('button', { name: '保存并切换' }).click()
  await expect(page.locator('.profile-choice button[aria-pressed=true]')).toContainText(
    'Test Gemini',
  )
  await navigate(page, 'workbench')
  await expect(page.getByRole('button', { name: '选择模型 gemini-demo' })).toBeVisible()
  await expect(page.getByText('回复 one')).toHaveCount(0)
  await page.getByLabel('消息输入框').fill('independent context')
  await page.getByLabel('发送消息').click()
  await expect(page.getByText('isolated reply', { exact: true })).toBeVisible()
  expect(calls).toHaveLength(1)
  const call = calls[0]!
  expect(call.url).toBe(url + '/v1beta/models/gemini-demo:streamGenerateContent?alt=sse')
  expect(call.headers['x-goog-api-key']).toBe('mock-extra-credential')
  expect(call.headers.authorization).toBeUndefined()
  expect(call.headers.cookie).toBeUndefined()
  expect(JSON.stringify(call)).not.toMatch(
    /primary-only|memory-access|memory-dedicated|fixture=yes/,
  )
  expect(JSON.parse(call.body).contents[0].parts[0].text).toBe('independent context')
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await page.locator('.profile-choice button').filter({ hasText: 'Astelume' }).click()
  await expect(page.getByLabel('网关地址 · Base URL')).toBeDisabled()
  await navigate(page, 'workbench')
  await expect(page.getByRole('button', { name: /账号与余额 Ada/ })).toBeVisible()
  await expect(page.getByText('回复 one')).toBeVisible()
  await expect(page.getByText('isolated reply')).toHaveCount(0)
  expect(chats).toHaveLength(1)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /mock-extra-credential|memory-access|memory-dedicated/,
  )
  expect(errors).toEqual([])
})

test('manual profile, local export and decrypted E2EE records exclude session secrets', async ({
  page,
}) => {
  const { errors, reveals } = await fixture(page)
  await page.getByLabel('消息输入框').fill('private workspace fixture')
  await page.getByLabel('发送消息').click()
  await expect(page.getByText('回复 one')).toBeVisible()
  await page.getByRole('button', { name: '系统设置与诊断' }).click()
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await expect(page.getByLabel('推理密钥 · API Key')).toHaveValue('')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByText('网关设置已保存')).toBeVisible()
  async function download(name: string) {
    const pending = page.waitForEvent('download')
    await page.getByRole('button', { name, exact: true }).click()
    return readFile(await (await pending).path(), 'utf8')
  }
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  const exported = await download('导出 JSON')
  const password = 'independent example passphrase'
  await page.getByLabel('独立同步口令', { exact: true }).fill(password)
  await page.getByLabel('同步当前工作区会话历史').check()
  const records = JSON.stringify(await decryptSync(await download('导出加密同步包'), password))
  for (const text of [exported, records]) {
    expect(text).toContain('private workspace fixture')
    expect(/memory-access|sk-memory-|activeTokenId|activeGroup/.test(text)).toBe(false)
  }
  expect(errors).toEqual([])
  expect(reveals).toEqual(['1'])
})
test('session selectors retain one chevron and fit compact and desktop screens', async ({
  page,
}) => {
  await fixture(page)
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(page.locator('.chat-heading select')).toHaveCount(0)
    await expect(page.getByLabel('消息输入框')).toBeInViewport()
    await ordinary(page)
    const selects = page.locator('dialog button.opt-select:visible')
    await expect(selects).toHaveCount(4)
    expect(
      await selects.evaluateAll((els) =>
        els.every((el) => {
          const css = getComputedStyle(el)
          return (
            css.appearance === 'none' &&
            css.backgroundImage === 'none' &&
            el.querySelectorAll('svg.opt-chevron').length === 1 &&
            el.getBoundingClientRect().right <= innerWidth
          )
        }),
      ),
    ).toBe(true)
    await button(page, '取消').click()
    await page.screenshot({ path: test.info().outputPath('session-' + width + '.png') })
  }
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
test('never borrows or creates a business key on first visit, reuses an explicitly created dedicated key', async ({
  page,
}) => {
  const { reveals, writes, errors } = await fixture(page, '', false)
  expect(reveals).toEqual([])
  expect(writes).toEqual([])
  await button(page, '自定义参数').click()
  await button(page, '取消').click()
  expect(writes).toEqual([])
  await button(page, '直接启用').click()
  await expect(page.getByText('实时会话')).toBeVisible()
  await expect(await ordinary(page)).toHaveAttribute('data-value', '5')
  await button(page, '取消').click()
  expect(writes).toEqual([
    {
      method: 'POST',
      path: '/api/token/',
      body: {
        name: 'Astelume Web 工作台',
        group: 'auto',
        unlimited_quota: true,
        remain_quota: 0,
        expired_time: -1,
        model_limits_enabled: false,
        model_limits: '',
        allow_ips: '',
        auto_groups_mode: 'inherit',
        auto_groups: [],
        cross_group_retry: true,
      },
    },
  ])
  await expect(await ordinary(page, '1')).toHaveAttribute('data-value', '1')
  await button(page, '取消').click()
  await page.reload()
  await expect(page.getByText('实时会话')).toBeVisible()
  await expect(await ordinary(page)).toHaveAttribute('data-value', '5')
  await expect(page.getByText('专用全模型密钥', { exact: true })).toBeVisible()
  expect(reveals).toEqual(['5', '1', '5'])
  expect(writes).toHaveLength(1)
  expect(errors).toEqual([])
})
test('custom dedicated configuration, edit, disable, enable and confirmed revoke', async ({
  page,
}) => {
  const { reveals, writes, errors } = await fixture(page, '', false)
  await button(page, '自定义参数').click()
  await page.getByLabel('密钥名称').fill('个人实验')
  await choose(page.getByLabel('自动分组顺序'), 'custom')
  const check = (name: string) => page.getByRole('checkbox', { name, exact: true }).check()
  await check('base')
  await check('plus')
  await button(page, '上移 plus').click()
  await page.getByRole('switch', { name: '跨组降级' }).click()
  await page.getByRole('switch', { name: '不限额' }).click()
  await page.getByLabel('剩余额度上限（美元）').fill('1.23456')
  await choose(page.getByLabel('有效期'), '30')
  await page.getByRole('switch', { name: /全模型/ }).click()
  await check('two')
  await page.getByLabel('IP 白名单（可选）').fill('192.0.2.0/24\n2001:db8::1')
  const before = Math.floor(Date.now() / 1000)
  await button(page, '确认创建').click()
  await expect(page.getByLabel('选择模型 two')).toBeVisible()
  expect(writes[0]?.body).toMatchObject({
    name: '个人实验',
    group: 'auto',
    unlimited_quota: false,
    remain_quota: 123456,
    model_limits_enabled: true,
    model_limits: 'two',
    allow_ips: '192.0.2.0/24,2001:db8::1',
    auto_groups_mode: 'custom',
    auto_groups: ['plus', 'base'],
    cross_group_retry: false,
  })
  expect(writes[0]?.body.expired_time).toBeGreaterThanOrEqual(before + 30 * 86400)
  await page.locator('.composer .group-capsule').click()
  await page.locator('.quick-group:visible button').filter({ hasText: 'plus' }).click()
  await page.getByLabel('消息输入框').fill('hello')
  await button(page, '发送消息').click()
  await expect(page.getByText('回复 two')).toBeVisible()
  expect(writes[1]).toMatchObject({
    method: 'PUT',
    body: {
      id: 5,
      group: 'plus',
      cross_group_retry: false,
      model_limits: 'two',
      remain_quota: 123456,
    },
  })
  await page.reload()
  await expect(page.getByText('实时会话')).toBeVisible()
  await expect(await ordinary(page)).toHaveAttribute('data-value', '5')
  const open = () => openKeys(page)
  await expect(page.getByLabel('密钥名称')).toHaveValue('个人实验')
  await page.getByLabel('密钥名称').fill('专用改名')
  await choose(page.getByLabel('分组策略'), 'base')
  await button(page, '保存配置').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes[2]).toMatchObject({
    method: 'PUT',
    body: { id: 5, name: '专用改名', group: 'base', expired_time: writes[0]?.body.expired_time },
  })
  expect(writes[2]?.body).not.toHaveProperty('auto_groups')
  await open()
  await button(page, '禁用专用密钥').click()
  await expect(page.getByText('工作台密钥已停用或过期', { exact: false })).toBeVisible()
  await expect(page.getByText('本地演示模式', { exact: true })).toBeVisible()
  await open()
  await button(page, '启用专用密钥').click()
  await expect(page.getByText('实时会话')).toBeVisible()
  expect(reveals).toEqual(['5', '5', '5'])
  await open()
  await button(page, '撤销专用密钥').click()
  expect(writes).toHaveLength(5)
  await button(page, '确认撤销').click()
  await expect(button(page, '直接启用')).toBeVisible()
  await expect(page.getByText('本地演示模式', { exact: true })).toBeVisible()
  await expect(page.getByLabel('当前密钥')).toHaveCount(0)
  expect(writes.slice(3)).toEqual([
    { method: 'PUT', path: '/api/token/?status_only=true', body: { id: 5, status: 2 } },
    { method: 'PUT', path: '/api/token/?status_only=true', body: { id: 5, status: 1 } },
    { method: 'DELETE', path: '/api/token/5/', body: {} },
  ])
  expect(
    await page.evaluate(() =>
      /memory-access|sk-memory-/.test(
        document.body.innerHTML + JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
      ),
    ),
  ).toBe(false)
  expect(errors).toEqual([])
})
for (const width of [320, 390, 1440])
  test(
    'dedicated drawer accessibility, overflow and single arrows · ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      if (width === 390)
        await page.addInitScript(() =>
          localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: 'dark' })),
        )
      await fixture(page, '', false)
      const check = async () => {
        await settleMotion(page)
        const violations = (
          await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze()
        ).violations
        expect(
          violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
        ).toEqual([])
        expect(
          await page
            .locator('.session-bar:visible,dialog[open],.dialog-body,.dedicated-options')
            .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
        ).toBe(true)
      }
      await check()
      await button(page, '自定义参数').click()
      await choose(page.getByLabel('自动分组顺序'), 'custom')
      await page.getByRole('checkbox', { name: 'base', exact: true }).check()
      await page.getByRole('switch', { name: '不限额' }).click()
      await page.getByRole('switch', { name: /全模型/ }).click()
      const selects = page.locator('dialog button.opt-select:visible')
      await expect(selects).toHaveCount(3)
      expect(
        await selects.evaluateAll((els) =>
          els.every(
            (el) =>
              getComputedStyle(el).appearance === 'none' &&
              getComputedStyle(el).backgroundImage === 'none' &&
              el.querySelectorAll('svg.opt-chevron').length === 1,
          ),
        ),
      ).toBe(true)
      await page.screenshot({ path: test.info().outputPath('dedicated-' + width + '.png') })
      await check()
      await page.getByLabel('剩余额度上限（美元）').fill('2')
      await page.getByRole('checkbox', { name: 'one', exact: true }).check()
      await button(page, '确认创建').click()
      await expect(page.getByText('实时会话')).toBeVisible()
      await openKeys(page)
      await check()
      await button(page, '撤销专用密钥').click()
      await check()
      await button(page, '取消').click()
      await expect(button(page, '保存配置')).toBeVisible()
    },
  )

/** Hold the first request behind a local Playwright route. Inspect the browser's
 * lock queue so a slow network or a lucky timing cannot make the race pass. */
async function holdPost(page: Page, path: string) {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  let arrived = false
  await page.route(origin + path, async (route) => {
    if (route.request().method() === 'POST') {
      arrived = true
      await blocked
    }
    await route.fallback()
  })
  return {
    release,
    wait: () => expect.poll(() => arrived).toBe(true),
  }
}

async function waitingForRoute(page: Page) {
  return page.evaluate(async () => {
    const { pending } = await navigator.locks.query()
    return pending?.some((lock) => lock.name === 'astelume.workbench.route')
  })
}

test('two tabs requesting activation share one creation and reuse the same dedicated key', async ({
  page,
}) => {
  const { writes, reveals, errors } = await fixture(page, '', false)
  const second = await page.context().newPage()
  await second.goto(origin + '/client/')
  await expect(button(second, '直接启用')).toBeEnabled()
  const first = await holdPost(page, '/api/token/')
  try {
    await button(page, '直接启用').click()
    await first.wait()
    await button(second, '直接启用').click()
    await expect.poll(() => waitingForRoute(second)).toBe(true)
    expect(writes).toHaveLength(0)
  } finally {
    first.release()
  }
  await expect(page.getByText('实时会话', { exact: true })).toBeVisible()
  await expect(button(second, '直接启用')).toBeEnabled()
  const drawer = await openKeys(second)
  await drawer.getByRole('button', { name: '刷新账号' }).click()
  await expect.poll(() => reveals.length).toBe(2)
  expect(reveals).toEqual(['5', '5'])
  expect(writes.map((w) => w.method)).toEqual(['POST'])
  expect(errors).toEqual([])
})

test('a second tab cannot reroute the same dedicated key before the first inference is accepted', async ({
  page,
}) => {
  const { routes, writes, errors } = await fixture(page)
  const second = await page.context().newPage()
  await second.goto(origin + '/client/')
  await expect(second.getByText('实时会话', { exact: true })).toBeVisible()
  for (const [tab, group] of [
    [page, 'plus'],
    [second, 'base'],
  ] as const) {
    await tab.locator('.composer .group-capsule').click()
    await tab.locator('.quick-group:visible button').filter({ hasText: group }).click()
    await expect(tab.locator('.composer .group-capsule')).toContainText(group)
    await tab.getByLabel('消息输入框').fill('route ' + group)
  }
  const first = await holdPost(page, '/v1/chat/completions')
  try {
    await button(page, '发送消息').click()
    await first.wait()
    await button(second, '发送消息').click()
    await expect.poll(() => waitingForRoute(second)).toBe(true)
    expect(writes.map((w) => w.method)).toEqual(['PUT'])
    expect(writes[0]?.body.auto_groups).toEqual(['plus', 'base'])
  } finally {
    first.release()
  }
  await expect.poll(() => routes.length).toBe(2)
  for (const tab of [page, second])
    await expect(tab.locator('.answer .markdown')).toContainText('回复 one')
  expect(routes.map((r) => [r.header, r.order])).toEqual([
    ['plus', ['plus', 'base']],
    ['base', ['base', 'plus']],
  ])
  expect(writes.map((w) => w.method)).toEqual(['PUT', 'PUT'])
  expect(errors).toEqual([])
})

// Local, visibly different image fixtures. No image provider, network or files.
function landscape(variant: number) {
  const canvas = document.createElement('canvas')
  canvas.width = 720
  canvas.height = 480
  const c = canvas.getContext('2d')!
  const sky = c.createLinearGradient(0, 0, 0, 480)
  const warm = variant === 1
  sky.addColorStop(0, warm ? '#FBA980' : '#4975AC')
  sky.addColorStop(1, warm ? '#FFF3D6' : '#D7ECFA')
  c.fillStyle = sky
  c.fillRect(0, 0, 720, 480)
  c.fillStyle = warm ? '#FFEEB3' : '#F0F8FF'
  c.beginPath()
  c.arc(warm ? 520 : 240, 155, 65, 0, 2 * Math.PI)
  c.fill()
  for (let i = 0; i < 6; i++) {
    c.fillStyle = (
      warm
        ? ['#FCC890', '#E9AC81', '#C06C50', '#9B4747', '#693A47', '#4F2838']
        : ['#B6D4E9', '#92B0D5', '#7C97C3', '#4F749B', '#315571', '#203E59']
    )[i]!
    c.beginPath()
    c.moveTo(0, 480)
    for (let x = 0; x <= 720; x++)
      c.lineTo(x, 240 + i * 38 + 38 * Math.sin(x / 170 + i) + 18 * Math.sin(x / 70 + i * 5))
    c.lineTo(720, 480)
    c.fill()
  }
  return canvas.toDataURL().split(',')[1]!
}

for (const [width, theme] of [
  [390, 'dark'],
  [1440, 'light'],
] as const) {
  test(
    'v4.1 threshold, isolated tool issuance and dedicated media gallery · ' + width + ' · ' + theme,
    async ({ page }) => {
      test.setTimeout(60000)
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.addInitScript((t) => {
        localStorage.setItem('astelume.appearance.v2', JSON.stringify({ theme: t }))
        // Never touch the host clipboard, including in the fixture.
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async writeText(value: string) {
              document.documentElement.dataset.mockCopy =
                /\bsk-[\w.-]+|memory-access|fixture-tool/i.test(value)
                  ? 'unsafe'
                  : value.includes('aes-128-gcm') && value.includes('Read-Host')
                    ? 'encrypted'
                    : /^[a-f0-9]{32}$/.test(value)
                      ? 'unlock'
                      : 'unknown'
            },
          },
        })
      }, theme)
      const { images, errors, reveals, writes } = await fixture(page, '', true, true)
      const capture = async (label: string) => {
        if (process.env.ASTELUME_CAPTURE_V41)
          await page.screenshot({
            path: '.work/verification/v41/' + label + '-' + width + '.png',
            animations: 'disabled',
          })
      }
      const banner = page.locator('.low-balance:visible')
      await expect(banner).toContainText('$0.90，低于提醒阈值 $1.00')
      await expect(banner.getByRole('link')).toHaveAttribute('href', '/wallet')
      await accessible(page, '余额提醒')
      await capture('balance')
      await navigate(page, 'settings')
      await page.getByRole('tab', { name: '对话、语音与预算' }).click()
      await page.getByLabel('低余额提醒（美元）').fill('0.90')
      await button(page, '保存阈值').click()
      await navigate(page, 'workbench')
      await expect(banner).toHaveCount(0)
      await navigate(page, 'connect')
      await button(page, '签发独立密钥').click()
      await button(page, '取消').click()
      expect(writes).toEqual([])
      expect(reveals).toEqual(['1'])
      await button(page, '签发独立密钥').click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('密钥名称').fill('代码')
      await expect(button(page, '确认签发并选用')).toBeDisabled()
      await dialog.getByLabel('密钥名称').fill('Claude Code 试用')
      await dialog.getByLabel('额度上限（美元）').fill('1.25')
      await choose(dialog.getByLabel('绑定分组'), 'plus')
      await expect(button(page, '确认签发并选用')).toBeEnabled()
      await accessible(page, '签发确认')
      await expect(page.locator('.opt-toast')).toHaveCount(0)
      await capture('tool')
      expect(writes).toEqual([])
      await button(page, '确认签发并选用').click()
      await expect(page.locator('.tool-key')).toContainText('已选用 Claude Code 试用 · plus')
      expect(writes).toHaveLength(1)
      expect(writes[0]).toMatchObject({
        path: '/api/token/',
        method: 'POST',
        body: {
          name: 'Claude Code 试用',
          remain_quota: 125000,
          group: 'plus',
          unlimited_quota: false,
        },
      })
      expect(reveals).toEqual(['1', '5'])
      await button(page, '复制加密接入脚本').click()
      await expect(page.locator('html')).toHaveAttribute('data-mock-copy', 'encrypted')
      await button(page, '复制本次解锁码').click()
      await expect(page.locator('html')).toHaveAttribute('data-mock-copy', 'unlock')
      await expect(page.locator('body')).not.toContainText('fixture-tool')
      await navigate(page, 'studio')
      await expect(page.getByText('工作台专属密钥', { exact: true })).toBeVisible()
      await choose(page.getByLabel('图像尺寸'), '1536x1024')
      for (const [i, label] of ['山间日落', '蓝调时刻'].entries()) {
        await page.getByLabel('创作提示词').fill(label)
        await choose(page.getByLabel('图像质量'), i === 0 ? 'high' : 'medium')
        await button(page, '实时网关').click()
        await button(page, '核对实时请求').click()
        expect(images).toHaveLength(i)
        await button(page, '确认提交可能计费的生成任务').click()
        await expect(page.locator('.art-card')).toHaveCount(i + 1)
        expect(images[i]).toMatchObject({
          prompt: label,
          size: '1536x1024',
          quality: i === 0 ? 'high' : 'medium',
        })
      }
      await page.locator('.art-grid').scrollIntoViewIfNeeded()
      await expect(page.locator('.opt-toast')).toHaveCount(0)
      await accessible(page, '专属密钥与画廊')
      await capture('gallery')
      await button(page, '放大预览 蓝调时刻').click()
      await expect(dialog.getByAltText('作品大图')).toBeVisible()
      await dialog.getByRole('button', { name: '下一张' }).click()
      await expect(dialog).toContainText('山间日落')
      await page.keyboard.press('ArrowLeft')
      await expect(dialog).toContainText('蓝调时刻')
      await dialog.getByRole('button', { name: '放大', exact: true }).click()
      await expect(dialog).toContainText('125%')
      const picture = page.waitForEvent('download')
      await dialog.getByRole('button', { name: '下载图片' }).click()
      expect((await picture).suggestedFilename()).toMatch(/\.png$/)
      if (process.env.ASTELUME_CAPTURE_V44)
        await page.screenshot({
          path: '.work/verification/screenshots-v44/gallery-' + width + '.png',
          animations: 'disabled',
        })
      await page.keyboard.press('Escape')
      for (const label of ['山间日落', '蓝调时刻'])
        await page
          .locator('.art-card')
          .filter({ hasText: label })
          .getByRole('button', { name: '加入对比' })
          .click()
      await button(page, '双图对比 2/2').click()
      const slider = dialog.getByRole('slider', { name: '对比滑块' })
      await slider.press('ArrowRight')
      await expect(slider).toHaveAttribute('aria-valuenow', '51')
      await expect(dialog.getByAltText('对比后')).toHaveCSS('clip-path', /51%/)
      await accessible(page, '全屏双图对比')
      await capture('lightbox')
      await dialog.getByRole('button', { name: '并排对比' }).click()
      await expect(dialog.getByAltText('原图 A')).toBeVisible()
      await expect(dialog.getByAltText('原图 B')).toBeVisible()
      await expect(dialog.locator('.art-parameters')).toHaveText([/101.*¥0\.25/, /102.*¥0\.5/])
      await accessible(page, '并排比较原图')
      if (process.env.ASTELUME_CAPTURE_V50)
        await page.screenshot({
          path: '.work/verification/v050/screens/pair-' + width + '.png',
          animations: 'disabled',
        })
      const original = await dialog.getByAltText('原图 B').getAttribute('src')
      await dialog.getByRole('button', { name: '放大原图 B' }).click()
      const zoom = page.getByRole('dialog', { name: '图片灯箱' })
      await zoom.getByRole('button', { name: '放大', exact: true }).click()
      await expect(zoom).toContainText('125%')
      await expect(zoom).toContainText('蓝调时刻')
      const exportImage = page.waitForEvent('download')
      await zoom.getByRole('button', { name: '下载图片' }).click()
      expect((await readFile(await (await exportImage).path())).toString('base64')).toBe(
        original!.split(',')[1],
      )
      await page.keyboard.press('Escape')
      await expect(dialog.getByAltText('原图 B')).toBeVisible()
      await dialog.getByRole('button', { name: '复用参数' }).first().click()
      await expect(page.getByLabel('创作提示词')).toHaveValue('山间日落')
      await expect(page.getByLabel('图像质量')).toHaveAttribute('data-value', 'high')
      await expect(page.getByLabel('图像尺寸')).toHaveAttribute('data-value', '1536x1024')
      await button(page, '核对实时请求').click()
      await page.keyboard.press('Escape')
      expect(images).toHaveLength(2)
      expect(
        await page.evaluate(() =>
          /sk-|access_token|fixture-tool|memory-access|memory-dedicated/i.test(
            JSON.stringify(localStorage) + location.href,
          ),
        ),
      ).toBe(false)
      expect(errors).toEqual([])
    },
  )
}

test('v0.6.0 · same-origin Hub vault authenticates writes, preserves raw ETags and never retries a conflict', async ({
  page,
  context,
}) => {
  const password = 'client fixture independent passphrase'
  const errors: string[] = []
  const writes: string[] = []
  const calls: string[] = []
  let body = '',
    etag = '',
    conflict = false
  await context.addCookies([
    {
      name: 'hub_fixture',
      value: 'private-cookie-fixture',
      url: origin,
      httpOnly: true,
      secure: true,
    },
  ])
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (url.origin !== origin) {
      errors.push('external')
      return route.abort()
    }
    if (path.startsWith('/client/')) {
      const file = path.slice('/client/'.length) || 'index.html'
      if (!/^(assets\/)?[\w.-]+$/.test(file)) return route.abort()
      return route.fulfill({ path: resolve(output, file) })
    }
    if (path === '/api/user/auth/refresh') return route.fulfill({ status: 401 })
    if (path === '/api/status')
      return route.fulfill({ json: { data: { price: 1, quota_per_unit: 100000 } } })
    if (path === '/api/pricing') return route.fulfill({ json: { data: [], group_ratio: {} } })
    const headers = await request.allHeaders()
    calls.push(request.method() + ' ' + path)
    if (
      headers.authorization ||
      headers['new-api-user'] ||
      !headers.cookie?.includes('hub_fixture=private-cookie-fixture')
    )
      errors.push('credentials')
    if (path === '/hub-api/auth/session' && request.method() === 'GET')
      return route.fulfill({ json: { user: { id: 'local-fixture' }, csrf: 'session-form-proof' } })
    if (path === '/hub-api/account/sync/vault') {
      if (request.method() === 'GET')
        return body
          ? route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { ETag: etag },
              body,
            })
          : route.fulfill({ status: 404 })
      if (request.method() === 'PUT' || request.method() === 'DELETE') {
        if (headers.origin !== origin || headers['x-csrf-token'] !== 'session-form-proof')
          errors.push('csrf')
        const id = headers['idempotency-key'] ?? ''
        if (!/^[a-f0-9-]{36}$/.test(id) || writes.includes(id)) errors.push('idempotency')
        writes.push(id)
        if (
          !etag
            ? headers['if-none-match'] !== '*' || headers['if-match']
            : headers['if-match'] !== etag || headers['if-none-match']
        )
          errors.push('precondition')
        if (conflict) return route.fulfill({ status: 412 })
        if (request.method() === 'DELETE') {
          expect(request.postData()).toBeNull()
          expect(headers['content-type']).toBeUndefined()
          expect(headers['if-match']).toBe(etag)
          body = etag = ''
          return route.fulfill({ json: { ok: true } })
        }
        body = request.postData()!
        etag = '"' + createHash('sha256').update(body).digest('hex') + '"'
        return route.fulfill({ status: 200, headers: { ETag: etag }, body: '' })
      }
    }
    errors.push(path)
    return route.abort()
  })
  await page.goto(origin + '/client/#settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  const panel = page.locator('.sync-panel')
  await panel.getByLabel('独立同步口令', { exact: true }).fill(password)
  await panel.getByText('Astelume 云端加密金库（零知识）', { exact: true }).click()
  await page.evaluate(() =>
    localStorage.setItem(
      'astelume.knowledge.v1:sample',
      JSON.stringify({ id: 'sample', type: 'prompt', name: '金库测试条目', text: '仅在本机解密' }),
    ),
  )
  expect(calls).toEqual([])
  const pull = panel.getByRole('button', { name: '拉取云端金库并合并' })
  const push = panel.getByRole('button', { name: '推送到云端金库' })
  await pull.click()
  await expect(panel).toContainText('云端金库为空')
  await push.click()
  await expect(panel).toContainText('已推送云端金库')
  expect(body).not.toMatch(/private-cookie-fixture|session-form-proof|仅在本机解密|passphrase/)
  const snapshot = JSON.stringify(await decryptSync(body, password))
  expect(snapshot).toContain('仅在本机解密')
  expect(snapshot).not.toMatch(/private-cookie-fixture|session-form-proof|passphrase/)
  conflict = true
  await push.click()
  await expect(panel.getByRole('alert')).toContainText('版本冲突')
  expect(writes).toHaveLength(2)
  conflict = false
  await pull.click()
  await expect(panel).toContainText('已验证并合并')
  await push.click()
  await expect(panel).toContainText('已推送云端金库')
  expect(writes).toHaveLength(3)
  const remove = panel.getByRole('button', { name: '删除云端金库' })
  await remove.click()
  await page.getByRole('button', { name: '保留金库' }).click()
  expect(writes).toHaveLength(3)
  await remove.click()
  await page.getByRole('button', { name: '永久删除云端加密包' }).click()
  await expect(panel).toContainText('已删除云端金库，本机数据保持不变')
  await expect(remove).toHaveCount(0)
  expect(calls.filter((c) => c === 'GET /hub-api/auth/session')).toHaveLength(4)
  expect(await page.evaluate(() => localStorage.getItem('astelume.knowledge.v1:sample'))).toContain(
    '仅在本机解密',
  )
  expect(errors).toEqual([])
})
