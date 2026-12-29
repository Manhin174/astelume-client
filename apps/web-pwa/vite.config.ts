import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { earlyAppearance } from '../../scripts/earlyAppearance'
import { documentNotices } from '../../scripts/documentNotices'
import { webWorkbenchChunks } from '../../scripts/workbenchChunks'
import tailwindcss from '@tailwindcss/vite'

function normalizeBase(input?: string) {
  const trimmed = (input ?? '/').trim()
  if (!trimmed || trimmed === '/') return '/'
  const withLead = trimmed.startsWith('/') ? trimmed : '/' + trimmed
  return withLead.replace(/\/+$/, '') + '/'
}
const publicBase = normalizeBase(process.env.VITE_PUBLIC_BASE)
const withBase = (path: string) => publicBase + path.replace(/^\/+/, '')

// The network editor is a desktop feature with an offline preview in the PWA.
// Publish its vocabulary as a fingerprinted data file, scoped to that route.
// Keep the shared SDK synchronous on native targets.
function networkFormatCatalog(): Plugin {
  const id = '\0astelume-network-formats'
  return {
    name: 'astelume-network-formats',
    enforce: 'pre',
    apply: 'build',
    resolveId(source, importer) {
      if (source === './network-formats.json' && importer?.endsWith('/core-sdk/src/network.ts'))
        return id
    },
    async load(module) {
      if (module !== id) return
      const file = resolve(__dirname, '../../packages/core-sdk/src/network-formats.json')
      this.addWatchFile(file)
      const source = await readFile(file)
      const integrity = 'sha256-' + createHash('sha256').update(source).digest('base64')
      const ref = this.emitFile({ type: 'asset', name: 'network-formats.json', source })
      return `const result = await fetch(import.meta.ROLLUP_FILE_URL_${ref}, {
        credentials: 'omit', redirect: 'error', referrerPolicy:'no-referrer', integrity: '${integrity}'
      })
      if (!result.ok) throw new Error('无法载入网络格式目录')
      export default await result.json()`
    },
  }
}

function cacheManifest(): Plugin {
  return {
    name: 'astelume-pwa-manifest',
    apply: 'build',
    async writeBundle(options, bundle) {
      const dir = options.dir ?? 'dist'
      const sw = resolve(dir, 'sw.js')
      const manifestPath = resolve(dir, 'manifest.webmanifest')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      manifest.id = publicBase
      manifest.start_url = publicBase
      manifest.scope = publicBase
      if (Array.isArray(manifest.icons)) {
        manifest.icons = manifest.icons.map((icon: { src: string }) => ({
          ...icon,
          src: withBase(icon.src),
        }))
      }
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
      const source = await readFile(sw, 'utf8')
      const paths = Object.keys(bundle)
        .filter((p) => p.startsWith('assets/'))
        .sort()
        .map((p) => withBase(p))
      // Follow only static imports from the HTML entry. Dynamic chunks are fetched on demand.
      const initial = new Set<string>()
      const chat = new Set<string>()
      function visit(file: string, files = initial, deep = files !== initial) {
        if (files.has(withBase(file)) || initial.has(withBase(file))) return
        files.add(withBase(file))
        const chunk = bundle[file]
        if (chunk?.type !== 'chunk') return
        for (const dep of chunk.imports) visit(dep, files, deep)
        // A renderer may share a helper with the chat route. Do not let
        // that back edge opt in to unrelated menus or the executable runner.
        if (deep && !chat.has(withBase(file)))
          for (const lazy of chunk.dynamicImports) visit(lazy, files)
        for (const css of chunk.viteMetadata?.importedCss ?? []) files.add(withBase(css))
        for (const asset of chunk.viteMetadata?.importedAssets ?? []) files.add(withBase(asset))
      }
      for (const entry of Object.values(bundle))
        if (entry.type === 'chunk' && entry.isEntry) visit(entry.fileName)
      for (const entry of Object.values(bundle))
        if (
          entry.type === 'chunk' &&
          entry.moduleIds.some((id) => id.endsWith('/workbench/Workbench.tsx'))
        )
          visit(entry.fileName, chat, false)
      const rendering = new Set<string>()
      for (const entry of Object.values(bundle)) {
        if (
          entry.type === 'chunk' &&
          entry.moduleIds.some((id) =>
            /\/(?:workbench\/(?:Formula|preview|PreviewTools|documents|files|Panels|ReasoningPopover)|app-shell\/src\/ImageLightbox|ui-kit\/src\/syntax)\.tsx?$/.test(
              id,
            ),
          )
        )
          visit(entry.fileName, rendering)
      }
      // Warm up the answer and preview UI, but never follow its click-only
      // Python/JS runner or the Canvas editor into the rendering tier.
      for (const entry of Object.values(bundle)) {
        // A shared entry may have no Rollup facade, e.g. ArtifactPane also
        // exports code used by Canvas. Inspect the actual module membership.
        if (
          entry.type === 'chunk' &&
          entry.moduleIds.some((id) =>
            /\/(?:knowledge\/PromptFields|app-shell\/src\/AccountPanel|workbench\/(?:Workbench|Message|TranscriptSearch|Failover|LiveArena|TelemetryPopover|GroupOptions|ThreadList|MarkdownBody|ModelChooser|PersistentDialog|ProjectEditor|ArtifactPane|AttachmentChips|Timeline|PassageLinks|CommandPalette|SlashMenu|HistoryMenu|KnowledgePicker|BatchHistory|Share))\.tsx?$/.test(
              id,
            ),
          )
        )
          visit(entry.fileName, rendering, false)
      }
      for (const p of paths) {
        if (/\/(geist|lora)[\w-]*\.woff2$/i.test(p) || /\/appearance-init-[\w-]+\.js$/.test(p))
          initial.add(p)
        // Vite emits a dedicated worker as an asset, outside the JS import graph.
        if (
          p.startsWith(withBase('assets/KaTeX_')) ||
          /\/office\.worker-[\w-]+\.js$/.test(p) ||
          p.endsWith('.bcmap')
        )
          rendering.add(p)
      }
      const shell = paths.filter((p) => initial.has(p))
      const optional = paths.filter((p) => !initial.has(p))
      // Shared CSS and its fonts may be in both entry metadata sets. They
      // already live in the shell tier, so never request those assets twice.
      for (const asset of shell) chat.delete(asset)
      const renderers = optional.filter((p) => rendering.has(p))
      const hash = createHash('sha256')
        .update(source)
        .update(publicBase)
        .update(JSON.stringify([shell, optional, renderers, [...chat].sort()]))
      for (const path of [
        'index.html',
        'manifest.webmanifest',
        'favicon.svg',
        'prism-192.png',
        'prism-512.png',
      ])
        hash.update(await readFile(resolve(dir, path)))
      await writeFile(
        sw,
        source
          .replaceAll('__BASE_PATH__', publicBase)
          .replace('__BUILD_ID__', hash.digest('hex').slice(0, 16))
          .replace('/* __ASSETS__ */ []', JSON.stringify(shell))
          .replace('/* __OPTIONAL__ */ []', JSON.stringify(optional))
          .replace('/* __RENDERERS__ */ []', JSON.stringify(renderers))
          .replace('/* __CHAT__ */ []', JSON.stringify([...chat].sort())),
      )
    },
  }
}
const proxy = {
  '^/(api|v1|astelume)/': { target: 'https://astelume.cc.cd', changeOrigin: true, secure: true },
}
export default defineConfig({
  base: publicBase,
  plugins: [
    earlyAppearance(),
    react(),
    documentNotices(),
    tailwindcss(),
    networkFormatCatalog(),
    cacheManifest(),
  ],
  server: { proxy },
  preview: { proxy, port: 4173 },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: webWorkbenchChunks,
        onlyExplicitManualChunks: true,
      },
    },
  },
})
