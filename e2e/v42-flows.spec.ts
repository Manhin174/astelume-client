import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { accessible, button, composer, gate, send, start, workspace } from './workspace'
import { navigate } from './navigation'
test.use({ serviceWorkers: 'block' })
const upload = (name: string, content: string) => ({
  name,
  mimeType: name.endsWith('.json') ? 'application/json' : 'text/plain',
  buffer: Buffer.from(content),
})
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization,x-api-key,x-goog-api-key,content-type,x-astelume-group,accept,anthropic-version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

test('redaction covers text files, one-time consent never replays, and a gateway credential cannot be sent', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, () => 'ok')
  const check = page.getByRole('region', { name: '发送前核对' })
  await composer(page).fill('Tell ghp_mockexample1234 at 13800138000')
  await page
    .locator('.composer input[type=file]')
    .setInputFiles(upload('memo.md', 'sk-fixture-for-guard'))
  await expect(page.locator('.file-chip')).toContainText('memo.md')
  await button(page, '发送消息').click()
  await expect(check).toContainText('GitHub')
  await expect(check).toContainText('大陆手机号')
  await expect(check).toContainText('[REDACTED_KEY_1]')
  await expect(check).not.toContainText('sk-fixture')
  expect(calls).toHaveLength(0)
  await accessible(page, 'redaction bar')
  await button(page, '返回修改').click()
  await expect(check).toHaveCount(0)
  await expect(composer(page)).toHaveValue(/ghp_/)
  await button(page, '发送消息').click()
  await button(page, '打码后发送').click()
  await expect(page.locator('.answer .markdown')).toHaveCount(1)
  expect(JSON.stringify(calls[0])).toContain('REDACTED_KEY')
  expect(JSON.stringify(calls[0])).not.toMatch(/ghp_|13800138000|sk-fixture/)
  await composer(page).fill('this time only 13900139000')
  await button(page, '发送消息').click()
  await button(page, '本次放行').click()
  await expect(page.locator('.answer .markdown')).toHaveCount(2)
  expect(JSON.stringify(calls[1])).toContain('13900139000')
  await send(page, 'next turn')
  await expect(page.locator('.answer .markdown')).toHaveCount(3)
  expect(JSON.stringify(calls[2])).not.toContain('13900139000')
  await composer(page).fill('accidental fixture-inference')
  await button(page, '发送消息').click()
  await expect(check).toContainText('网关凭据')
  await expect(button(page, '本次放行')).toHaveCount(0)
  await button(page, '打码后发送').click()
  await expect(page.locator('.answer .markdown')).toHaveCount(4)
  expect(JSON.stringify(calls)).not.toContain('fixture-inference')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(
    /ghp_mock|sk-fixture|13800138000|13900139000|fixture-inference/,
  )
  expect(errors).toEqual([])
})
test('threshold checks use actual model groups, can switch, compact and display soft daily and monthly limits', async ({
  page,
}) => {
  const { calls } = await workspace(page, () => 'a short reply')
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '对话、语音与预算' }).click()
  await page.getByLabel('上下文阈值（Tokens）').fill('1')
  await page.getByLabel('每日软预算（美元）').fill('0.001')
  await page.getByLabel('每月软预算（美元）').fill('0.0008')
  await button(page, '保存预算').click()
  await navigate(page, 'workbench')
  await page.locator('.composer .group-capsule').click()
  await page.locator('.quick-group:visible button').filter({ hasText: /base/ }).click()
  await composer(page).fill('example text for budget confirmation')
  await button(page, '发送消息').click()
  await expect(button(page, /切换低价分组 · saving/)).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(page, /切换低价分组 · saving/).click()
  await expect(page.locator('.composer .group-capsule')).toContainText('saving')
  await page.locator('.composer .group-capsule').click()
  await page.locator('.quick-group:visible button').filter({ hasText: /base/ }).click()
  await button(page, '发送消息').click()
  await button(page, '确认发送').click()
  await expect(page.locator('.answer .markdown')).toContainText('a short reply')
  await expect(page.locator('.budget-progress')).toContainText('已达 80%')
  await expect(page.locator('.budget-progress')).toContainText('已达 100%')
  expect(calls[0]?.group).toBe('base')
  await composer(page).fill('keep this next draft')
  await button(page, '发送消息').click()
  await button(page, '先压缩上下文').click()
  await expect(composer(page)).toHaveValue('keep this next draft')
  expect(calls).toHaveLength(1)
})
test('fetch compares two clean context chips, rejects private URLs and recovers after CORS failure', async ({
  page,
}) => {
  const { calls, external } = await workspace(page, () => 'comparison')
  const requests: string[] = []
  await page.route('https://news.test/**', async (route) => {
    const req = route.request()
    requests.push(req.url())
    expect(req.headers().authorization).toBeUndefined()
    expect(req.headers().cookie).toBeUndefined()
    expect(req.headers().referer).toBeUndefined()
    const name = new URL(req.url()).pathname.slice(1)
    if (name === 'blocked') return route.abort('accessdenied')
    return route.fulfill({
      headers: cors,
      contentType: 'text/html',
      body:
        '<title>Story ' +
        name +
        '</title><meta name="author" content="writer"><nav>exclude me</nav><article>Passage ' +
        name +
        '<script>fetch("https://outside.invalid/")</script></article>',
    })
  })
  await composer(page).fill('/fetch http://127.2.3.4')
  await button(page, /读取网页正文/).click()
  await expect(page.locator('.webpage-action')).toContainText('公开')
  expect(requests).toEqual([])
  await composer(page).fill('https://news.test/blocked')
  await button(page, /读取网页正文/).click()
  await expect(page.locator('.webpage-action')).toContainText('CORS')
  await composer(page).fill('/fetch https://news.test/one https://news.test/two')
  await composer(page).press('Enter')
  await expect(page.locator('.file-chip')).toHaveCount(2)
  await expect(composer(page)).toHaveValue('')
  expect(calls).toHaveLength(0)
  await send(page, 'compare articles')
  await expect(page.locator('.answer .markdown')).toHaveText('comparison')
  const msg = JSON.stringify(calls[0]?.messages)
  expect(msg).toMatch(/Passage one[\s\S]*Passage two/)
  expect(msg).not.toMatch(/exclude me|outside.invalid|forbidden/)
  expect(external).toEqual([])
})
test('BM25 indexes multiple documents locally, injects matching passages and opt-in embeddings switch to RRF', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, () => 'As documented [KB-1]')
  const embedded: string[][] = []
  await page.route('https://workbench.test/v1/embeddings', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const input = route.request().postDataJSON().input as string[]
    embedded.push(input)
    return route.fulfill({
      headers: cors,
      json: {
        data: input.map((s, index) => ({
          index,
          embedding: s.includes('cobalt') ? [1, 0] : [0, 1],
        })),
      },
    })
  })
  await button(page, '新建项目').click()
  await page.getByLabel('项目名称').fill('Field notes')
  await button(page, '保存项目').click()
  await button(page, '编辑项目 Field notes').click()
  await page
    .getByLabel('添加知识库文档')
    .setInputFiles([
      upload('source.md', 'cobalt is blue.'),
      upload('code.ts', 'const chromium = "metal"'),
    ])
  await expect(page.getByText('新增 2 份文档')).toBeVisible()
  await button(page, '保存项目').click()
  await button(page, '在项目中新建 Field notes').click()
  await composer(page).fill('cobalt')
  await expect(page.locator('.project-chip')).toContainText('KB 1')
  await send(page)
  await expect(button(page, /^\[KB-1\] source.md/)).toBeVisible()
  expect(calls[0]?.system).toContain('cobalt is blue.')
  expect(calls[0]?.system).not.toContain('chromium')
  expect(embedded).toEqual([])
  await button(page, /^\[KB-1\] source.md/).click()
  await expect(page.locator('.kb-passage mark')).toHaveText('cobalt is blue.')
  await button(page, '前往项目资料').click()
  const reference = page.locator('[data-reference="true"]')
  await expect(reference).toBeFocused()
  await expect(reference).toContainText('source.md')
  await page.keyboard.press('Escape')
  await button(page, '编辑项目 Field notes').click()
  await page.getByRole('switch', { name: 'Embedding 混合检索' }).click()
  expect(embedded).toEqual([])
  await button(page, '确认发送分段并生成向量').click()
  await expect(page.getByText(/向量已在本机保存/)).toBeVisible()
  await button(page, '保存项目').click()
  await composer(page).fill('unknown semantic concept')
  await expect(page.locator('.project-chip')).toContainText('RRF')
  await send(page)
  await expect(page.locator('.answer .markdown')).toHaveCount(2)
  expect(calls[1]?.system).toContain('chromium')
  expect(embedded).toHaveLength(3)
  await composer(page).fill('13800138000')
  await button(page, '发送消息').click()
  await expect(button(page, '打码后发送')).toBeVisible()
  expect(embedded).toHaveLength(3)
  await button(page, '返回修改').click()
  await composer(page).fill('clean question')
  await page
    .locator('.composer input[type=file]')
    .setInputFiles(upload('private.txt', '13900139000'))
  await expect(page.locator('.file-chip')).toContainText('private.txt')
  await button(page, '发送消息').click()
  await expect(button(page, '打码后发送')).toBeVisible()
  expect(embedded).toHaveLength(3)
  await button(page, '打码后发送').click()
  await expect(page.locator('.answer .markdown')).toHaveCount(3)
  expect(JSON.stringify(calls[2])).not.toContain('13900139000')
  expect(embedded).toHaveLength(3)
  expect(errors).toEqual([])
})
test('Ctrl+K library filters jump to the matched code-bearing message and show its exact highlighted excerpt', async ({
  page,
}) => {
  const { errors } = await workspace(page, () => 'source notes\n~~~ts\nconst sought = 73\n~~~')
  await send(page, 'a search question')
  await expect(page.locator('.answer .markdown')).toHaveCount(1)
  await button(page, /^管理会话 /)
    .first()
    .click()
  await button(page, '星标').click()
  await button(page, '新建对话').click()
  await page.keyboard.press('Control+k')
  await button(page, '全库搜索').click()
  await page.getByLabel('搜索消息正文').fill('notes')
  await page.getByLabel('代码语言').fill('typescript')
  await page.getByLabel('代码片段').fill('sought')
  await page.getByRole('dialog').getByLabel('模型', { exact: true }).fill('atl')
  await page.getByRole('dialog').getByLabel('分组', { exact: true }).fill('auto')
  await page.getByLabel('开始日期').fill('2020-01-01')
  await page.getByRole('dialog').getByRole('button', { name: '仅星标', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '含产物', exact: true }).click()
  await expect(page.locator('.library-results mark')).toHaveText('sought')
  await accessible(page, 'library search')
  await page.locator('.library-results > button').click()
  await expect(page.locator('.answer[data-found]')).toContainText('sought')
  expect(errors).toEqual([])
})
test('evaluation displays two-by-two output and timing, masks CSV input, supports scores, reports and cancellation', async ({
  page,
}) => {
  const hold = gate()
  const { calls } = await workspace(page, async (_, i) => {
    if (i >= 4) await hold.wait
    return 'result ' + i
  })
  await navigate(page, 'eval')
  await page.getByLabel('提示词模板').fill('inspect {{name}}')
  await page
    .getByLabel('导入评测样例')
    .setInputFiles(upload('samples.csv', 'name\n"first, last"\n13800138000'))
  await button(page, '添加目标').click()
  await choose(page.getByLabel('评测分组 1'), 'saving')
  await button(page, '运行评测').click()
  await expect(button(page, '打码后发送')).toBeVisible()
  expect(calls).toHaveLength(0)
  await button(page, '打码后发送').click()
  await expect(page.getByText('4 / 4 · 成功率 100%')).toBeVisible()
  expect(calls).toHaveLength(4)
  expect(calls.filter((c) => c.group === 'saving')).toHaveLength(2)
  expect(JSON.stringify(calls)).not.toContain('13800138000')
  await expect(page.locator('.eval-matrix td pre')).toHaveCount(4)
  await choose(page.getByLabel('样例 1 目标 1 评分'), '5')
  const file = page.waitForEvent('download')
  await button(page, '导出 CSV 报告').click()
  const csv = await readFile(await (await file).path(), 'utf8')
  expect(csv).toContain('TTFT')
  expect(csv).toContain('"100","5"')
  expect(csv).toContain('REDACTED_PHONE')
  await choose(page.getByLabel('评测并发数'), '1')
  await button(page, '运行评测').click()
  await button(page, '打码后发送').click()
  await expect.poll(() => calls.length).toBe(5)
  await button(page, '停止评测').click()
  hold.release()
  await expect(page.locator('.eval-matrix td strong')).toHaveText([
    '已停止',
    '已停止',
    '已停止',
    '已停止',
  ])
  expect(calls).toHaveLength(5)
})
test('migration is preview-only until accepted and print uses the complete selected transcript', async ({
  page,
}) => {
  await start(page)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  const json = JSON.stringify([
    {
      name: 'Imported chat',
      chat_messages: [
        { sender: 'human', text: 'test migration' },
        {
          sender: 'assistant',
          text:
            'Complete\n~~~js\n' +
            Array.from({ length: 50 }, (_, i) => 'console.log(' + i + ')').join('\n') +
            '\n~~~',
        },
      ],
    },
  ])
  await page.getByLabel('选择会话文件').setInputFiles(upload('conversations.json', json))
  await expect(page.getByRole('region', { name: '导入预览' })).toContainText('1 个会话 · 2 条消息')
  await button(page, '取消导入').click()
  await navigate(page, 'workbench')
  await expect(button(page, '管理会话 Imported chat')).toHaveCount(0)
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '数据、备份与同步' }).click()
  await page.getByLabel('选择会话文件').setInputFiles(upload('conversations.json', json))
  await button(page, '确认导入本机').click()
  await expect(page.getByText('已导入 1 个会话')).toBeVisible()
  await page.getByLabel('独立备份口令').fill('local archive fixture 42')
  const output = page.waitForEvent('download')
  await button(page, '导出加密全库备份').click()
  const backup = await readFile(await (await output).path(), 'utf8')
  expect(backup).not.toMatch(/Imported chat|local archive fixture/)
  expect(JSON.parse(backup).format).toBe('astelume.library.encrypted.v1')
  await page.getByLabel('独立备份口令').fill('local archive fixture 42')
  await page.getByLabel('选择会话文件').setInputFiles(upload('restore.json', backup))
  await expect(button(page, '确认导入本机')).toBeVisible()
  await button(page, '取消导入').click()
  await navigate(page, 'workbench')
  await button(page, '管理会话 Imported chat').click()
  const md = page.waitForEvent('download')
  await button(page, '导出单会话 Markdown').click()
  expect(await readFile(await (await md).path(), 'utf8')).toContain('console.log(49)')
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.printed = 'true'
    }
  })
  await button(page, '管理会话 Imported chat').click()
  await button(page, '打印或导出 PDF').click()
  await expect(page.locator('html')).toHaveAttribute('data-printed', 'true')
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.print-sheet')).toContainText('console.log(49)')
  await expect(page.locator('.nav-rail')).toBeHidden()
  expect((await page.pdf()).byteLength).toBeGreaterThan(1000)
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await expect(page.locator('.print-sheet')).toHaveCount(0)
})
