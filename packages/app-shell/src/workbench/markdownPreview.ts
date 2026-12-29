import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import { previewDocument, splitHtml } from './sandbox'

export function markdownPreview(source: string) {
  // Raw Markdown HTML is escaped. Rebuild the output with the same inert
  // allowlist as the HTML preview, discarding scripts, styles and navigation.
  const html = micromark(source, { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
  // GFM emits disabled task list inputs. Use inert symbols in the document
  // so the preview cannot be mistaken for a live form.
  const { markup } = splitHtml(
    html.replace(/<input\b[^>]*>/gi, (tag) => (/\bchecked\b/.test(tag) ? '☑' : '☐')),
  )
  return previewDocument(
    markup,
    `
    body{max-width:72ch;margin:24px auto;padding-inline:16px;line-height:1.75}
    blockquote{margin:0;padding:0 1em;border-left:3px solid #92b6f3}
    table{border-collapse:collapse}td,th{border:1px solid #d6dfef;padding:.4em .7em}
    code,pre{background:#f2f5fa;border-radius:6px;padding:.2em .35em}pre{padding:1em}
    a{color:#1e63d5;text-decoration:underline}h1,h2,h3{line-height:1.3}
    @media(prefers-color-scheme:dark){body{background:#181b22;color:#eef3fc}code,pre{background:#222a36}a{color:#92b6f3}}
  `,
  )
}
