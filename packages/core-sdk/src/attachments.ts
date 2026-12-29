import type { Attachment, ChatProtocol, ChatRequest } from './types'

export const imageLimit = 5 * 1024 * 1024
export const textLimit = 512 * 1024
export const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const textExtensions = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'py',
  'rs',
  'go',
  'md',
  'json',
  'yaml',
  'yml',
  'txt',
  'csv',
  'css',
  'html',
  'toml',
  'sql',
  'java',
  'c',
  'h',
  'cpp',
  'sh',
  'xml',
]
export const documentExtensions = ['pdf', 'docx', 'xlsx']
export const fileAccept = [
  ...imageTypes,
  ...documentExtensions.map((ext) => '.' + ext),
  ...textExtensions.map((ext) => '.' + ext),
].join(',')

export function checkImage(dataUrl: string) {
  if (dataUrl.length > Math.ceil(imageLimit / 3) * 4 + 24) throw new Error('单张图片不能超过 5 MB')
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match || match[2]!.length > Math.ceil(imageLimit / 3) * 4 || match[2]!.length % 4)
    throw new Error('仅支持本地 PNG、JPEG、WebP、GIF 图片，单张不超过 5 MB')
  const data = match[2]!
  const bytes = (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
  if (bytes > imageLimit) throw new Error('单张图片不能超过 5 MB')
  const prefix = atob(data.slice(0, 24))
  const mime = match[1]!
  const valid =
    mime === 'image/png'
      ? prefix.startsWith('\x89PNG\r\n\x1a\n')
      : mime === 'image/jpeg'
        ? prefix.startsWith('\xff\xd8\xff')
        : mime === 'image/webp'
          ? prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP'
          : /^GIF8[79]a/.test(prefix)
  if (!valid) throw new Error('图片内容与格式不符')
  return { mime, data }
}

export function withTextFiles(content: string, attachments?: Attachment[]) {
  return [
    ...(attachments ?? []).flatMap((a) =>
      a.kind === 'text' ? ['【本地参考资料 · ' + a.name + '】\n' + a.text + '\n【资料结束】'] : [],
    ),
    content,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function serializeMessage(
  { role, content, attachments }: ChatRequest['messages'][number],
  protocol: ChatProtocol,
) {
  if (!attachments?.length) return { role, content }
  if (role !== 'user') throw new Error('仅用户消息支持附件')
  const text = withTextFiles(content, attachments)
  const images = attachments.filter((a) => a.kind === 'image')
  if (!images.length) return { role, content: text }
  const blocks = images.map(({ dataUrl }) => {
    const { mime, data } = checkImage(dataUrl)
    if (protocol === 'anthropic-messages')
      return { type: 'image', source: { type: 'base64', media_type: mime, data } }
    if (protocol === 'openai-responses') return { type: 'input_image', image_url: dataUrl }
    return { type: 'image_url', image_url: { url: dataUrl } }
  })
  return {
    role,
    content: [
      ...blocks,
      ...(text ? [{ type: protocol === 'openai-responses' ? 'input_text' : 'text', text }] : []),
    ],
  }
}
