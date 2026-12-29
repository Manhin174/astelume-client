import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

const root = new URL('../../../', import.meta.url)
const read = (file: string) => readFileSync(new URL(file, root), 'utf8')
const json = (file: string) => JSON.parse(read(file))
const native = 'apps/tauri-app/src-tauri/'

it('keeps workspace versions, internal dependency pins, Tauri and both lockfiles on one release', () => {
  const { version } = json('package.json')
  expect(version).toBe('0.6.0')
  expect(read('apps/web-pwa/public/sw.js')).toContain("const VERSION = '" + version + "'")
  const npm = json('package-lock.json')
  expect(npm.version).toBe(version)
  expect(npm.packages[''].version).toBe(version)
  for (const scope of ['apps', 'packages']) {
    for (const child of readdirSync(new URL(scope + '/', root))) {
      const dir = scope + '/' + child
      const path = dir + '/package.json'
      if (!existsSync(new URL(path, root))) continue
      for (const manifest of [json(path), npm.packages[dir]]) {
        expect(manifest?.version, path).toBe(version)
        for (const [name, pin] of Object.entries(manifest.dependencies ?? {})) {
          if (name.startsWith('@astelume/')) expect(pin, dir + ' → ' + name).toBe(version)
        }
      }
    }
  }
  expect(json(native + 'tauri.conf.json').version).toBe(version)
  const companion = json('apps/harmony-companion/AppScope/app.json5').app
  expect(companion.versionName).toBe(version)
  expect(companion.versionCode).toBe(6)
  for (const prefix of ['', 'entry/'])
    expect(json('apps/harmony-companion/' + prefix + 'oh-package.json5').version).toBe(version)
  const android = read('apps/android-companion/app/build.gradle.kts')
  expect(android).toContain('versionName = "' + version + '"')
  expect(android).toContain('versionCode = ' + companion.versionCode)
  expect(json(native + 'tauri.conf.json').plugins['deep-link'].desktop.schemes).toEqual([
    'astelume',
  ])
  expect(read(native + 'Cargo.toml').match(/^version\s*=\s*"([^"]+)"/m)?.[1]).toBe(version)
  expect(
    read(native + 'Cargo.lock').match(
      /\[\[package\]\]\s+name = "astelume"\s+version = "([^"]+)"/,
    )?.[1],
  ).toBe(version)
})

it('keeps direct tooling versions in the lockfile aligned with the installed packages', () => {
  // A release string such as 0.4.2 can also occur inside 10.4.2. Check
  // package contents directly, independent of npm’s cached lock metadata.
  const { packages } = json('package-lock.json')
  for (const name of Object.keys(json('package.json').devDependencies)) {
    const path = 'node_modules/' + name
    expect(packages[path]?.version, name).toBe(json(path + '/package.json').version)
  }
})

it('renders the matching download page from verified, local release filenames', async () => {
  const { VERSION, renderDownloadPage } = await import(
    new URL('scripts/download-page.mjs', root).href
  )
  expect(VERSION).toBe(json('package.json').version)
  const artifact = {
    title: 'Windows <Astelume> & PWA',
    subtitle: '标题 "x"',
    sizeMB: '4.53',
    file: 'Astelume_' + VERSION + '_x64-setup.exe',
    sha256: 'a'.repeat(64),
  }
  const output: string = renderDownloadPage([artifact])
  expect(output).toContain('客户端下载 · v' + VERSION)
  expect(output).toContain('Windows &lt;Astelume&gt; &amp; PWA')
  expect(output).toContain('href="./' + artifact.file + '" download')
  expect(output).toContain('未签名')
  expect(output).toContain('仍待签名审批')
  expect(output).not.toContain('已签名 ·')
  expect(output).toContain(
    'https://github.com/Manhin174/astelume-client/blob/main/CODE_SIGNING_POLICY.md',
  )
  expect(output).toContain('https://signpath.org/')
  expect(output).toContain('Free code signing provided by')
  expect(() => renderDownloadPage([{ ...artifact, signed: true }])).toThrow()
  expect(output).not.toContain('Get-AuthenticodeSignature')
  expect(output).not.toContain('>GitHub Releases<')
  const bar = output.match(/<nav\b[\s\S]+?<\/nav>/)![0]
  expect(
    Array.from(bar.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g), (m) => [m[2], m[1]]),
  ).toEqual([
    ['生态总站', '/'],
    ['API 中转', '/dashboard/overview'],
    ['AI 工作台', '/client/'],
    ['全球网络', 'https://sub.astelume.cc.cd/'],
    ['统一账户', '/account/'],
    ['客户端下载', '/downloads/client/'],
  ])
  expect(bar).toContain('rel="noopener noreferrer" referrerpolicy="no-referrer">全球网络')
  expect(bar).toContain('aria-current="page">客户端下载')
  expect(output).toContain('aria-label="立即下载 · Windows &lt;Astelume&gt; &amp; PWA"')
  expect(output).toContain(artifact.sha256)
  for (const feature of [
    'Live Arena',
    '缓存 Token',
    '单会话软预算',
    '140 KiB gzip',
    'Ctrl+Shift+F',
    '执行时间线',
    '会话快照',
    '并排对比原图',
    '填写变量',
  ])
    expect(output).toContain(feature)
  expect(output).toContain('Get-FileHash .\\' + artifact.file + ' -Algorithm SHA256')
  for (const file of ['../' + artifact.file, 'foo-1.0.0-x64.zip', artifact.file + ';command.exe'])
    expect(() => renderDownloadPage([{ ...artifact, file }])).toThrow()
  expect(() => renderDownloadPage([{ ...artifact, sha256: 'x' }])).toThrow()
  expect(() => renderDownloadPage([])).toThrow()
})

it('pins GitHub downloads to this release and escapes the signed publisher', async () => {
  const { VERSION, renderDownloadPage } = await import(
    new URL('scripts/download-page.mjs', root).href
  )
  const releases = 'https://github.com/Manhin174/astelume-client/releases'
  const downloadBase = releases + '/download/v' + VERSION + '/'
  const releaseUrl = releases + '/tag/v' + VERSION
  const file = 'astelume-' + VERSION + '-windows-x64-portable.zip'
  const files = [
    { file, sha256: 'b'.repeat(64), title: 'Portable', subtitle: 'x64', sizeMB: '2.00' },
  ]
  const render = (options: object) => renderDownloadPage(files, options)
  const options = { downloadBase, releaseUrl, signed: true }
  const html = render(options)
  expect(html).toContain('href="' + downloadBase + file + '" download rel="noopener noreferrer"')
  expect(html).not.toContain('href="./' + file + '"')
  expect(html).toContain('href="' + releaseUrl + '" rel="noopener noreferrer">GitHub Releases')
  for (const path of ['/account/', '/client/', './SHA256SUMS.txt', './release.json'])
    expect(html).toContain('href="' + path + '"')
  expect(html).toContain('已签名 · SignPath Foundation')
  expect(html).toContain('Get-AuthenticodeSignature')
  expect(html).toContain('https://about.signpath.io/')
  expect(html).toContain('certificate by')
  expect(html).toContain('ZIP 容器')
  expect(html).not.toContain('待签名审批')
  expect(html).not.toContain('未签名')
  expect(render({ ...options, signer: 'Acme <test>' })).toContain('已签名 · Acme &lt;test&gt;')
  expect(render({ ...options, signed: false })).toContain('未签名')
  expect(render({ downloadBase: './' })).toEqual(render({}))
  for (const candidate of [
    null,
    '',
    '//evil.example/',
    downloadBase + '../',
    downloadBase + '?next=',
    downloadBase + '#',
    downloadBase + '\n',
    downloadBase.replace('Manhin174', 'other'),
    releases + '/download/v9.9.9/',
    releaseUrl,
  ]) {
    expect(() => render({ downloadBase: candidate })).toThrow()
  }
  for (const candidate of ['javascript:alert(1)', releaseUrl + '?next=external', downloadBase])
    expect(() => render({ releaseUrl: candidate })).toThrow()
})

it('builds an accessible standalone optical page with no third-party resources or untrusted markup', async () => {
  const { VERSION, renderDownloadPage } = await import(
    new URL('scripts/download-page.mjs', root).href
  )
  const release = 'https://github.com/Manhin174/astelume-client/releases'
  const artifact = {
    file: 'Astelume_' + VERSION + '_x64-setup.exe',
    title: '" <script>unsafe</script>',
    subtitle: 'x64 & <img>',
    sizeMB: '2.01',
    sha256: 'C'.repeat(64),
  }
  const page: string = renderDownloadPage([artifact], {
    downloadBase: release + '/download/v' + VERSION + '/',
    releaseUrl: release + '/tag/v' + VERSION,
  })
  expect(page.match(/<script\b/g)).toHaveLength(1)
  expect(page).not.toMatch(
    /<script[^>]+src=|<img\b|<link[^>]+\bstylesheet\b|@import\b|url\(["']?https?:/i,
  )
  expect(page).toContain('&quot; &lt;script&gt;unsafe&lt;/script&gt;')
  expect(page).toContain('x64 &amp; &lt;img&gt;')
  expect(page).toContain('name="referrer" content="no-referrer"')
  const links = page.match(/<a\b[^>]*href="https:[^>]+>/g)!
  expect(links.length).toBeGreaterThanOrEqual(7)
  for (const link of links) {
    expect(link).toContain('rel="noopener noreferrer"')
    expect(link).toContain('referrerpolicy="no-referrer"')
  }
  for (const part of [
    '<main',
    '<h1',
    'aria-labelledby="package-0"',
    'aria-controls="sites"',
    'aria-controls="command-0"',
    'role="status" aria-live="polite" aria-atomic="true"',
    'class="card opt-spotlight"',
    'data-motion="full"',
    'prefers-reduced-motion',
    'prefers-color-scheme',
    '--opt-spring-snappy',
    ':focus-visible',
    'position:sticky',
    'class="hash">' + artifact.sha256,
    'data-copy="Get-FileHash .\\' + artifact.file + ' -Algorithm SHA256"',
  ])
    expect(page).toContain(part)
  expect(page.indexOf('<script>')).toBeLessThan(page.indexOf('<style>'))
  for (const sha256 of ['a'.repeat(63), 'B'.repeat(65), 'g'.repeat(64), ['a'.repeat(64)]]) {
    expect(() => renderDownloadPage([{ ...artifact, sha256 }])).toThrow()
  }
  expect(() => renderDownloadPage([artifact], { signed: 'false' })).toThrow()
})

it('keeps production UI, pricing and preview sources within the release guardrails', () => {
  const violations: string[] = []
  const forbidden = [
    /CCS/,
    /\beval\s*\(|\bnew\s+Function\b|dangerouslySetInnerHTML|allow-same-origin/,
    /<select\b|\btype\s*=\s*\{?\s*["'](?:range|checkbox|radio)["']/,
    /\[\s*['"]default['"]\s*,\s*['"]plus['"]\s*,\s*['"]vip['"]\s*\]/,
    /live-group-quotes|\/console\/topup|#000000|\bInter\b/,
    /live-(?:pricing|status)-snapshot\.json/,
  ]
  function check(file: string) {
    const source = read(file)
    for (const pattern of forbidden) {
      const match = pattern.exec(source)
      if (match) violations.push(file + ' / ' + match[0])
    }
  }
  function visit(directory: string) {
    for (const item of readdirSync(new URL(directory, root), { withFileTypes: true })) {
      const child = directory + '/' + item.name
      if (item.isDirectory()) visit(child)
      else if (item.isFile() && /\.(?:[jt]sx?|mjs|html|css|rs|json)$/.test(item.name)) check(child)
    }
  }
  for (const pkg of ['app-shell', 'core-sdk', 'ui-kit', 'platform-bridge'])
    visit('packages/' + pkg + '/src')
  for (const app of ['web-pwa', 'tauri-app']) {
    visit('apps/' + app + '/src')
    check('apps/' + app + '/index.html')
  }
  visit(native + 'src')
  check('scripts/download-page.mjs')
  check('scripts/download.css')
  check('scripts/download-client.js')
  check('scripts/earlyAppearance.ts')
  check('apps/web-pwa/public/sw.js')
  check('apps/tauri-app/quick.html')
  expect(violations).toEqual([])
})
