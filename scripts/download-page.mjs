import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildSync, transformSync } from 'esbuild'

// Pure generator used by the separate Windows release assembly. No packages are created here.
export const { version: VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
)
if (!/^\d+\.\d+\.\d+$/.test(VERSION)) throw new Error('Expected a stable client version')
export const releaseNotes = [
  '多智能体工作室支持深度研究、代码架构评审、多模型辩论和文档精炼。通过分支树对照回答，也可以免按键连续语音对话。',
  'Windows 本地工作区可逐段审查补丁、回滚和单次批准检查命令。可选云端加密金库同步会话、资料与外观。',
  '同源 Web 版可从 Hub 打开指定模型和分组，访客能查询实时报价，对话仍使用本地演示。静态首屏脚本预算为 140 KiB gzip。',
  '粘贴截图或长代码即可生成附件卡片。输入 / 选择模板并填写变量，按 Ctrl+Shift+F 定位本地会话。',
  '执行时间线展示思考和工具耗时，编号引用可查看来源。分屏编辑 HTML、SVG、Mermaid 或 Markdown，并可比较和恢复会话快照。',
  '多模态工坊支持并排对比原图。Web 版刷新后可用原网关和密钥继续查询已提交的图像与视频。',
  'Live Arena 支持 2–3 路回答。会话胶囊按模型展示输入、输出与缓存 Token，并可设置每日和单会话软预算。',
]

const releases = 'https://github.com/Manhin174/astelume-client/releases'
export function releaseOptions({ downloadBase = './', releaseUrl, signed = false, signer } = {}) {
  if (downloadBase !== './' && downloadBase !== releases + '/download/v' + VERSION + '/')
    throw new Error('Invalid release download base')
  if (releaseUrl !== undefined && releaseUrl !== releases + '/tag/v' + VERSION)
    throw new Error('Invalid release URL')
  if (typeof signed !== 'boolean') throw new Error('Invalid signing status')
  return { downloadBase, releaseUrl, signed, signer: signer || 'SignPath Foundation' }
}

// Inline the local prism, card interaction and styles into a single static file.
// Only pinned release URLs and escaped artifact text vary between builds.
const local = (file) => readFileSync(new URL(file, import.meta.url), 'utf8')
const css = transformSync(
  local('../packages/ui-kit/src/effects.css') + '\n' + local('download.css'),
  {
    loader: 'css',
    minify: true,
    target: 'es2022',
  },
).code
const client = buildSync({
  entryPoints: [fileURLToPath(new URL('download-client.js', import.meta.url))],
  bundle: true,
  write: false,
  minify: true,
  target: 'es2022',
  format: 'iife',
}).outputFiles[0].text
const logo = local('../design/assets/star-prism.svg')
  .replace('<svg ', '<svg id="prism" aria-hidden="true" class="prism" ')
  .trim()
const icons = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  launch: 'M7 17 17 7M7 7h10v10',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  setup: 'M3 4h18v13H3zM8 21h8m-4-4v4M12 7v7m-3-3 3 3 3-3',
  portable: 'm12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10 9-5m-9 5L3 7m9 5v10M7.5 4.5l9 5',
  host: 'M3 3h18v7H3zM3 14h18v7H3zM7 6.5h.1M7 17.5h.1M11 6.5h6M11 17.5h6',
  shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5l-8-3ZM8.5 12l2.5 2.5 5-5',
  notes: 'M12 3q0 9 9 9-9 0-9 9 0-9-9-9 9 0 9-9Zm7 0v5m-2.5-2.5h5',
  menu: 'M4 7h16M4 12h16M4 17h16',
  theme: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM12 3v18M16 6v12M19 8v8',
}
function icon(name) {
  return (
    '<svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[name] +
    '"/></svg>'
  )
}
const safeLink = 'rel="noopener noreferrer" referrerpolicy="no-referrer"'

export function renderDownloadPage(artifacts, options = {}) {
  const { downloadBase, releaseUrl, signed, signer } = releaseOptions(options)
  if (!artifacts.length) throw new Error('Missing release artifacts')
  for (const a of artifacts) {
    if (
      typeof a.file !== 'string' ||
      !/^[a-z\d_-][a-z\d._-]*\.(?:exe|zip)$/i.test(a.file) ||
      !a.file.split(/[-_]/).includes(VERSION) ||
      (a.signed !== undefined && a.signed !== signed) ||
      typeof a.sha256 !== 'string' ||
      !/^[a-f\d]{64}$/i.test(a.sha256)
    )
      throw new Error('Invalid release filename, version or digest')
  }
  const escapeHtml = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')

  const external = downloadBase !== './' ? ' ' + safeLink : ''
  const status = signed ? '已签名 · ' + escapeHtml(signer) : '未签名'
  const installer = artifacts.find((item) => item.file.endsWith('-setup.exe'))
  const cardsHtml = artifacts
    .map((a, index) => {
      const type = a.file.endsWith('.exe')
        ? 'setup'
        : a.file.includes('remote-host')
          ? 'host'
          : 'portable'
      const title = escapeHtml(a.title)
      const file = escapeHtml(a.file)
      const command = `Get-FileHash .\\${file} -Algorithm SHA256`
      return `<article class="card opt-spotlight" aria-labelledby="package-${index}">
      <div class="card-head"><span class="file-icon">${icon(type)}</span>
        <span class="size">${type === 'setup' ? 'EXE' : 'ZIP'} · ${escapeHtml(a.sizeMB)} MiB</span>
      </div>
      <h3 id="package-${index}">${title}</h3>
      <p class="sub">${escapeHtml(a.subtitle)}</p>
      <dl>
        <dt>文件名</dt><dd><code>${file}</code></dd>
        <dt>SHA-256</dt><dd><code class="hash">${escapeHtml(a.sha256)}</code></dd>
      </dl>
      <div class="actions">
        <a class="btn ${a === installer ? 'primary' : 'tint'}" aria-label="立即下载 · ${title}" href="${downloadBase}${file}" download${external}>${icon('download')}立即下载</a>
        <button type="button" class="btn ghost" aria-label="复制校验命令 · ${title}" aria-controls="command-${index}" data-copy="${command}">${icon('copy')}复制校验命令</button>
      </div>
      <code class="command" id="command-${index}" tabindex="-1">${command}</code>
    </article>`
    })
    .join('\n')
  const notesHtml = releaseNotes.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n')
  return `<!doctype html>
<html lang="zh-CN" data-motion="full">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#f4f7fc" />
    <meta name="referrer" content="no-referrer" />
    <meta name="description" content="Astelume 官方客户端下载中心。提供 Windows 安装包、免安装便携版、BYO Remote Host 与在线 Web/PWA 工作台。" />
    <link rel="icon" href="/astelume/favicon.svg" type="image/svg+xml" />
    <title>Astelume 客户端下载 · v${VERSION}</title>
    <script>${client}</script>
    <style>${css}</style>
  </head>
  <body>
    <a class="skip" href="#packages">跳至 Windows 发行包</a>
    <header class="wrap">
      <div class="topbar">
        <a class="brand" href="/"><svg width="34" height="34" viewBox="0 0 520 520" aria-hidden="true"><use href="#prism" width="520" height="520"/></svg>Astelume</a>
        <button type="button" class="icon" id="theme" aria-label="深色主题" aria-pressed="false">${icon('theme')}</button>
        <button type="button" class="icon" id="menu" aria-label="主导航" aria-controls="sites" aria-expanded="false">${icon('menu')}</button>
        <nav class="nav-links" id="sites" aria-label="主导航">
          <a href="/">生态总站</a>
          <a href="/dashboard/overview">API 中转</a>
          <a href="/client/">AI 工作台</a>
          <a href="https://sub.astelume.cc.cd/" ${safeLink}>全球网络</a>
          <a href="/account/">统一账户</a>
          <a href="/downloads/client/" aria-current="page">客户端下载</a>
        </nav>
      </div>
    </header>
    <main class="wrap">
      <section class="hero" aria-labelledby="main-title">
        <div class="hero-copy">
          <span class="eyebrow"><i class="opt-pulse" aria-hidden="true"></i>CLIENT / v${VERSION}</span>
          <h1 id="main-title">下载 <span>Astelume 工作台</span></h1>
          <p>在一个工作台里对照多模型回答、编排智能体、预览作品。安装 Windows 客户端，还能逐段审阅本地代码改动。</p>
          <div class="actions">
            ${
              installer
                ? `<a class="btn primary" href="${downloadBase}${escapeHtml(installer.file)}" download${external}>${icon('download')}下载 Windows 版</a>`
                : `<a class="btn primary" href="#packages">${icon('download')}选择发行包</a>`
            }
            <a class="btn ghost" href="/client/">打开在线工作台 ${icon('launch')}</a>
          </div>
          <div class="release-meta"><span>Windows x64</span><a class="sign-state" href="#verify">${icon('shield')}${status}</a></div>
        </div>
        <div class="scene" aria-hidden="true">
          <svg class="orbit" viewBox="0 0 520 344" fill="none">
            <defs>
              <linearGradient id="beam" x2="1" y2=".6">
                <stop stop-color="#4db2e7" stop-opacity=".25"/><stop offset=".52" stop-color="#617bde"/><stop offset="1" stop-color="#ad80fd" stop-opacity=".64"/>
              </linearGradient>
              <path id="star" d="M0-9Q0 0 9 0Q0 0 0 9Q0 0-9 0Q0 0 0-9" fill="currentColor"/>
            </defs>
            <g stroke="url(#beam)">
              <ellipse cx="260" cy="172" rx="237" ry="89" transform="rotate(-16 260 172)"/>
              <ellipse cx="260" cy="172" rx="226" ry="80" transform="rotate(-16 260 172)" stroke-dasharray="1 5"/>
              <ellipse cx="260" cy="172" rx="185" ry="82" transform="rotate(32 260 172)" opacity=".66"/>
              <circle cx="260" cy="172" r="142" stroke-dasharray="2 7" opacity=".58"/>
            </g>
            <g class="stars"><use href="#star" x="98" y="93"/><use href="#star" x="421" y="254"/><use href="#star" x="365" y="49"/>
              <circle cx="128" cy="279" r="4" fill="currentColor"/><circle cx="446" cy="90" r="4" fill="currentColor"/></g>
          </svg>
          <div class="gem">${logo}</div>
        </div>
      </section>
      <section id="packages" aria-labelledby="packages-heading">
        <div class="section-heading"><h2 id="packages-heading">Windows 发行包</h2>
          ${releaseUrl ? `<a referrerpolicy="no-referrer" href="${releaseUrl}" rel="noopener noreferrer">GitHub Releases</a>` : ''}
        </div>
        <div class="grid">${cardsHtml}</div>
      </section>
      <div class="information">
        <section aria-labelledby="changes" class="panel notes">
          <h2 id="changes">${icon('notes')}v${VERSION} 更新亮点</h2>
          <ul>${notesHtml}</ul>
        </section>
        <section aria-labelledby="verify" class="panel verify">
          <h2 id="verify">${icon('shield')}安全校验与平台说明</h2>
          <div class="callout">
            <strong>${status}</strong>
            <p>运行前请在下载目录打开 PowerShell，用 <code>Get-FileHash</code> 对照本页或 <a href="./SHA256SUMS.txt">SHA256SUMS.txt</a> 校验 SHA-256。</p>
            ${
              signed
                ? `<p>对安装程序或解压后的 astelume.exe、remote-host.exe 运行 <code>Get-AuthenticodeSignature .\\文件名.exe</code>，确认状态为 Valid，签名者为 ${escapeHtml(signer)}。</p>
                   <p>本版已签名的范围仅限安装程序和压缩包内的项目可执行文件，ZIP 容器请核对摘要。</p>`
                : '<p>本版未签名，仍待签名审批。以下致谢仅适用于通过审批并实际签名的版本。</p>'
            }
          </div>
          <p lang="en">Free code signing provided by <a href="https://about.signpath.io/" ${safeLink}>SignPath.io</a>, certificate by <a href="https://signpath.org/" ${safeLink}>SignPath Foundation</a>.</p>
          <a href="https://github.com/Manhin174/astelume-client/blob/main/CODE_SIGNING_POLICY.md" ${safeLink}>Code signing policy · 代码签名政策</a>
          <p>使用网络中心前请核对本机网络核心的 SHA-256。远控仅直连自有主机，支持局域网、Tailscale 或自建 WSS。</p>
          <p>手机可将 <a href="/client/">Web/PWA</a> 添加到主屏幕。Android、鸿蒙和微信小程序目前仅提供项目脚手架。</p>
        </section>
      </div>
    </main>
    <footer class="wrap"><span>Astelume · v${VERSION}</span><a href="./release.json">release.json</a><a href="./SHA256SUMS.txt">SHA256SUMS.txt</a></footer>
    <div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true"></div>
  </body>
</html>
`
}
