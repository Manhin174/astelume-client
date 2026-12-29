import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

class LocalResources {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    if (kind !== 'cMapUrl') throw new Error('仅使用 PDF 内嵌字形')
    return (await import('./pdfMaps')).characterMap(filename)
  }
}
export async function parsePdf(bytes: Uint8Array<ArrayBuffer>) {
  GlobalWorkerOptions.workerSrc = worker
  const task = getDocument({
    data: bytes,
    useWorkerFetch: false,
    cMapPacked: true,
    BinaryDataFactory: LocalResources,
    useWasm: false,
    disableFontFace: true,
    enableXfa: false,
    verbosity: 0,
    stopAtErrors: true,
  })
  const timer = setTimeout(() => void task.destroy().catch(() => {}), 30000)
  try {
    const pdf = await task.promise
    if (pdf.numPages > 300) throw new Error()
    const pages: string[] = []
    let length = 0
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const data = await page.getTextContent()
      let text = ''
      for (const item of data.items)
        if ('str' in item) {
          text += item.str + (item.hasEOL ? '\n' : '')
          if (text.length + length > 512 * 1024) throw new Error()
        }
      page.cleanup()
      text = text.trim()
      if (text) {
        pages.push('【第 ' + i + ' 页】\n' + text)
        length += text.length
      }
    }
    if (!length) throw new Error()
    return { text: pages.join('\n\n'), pages: pdf.numPages }
  } finally {
    clearTimeout(timer)
    await task.destroy().catch(() => {})
  }
}
