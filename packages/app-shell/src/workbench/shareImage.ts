import { redactSecrets, type Conversation } from '@astelume/core-sdk'

type ShareOptions = { thinking: boolean; metadata: boolean }
export type Excerpt = Pick<Conversation, 'title' | 'messages'>
type Style = 'title' | 'role' | 'detail' | 'body' | 'thinking' | 'code'
type Block = { style: Style; text: string }
const mask = '[已隐藏]'

/** Process whole fields before wrapping so a line break cannot divide a credential. */
export function redactForShare(text: string) {
  return redactSecrets(text)
    .replace(
      /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi,
      mask,
    )
    .replace(/(?:密码|访问令牌|令牌|口令|密钥|令牌值)\s*[:=：]\s*[^\s,，;；]+/gu, mask)
    .replace(/(?:\bsk-|AKIA|gh[pousr]_|github_pat_|xox[baprs]-)[\w.+/-]+/gi, mask)
    .replace(
      /["']?\b(?:access[_-]?token|refresh[_-]?token|token|auth(?:orization)?|secret|key|password|cookie)["']?\s*[:=]\s*["']?[^\s"',;}]+/gi,
      mask,
    )
    .replace(/\baccess[_-]?token\b/gi, mask)
    .replace(/(?:eyJ[\w-]+\.){1,2}[\w.-]+|[A-Za-z0-9_+/=-]{32,}/g, mask)
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
}

export function shareBlocks(
  excerpt: Excerpt,
  { thinking, metadata }: ShareOptions,
  redact: (s: string) => string,
): Block[] {
  const clean = (s: string) => redactForShare(redact(s))
  const blocks: Block[] = [{ style: 'title', text: clean(excerpt.title) }]
  for (const m of excerpt.messages) {
    if (m.role === 'system') continue
    const user = m.role === 'user'
    blocks.push({
      style: 'role',
      text: user
        ? '提问'
        : m.judge
          ? '裁判汇总'
          : m.stage
            ? '步骤 ' + (m.stage.index + 1)
            : m.channel != null
              ? '回答 ' + (m.channel + 1)
              : '回答',
    })
    if (metadata && !user) {
      const by = [m.model ?? m.route?.model, m.route?.group].filter(Boolean).join('  /  ')
      if (by) blocks.push({ style: 'detail', text: clean(by) })
    }
    if (thinking && m.reasoningContent)
      blocks.push({ style: 'thinking', text: '推理过程\n' + clean(m.reasoningContent) })
    const text = thinking
      ? m.content
      : m.content.replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, '')
    let code = false
    for (const line of clean(text).replace(/\r\n?/g, '\n').split('\n')) {
      if (/^\s*(?:\x60{3}|~~~)/.test(line)) {
        code = !code
        continue
      }
      blocks.push({ style: code ? 'code' : 'body', text: line.replace(/\t/g, '    ') })
    }
    if (m.attachments?.length)
      blocks.push({ style: 'detail', text: '已省略 ' + m.attachments.length + ' 个附件' })
  }
  return blocks
}

const width = 720,
  margin = 60,
  inner = width - 2 * margin,
  scale = 2,
  maxHeight = 4960
const presets: Record<
  Style,
  { size: number; line: number; weight: number; color: string; gap: number }
> = {
  title: { size: 25, line: 38, weight: 650, color: 'ink', gap: 18 },
  role: { size: 15, line: 26, weight: 650, color: 'action', gap: 24 },
  detail: { size: 14, line: 24, weight: 450, color: 'muted', gap: 2 },
  thinking: { size: 15, line: 25, weight: 400, color: 'muted', gap: 10 },
  body: { size: 18, line: 31, weight: 430, color: 'ink', gap: 0 },
  code: { size: 15, line: 26, weight: 450, color: 'ink', gap: 0 },
}
type Line = Block & { y: number }
type SharePage = { lines: Line[]; height: number }

function family(name: 'brand' | 'sans' | 'mono') {
  const font = name === 'brand' ? 'Lora' : name === 'sans' ? 'Geist' : 'Geist Mono'
  const fallback =
    name === 'brand'
      ? 'Georgia,serif'
      : name === 'sans'
        ? 'system-ui,sans-serif'
        : 'Consolas,monospace'
  // Only reference already loaded fonts. Drawing must not trigger a fetch, even on a cold page.
  return document.fonts?.check('16px "' + font + '"') ? '"' + font + '",' + fallback : fallback
}

export function imagePages(ctx: CanvasRenderingContext2D, blocks: Block[]) {
  const pages: SharePage[] = []
  let lines: Line[] = [],
    y = 83
  const segmenter =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null
  const mono = family('mono'),
    sans = family('sans')
  function finish() {
    pages.push({ lines, height: y + 88 })
    y = 83
    lines = []
  }
  const widths = new Map<string, number>()
  for (const { style, text } of blocks) {
    const p = presets[style]
    const font =
      p.weight + ' ' + p.size + 'px ' + (style === 'detail' || style === 'code' ? mono : sans)
    ctx.font = font
    const max = style === 'code' || style === 'thinking' ? inner - 32 : inner
    function push(value: string) {
      if (y + p.line > maxHeight) finish()
      lines.push({ style, text: value, y })
      y += p.line
    }
    for (const row of text.split('\n')) {
      y += p.gap
      let line = '',
        length = 0
      const append = (word: string) => {
        const id = style + word
        let size = widths.get(id)
        if (size === undefined) {
          size = ctx.measureText(word).width
          if (widths.size < 4096) widths.set(id, size)
        }
        if (length + size > max && line) {
          push(line)
          length = 0
          line = ''
        }
        line += word
        length += size
      }
      for (const chunk of row.matchAll(/[A-Za-z0-9_./:+-]{1,32}|[^A-Za-z0-9_./:+-]+/gu)) {
        const run = chunk[0]
        if (/^[\x20-\x7e]+$/.test(run) && run.length <= 32) append(run)
        else if (segmenter) for (const item of segmenter.segment(run)) append(item.segment)
        else for (const item of run) append(item)
      }
      push(line)
    }
  }
  finish()
  return pages
}

export function drawShare(canvas: HTMLCanvasElement, pages: SharePage[], index: number) {
  const page = pages[index]!
  const root = getComputedStyle(document.documentElement)
  const color = (key: string) => root.getPropertyValue('--opt-' + key).trim()
  const mono = family('mono'),
    sans = family('sans')
  canvas.width = width * scale
  canvas.height = page.height * scale
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error()
  ctx.scale(scale, scale)
  ctx.fillStyle = color('canvas')
  ctx.fillRect(0, 0, width, page.height)
  ctx.fillStyle = color('ceramic')
  ctx.beginPath()
  ctx.roundRect(22, 22, width - 44, page.height - 44, 24)
  ctx.fill()
  ctx.textBaseline = 'middle'
  ctx.fillStyle = color('action')
  ctx.beginPath()
  ctx.moveTo(margin, 68)
  ctx.lineTo(margin + 13, 44)
  ctx.lineTo(margin + 26, 68)
  ctx.lineTo(margin + 13, 62)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = color('ink')
  ctx.font = '600 23px ' + family('brand')
  ctx.fillText('Astelume', margin + 36, 57)
  ctx.font = '500 12px ' + mono
  ctx.fillStyle = color('muted')
  ctx.textAlign = 'right'
  ctx.fillText(
    'WORKBENCH   /   ' +
      String(index + 1).padStart(2, '0') +
      '  ·  ' +
      String(pages.length).padStart(2, '0'),
    width - margin,
    57,
  )
  ctx.textAlign = 'left'
  for (const { text, style, y } of page.lines) {
    const p = presets[style]
    const inset = style === 'thinking' || style === 'code' ? 16 : 0
    if (inset) {
      ctx.fillStyle = color('inset')
      ctx.fillRect(margin, y, inner, p.line)
      ctx.fillStyle = color(style === 'thinking' ? 'measure' : 'action')
      ctx.fillRect(margin, y, 3, p.line)
    }
    ctx.fillStyle = color(p.color)
    ctx.font =
      p.weight + ' ' + p.size + 'px ' + (style === 'detail' || style === 'code' ? mono : sans)
    ctx.fillText(text, margin + inset, y + p.line / 2, inner - 2 * inset)
  }
  ctx.fillStyle = color('border')
  ctx.fillRect(margin, page.height - 66, inner, 1)
  ctx.fillStyle = color('muted')
  ctx.font = '450 12px ' + mono
  ctx.fillText('Astelume   /   本地生成 · 请核对重要信息', margin, page.height - 45)
}
