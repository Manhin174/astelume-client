import { parse, parseFragment, serializeOuter, type DefaultTreeAdapterTypes } from 'parse5'

export const previewCsp =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'; worker-src 'none'; media-src 'none'"
export const escapeHtml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const tags = new Set(
  'a abbr address article aside b bdi bdo blockquote br button canvas caption cite code col colgroup data dd del details dfn div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main mark meter nav ol optgroup option output p picture pre progress q rp rt ruby s samp section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr'.split(
    ' ',
  ),
)
const voids = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col'])
const allowed =
  /^(?:class|id|title|lang|dir|role|style|type|value|placeholder|checked|selected|disabled|hidden|open|alt|width|height|min|max|step|for|rows|cols|colspan|rowspan|aria-[a-z-]+|data-[a-z-]+)$/
const inert = (css: string) =>
  css.replace(/@import[^;]*(;|$)/gi, '').replace(/<\/style/gi, '<\\/style')
type Node = DefaultTreeAdapterTypes.ChildNode

/** parse5 is a pure parser. It does not create a live DOM, preload URLs or
 * execute handlers. Reconstruct only inert HTML; inline JS is data for the VM. */
export function splitHtml(source: string) {
  if (source.length > 600_000) throw new Error('预览内容过长')
  const scripts: string[] = []
  const handlers: string[] = []
  const styles: string[] = []
  function visit(n: Node, depth = 0): string {
    if (depth > 80) throw new Error('嵌套过深')
    if ('value' in n) return escapeHtml(n.value)
    if (!('tagName' in n)) return ''
    const tag = n.tagName.toLowerCase()
    if (tag === 'script' || tag === 'style') {
      const code = n.childNodes.map((c) => ('value' in c ? c.value : '')).join('')
      if (tag === 'style') styles.push(inert(code))
      else if (!n.attrs.some((a) => a.name === 'src')) scripts.push(code)
      return ''
    }
    if (
      [
        'link',
        'meta',
        'base',
        'iframe',
        'frame',
        'embed',
        'object',
        'portal',
        'template',
        'noscript',
        'title',
        'math',
        'svg',
        'audio',
        'video',
        'source',
      ].includes(tag)
    )
      return ''
    const children = n.childNodes.map((c) => visit(c, depth + 1)).join('')
    if (!tags.has(tag)) return children
    if (
      tag === 'input' &&
      n.attrs.some((a) => a.name === 'type' && /^(?:file|password|image|submit)$/i.test(a.value))
    )
      return ''
    let attrs = n.attrs
      .filter(
        (a) =>
          !a.namespace &&
          a.name !== 'data-preview-node' &&
          (allowed.test(a.name) ||
            (tag === 'img' &&
              a.name === 'src' &&
              /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(a.value))),
      )
      .map((a) => ' ' + a.name + '="' + escapeHtml(a.value) + '"')
      .join('')
    const events = n.attrs.filter(
      (a) =>
        !a.namespace && /^on(click|input|change|mouseenter|mouseleave|keydown|keyup)$/.test(a.name),
    )
    if (events.length) {
      const id = String(handlers.length)
      attrs += ' data-preview-node="' + id + '"'
      for (const attr of events) {
        handlers.push(
          'document.querySelector(\'[data-preview-node="' +
            id +
            '"]\').addEventListener("' +
            attr.name.slice(2) +
            '", function(event){\n' +
            attr.value +
            '\n});',
        )
      }
    }
    return '<' + tag + attrs + '>' + (voids.has(tag) ? '' : children + '</' + tag + '>')
  }
  const markup = parse(source)
    .childNodes.map((n) => visit(n))
    .join('')
  return { markup, css: styles.join('\n'), program: [...scripts, ...handlers].join('\n;\n') }
}

// Remove resource-loading elements before even an inert native DOM parser
// sees SVG. Repeat sanitization with DOMPurify before the opaque iframe.
function svgStyle(value: string) {
  // Keep local paint servers / arrow markers, strip resource-bearing CSS
  // before both sandbox display and standalone SVG download.
  if (/\\|@|\/\*|(?:https?:|data:|javascript:|image-set\s*\()/i.test(value)) return ''
  return value.replace(/url\s*\(([^)]*)\)/gi, (_, ref: string) =>
    /^#[\w:.-]+$/.test(ref.trim()) ? 'url(' + ref.trim() + ')' : 'none',
  )
}
export function inertSvg(source: string) {
  const allowedNodes = new Set(
    'svg g defs title desc symbol marker clipPath mask pattern linearGradient radialGradient stop path rect circle ellipse line polyline polygon text textPath tspan style filter feBlend feColorMatrix feComponentTransfer feComposite feFlood feGaussianBlur feMerge feMergeNode feOffset feDropShadow'.split(
      ' ',
    ),
  )
  const fragment = parseFragment(source)
  const root = fragment.childNodes.find(
    (n): n is DefaultTreeAdapterTypes.Element => 'tagName' in n && n.tagName === 'svg',
  )
  if (!root) throw new Error('SVG 无效')
  function scrub(node: DefaultTreeAdapterTypes.Element, depth: number) {
    if (depth > 80) throw new Error('嵌套过深')
    node.attrs = node.attrs.filter(
      (a) =>
        !a.prefix &&
        !/^(on|href$|src|target$|ping$|action$|formaction$|background$|base$)/i.test(a.name),
    )
    for (const attr of node.attrs) if (attr.name !== 'xmlns') attr.value = svgStyle(attr.value)
    node.childNodes = node.childNodes.filter((child) => {
      if ('value' in child) {
        if (node.tagName === 'style') child.value = svgStyle(inert(child.value))
        return true
      }
      if (
        !('tagName' in child) ||
        child.namespaceURI !== root!.namespaceURI ||
        !allowedNodes.has(child.tagName)
      )
        return false
      scrub(child, depth + 1)
      return true
    })
  }
  scrub(root, 0)
  return serializeOuter(root)
}

export function previewDocument(markup: string, css = '', program = '', runtime = '', digest = '') {
  if (program && (!runtime || !/^[A-Za-z0-9+/]{43}=$/.test(digest)))
    throw new Error('无法验证本地脚本')
  const policy = program
    ? previewCsp
    : previewCsp.replace("script-src 'unsafe-inline'", "script-src 'none'")
  // Browsers intersect the two policies. Only the unchanged local interpreter
  // may run as native script, even if unexpected markup crosses the HTML filter.
  const scriptPolicy = program
    ? '<meta http-equiv="Content-Security-Policy" content="script-src \'sha256-' + digest + '\'">'
    : ''
  // No untrusted script is interpolated in the trusted bootstrap.
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '">' +
    scriptPolicy +
    '<meta http-equiv="x-dns-prefetch-control" content="off"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>隔离预览</title>' +
    '<style>body{margin:16px;background:white;color:#181b22;font:16px/1.6 system-ui;overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}pre{white-space:pre-wrap}' +
    inert(css) +
    '</style></head>' +
    '<body data-program="' +
    escapeHtml(program) +
    '">' +
    markup +
    (program ? '<script>' + runtime + '</script>' : '') +
    '</body></html>'
  )
}
