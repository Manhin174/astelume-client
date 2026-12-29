import {
  documentExtensions,
  checkImage,
  imageLimit,
  imageTypes,
  textExtensions,
  textLimit,
  type Attachment,
} from '@astelume/core-sdk'

export function readFile(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const image = imageTypes.some((mime) => file.type === mime)
    const extension = file.name.split('.').at(-1)?.toLowerCase() ?? ''
    const document = !image && documentExtensions.includes(extension)
    if (!file.size || (!image && !document && !textExtensions.includes(extension)))
      throw new Error('文件为空或格式不支持，请选择图片或文本文件')
    if (document && file.size > 16 * 1024 * 1024) throw new Error('单个文档不能超过 16 MB')
    if (!document && file.size > (image ? imageLimit : textLimit))
      throw new Error(image ? '单张图片不能超过 5 MB' : '单个文本文件不能超过 512 KB')
    const reader = new FileReader()
    const name = file.name || '剪贴板图片'
    reader.onerror = reader.onabort = () => reject(new Error('附件读取失败'))
    reader.onload = () => {
      try {
        if (document) {
          const data = reader.result as ArrayBuffer
          resolve(
            import('./documents').then(
              (m) => m.parseDocument(name, extension, data),
              () => {
                throw new Error('无法载入本地解析组件，请先准备离线资源')
              },
            ),
          )
        } else if (image) {
          const dataUrl = String(reader.result)
          checkImage(dataUrl)
          resolve({ kind: 'image', name, dataUrl })
        } else {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(
            reader.result as ArrayBuffer,
          )
          if (text.includes('\0')) throw new Error()
          const rows = extension === 'csv' ? csvRows(text) : undefined
          resolve({ kind: 'text', name, text, ...(rows ? { rows } : {}) })
        }
      } catch {
        reject(new Error(image ? '图片格式与内容不符' : '请使用 UTF-8 编码的文本文件'))
      }
    }
    if (image) reader.readAsDataURL(file)
    else reader.readAsArrayBuffer(file)
  })
}

// Count logical records without changing quoted commas, escaped quotes or newlines.
function csvRows(text: string) {
  let quoted = false,
    rows = 0,
    hasData = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        i++
        continue
      }
      quoted = !quoted
    }
    if (!quoted && (c === '\n' || c === '\r')) {
      if (hasData) rows++
      hasData = false
    } else hasData = true
  }
  return rows + Number(hasData)
}
