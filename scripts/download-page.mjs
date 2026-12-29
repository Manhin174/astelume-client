import { readFileSync } from 'node:fs'

// Pure generator used by the separate Windows release assembly. No packages are created here.
export const { version: VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
)
if (!/^\d+\.\d+\.\d+$/.test(VERSION)) throw new Error('Expected a stable client version')
export const releaseNotes = [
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

export function renderDownloadPage(artifacts, options = {}) {
  const { downloadBase, releaseUrl, signed, signer } = releaseOptions(options)
  if (!artifacts.length) throw new Error('Missing release artifacts')
  for (const a of artifacts) {
    if (
      typeof a.file !== 'string' ||
      !/^[a-z\d_-][a-z\d._-]*\.(?:exe|zip)$/i.test(a.file) ||
      !a.file.split(/[-_]/).includes(VERSION) ||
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

  const external = downloadBase !== './' ? ' rel="noopener noreferrer"' : ''
  const status = signed ? '已签名 · ' + escapeHtml(signer) : '未签名'
  const cardsHtml = artifacts
    .map(
      (a) => `
      <article class="card">
        <div class="card-head">
          <div>
            <h2>${escapeHtml(a.title)}</h2>
            <p class="sub">${escapeHtml(a.subtitle)}</p>
          </div>
          <span class="pill">${escapeHtml(a.sizeMB)} MiB · ${status}</span>
        </div>
        <div class="meta">
          <div class="row"><span>文件名</span><code>${escapeHtml(a.file)}</code></div>
          <div class="row"><span>SHA-256</span><code class="hash">${escapeHtml(a.sha256)}</code></div>
        </div>
        <div class="actions">
          <a class="btn primary" aria-label="立即下载 · ${escapeHtml(a.title)}" href="${downloadBase}${escapeHtml(a.file)}" download${external}>立即下载</a>
          <button type="button" class="btn ghost" aria-label="复制校验命令 · ${escapeHtml(a.title)}" data-copy="Get-FileHash .\\${escapeHtml(a.file)} -Algorithm SHA256">复制校验命令</button>
        </div>
      </article>`,
    )
    .join('\n')

  const notesHtml = releaseNotes.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n          ')

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#F4F7FC" />
    <meta name="description" content="Astelume 官方客户端下载中心：Windows 安装包、免安装便携版、BYO Remote Host 与在线 Web/PWA 工作台。" />
    <link rel="icon" href="/astelume/favicon.svg" type="image/svg+xml" />
    <title>Astelume 客户端下载 · v${VERSION}</title>
    <style>
      :root {
        --bg: #F4F7FC;
        --surface: #FFFFFF;
        --surface-2: #EEF3FA;
        --ink: #0F172A;
        --muted: #475569;
        --line: rgba(15, 23, 42, 0.10);
        --accent: #1E63D5;
        --accent-hover: #1752B5;
        --radius: 16px;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        background: radial-gradient(circle at 12% 0%, #E7F0FF 0%, var(--bg) 42%);
        color: var(--ink);
        line-height: 1.6;
      }
      header {
        position: sticky; top: 0; z-index: 10;
        backdrop-filter: blur(16px);
        background: rgba(244, 247, 252, 0.84);
        border-bottom: 1px solid var(--line);
      }
      .wrap { max-width: 980px; margin: 0 auto; padding: 0 20px; }
      .nav { display: flex; align-items: center; justify-content: space-between; min-height: 64px; gap: 12px; flex-wrap: wrap; padding-block: 12px; }
      .brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 700; color: var(--ink); text-decoration: none; font-size: 16px; }
      .nav-links { display: flex; align-items: center; gap: 8px 18px; flex-wrap: wrap; }
      .nav-links a { color: var(--muted); text-decoration: none; font-size: 14px; font-weight: 500; }
      .nav-links a:hover, .nav-links a[aria-current="page"] { color: var(--accent); }
      main.wrap { padding-block: 40px 72px; overflow-wrap: anywhere; }
      .hero { margin-bottom: 28px; }
      .eyebrow { display: inline-flex; align-items: center; gap: 8px; padding: 4px 12px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line); font-size: 12px; color: var(--accent); font-weight: 600; }
      h1 { margin: 14px 0 10px; font-size: clamp(28px, 4vw, 38px); letter-spacing: -0.02em; }
      .lead { margin: 0; color: var(--muted); max-width: 68ch; font-size: 15px; }
      .hero-actions { margin-top: 20px; display: flex; gap: 12px; flex-wrap: wrap; }
      .grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; margin-top: 24px; }
      .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.04); }
      .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
      h2 { margin: 0; font-size: 18px; text-wrap: balance; }
      .sub { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
      .pill { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: var(--surface-2); color: var(--muted); font-variant-numeric: tabular-nums; }
      .meta { margin-top: 16px; padding: 12px 14px; border-radius: 12px; background: var(--surface-2); display: grid; gap: 8px; font-size: 13px; }
      .row { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 8px; align-items: baseline; }
      .row span { color: var(--muted); font-size: 12px; }
      code { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 12.5px; word-break: break-all; }
      .actions { margin-top: 16px; display: flex; gap: 10px; flex-wrap: wrap; }
      .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 40px; padding: 0 16px; border-radius: 10px; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; border: 1px solid transparent; transition: background-color 140ms ease; }
      .btn.primary { background: var(--accent); color: #FFFFFF; }
      .btn.primary:hover { background: var(--accent-hover); }
      .btn.ghost { background: var(--surface); color: var(--ink); border-color: var(--line); }
      .btn.ghost:hover { background: var(--surface-2); }
      .notice { margin-top: 24px; padding: 18px 20px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); font-size: 13.5px; color: var(--muted); }
      .notice strong { color: var(--ink); }
      .notice ul { margin: 8px 0 0; padding-left: 18px; display: grid; gap: 6px; }
      .toast { position: fixed; right: 20px; bottom: 20px; background: var(--ink); color: #FFFFFF; padding: 10px 14px; border-radius: 10px; font-size: 13px; opacity: 0; pointer-events: none; transition: opacity 160ms ease; }
      .toast.show { opacity: 1; }
      a { color: var(--accent); }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      @media (max-width: 640px) {
        header { position: static; }
        .card { padding: 16px; }
        .row { grid-template-columns: minmax(0, 1fr); gap: 2px; }
        .btn { min-height: 44px; padding-inline: 12px; }
      }
      @media (max-width: 520px) {
        .hero-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .hero-actions a:nth-child(-n+2) { grid-column: 1 / -1; }
        .hero-actions a:nth-child(n+3) { padding-inline: 4px; font-size: 13px; }
        .actions .btn { flex: auto; }
        .lead { text-wrap: pretty; }
      }
      @media (prefers-color-scheme: dark) {
        :root { --bg: #141a27; --surface: #1c2637; --surface-2: #101724; --ink: #eff4ff; --muted: #b9c6d9; --line: #39465b; --accent: #9fc5ff; --accent-hover: #bddeff; }
        body { background: var(--bg); }
        header { background: #141a27eb; }
        .btn.primary, .toast { color: #101724; }
      }
      @media (prefers-reduced-motion: reduce) { .btn, .toast { transition: none; } }
    </style>
  </head>
  <body>
    <header>
      <div class="wrap nav">
        <a class="brand" href="/">
          <img src="/astelume/favicon.svg" width="24" height="24" alt="" />
          <span>Astelume</span>
        </a>
        <nav class="nav-links" aria-label="主导航">
          <a href="/">生态总站</a>
          <a href="/dashboard/overview">API 中转</a>
          <a href="/client/">AI 工作台</a>
          <a href="https://sub.astelume.cc.cd/" rel="noopener noreferrer" referrerpolicy="no-referrer">全球网络</a>
          <a href="/account/">统一账户</a>
          <a href="/downloads/client/" aria-current="page">客户端下载</a>
        </nav>
      </div>
    </header>
    <main class="wrap">
      <section class="hero">
        <span class="eyebrow">v${VERSION} · Windows x64 · Web/PWA</span>
        <h1>下载 Astelume 工作台</h1>
        <p class="lead">从模型广场选择分组，粘贴截图或代码，分屏编辑并预览作品。Windows 版还能管理本机网络、远控自有主机。</p>
        <div class="hero-actions">
          <a class="btn primary" href="/client/">直接打开在线 Web/PWA 工作台 →</a>
          <a class="btn ghost" href="/account/">统一账户</a>
          ${releaseUrl ? `<a class="btn ghost" href="${releaseUrl}" rel="noopener noreferrer">GitHub Releases</a>` : ''}
          <a class="btn ghost" href="./SHA256SUMS.txt">SHA256SUMS.txt</a>
          <a class="btn ghost" href="./release.json">release.json</a>
        </div>
      </section>

      <section class="grid" aria-label="Windows 发行包列表">
        ${cardsHtml}
      </section>

      <section class="notice" aria-label="v${VERSION} 更新亮点">
        <strong>v${VERSION} 更新亮点</strong>
        <ul>
          ${notesHtml}
        </ul>
      </section>

      <section class="notice" aria-label="安全与平台说明">
        <strong>安全校验与平台边界说明</strong>
        <ul>
          <li><strong>${status}</strong>。运行前请用 <code>Get-FileHash</code> 对照本页或 <a href="./SHA256SUMS.txt">SHA256SUMS.txt</a> 校验 SHA-256。</li>
          ${signed ? `<li>对安装程序或解压后的 astelume.exe、remote-host.exe 运行 <code>Get-AuthenticodeSignature .\\文件名.exe</code>，确认状态为 Valid，签名者为 ${escapeHtml(signer)}。</li>` : ''}
          <li><a href="https://github.com/Manhin174/astelume-client/blob/v${VERSION}/CODE_SIGNING_POLICY.md" rel="noopener noreferrer">Code signing policy</a></li>
          <li>使用网络中心前请按提示核对本机网络核心的 SHA-256。远控仅直连自有主机，支持局域网、Tailscale 或自建 WSS。</li>
          <li>手机可将 <a href="/client/">Web/PWA</a> 添加到主屏幕。Android、鸿蒙和微信小程序目前仅提供项目脚手架。</li>
        </ul>
      </section>
    </main>
    <div id="toast" class="toast" role="status" aria-live="polite"></div>
    <script>
      const toast = document.getElementById('toast');
      let timer;
      document.querySelectorAll('[data-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(btn.getAttribute('data-copy'));
            toast.textContent = '已复制 PowerShell SHA-256 校验命令';
          } catch {
            toast.textContent = '复制失败，请手动复制 SHA-256';
          }
          toast.classList.add('show');
          clearTimeout(timer);
          timer = setTimeout(() => toast.classList.remove('show'), 2200);
        });
      });
    </script>
  </body>
</html>
`
}
