import { expect, test, type Page } from '@playwright/test'
import { accessible } from './workspace'
import { settleMotion } from './navigation'

test.use({ serviceWorkers: 'block', reducedMotion: 'no-preference' })

async function downloadPage(page: Page, signed = false) {
  const { VERSION, renderDownloadPage } = await import(
    new URL('../scripts/download-page.mjs', import.meta.url).href
  )
  const releases = 'https://github.com/Manhin174/astelume-client/releases'
  const downloadBase = releases + '/download/v' + VERSION + '/'
  const artifacts = [
    {
      title: 'Windows 安装程序（推荐）',
      subtitle: 'Windows 10 / 11 · x64 · NSIS 安装向导',
      file: 'Astelume_' + VERSION + '_x64-setup.exe',
    },
    {
      title: 'Windows 便携免安装版',
      subtitle: 'Windows 10 / 11 · x64 · 含 WebView2Loader.dll',
      file: 'astelume-' + VERSION + '-windows-x64-portable.zip',
    },
    {
      title: 'BYO Remote Host 独立远控主机',
      subtitle: 'Windows x64 · 自托管 · 无官方中继',
      file: 'astelume-remote-host-' + VERSION + '-windows-x64.zip',
    },
  ].map((a, i) => ({
    ...a,
    subtitle: a.subtitle + ' · v' + VERSION,
    sizeMB: '4.53',
    sha256: ('ab' + i + 'e').repeat(16),
    signed,
  }))
  const body: string = renderDownloadPage(artifacts, {
    downloadBase,
    releaseUrl: releases + '/tag/v' + VERSION,
    signed,
  })
  const unexpected: string[] = []
  page.on('pageerror', (e) => unexpected.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === 'http://127.0.0.1:4178') {
      if (url.pathname === '/downloads/client/')
        return route.fulfill({ body, contentType: 'text/html' })
      if (url.pathname === '/astelume/favicon.svg')
        return route.fulfill({ path: 'apps/web-pwa/dist/favicon.svg' })
    }
    unexpected.push(url.origin + url.pathname)
    return route.abort()
  })
  await page.goto('/downloads/client/')
  const cards = page.locator('article.opt-spotlight')
  await expect(cards).toHaveCount(3)
  for (const [i, artifact] of artifacts.entries()) {
    await expect(cards.nth(i)).toHaveAccessibleName(artifact.title)
    await expect(cards.nth(i).getByRole('link')).toHaveAttribute(
      'href',
      downloadBase + artifact.file,
    )
    await expect(cards.nth(i).locator('.hash')).toHaveText(artifact.sha256)
  }
  return { artifacts, unexpected, cards }
}

async function checkLayout(page: Page) {
  const overflow = await page
    .locator('html,body,header,nav,main,.hero,.grid,.card,dl,dd,.information,.panel,footer')
    .evaluateAll((nodes) =>
      nodes
        .filter(
          (el) =>
            el.scrollWidth > el.clientWidth + 1 ||
            el.getBoundingClientRect().right > innerWidth + 1,
        )
        .map((el) => [el.tagName, el.className, el.scrollWidth, el.clientWidth]),
    )
  expect(overflow).toEqual([])
}

test('the download center is standalone, keyboard accessible, signed-aware and safe across themes', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          Object.assign(window, { copied: text })
        },
      },
    })
  })
  const { artifacts, unexpected, cards } = await downloadPage(page, true)
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('button', { name: '深色主题' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.locator('.sign-state')).toHaveText('已签名 · SignPath Foundation')
  await expect(page.locator('.verify')).toContainText('Get-AuthenticodeSignature')
  await expect(page.getByRole('navigation').getByRole('link')).toHaveText([
    '生态总站',
    'API 中转',
    'AI 工作台',
    '全球网络',
    '统一账户',
    '客户端下载',
  ])
  const sensitive = page.locator('a[href^="https:"]')
  expect(await sensitive.count()).toBeGreaterThanOrEqual(9)
  for (const link of await sensitive.all()) {
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('referrerpolicy', 'no-referrer')
  }
  await checkLayout(page)
  await accessible(page, 'download center, dark, signed')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: '跳至 Windows 发行包' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#packages$/)
  await cards.first().hover({ position: { x: 40, y: 45 } })
  await expect(cards.first()).toHaveAttribute('data-lit', 'true')
  await expect(cards.first()).toHaveAttribute('style', /--opt-ry:/)
  await page.getByRole('button', { name: '深色主题' }).click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  await expect(cards.first()).not.toHaveAttribute('data-lit')
  await accessible(page, 'download center, light, signed')
  const button = cards.nth(1).getByRole('button', { name: /复制校验命令/ })
  await button.press('Enter')
  const toast = page.getByRole('status')
  await expect(toast).toHaveText('已复制 PowerShell SHA-256 校验命令')
  expect(await page.evaluate(() => Reflect.get(window, 'copied'))).toBe(
    'Get-FileHash .\\' + artifacts[1]!.file + ' -Algorithm SHA256',
  )
  await expect(toast).toHaveCSS('opacity', '1')
  await expect(toast).toHaveCSS('opacity', '0')
  expect(unexpected).toEqual([])
})

test('Hub and workbench motion events reconfigure the static page without a reload', async ({
  page,
  context,
}) => {
  const peer = await context.newPage()
  await peer.goto('/#settings')
  const modes = peer.getByRole('group', { name: '动效强度' })
  await modes.getByRole('button', { name: '柔和' }).click()
  const { cards, unexpected } = await downloadPage(page)
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-motion', 'soft')
  await cards.first().hover({ position: { x: 78, y: 122 } })
  await expect(cards.first()).toHaveAttribute('data-lit', 'true')
  await expect(cards.first()).not.toHaveAttribute('style', /--opt-ry:/)
  await modes.getByRole('button', { name: '极简' }).click()
  await expect(html).toHaveAttribute('data-motion', 'minimal')
  await expect(cards.first()).not.toHaveAttribute('data-lit')
  await expect(page.locator('.gem')).toHaveCSS('animation-name', 'none')
  await modes.getByRole('button', { name: '饱满' }).click()
  await expect(page.locator('.gem')).toHaveCSS('animation-name', 'float-prism')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(html).toHaveAttribute('data-motion', 'minimal')
  await cards.first().hover({ position: { x: 30, y: 54 } })
  await expect(cards.first()).not.toHaveAttribute('data-lit')
  expect(await page.evaluate(() => document.getAnimations().map((a) => a.playState))).toEqual([])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(html).toHaveAttribute('data-motion', 'full')
  await page.locator('#theme').click()
  await expect(peer.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(unexpected).toEqual([])
  await peer.close()
})

test.describe('small screens', () => {
  test.use({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true })
  test('unsigned downloads have 44px targets, a collapsible menu and a manual clipboard fallback at 320px', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async () => {
            throw new Error('Denied')
          },
        },
      })
    })
    const { unexpected, cards, artifacts } = await downloadPage(page)
    const menu = page.getByRole('button', { name: '主导航' })
    await expect(page.locator('.sign-state')).toHaveText('未签名')
    await expect(page.locator('.verify')).toContainText('仍待签名审批')
    await expect(page.locator('.verify')).not.toContainText('Get-AuthenticodeSignature')
    await menu.tap()
    await expect(menu).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(6)
    await accessible(page, 'mobile navigation 320px')
    await checkLayout(page)
    expect(
      await page
        .locator('.btn:visible,nav a:visible,header button:visible')
        .evaluateAll((els) =>
          els
            .filter((el) => el.clientHeight + 2 < 44 || el.clientWidth + 2 < 44)
            .map((el) => el.textContent),
        ),
    ).toEqual([])
    await page.getByRole('link', { name: '生态总站' }).press('Escape')
    await expect(menu).toHaveAttribute('aria-expanded', 'false')
    await expect(menu).toBeFocused()
    await expect(page.locator('nav')).toBeHidden()
    await cards.last().getByRole('button').tap()
    await expect(page.getByRole('status')).toHaveText('已选中命令，请手动复制')
    await expect(cards.last().locator('.command')).toBeFocused()
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      'Get-FileHash .\\' + artifacts[2]!.file + ' -Algorithm SHA256',
    )
    await expect(page.locator('.card[data-lit]')).toHaveCount(0)
    await checkLayout(page)
    await page.locator('#theme').tap()
    await accessible(page, 'mobile dark, clipboard denied')
    for (const width of [360, 390, 680, 768, 980, 1024, 1060]) {
      await page.setViewportSize({ width, height: 844 })
      await settleMotion(page)
      await checkLayout(page)
    }
    expect(unexpected).toEqual([])
  })
})

test.describe('static fallback', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 720 } })
  test('keeps every artifact, navigation link, digest and verification command available without scripts', async ({
    page,
  }) => {
    const { cards, unexpected, artifacts } = await downloadPage(page)
    await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(6)
    await expect(page.locator('button:visible')).toHaveCount(0)
    for (const [index, item] of artifacts.entries()) {
      const code = cards.nth(index).locator('.command')
      await expect(code).toBeVisible()
      await expect(code).toHaveText('Get-FileHash .\\' + item.file + ' -Algorithm SHA256')
    }
    await checkLayout(page)
    expect(unexpected).toEqual([])
  })
})
