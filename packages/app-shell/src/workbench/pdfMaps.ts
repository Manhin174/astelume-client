// A fixed local table of Adobe's predefined character maps for East Asian
// PDFs. This module is requested only when the PDF worker needs a map. Never
// resolve a file name provided by a document as a URL or filesystem path.
const assets = import.meta.glob<string>('../../../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
  exhaustive: true,
  eager: true,
  query: '?url&no-inline',
  import: 'default',
})
const maps = new Map(Object.entries(assets).map(([path, data]) => [path.split('/').at(-1), data]))
export async function characterMap(filename: string) {
  const asset = maps.get(filename)
  if (!asset) throw new Error('未找到本地字符映射')
  const url = new URL(asset, location.href)
  if (url.origin !== location.origin) throw new Error('非法字符映射来源')
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error('本地字符映射暂不可用')
  return new Uint8Array(await response.arrayBuffer())
}
