import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('redacted MCP file preview, encrypted backup, failed verification and one-entry restore stay local', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (req) => {
    if (!req.url().startsWith('http://127.0.0.1:4178/')) requests.push(req.url())
  })
  await page.goto('/#mcp')
  const input = page.getByLabel('选择配置文件')
  const data = {
    mcpServers: {
      tool: {
        command: 'fixture-exe',
        args: ['fixture-args'],
        env: {
          API_KEY: 'fixture-key',
          TOKEN: 'fixture-value',
          SECRET: 'fixture-other',
          PASSWORD: 'fixture-password',
        },
      },
      docs: { url: 'https://docs.test/mcp' },
      auth: { url: 'https://docs.test/mcp?sig=fixture-query' },
    },
  }
  await input.setInputFiles({
    name: 'mcp.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  })
  await expect(page.getByText('API_KEY ····')).toBeVisible()
  await expect(page.locator('.mcp-workspace')).not.toContainText('fixture-')
  await expect(page.getByRole('button', { name: '探测所选服务' })).toHaveCount(0)
  const pass = page.getByLabel('备份口令')
  await pass.fill('local test passphrase')
  const file = page.waitForEvent('download')
  await page.getByRole('button', { name: '加密导出' }).click()
  const path = await (await file).path()
  const encrypted = await readFile(path, 'utf8')
  expect(encrypted).not.toMatch(/fixture-|docs\.test|API_KEY|passphrase/)
  await expect(pass).toHaveValue('')
  await page.getByRole('button', { name: '清空预览' }).click()
  await pass.fill('wrong passphrase')
  const upload = page.getByLabel('验证并导入')
  const blob = { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(encrypted) }
  await upload.setInputFiles(blob)
  await expect(page.getByText(/备份验证失败/)).toBeVisible()
  await expect(page.getByText(/备份验证通过/)).toHaveCount(0)
  await pass.fill('local test passphrase')
  await upload.setInputFiles(blob)
  await expect(page.getByText(/备份验证通过/)).toBeVisible()
  await expect(page.getByRole('button', { name: '恢复 tool' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '恢复 auth' })).toHaveCount(0)
  await page.getByRole('button', { name: '恢复 docs' }).click()
  const restored = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载配置文件' }).click()
  const json = JSON.parse(await readFile(await (await restored).path(), 'utf8'))
  expect(json).toEqual({ mcpServers: { docs: { type: 'http', url: 'https://docs.test/mcp' } } })
  expect(requests).toEqual([])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/fixture-|passphrase/)
})
