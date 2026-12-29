import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { accessible, button, composer, pixel, send, workspace } from './workspace'

test.use({ serviceWorkers: 'block' })

async function addLibrary(page: Page) {
  await page.evaluate(() => {
    for (const entry of [
      { id: 'preset', name: '审查流程', type: 'prompt', text: '请审查此流程' },
      { id: 'note', name: '蓝色参考', type: 'reference', text: 'the blue reference' },
      { id: 'other', name: '其他参考', type: 'reference', text: 'private reference' },
    ])
      localStorage.setItem('astelume.knowledge.v1:' + entry.id, JSON.stringify(entry))
  })
}
test('three image protocols, drag and drop context, clipboard, vision switch, picker, slash commands and token cost', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, () => '附件已收到')
  await addLibrary(page)
  const input = composer(page)
  await input.fill('/')
  const commands = page.getByRole('listbox', { name: '斜杠命令' })
  await expect(commands).toBeVisible()
  await accessible(page, '斜杠指令')
  await expect(commands.getByRole('option').first()).toContainText('审查流程')
  await input.press('ArrowDown')
  await input.press('Enter')
  await expect(input).toHaveValue(/架构师/)
  await input.fill('/审查流程')
  await input.press('Enter')
  await expect(input).toHaveValue('请审查此流程')
  await input.fill('图文提问')
  await input.evaluate((el, base64) => {
    const data = new DataTransfer()
    data.items.add(
      new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'clip.png', {
        type: 'image/png',
      }),
    )
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true }),
    )
  }, pixel)
  await expect(page.locator('.composer').getByAltText('clip.png')).toBeVisible()
  await expect(button(page, '发送消息')).toBeDisabled()
  await button(page, '换用视觉模型').click()
  await expect(button(page, '选择模型 lumen')).toBeVisible()
  await page.locator('.chat-canvas').evaluate((form) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(
      new File(['const local: number = 123'], 'context.ts', { type: 'text/plain' }),
    )
    for (const type of ['dragover', 'drop'])
      form.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('.composer .file-chip').last()).toContainText('context.ts')
  await expect(page.locator('.composer .file-chip').last()).toContainText('Tokens')
  await expect(input).toHaveValue('图文提问')
  await page.getByLabel('上传图片或文本文件').setInputFiles({
    name: 'second.png',
    buffer: Buffer.from(pixel, 'base64'),
    mimeType: 'image/png',
  })
  await button(page, '移除 second.png').click()
  await expect(page.locator('.composer .file-chip')).toHaveCount(2)
  await page.locator('.composer .group-capsule').click()
  await page
    .locator('.quick-group:visible')
    .getByRole('button', { name: /saving/ })
    .click()
  await expect(page.locator('.estimate')).toHaveText(/≈ [1-9]\d* Tokens · \$0\.\d+/)
  await send(page)
  const dataUrl = 'data:image/png;base64,' + pixel
  const text = '【本地参考资料 · context.ts】\nconst local: number = 123\n【资料结束】\n\n图文提问'
  expect(calls[0]).toMatchObject({ path: '/v1/chat/completions', model: 'lumen', group: 'saving' })
  expect(calls[0]!.messages[0]?.content).toEqual([
    { type: 'image_url', image_url: { url: dataUrl } },
    { type: 'text', text },
  ])
  await page.reload()
  await expect(page.locator('.user-message img')).toHaveAttribute('src', dataUrl)
  await expect(page.locator('.user-message .user-text')).toHaveText('图文提问')
  await button(page, '会话参数').click()
  await button(page, 'Responses').click()
  await send(page, '追问一')
  expect(calls[1]!.messages[0]?.content).toEqual([
    { type: 'input_image', image_url: dataUrl },
    { type: 'input_text', text },
  ])
  await button(page, 'Messages').click()
  await send(page, '追问二')
  expect(calls[2]!.messages[0]?.content).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixel } },
    { type: 'text', text },
  ])
  expect(errors).toEqual([])
})

test('answer version carousel, model and group redo, continuation, fork, historic edit and deletion survive reopening', async ({
  page,
}) => {
  const { calls, errors } = await workspace(
    page,
    ({ model }, i) => '答复 ' + model + ' #' + (i + 1),
  )
  const answer = page.locator('.message-flow .answer').first()
  await send(page, '起点')
  await expect(answer.locator('.markdown')).toHaveText('答复 atlas #1')
  await button(page, '重新生成').click()
  await expect(answer.locator('.markdown')).toHaveText('答复 atlas #2')
  await button(page, '上一版本').click()
  await expect(answer.locator('.markdown')).toHaveText('答复 atlas #1')
  await button(page, '切换模型或分组重答').click()
  await button(page, /查看分组 zenith/).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /saving/ })
    .click()
  await expect(answer.locator('.markdown')).toHaveText('答复 zenith #3')
  expect(calls[2]).toMatchObject({
    model: 'zenith',
    group: 'saving',
    messages: [{ role: 'user', content: '起点' }],
  })
  await button(page, '继续生成').click()
  await expect(answer.locator('.markdown')).toContainText('答复 zenith #3答复 zenith #4')
  expect(calls[3]?.messages.at(-2)?.content).toBe('答复 zenith #3')
  await button(page, '上一版本').click()
  await button(page, '上一版本').click()
  await expect(answer.locator('.version-nav')).toHaveText('2 / 4')
  await page.reload()
  await expect(answer.locator('.markdown')).toHaveText('答复 atlas #2')
  await button(page, '下一版本').click()
  await send(page, '后续问题')
  expect(calls[4]?.messages.map((m) => m.content)).toEqual(['起点', '答复 zenith #3', '后续问题'])
  await answer.getByRole('button', { name: '从此处分叉' }).click()
  await expect(button(page, '返回来源会话')).toBeVisible()
  await expect(page.locator('.message-flow .user-message')).toHaveCount(1)
  await send(page, '分支问题')
  expect(calls[5]?.messages.map((m) => m.content)).toEqual(['起点', '答复 zenith #3', '分支问题'])
  await button(page, '返回来源会话').click()
  await expect(page.locator('.message-flow')).toContainText('后续问题')
  await page.locator('.user-message').first().getByRole('button', { name: '编辑并重生成' }).click()
  await page.getByLabel('编辑消息').fill('重写起点')
  await page.locator('.edit-message').getByRole('button', { name: '编辑并重生成' }).click()
  await expect(answer.locator('.markdown')).toHaveText('答复 atlas #7')
  expect(calls[6]?.messages).toEqual([{ role: 'user', content: '重写起点' }])
  await button(page, '删除回答').click()
  await button(page, '确认删除').click()
  await expect(page.locator('.message-flow .answer')).toHaveCount(0)
  await button(page, '返回来源会话').click()
  await expect(answer.locator('.version-nav')).toHaveText('3 / 4')
  await expect(page.locator('.message-flow .answer')).toHaveCount(2)
  expect(errors).toEqual([])
})

test('project folders isolate local reference material, organize and search the transcript and export just one thread', async ({
  page,
}) => {
  const { calls, errors } = await workspace(page, (_req, i) =>
    i === 0 ? '检索专用关键词 ABC123' : '无项目资料',
  )
  await addLibrary(page)
  await button(page, '新建项目').click()
  await page.getByLabel('项目名称').fill('设计组')
  await page.getByLabel('项目系统提示词').fill('仅限蓝色项目')
  await page.getByRole('checkbox', { name: '蓝色参考' }).check()
  await button(page, '保存项目').click()
  await button(page, '在项目中新建 设计组').click()
  await expect(page.locator('.project-chip')).toHaveText('设计组')
  await send(page, '项目对话')
  expect(calls[0]?.system).toContain('仅限蓝色项目')
  expect(calls[0]?.system).toContain('the blue reference')
  expect(calls[0]?.system).not.toContain('private reference')
  expect(calls[0]?.messages.at(-1)?.content).toBe('项目对话')
  await button(page, '编辑项目 设计组').click()
  await page.getByLabel('项目名称').fill('蓝色项目')
  await button(page, '保存项目').click()
  await page.locator('.thread-title').click()
  await page.getByLabel('会话标题').fill('新标题')
  await page.getByLabel('会话标题').press('Enter')
  await expect(page.locator('.folder .history-item')).toContainText('新标题')
  await button(page, '管理会话 新标题').click()
  await button(page, '星标').click()
  await button(page, '新建对话').click()
  await send(page, '独立会话')
  expect(calls[1]?.system).toBeUndefined()
  expect(JSON.stringify(calls[1])).not.toContain('reference')
  await button(page, '管理会话 独立会话').click()
  await button(page, '置顶').click()
  await expect(page.locator('.history-list section').first()).toContainText('置顶')
  await button(page, '仅星标会话').click()
  await expect(page.locator('.history-item')).toHaveCount(1)
  await button(page, '仅星标会话').click()
  await page.getByLabel('搜索会话').fill('检索A13')
  await expect(page.locator('.history-item')).toHaveCount(1)
  await expect(page.locator('.history-item')).toContainText('新标题')
  await page.getByLabel('搜索会话').clear()
  for (const format of ['JSON', 'Markdown']) {
    await button(page, '管理会话 新标题').click()
    const pending = page.waitForEvent('download')
    await button(page, '导出单会话 ' + format).click()
    const file = await pending
    const contents = await readFile(await file.path(), 'utf8')
    expect(contents).toContain('ABC123')
    expect(contents).not.toMatch(/独立会话|the blue reference|private reference|仅限蓝色项目/)
    if (format === 'JSON') expect(JSON.parse(contents)).toHaveLength(1)
  }
  await page
    .locator('.history-item')
    .filter({ hasText: '独立会话' })
    .dragTo(page.locator('.folder'))
  await expect(page.locator('.folder .history-item')).toHaveCount(2)
  await page.reload()
  await expect(page.locator('.folder .history-item')).toHaveCount(2)
  await button(page, '编辑项目 蓝色项目').click()
  await button(page, '删除项目').click()
  await button(page, '确认删除').click()
  await expect(page.locator('.folder')).toHaveCount(0)
  await expect(page.locator('.history-item')).toHaveCount(2)
  await button(page, '新标题').click()
  await send(page, '删除项目后')
  expect(calls[2]?.system).toBeUndefined()
  expect(errors).toEqual([])
})
