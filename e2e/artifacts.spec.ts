import { choose } from './controls'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { navigate } from './navigation'
import { accessible, button, send, start, workspace } from './workspace'

const panel = '.artifact-pane'
test.describe('artifact isolation', () => {
  test.use({ serviceWorkers: 'block' })
  test('only the approved preview runtime executes in the opaque HTML frame, with no network or parent access', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const guest = [
      '<base href="https://outside.invalid/"><meta http-equiv="refresh" content="0;url=https://outside.invalid/refresh">',
      '<link rel="prefetch" href="https://outside.invalid/hint">',
      '<style>@import "https://outside.invalid/css";p{background:url(https://outside.invalid/img)}</style>',
      '<script src="https://outside.invalid/lib.js"></script><iframe src="https://outside.invalid/iframe"></iframe>',
      '<img src="https://outside.invalid/pixel" onerror="parent.document.body.textContent=1">',
      '<a href="https://outside.invalid/nav" target="_top" ping="https://outside.invalid/ping">link</a>',
      '<p id="audit">pending</p><button id="ok" onclick="this.textContent=\'ok\'">Run</button>',
      '<script>const target=document.getElementById("audit");',
      'target.textContent=[typeof parent,typeof window.parent,typeof top,typeof opener,typeof location,typeof document.cookie,typeof localStorage,typeof fetch,typeof WebSocket,typeof XMLHttpRequest,typeof RTCPeerConnection].join("|");',
      'if(typeof fetch==="function")fetch("https://outside.invalid/data");</script>',
    ].join('\n')
    const { external, errors } = await workspace(
      page,
      (_req, index) => '~~~html\n' + (index ? '<h2>Another prototype</h2>' : guest) + '\n~~~',
    )
    await send(page, '交付原型')
    await button(page, /^预览 HTML/).click()
    const iframe = page.locator(panel + ' iframe')
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer')
    const doc = (await iframe.getAttribute('srcdoc'))!
    expect(doc).toContain(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'",
    )
    expect(doc).not.toContain('allow-same-origin')
    const script = doc.match(/<script>([\s\S]*?)<\/script>/)![1]!
    const config = JSON.parse(await readFile('apps/tauri-app/src-tauri/tauri.conf.json', 'utf8'))
    expect(doc).toContain(
      "script-src 'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
    )
    expect(config.app.security.csp).toContain(
      "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
    )
    const frame = iframe.contentFrame()
    await expect(frame.locator('#audit')).toHaveText(new Array(11).fill('undefined').join('|'))
    await frame.locator('#ok').click()
    await expect(frame.locator('#ok')).toHaveText('ok')
    await expect(frame.locator('iframe,script,base,[onerror],[onclick],[href],[ping]')).toHaveCount(
      0,
    )
    expect(await iframe.evaluate((el) => (el as HTMLIFrameElement).contentDocument)).toBeNull()
    await button(page, '源码').click()
    await expect(page.locator(panel + ' code')).toContainText('typeof parent')
    await button(page, '复制产物').click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n')),
      )
      .toBe(guest)
    const file = page.waitForEvent('download')
    await button(page, '下载产物').click()
    const download = await file
    expect(download.suggestedFilename()).toMatch(/\.html$/)
    expect(await readFile(await download.path(), 'utf8')).toBe(guest)
    await button(page, '预览').click()
    await button(page, '全屏预览').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(frame.locator('#ok')).toBeVisible()
    await button(page, '退出全屏').click()
    const separator = page.getByRole('separator', { name: '调整分屏宽度' })
    const before = (await page.locator('.split-pane').boundingBox())!.width
    await separator.press('ArrowLeft')
    expect((await page.locator('.split-pane').boundingBox())!.width).toBeGreaterThan(before)
    await button(page, '切换分屏比例').click()
    await button(page, '关闭分屏').click()
    await button(page, '重新生成').click()
    await expect(page.getByText('2 / 2', { exact: true })).toBeVisible()
    await button(page, '在右侧预览').click()
    await expect(frame.locator('h2')).toHaveText('Another prototype')
    await choose(page.getByLabel('产物版本'), { index: 0 })
    await expect(frame.locator('#ok')).toBeVisible()
    expect(external).toEqual([])
    expect(errors).toEqual([])
  })
  test('SVG, Mermaid and malformed diagrams stay isolated and do not interrupt the conversation', async ({
    page,
  }) => {
    const { external, errors } = await workspace(page, () =>
      [
        '~~~svg',
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30" onload="parent.pwned=1">',
        '<image href="https://outside.invalid/pixel"/><script>fetch("https://outside.invalid")</script>',
        '<foreignObject><img src="https://outside.invalid/pixel"/></foreignObject><circle cx="15" cy="15" r="8"/></svg>',
        '~~~',
        '',
        '~~~mermaid',
        'sequenceDiagram',
        'Alice->>Bob: Hello',
        '~~~',
        '',
        '~~~mermaid',
        'not a diagram at all',
        '~~~',
      ].join('\n'),
    )
    await send(page, '图表')
    await button(page, /^预览 SVG/).click()
    const iframe = page.locator(panel + ' iframe')
    await expect(iframe).toHaveAttribute('sandbox', '')
    await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer')
    await expect(iframe).toHaveAttribute('srcdoc', /script-src 'none'/)
    const frame = iframe.contentFrame()
    await expect(frame.locator('svg circle')).toHaveCount(1)
    await expect(frame.locator('script,image,foreignObject,[onload]')).toHaveCount(0)
    await button(page, /^预览 Mermaid/)
      .first()
      .click()
    await expect(frame.locator('svg')).toContainText('Alice')
    await expect(iframe).toHaveAttribute('sandbox', '')
    await choose(page.getByLabel('产物版本'), { index: 1 })
    await expect(page.locator(panel).getByRole('alert')).toContainText('已显示源码')
    await expect(page.locator(panel + ' code')).toContainText('not a diagram at all')
    await expect(page.locator(panel + ' iframe')).toHaveCount(0)
    await button(page, '关闭分屏').click()
    await expect(page.getByLabel('消息输入框')).toBeEnabled()
    expect(external).toEqual([])
    expect(errors).toEqual([])
  })
  test('KaTeX delimiters, inert Markdown, highlighted code and safe table export', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const { external, errors } = await workspace(page, () =>
      [
        '行内 $x^2$ 和 \\(y^2\\)',
        '',
        '$$a+b$$',
        '',
        '\\[c+d\\]',
        '',
        '$\\href{https://outside.invalid}{x}$',
        '',
        '<script>parent.pwned=1</script>',
        '',
        '![remote](https://outside.invalid/pixel)',
        '',
        '| 编号 | 内容 |',
        '| --- | --- |',
        '| 1 | =SUM(A1) |',
        '| 2 | B,C |',
        '',
        '~~~typescript',
        ...Array.from({ length: 34 }, (_, i) => 'const i' + i + ' = ' + i + ';'),
        '~~~',
      ].join('\n'),
    )
    await send(page, '公式及代码')
    await expect(
      page.locator('.math-inline .katex math annotation').filter({ hasText: /^[xy]\^2$/ }),
    ).toHaveCount(2)
    await expect(page.locator('.math-block .katex math')).toHaveCount(2)
    await expect(page.locator('.markdown a,.markdown script,.markdown img')).toHaveCount(0)
    await button(page, '复制 TSV').click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("1\t'=SUM(A1)")
    const csv = page.waitForEvent('download')
    await button(page, '下载 CSV').click()
    const data = await readFile(await (await csv).path(), 'utf8')
    expect(data.charCodeAt(0)).toBe(0xfeff)
    expect(data).toContain('"B,C"')
    expect(data).toContain('"\'=SUM(A1)"')
    await expect(page.locator('.syntax-line')).toHaveCount(12)
    await button(page, /^展开全部 34/).click()
    await button(page, '行号').click()
    await button(page, '自动换行').click()
    await expect(page.locator('.wrap-code .syntax-line[data-number]')).toHaveCount(34)
    await expect(page.locator('.syntax-keyword').first()).toHaveText('const')
    await button(page, '折叠代码').click()
    await button(page, '复制代码').click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('const i33 = 33;')
    await button(page, '复制纯文本').click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('const i33 = 33;')
    expect(external).toEqual([])
    expect(errors).toEqual([])
  })
})

test('optional offline pack renders a first-use chart, local JS and math after an offline restart', async ({
  page,
  context,
}) => {
  await start(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await button(page, '准备离线渲染资源').click()
  await expect(page.getByText('当前版本的离线渲染资源已就绪')).toBeVisible({ timeout: 12_000 })
  const paths = await page.evaluate(async () => {
    const key = (await caches.keys()).find((n) => n.startsWith('astelume-ui-'))!
    return (await (await caches.open(key)).keys()).map((req) => new URL(req.url).pathname)
  })
  for (const name of [
    'ArtifactPane-',
    'MarkdownBody-',
    'ModelChooser-',
    'CommandPalette-',
    'Formula-',
    'syntax-',
    'KaTeX_Main-',
    'diagram-',
    'preview-code-',
    'PreviewTools-',
  ])
    expect(paths.some((p) => p.includes(name))).toBe(true)
  expect(
    paths.some((p) => /Remote-|ConnectHub-|Toolbox-|\/api\/|\/v1\/|\/astelume\//.test(p)),
  ).toBe(false)
  await navigate(page, 'workbench')
  await context.setOffline(true)
  await page.reload()
  await send(page, '数学公式')
  await expect(page.locator('.katex')).toHaveCount(3)
  await send(page, 'Mermaid')
  await button(page, /^预览 Mermaid/).click()
  const frame = page.frameLocator(panel + ' iframe')
  await expect(frame.locator('svg')).toContainText('审查')
  await button(page, '关闭分屏').click()
  await send(page, 'HTML')
  await button(page, /^预览 HTML/).click()
  await frame.locator('#add').click()
  await expect(frame.locator('#count')).toHaveText('1')
  await accessible(page, 'offline preview')
})
