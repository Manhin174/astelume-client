import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { inspectWave4 } from './wave4'

test('sing-box 拓扑可切换、脱敏导出且拒绝无效链路', async ({ page }) => {
  await page.goto('/#network')
  await page.getByRole('button', { name: 'sing-box JSON' }).click()
  await choose(page.getByLabel('前置协议'), 'trojan')
  await choose(page.getByLabel('落地协议'), 'socks5')
  await page.getByText('查看脱敏 JSON 模板').click()
  await page
    .locator('.net-details')
    .getByRole('button', { name: /展开全部/ })
    .click()
  await expect(page.locator('.net-details code')).toContainText('detour')
  await inspectWave4(page, 'web-sing-box-1440')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出 JSON' }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe('astelume-chain.json')
  const raw = await readFile(await file.path(), 'utf8')
  const cfg = JSON.parse(raw)
  expect(cfg.inbounds[0]).toMatchObject({ type: 'mixed', listen: '127.0.0.1', listen_port: 7890 })
  expect(cfg.outbounds[1]).toMatchObject({
    type: 'socks',
    network: 'tcp',
    detour: cfg.outbounds[0].tag,
  })
  expect(cfg.route.rules).toContainEqual({ network: 'udp', action: 'reject' })
  expect(raw).not.toMatch(/username|password|secret|external-controller/)
  await page.getByLabel('前置主机').fill('100.64.0.1')
  await expect(page.getByRole('button', { name: '导出 JSON' })).toBeDisabled()
  await page.getByRole('button', { name: 'mihomo YAML' }).click()
  await expect(page.getByRole('button', { name: '导出 YAML' })).toBeDisabled()
})
test('Web preview validates two hops, exports safe YAML and never calls a core or external service', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (req) => {
    if (!req.url().startsWith('http://127.0.0.1:4178/')) requests.push(req.url())
  })
  await page.goto('/#network')
  await expect(page.getByText('本页仅作配置预览')).toBeVisible()
  await page.getByLabel('前置主机').fill('node.test')
  await page.getByLabel('落地主机').fill('127.0.0.1')
  const button = page.getByRole('button', { name: '导出 YAML' })
  await expect(button).toBeDisabled()
  await page.getByLabel('落地主机').fill('exit.test')
  await choose(page.getByLabel('落地协议'), 'socks5')
  await page.getByLabel('本地混合端口').fill('9876')
  await page.getByText('查看脱敏 YAML 模板').click()
  await expect(page.locator('.net-details code')).toContainText('dialer-proxy')
  await inspectWave4(page, 'web-mihomo-1440')
  const download = page.waitForEvent('download')
  await button.click()
  const file = await download
  const yaml = await readFile(await file.path(), 'utf8')
  const config = parse(yaml)
  expect(config['mixed-port']).toBe(9876)
  expect(config.proxies[1]).toMatchObject({
    type: 'socks5',
    'dialer-proxy': config.proxies[0].name,
  })
  expect(yaml).not.toMatch(/password|secret|external-controller/)
  await expect(page.getByRole('button', { name: '检测直连' })).toBeDisabled()
  expect(requests).toEqual([])
})
