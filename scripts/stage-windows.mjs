// Assemble only local, version-matched outputs of the Tauri and Remote Host builds.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { unzipSync, zipSync } from 'fflate'
import { renderDownloadPage, releaseNotes, releaseOptions, VERSION } from './download-page.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const native = resolve(root, 'apps/tauri-app/src-tauri')
const target = resolve(process.env.CARGO_TARGET_DIR || resolve(native, 'target'), 'release')
const out = resolve(root, '.work/release-v' + VERSION, 'downloads')
const { values } = parseArgs({
  options: {
    verify: { type: 'boolean' },
    signed: { type: 'boolean' },
    'download-base': { type: 'string' },
    'release-url': { type: 'string' },
    'published-at': { type: 'string' },
  },
})
const checkOnly = values.verify
const options = releaseOptions({
  downloadBase: values['download-base'],
  releaseUrl: values['release-url'],
  signed: values.signed,
})
const { downloadBase, releaseUrl, signed } = options
const publishedAt = values['published-at'] ?? null
if (publishedAt !== null) {
  const date = publishedAt.slice(0, 10)
  assert(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(publishedAt) &&
      Number.isFinite(Date.parse(publishedAt)) &&
      new Date(date).toISOString().startsWith(date),
    'Invalid publication date',
  )
}
const digest = (data) => createHash('sha256').update(data).digest('hex')
const json = (value) => JSON.stringify(value, null, 2) + '\n'

async function binary(file, installer = false) {
  const buf = await readFile(resolve(target, file))
  assert.equal(buf.toString('ascii', 0, 2), 'MZ', file)
  const pe = buf.readUInt32LE(60)
  assert.equal(buf.readUInt32LE(pe), 0x4550, file)
  // The NSIS setup stub can itself be 32-bit, both payloads must be x64.
  const machine = buf.readUInt16LE(pe + 4)
  assert(
    machine === 0x8664 || (installer && machine === 0x14c),
    'Invalid PE architecture in ' + file,
  )
  if (file.endsWith('.exe')) {
    const key = Buffer.from('VS_VERSION_INFO\0', 'utf16le')
    const start = buf.indexOf(key)
    assert(start > 0, 'Missing version resource in ' + file)
    const info = Math.ceil((start + key.length) / 4) * 4
    assert.equal(buf.readUInt32LE(info), 0xfeef04bd, 'Invalid version resource in ' + file)
    const version = [10, 8, 14].map((offset) => buf.readUInt16LE(info + offset)).join('.')
    assert.equal(version, VERSION, 'Stale executable ' + file + ' (v' + version + ')')
  }
  return buf
}

const setup = 'Astelume_' + VERSION + '_x64-setup.exe'
const files = [
  {
    id: 'windows-nsis',
    kind: 'installer',
    title: 'Windows 安装程序（推荐）',
    subtitle: 'Windows 10 / 11 · x64 · NSIS 安装向导 · v' + VERSION,
    file: setup,
    data: await binary('bundle/nsis/' + setup, true),
  },
  {
    id: 'windows-portable',
    kind: 'portable',
    title: 'Windows 便携免安装版',
    subtitle: 'Windows 10 / 11 · x64 · 含 WebView2Loader.dll · v' + VERSION,
    file: 'astelume-' + VERSION + '-windows-x64-portable.zip',
    entries: {
      'astelume.exe': await binary('astelume.exe'),
      'WebView2Loader.dll': await binary('WebView2Loader.dll'),
      'README-WINDOWS.txt': Buffer.from(
        [
          '\uFEFFAstelume Client v' + VERSION + ' · Windows x64 Portable',
          '解压到同一目录，保留 WebView2Loader.dll。需要安装 WebView2 运行时。',
          signed
            ? '按 SHA256SUMS.txt 核对下载包后，请用 Get-AuthenticodeSignature .\\astelume.exe 核对 SignPath Foundation 签名。'
            : '发行包未签名。启动 astelume.exe 前，请按 SHA256SUMS.txt 核对下载包的 SHA-256。',
          'Web 工作台 https://astelume.cc.cd/client/',
          '',
          ...releaseNotes,
          '',
        ].join('\r\n'),
      ),
    },
  },
  {
    id: 'remote-host-win64',
    kind: 'remote-host',
    title: 'BYO Remote Host 独立远控主机',
    subtitle: 'Windows x64 · 自托管 · 无官方中继 · v' + VERSION,
    file: 'astelume-remote-host-' + VERSION + '-windows-x64.zip',
    entries: {
      'remote-host.exe': await binary('remote-host.exe'),
      'REMOTE-HOST.md': await readFile(resolve(root, 'docs/REMOTE-HOST.md')),
      'remote-host.example.json': Buffer.from(
        json({
          listen: '127.0.0.1:8976',
          allowed_workspaces: { project: 'D:\\Projects\\demo' },
        }),
      ),
    },
  },
]

// Do not let a CLI flag alone label unsigned local binaries as official signed builds.
if (signed) {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'
     foreach ($file in @('bundle/nsis/${setup}', 'astelume.exe', 'remote-host.exe')) {
       $sig = Get-AuthenticodeSignature -LiteralPath $file
       if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'SignPath Foundation') {
         throw "Invalid SignPath Foundation signature on $file"
       }
     }`,
    ],
    { cwd: target, stdio: 'inherit' },
  )
}

if (!checkOnly) await mkdir(out, { recursive: true })
const existing = await readdir(out, { withFileTypes: true })
const expected = [...files.map(({ file }) => file), 'index.html', 'release.json', 'SHA256SUMS.txt']
for (const item of existing)
  assert(expected.includes(item.name) && item.isFile(), 'Unexpected staging entry ' + item.name)

const artifacts = []
for (const { entries, data, ...info } of files) {
  const path = resolve(out, info.file)
  if (!checkOnly) {
    // The same local payload gives identical ZIP bytes on repeated staging.
    const payload = data ?? zipSync(entries, { level: 8, mtime: new Date(2000, 0, 1) })
    if (
      !existing.some((entry) => entry.name === info.file) ||
      !(await readFile(path)).equals(payload)
    )
      await writeFile(path, payload)
  }
  const bytes = await readFile(path)
  if (entries) {
    const contents = unzipSync(bytes)
    assert.deepEqual(Object.keys(contents).sort(), Object.keys(entries).sort())
    for (const [name, original] of Object.entries(entries))
      assert(original.equals(contents[name]), 'ZIP payload mismatch for ' + name)
  } else {
    assert(bytes.equals(data), 'Installer mismatch')
  }
  artifacts.push({
    ...info,
    signed,
    ...(downloadBase === './' ? {} : { downloadUrl: downloadBase + info.file }),
    bytes: bytes.length,
    sizeMB: (bytes.length / 1048576).toFixed(2),
    sha256: digest(bytes),
  })
}

const metadata = resolve(out, 'release.json')
const stagedAt = checkOnly
  ? JSON.parse(await readFile(metadata, 'utf8')).stagedAt
  : new Date().toISOString()
assert.equal(new Date(stagedAt).toISOString(), stagedAt)
const release = {
  product: 'Astelume',
  version: VERSION,
  stagedAt,
  publishedAt,
  signed,
  releaseUrl,
  webUrl: 'https://astelume.cc.cd/client/',
  downloadUrl: 'https://astelume.cc.cd/downloads/client/',
  notes: releaseNotes,
  artifacts,
}

const html = renderDownloadPage(artifacts, options)
for (const { file, sha256 } of artifacts) {
  assert(
    html.includes('href="' + downloadBase + file + '" download') && html.includes(sha256),
    file,
  )
}
for (const [name, value] of Object.entries({
  'release.json': json(release),
  'SHA256SUMS.txt': artifacts.map((a) => a.sha256 + '  ' + a.file + '\n').join(''),
  'index.html': html,
})) {
  const path = resolve(out, name)
  if (!checkOnly) await writeFile(path, value)
  assert.equal(await readFile(path, 'utf8'), value, 'Metadata mismatch for ' + name)
}
console.log(
  'Verified ' + (signed ? 'signed' : 'unsigned') + ' Windows release v' + VERSION + ' at ' + out,
)
for (const item of artifacts) console.log(item.file, item.bytes, item.sha256)
