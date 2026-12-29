import { expect, test } from '@playwright/test'
import { button, workspace, accessible } from './workspace'
import { navigate } from './navigation'
import { choose } from './controls'
test.use({ serviceWorkers: 'block' })
test('published groups, copy-only DSH install verification and secure Gemini shell scripts', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          Reflect.set(window, 'clip', text)
        },
      },
    })
  })
  const { calls, errors, external } = await workspace(page, () => 'unexpected')
  const clip = async () => page.evaluate(() => Reflect.get(window, 'clip') as string)
  await navigate(page, 'connect')
  const group = page.getByRole('combobox', { name: '分组', exact: true })
  await choose(group, 'saving')
  await expect(group).toContainText('0.25×')
  await expect(page.getByRole('heading', { name: 'DSH (dsh-astelume v0.4.0)' })).toBeVisible()
  await button(page, '复制GitHub 安装命令').click()
  expect(await clip()).toBe('dsh plugin --profile web add github:Manhin174/dsh-astelume#v0.4.0')
  await button(page, '复制官网 TGZ 安装命令').click()
  expect(await clip()).toContain('https://astelume.cc.cd/astelume/dsh-astelume-0.4.0.tgz')
  await page.getByText('检查 SHA-256 与本地安装').click()
  await button(page, '复制SHA-256 校验命令').click()
  expect(await clip()).toContain('Get-FileHash -Algorithm SHA256')
  await button(page, '复制Gemini CLI PowerShell 脚本').click()
  expect(await clip()).toContain('$env:GEMINI_API_KEY')
  expect(await clip()).not.toContain('fixture-inference')
  await button(page, 'Bash 脚本').click()
  await button(page, '复制Gemini CLI Bash 脚本').click()
  expect(await clip()).toContain("export GOOGLE_GEMINI_BASE_URL='https://astelume.cc.cd'")
  expect(await clip()).not.toContain('fixture-inference')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.opt-toast')).toHaveCount(0)
  await accessible(page, 'mobile connection guides')
  expect({ calls, errors, external }).toEqual({ calls: [], errors: [], external: [] })
})
