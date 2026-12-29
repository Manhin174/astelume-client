import { previewDocument, splitHtml, inertSvg } from './sandbox'
import type { Artifact } from './artifacts'

export async function preview(item: Artifact) {
  const { source, kind } = item
  if (source.length > 600_000) throw new Error('预览内容过长')
  if (kind === 'markdown') {
    const { markdownPreview } = await import('./markdownPreview')
    return { html: markdownPreview(source), scripts: false }
  }
  if (kind === 'svg' || kind === 'mermaid') {
    let svg = source
    if (kind === 'mermaid') {
      const { renderDiagram } = await import('./diagram')
      svg = await renderDiagram(source)
    }
    const { default: purify } = await import('dompurify')
    const clean = purify.sanitize(inertSvg(svg), {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: [
        'a',
        'script',
        'foreignObject',
        'image',
        'use',
        'animate',
        'set',
        'animateMotion',
        'animateTransform',
        'feImage',
        'iframe',
        'link',
        'meta',
      ],
      FORBID_ATTR: ['href', 'xlink:href', 'src', 'target', 'srcset', 'ping'],
    })
    if (!clean.match(/<svg[\s>]/i)) throw new Error('SVG 无效')
    const xml = clean.replace(
      /^<svg(?=[\s>])(?![^>]*\sxmlns=)/i,
      '<svg xmlns="http://www.w3.org/2000/svg"',
    )
    return { html: previewDocument(xml), scripts: false, svg: xml }
  }
  const parts =
    kind === 'html'
      ? splitHtml(source)
      : kind === 'css'
        ? {
            markup: '<main><h1>Astelume</h1><p>样式预览</p><button>Button</button></main>',
            css: source,
            program: '',
          }
        : { markup: '<main id="app"></main>', css: '', program: source }
  if (!parts.program.trim())
    return { html: previewDocument(parts.markup, parts.css), scripts: true }
  const { compile, runtime, bootstrapDigest } = await import('./preview-code')
  return {
    html: previewDocument(
      parts.markup,
      parts.css,
      compile(parts.program),
      runtime,
      await bootstrapDigest(),
    ),
    scripts: true,
  }
}
