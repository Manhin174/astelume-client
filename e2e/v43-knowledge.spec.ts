import { expect, test } from '@playwright/test'
import { button, composer, workspace, accessible } from './workspace'
import { navigate } from './navigation'
import { choose } from './controls'

test.use({ serviceWorkers: 'block' })
test('cloned categories, inline slash selection and @ parameter forms insert drafts without sending them', async ({
  page,
}) => {
  const { calls, errors, external } = await workspace(page, () => 'unexpected')
  await navigate(page, 'knowledge')
  await expect(page.locator('.prompt-library article')).toHaveCount(8)
  await choose(page.getByLabel('按分类筛选'), '开发调试')
  await expect(page.locator('.prompt-library article')).toHaveCount(2)
  await button(page, '克隆到我的预设 · 代码审查清单').click()
  await page.getByLabel('分类标签').fill('团队预设')
  await page.getByLabel('正文').fill('审查 {{语言}} 的 {{代码}}，使用 {{ 语言 }}')
  await button(page, '保存更改').click()
  await page.reload()
  await choose(page.getByLabel('按分类筛选'), '团队预设')
  await expect(page.locator('.library-items')).toContainText('代码审查清单')
  await navigate(page, 'workbench')
  await composer(page).fill('/代码')
  await page.getByRole('option', { name: /代码审查清单/ }).click()
  await expect(composer(page)).toBeFocused()
  await expect(composer(page)).toHaveValue('审查 {{语言}} 的 {{代码}}，使用 {{ 语言 }}')
  await page.keyboard.insertText('Go')
  await expect(composer(page)).toHaveValue('审查 Go 的 {{代码}}，使用 {{ 语言 }}')
  await composer(page).fill('@')
  await button(page, /代码审查清单/).click()
  const form = page.getByRole('dialog', { name: '填写预设参数' })
  await expect(form.locator('textarea')).toHaveCount(2)
  await form.getByLabel('语言').fill('Go')
  await expect(button(page, '填入对话')).toBeDisabled()
  await form.getByLabel('代码').fill('var a = "$&"')
  await button(page, '填入对话').click()
  await expect(composer(page)).toHaveValue('审查 Go 的 var a = "$&"，使用 Go')
  await composer(page).fill('保留前文 @')
  await button(page, /代码审查清单/).click()
  await button(page, '跳过，插入原文').click()
  await expect(composer(page)).toHaveValue('保留前文 审查 {{语言}} 的 {{代码}}，使用 {{ 语言 }}')
  expect({ calls, errors, external }).toEqual({ calls: [], errors: [], external: [] })
})
test('long documents can be indexed to the chosen project or split into local references', async ({
  page,
}) => {
  const { calls, errors, external } = await workspace(page, () => 'unexpected')
  await button(page, '新建项目').click()
  await page.getByLabel('项目名称').fill('项目索引')
  await button(page, '保存项目').click()
  await navigate(page, 'knowledge')
  await page.getByLabel('导入文档').setInputFiles({
    name: 'journal.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('cobalt journal.\n\n'.repeat(2000)),
  })
  await expect(button(page, '保存条目')).toBeDisabled()
  await button(page, '加入项目知识库').click()
  await expect(page.getByText(/已在项目中建立本地索引/)).toBeVisible()
  await button(page, '自动分块入库').click()
  await expect(page.locator('.library-items button')).toHaveCount(2)
  await page.setViewportSize({ width: 390, height: 844 })
  await accessible(page, 'mobile local library')
  await page.setViewportSize({ width: 1440, height: 900 })
  await navigate(page, 'workbench')
  await button(page, '在项目中新建 项目索引').click()
  await composer(page).fill('cobalt')
  await expect(page.locator('.project-chip')).toContainText('KB')
  expect({ calls, errors, external }).toEqual({ calls: [], errors: [], external: [] })
})
