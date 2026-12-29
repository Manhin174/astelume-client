import { textLimit, type Attachment } from '@astelume/core-sdk'

type Extract = { text: string; pages?: number; sheets?: number; rows?: number }
async function office(bytes: Uint8Array<ArrayBuffer>, extension: string): Promise<Extract> {
  if (typeof Worker === 'undefined') return (await import('./office')).parseOffice(bytes, extension)
  const worker = new Worker(new URL('./office.worker.ts', import.meta.url), { type: 'module' })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<Extract>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error()), 20000)
      worker.onmessage = (e) => {
        if (e.data) resolve(e.data as Extract)
        else reject(new Error())
      }
      worker.onerror = (e) => {
        e.preventDefault()
        reject(new Error())
      }
      worker.postMessage({ bytes, extension }, [bytes.buffer])
    })
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
export async function parseDocument(
  name: string,
  extension: string,
  buffer: ArrayBuffer,
): Promise<Attachment> {
  const data = new Uint8Array(buffer)
  const pdf = extension === 'pdf'
  try {
    if (
      pdf
        ? !new TextDecoder().decode(data.subarray(0, 1024)).includes('%PDF-')
        : !(data[0] === 80 && data[1] === 75)
    )
      throw new Error()
    const value = pdf ? await (await import('./pdf')).parsePdf(data) : await office(data, extension)
    if (
      !value.text.trim() ||
      value.text.includes('\0') ||
      new TextEncoder().encode(value.text).length > textLimit
    )
      throw new Error()
    return { kind: 'text', name, ...value }
  } catch {
    throw new Error(
      pdf
        ? 'PDF 无可提取文字、受保护或超限。仅支持 300 页内的文字版 PDF，提取上限 512 KB。'
        : '无法解析文档，请检查格式、加密状态与大小。文本上限 512 KB。',
    )
  }
}
