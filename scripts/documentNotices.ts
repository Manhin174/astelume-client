import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import type { Plugin } from 'vite'

/** Retain the notices shipped with the local document parsing resources in
 * both runtime distributions, separate from the critical entry assets. */
export function documentNotices(): Plugin {
  return {
    name: 'astelume-document-notices',
    apply: 'build',
    async generateBundle() {
      const require = createRequire(new URL('../packages/app-shell/package.json', import.meta.url))
      const texts = await Promise.all(
        [
          ['pdfjs-dist', 'LICENSE'],
          ['pdfjs-dist', 'cmaps/LICENSE'],
          ['fflate', 'LICENSE'],
          ['tiny-pinyin', 'LICENSE'],
          ['xmlchars', 'LICENSE'],
        ].map(async ([pkg, file]) => {
          const path = resolve(dirname(require.resolve(pkg + '/package.json')), file!)
          return pkg + ' / ' + file + '\n\n' + (await readFile(path, 'utf8'))
        }),
      )
      texts.push(
        'parse5\n\n' +
          (await readFile(resolve(dirname(require.resolve('parse5')), '../LICENSE'), 'utf8')),
      )
      // Source links and the matching upstream notices travel with both builds.
      // The Python runtime itself is fetched only on the explicit run action.
      const { info } = require('pyodide/pyodide-lock.json')
      const emscripten = info.platform.slice('emscripten_'.length).replaceAll('_', '.')
      const upstream = [
        ['pyodide', info.version, 'pyodide/pyodide', info.version],
        ['cpython', info.python, 'python/cpython', 'v' + info.python],
        ['emscripten', emscripten, 'emscripten-core/emscripten', emscripten],
      ]
      for (const [name, version, repo, tag] of upstream) {
        const notice = new URL('./notices/' + name + '-' + version + '.txt', import.meta.url)
        texts.push(
          name +
            ' ' +
            version +
            '\nSource: https://github.com/' +
            repo +
            '/tree/' +
            tag +
            '\n\n' +
            (await readFile(notice, 'utf8')),
        )
      }
      this.emitFile({
        type: 'asset',
        fileName: 'document-notices.txt',
        source: texts.join('\n\n') + '\n\nsaxes · ISC · https://github.com/lddubeau/saxes\n',
      })
    },
  }
}
