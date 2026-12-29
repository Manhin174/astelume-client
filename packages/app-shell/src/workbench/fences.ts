/** One pass over fence lines. A longer closing fence is valid, a shorter
 * one belongs to the body. Keep UTF-16 offsets in the original CRLF source. */
export function* codeFences(text: string) {
  let open: { start: number; fence: string; language: string } | undefined
  for (const match of text.matchAll(/^[ \t]{0,3}(\x60{3,}|~{3,})([^\r\n]*)\r?$/gm)) {
    const fence = match[1]!
    const info = match[2]!.trim()
    if (!open) {
      if (fence[0] === '\x60' && info.includes('\x60')) continue
      const start = match.index + match[0].length + 1
      open = { start, fence, language: /^[\w+-]+/.exec(info)?.[0] ?? 'text' }
    } else if (!info && fence.startsWith(open.fence)) {
      const end = Math.max(open.start, match.index - (text[match.index - 2] === '\r' ? 2 : 1))
      yield { ...open, end, closed: true }
      open = undefined
    }
  }
  if (open) yield { ...open, end: text.length, closed: false }
}
