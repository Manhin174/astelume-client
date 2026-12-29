import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('Web exports only a private host template and keeps remote controls offline', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (req) => {
    if (!req.url().startsWith('http://127.0.0.1:4178/')) requests.push(req.url())
  })
  page.on('websocket', (ws) => requests.push(ws.url()))
  await page.goto('/#remote')
  await expect(page.getByText('浏览器可准备主机配置')).toBeVisible()
  await expect(page.getByLabel('一次性配对码')).toHaveCount(0)
  const button = page.getByRole('button', { name: '导出主机配置' })
  const ip = page.getByLabel('主机私网 IPv4')
  const root = page.getByLabel('允许的工作区根目录')
  await root.fill('D:\\Projects\\..\\outside')
  await expect(button).toBeDisabled()
  await root.fill('D:\\Projects\\demo')
  await ip.fill('0.0.0.0')
  await expect(button).toBeDisabled()
  await ip.fill('100.90.4.1')
  const download = page.waitForEvent('download')
  await button.click()
  const data = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(data).toEqual({
    listen: '100.90.4.1:8976',
    allowed_workspaces: { project: 'D:\\Projects\\demo' },
  })
  await page.getByLabel('RustDesk 设备 ID').fill('123456789')
  await expect(page.getByRole('button', { name: '复制 RustDesk 入口' })).toBeEnabled()
  await page.getByLabel('Sunshine 管理地址').fill('https://localhost:47990/?token=fixture')
  await expect(page.getByRole('button', { name: '打开 Sunshine' })).toBeDisabled()
  await page.getByLabel('Sunshine 管理地址').fill('https://localhost:47990/')
  await expect(page.getByRole('button', { name: '打开 Sunshine' })).toBeEnabled()
  expect(requests).toEqual([])
})
