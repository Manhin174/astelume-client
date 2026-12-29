import { test, expect, type Page } from '@playwright/test'
import { workspace, button, accessible, send, composer, welcome } from './workspace'
import { navigate } from './navigation'

test.use({ serviceWorkers: 'block' })
const local = 'http://127.0.0.1:1234'
const remote = 'https://other.test'
async function add(page: Page, name: string, model: string, key?: string) {
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await button(page, '新增网关').click()
  await page.getByLabel('配置名称').fill(name)
  if (key) {
    await page.getByLabel('独立网关地址').fill(remote)
    await page.getByLabel('独立密钥').fill(key)
  } else await button(page, 'LM Studio').click()
  await page.getByLabel('模型列表').fill(model)
  await expect(page.getByLabel('独立网关地址')).toHaveValue(key ? remote : local)
}

test('independent remote and loopback profiles cannot share credentials, cookies, models, drafts or history', async ({
  page,
}) => {
  const { errors, calls, external } = await workspace(page, () => 'legacy-response')
  await page
    .context()
    .addCookies([remote, local].map((url) => ({ name: 'session', value: 'fixture-cookie', url })))
  const requests: {
    url: string
    authorization?: string
    cookie?: string
    model: string
    body: string
  }[] = []
  for (const origin of [remote, local]) {
    await page.route(origin + '/**', async (route) => {
      const r = route.request()
      const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'POST,OPTIONS',
      }
      if (r.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
      const { authorization, cookie } = await r.allHeaders()
      requests.push({
        url: r.url(),
        authorization,
        cookie,
        model: r.postDataJSON().model,
        body: r.postData()!,
      })
      const delta = {
        choices: [
          {
            delta: { content: 'fixture-' + r.postDataJSON().model },
            index: 0,
            finish_reason: 'stop',
          },
        ],
      }
      return route.fulfill({
        headers,
        contentType: 'text/event-stream',
        body: 'data: ' + JSON.stringify(delta) + '\n\ndata: [DONE]\n\n',
      })
    })
  }
  await send(page, 'legacy-only-thread')
  await expect(page.getByText('legacy-response', { exact: true })).toBeVisible()
  await composer(page).fill('not-shared-draft')
  await add(page, 'Other', 'north-model', 'fixture-inference')
  await button(page, '保存并切换').click()
  await expect(page.getByText(/不能复用其他网关凭据/)).toBeVisible()
  await page.getByLabel('独立密钥').fill('separate-remote-key')
  await accessible(page, 'add profile')
  await button(page, '保存并切换').click()
  await expect(page.getByText('已切换至独立网关')).toBeVisible()
  await navigate(page, 'workbench')
  await expect(button(page, '选择模型 north-model')).toBeVisible()
  await expect(composer(page)).toHaveValue('')
  await expect(welcome(page)).toBeVisible()
  await send(page, 'remote-only-thread')
  await expect(page.getByText('fixture-north-model', { exact: true })).toBeVisible()
  await add(page, 'Loop', 'local-model')
  await expect(page.getByLabel('独立密钥')).toHaveValue('')
  await button(page, '保存并切换').click()
  await expect(page.locator('.profile-choice button[aria-pressed=true]')).toContainText('Loop')
  await navigate(page, 'workbench')
  await expect(button(page, '选择模型 local-model')).toBeVisible()
  await expect(welcome(page)).toBeVisible()
  await send(page, 'local-only-thread')
  await expect(page.getByText('fixture-local-model', { exact: true })).toBeVisible()
  expect(
    requests.map(({ url, authorization, cookie, model }) => ({
      url,
      authorization,
      cookie,
      model,
    })),
  ).toEqual([
    {
      url: remote + '/v1/chat/completions',
      authorization: 'Bearer separate-remote-key',
      cookie: undefined,
      model: 'north-model',
    },
    {
      url: local + '/v1/chat/completions',
      authorization: undefined,
      cookie: undefined,
      model: 'local-model',
    },
  ])
  expect(requests[0]!.body).not.toMatch(/legacy-only-thread|not-shared-draft/)
  expect(requests[1]!.body).not.toMatch(
    /legacy-only-thread|not-shared-draft|remote-only-thread|north-model/,
  )
  await page.keyboard.press('Control+k')
  await button(page, '全库搜索').click()
  await page.getByLabel('搜索消息正文').fill('remote-only-thread')
  await expect(page.locator('.library-results button')).toHaveCount(0)
  await button(page, '含其他工作区（只读）').click()
  await page.locator('.library-results button').filter({ hasText: '其他工作区' }).first().click()
  await expect(button(page, '返回搜索结果')).toBeVisible()
  await expect(page.locator('dialog')).toContainText('fixture-north-model')
  await page.keyboard.press('Escape')
  await expect(button(page, '选择模型 local-model')).toBeVisible()
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await button(page, '移除网关 Loop').click()
  await button(page, '确认移除').click()
  await expect(page.locator('.profile-choice button[aria-pressed=true]')).toContainText('Astelume')
  await page.locator('.profile-choice button').filter({ hasText: '手动网关' }).click()
  await navigate(page, 'workbench')
  await expect(button(page, '选择模型 atlas')).toBeVisible()
  await expect(page.getByText('legacy-response', { exact: true })).toBeVisible()
  await page.reload()
  await expect(button(page, '选择模型 atlas')).toBeVisible()
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '网关与账号' }).click()
  await expect(page.locator('.profile-choice')).toHaveCount(3)
  await page.locator('.profile-choice button').filter({ hasText: 'Other' }).click()
  await navigate(page, 'workbench')
  await expect(page.getByText('fixture-north-model', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /separate-remote-key|fixture-inference|fixture-cookie/,
  )
  expect(calls).toHaveLength(1)
  expect(errors).toEqual([])
  expect(external).toEqual([])
})
