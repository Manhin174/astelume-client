import { buildSync } from 'esbuild'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

// A blocking, local classic script works with the desktop script-src policy.
// Use the React shell's own validated reader, even when the main bundle is offline.
export function earlyAppearance(): Plugin {
  const { outputFiles } = buildSync({
    stdin: {
      resolveDir: fileURLToPath(new URL('../packages/app-shell/src/', import.meta.url)),
      contents: `
        import { applyAppearance, initial, motionQuery } from './appearance-state'
        applyAppearance(initial(), window.matchMedia?.('(prefers-color-scheme: dark)').matches,
          window.matchMedia?.(motionQuery).matches)
      `,
    },
    bundle: true,
    write: false,
    minify: true,
    target: 'es2022',
    format: 'iife',
  })
  const { contents, hash } = outputFiles[0]!
  const fileName = 'assets/appearance-init-' + hash.replace(/[^a-zA-Z0-9_-]/g, '_') + '.js'
  let src: string
  return {
    name: 'astelume-early-appearance',
    configResolved(config) {
      src = config.base + fileName
    },
    configureServer(server) {
      server.middlewares.use(src, (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript')
        res.end(contents)
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: contents })
    },
    transformIndexHtml() {
      return [
        { tag: 'script', attrs: { src, referrerpolicy: 'no-referrer' }, injectTo: 'head-prepend' },
      ]
    },
  }
}
