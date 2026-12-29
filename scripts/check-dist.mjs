import { readFile, readdir, stat } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
const rawBase = (process.env.VITE_PUBLIC_BASE || '/').trim()
const base =
  !rawBase || rawBase === '/'
    ? '/'
    : (rawBase.startsWith('/') ? rawBase : '/' + rawBase).replace(/\/+$/, '') + '/'
const assetPrefix = base + 'assets/'
const path = 'apps/web-pwa/dist/'
for (const filename of ['index.html', 'manifest.webmanifest', 'sw.js']) {
  assert((await stat(path + filename)).size > 0)
  console.log('Verified ' + path + filename)
}
const sw = await readFile(path + 'sw.js', 'utf8')
const manifest = JSON.parse(await readFile(path + 'manifest.webmanifest', 'utf8'))
assert.equal(manifest.start_url, base)
assert.equal(manifest.scope, base)
for (const icon of manifest.icons) {
  assert(icon.src.startsWith(base), 'Icon must stay under base: ' + icon.src)
  assert((await stat(path + icon.src.slice(base.length))).size > 0)
}
assert(!sw.includes('__ASSETS__') && !sw.includes('__BUILD_ID__') && !sw.includes('__BASE_PATH__'))
const html = await readFile(path + 'index.html', 'utf8')
// All three entries must load the same local, blocking preference reader before React.
let firstPaint
for (const [dir, page, prefix] of [
  [path, 'index.html', base],
  ['apps/tauri-app/dist/', 'index.html', '/'],
  ['apps/tauri-app/dist/', 'quick.html', '/'],
]) {
  const target = dir === path ? html : await readFile(dir + page, 'utf8')
  const bootstrap = target.match(
    /<script src="([^"]*?)(assets\/appearance-init-[\w-]+\.js)" referrerpolicy="no-referrer"><\/script>/,
  )
  assert(
    bootstrap && target.indexOf(bootstrap[0]) < target.indexOf('type="module"'),
    'Missing first-paint appearance script in ' + dir + page,
  )
  assert.equal(bootstrap[1], prefix, 'First-paint script must be local to the app base')
  const source = await readFile(dir + bootstrap[2], 'utf8')
  assert(source.includes('astelume.motion') && source.includes('prefers-reduced-motion'))
  firstPaint ??= source
  assert(source === firstPaint, 'Appearance startup scripts diverged across entries')
}
const escapedPrefix = assetPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const entries = [...html.matchAll(new RegExp(`(?:href|src)="(${escapedPrefix}[^"]+)"`, 'g'))]
assert(entries.length > 0 && entries.every(([, url]) => sw.includes(url)))
const cached = JSON.parse(sw.match(/const ASSETS\s*=\s*(\[[^\]]*\])/)[1])
const optional = JSON.parse(sw.match(/const OPTIONAL\s*=\s*(\[[^\]]*\])/)[1])
const renderers = JSON.parse(sw.match(/const RENDERERS\s*=\s*(\[[^\]]*\])/)[1])
const chat = JSON.parse(sw.match(/const CHAT\s*=\s*(\[[^\]]*\])/)[1])
for (const name of [
  'Orchestrator',
  'BranchTree',
  'VoiceConversation',
  'WorkspaceDiffDrawer',
  'SyncPanel',
  'DesktopPanel',
]) {
  const assets = optional.filter(
    (url) => url.startsWith(assetPrefix + name + '-') && url.endsWith('.js'),
  )
  assert(
    assets.length &&
      assets.every(
        (url) => !cached.includes(url) && !chat.includes(url) && !renderers.includes(url),
      ),
    'Flagship feature must load only on demand: ' + name,
  )
}
assert(chat.some((url) => url.startsWith(assetPrefix + 'Workbench-') && url.endsWith('.js')))
assert(
  chat.every((url) => renderers.includes(url)),
  'Visited chat must remain available offline',
)
assert(
  renderers.every((url) => optional.includes(url)),
  'Renderer caching must use build-local on-demand assets',
)
for (const name of [
  'Workbench',
  'Message',
  'Timeline',
  'PassageLinks',
  'AttachmentChips',
  'ArtifactPane',
  'MarkdownBody',
  'markdown',
  'ModelChooser',
  'GroupOptions',
  'AccountPanel',
  'ThreadList',
  'TranscriptSearch',
  'Failover',
  'LiveArena',
  'TelemetryPopover',
  'CommandPalette',
  'SlashMenu',
  'HistoryMenu',
  'KnowledgePicker',
  'PromptFields',
  'BatchHistory',
  'Formula',
  'syntax',
  'preview',
  'PreviewTools',
  'preview-code',
  'diagram',
  'purify.es',
  'documents',
  'office',
  'office.worker',
  'pdf',
  'pdfMaps',
]) {
  assert(
    renderers.some((url) => url.startsWith(assetPrefix + name + '-') && url.endsWith('.js')),
    'Missing lazy renderer ' + name,
  )
}
assert(
  renderers.some((url) => url.startsWith(assetPrefix + 'pdf.worker.min-') && url.endsWith('.mjs')),
  'Missing local PDF worker',
)
assert(
  !cached.some((url) => /\/(?:office|pdf|pdfMaps|documents)[.-]/.test(url)),
  'Document parsers must stay outside the initial shell',
)
assert(renderers.some((url) => url.includes('/KaTeX_') && url.endsWith('.woff2')))
assert(!cached.some((url) => url.includes('/KaTeX_')), 'KaTeX fonts cannot load with the shell')
// Local character maps used to be one inlined chunk. Count them separately
// so a missing renderer cannot be hidden by the expanded file list.
assert(
  renderers.filter((url) => !url.endsWith('.bcmap')).length >= 280,
  'Offline renderer pack incomplete',
)
const maps = (await readdir('node_modules/pdfjs-dist/cmaps')).filter((p) => p.endsWith('.bcmap'))
assert.equal(renderers.filter((url) => url.endsWith('.bcmap')).length, maps.length)
assert(maps.length > 0 && !cached.some((url) => url.endsWith('.bcmap')))
for (const name of [
  'pyodide-',
  'pyodide.asm-',
  'python_stdlib-',
  'pyodide-lock-',
  'pyodideAssets-',
  'runner-',
]) {
  const paths = optional.filter((p) => p.startsWith(assetPrefix + name))
  assert(
    paths.length > 0 && !paths.some((p) => renderers.includes(p)),
    'Runner must be click-only: ' + name,
  )
}
assert(!cached.some((p) => /pyodide|python_stdlib|\/runner-/i.test(p)))
let size = 0
for (const url of cached.filter((url) => url.endsWith('.js'))) {
  assert(
    !/\/(?:tauri|markdown|tool-config|ModelChooser|GroupOptions|AccountPanel|ThreadList|TranscriptSearch|Failover|LiveArena|TelemetryPopover|LibrarySearch|SlashMenu|HistoryMenu|BatchHistory)-/.test(
      url,
    ),
    'Eager secondary module ' + url,
  )
  const js = await readFile(path + url.slice(base.length))
  assert(js.length <= 500_000, 'Critical JS chunk exceeded 500 kB ' + url)
  size += gzipSync(js).byteLength
}
assert(size <= 140 * 1024, 'Critical JS exceeded 140 KiB gzip: ' + size + ' B')
let chatSize = 0
for (const url of chat.filter((url) => url.endsWith('.js')))
  chatSize += gzipSync(await readFile(path + url.slice(base.length))).byteLength
assert(
  [...cached, ...chat].filter((url) => url.endsWith('.js')).length <= 3,
  'Extra entry or chat JS request',
)
assert(size + chatSize <= 196 * 1024, 'Shell and chat exceeded 196 KiB gzip')
console.log(
  'Additional chat route JS ' + (chatSize / 1024).toFixed(3) + ' KiB gzip (' + chatSize + ' B)',
)
console.log(
  'Verified ' +
    renderers.length +
    ' offline rendering assets, shell JS ' +
    (size / 1024).toFixed(3) +
    ' KiB gzip (' +
    size +
    ' B)',
)
const built = (await readdir(path + 'assets')).map((file) => assetPrefix + file).sort()
for (const url of built.filter((url) => /\.m?js$/.test(url))) {
  const source = await readFile(path + url.slice(base.length), 'utf8')
  assert(!source.includes('CCS'), 'Unexpected legacy label in ' + url)
  assert(
    !/\b(?:vmess|vless|trojan|shadowsocks|hysteria2?|tuic|socks5|wireguard|mihomo|sing-box)\b/i.test(
      source,
    ),
    'Network formats must stay in the on-demand data catalog, found in ' + url,
  )
  if (source.includes('network-formats-'))
    assert(
      url.startsWith(assetPrefix + 'Network-'),
      'Network formats imported by another module ' + url,
    )
}
assert.deepEqual(
  [...cached, ...optional].sort(),
  built,
  'Every Vite asset must have exactly one tier',
)
assert(
  entries.every(([, url]) => cached.includes(url)),
  'Missing critical entry asset',
)
for (const name of [
  'stream-response',
  'audio',
  'ModelPlaza',
  'ModelDetail',
  'ModelComparison',
  'ConnectHub',
  'KeysBalance',
  'Knowledge',
  'Toolbox',
  'Eval',
  'LibrarySearch',
  'Canvas',
  'ArchivePanel',
  'Network',
  'Remote',
  'Mcp',
  'Studio',
  'Gallery',
  'VoiceStudio',
  'GatewayPanel',
  'PersonalPanel',
  'DataPanel',
  'Shortcuts',
  'SettingsPage',
]) {
  assert(
    optional.some(
      (p) => !renderers.includes(p) && p.startsWith(assetPrefix + name + '-') && p.endsWith('.js'),
    ),
    'Must be lazy: ' + name,
  )
}
console.log(
  'Verified ' + cached.length + ' shell assets + ' + optional.length + ' on-demand assets',
)
// The desktop WebView's inherited CSP only allows this fixed, local bootstrap.
const runtime = (
  await Promise.all(
    [
      'node_modules/js-interpreter/lib/js-interpreter.min.js.LICENSE.txt',
      'node_modules/js-interpreter/lib/js-interpreter.min.js',
      'packages/app-shell/src/workbench/preview-runtime.js',
    ].map((file) => readFile(file, 'utf8')),
  )
)
  .join('\n')
  .replace(/\r\n/g, '\n')
  .replace(/<\/script/gi, '<\\/script')
const digest = createHash('sha256').update(runtime).digest('base64')
const workerHash = createHash('sha256')
  .update(
    (await readFile('packages/app-shell/src/workbench/runner-frame.js', 'utf8')).replace(
      /\r\n/g,
      '\n',
    ),
  )
  .digest('base64')
const {
  app: {
    windows,
    security: { csp },
  },
} = JSON.parse(await readFile('apps/tauri-app/src-tauri/tauri.conf.json', 'utf8'))
assert.equal(
  windows.find((w) => w.label === 'main')?.dragDropEnabled,
  false,
  'Windows HTML5 attachment and project drops need the WebView2 drop handler',
)
assert.equal(
  csp.match(/script-src [^;]*/)?.[0],
  "script-src 'self' 'wasm-unsafe-eval' 'sha256-" + digest + "' 'sha256-" + workerHash + "'",
  'Review and update the local preview and worker bootstrap digests: ' + digest + ' ' + workerHash,
)
for (const dir of ['apps/web-pwa/dist/', 'apps/tauri-app/dist/']) {
  for (const file of await readdir(dir + 'assets')) {
    if (file.endsWith('.js') && !file.startsWith('pyodide.asm-'))
      assert((await stat(dir + 'assets/' + file)).size <= 500_000, 'JS exceeded 500 kB ' + file)
  }
  const entry = await readFile(dir + 'index.html', 'utf8')
  const preload = [...entry.matchAll(/(?:href|src)="[^"]*\/assets\/([\w.-]+\.js)"/g)]
  assert(preload.length, 'Missing JS entry in ' + dir)
  let initialSize = 0
  for (const [, file] of preload) {
    const js = await readFile(dir + 'assets/' + file)
    assert(js.length <= 500_000, 'Initial JS exceeded 500 kB ' + file)
    initialSize += gzipSync(js).byteLength
  }
  assert(initialSize < 225 * 1024, 'Initial JS exceeded 225 KiB gzip in ' + dir)
  if (dir === path) assert.equal(initialSize, size, 'SW and HTML shell sizes differ')
  const notices = await readFile(dir + 'document-notices.txt', 'utf8')
  for (const label of [
    'pyodide 0.27.7',
    'cpython 3.12.7',
    'emscripten 3.1.58',
    'Mozilla Public License Version 2.0',
    'parse5',
    'tiny-pinyin',
  ])
    assert(notices.includes(label), 'Missing local runtime notice ' + label)
  assert(notices.includes('Adobe Systems Incorporated'))
}
for (const filename of ['index.html', 'quick.html']) {
  const target = 'apps/tauri-app/dist/' + filename
  assert((await stat(target)).size > 0)
  console.log('Verified ' + target)
}
