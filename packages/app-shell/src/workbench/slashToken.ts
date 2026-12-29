import { codeFences } from './fences'

export type SlashToken = {
  start: number
  end: number
  query: string
  cursor: number
  accept?: boolean
  fill?: boolean
}

/** Inspect only the token touching the caret. Never turn a paste or a URL into an action. */
export function slashToken(
  text: string,
  caret: number,
  selectionEnd: number,
  inputType?: string,
): SlashToken | undefined {
  if (caret !== selectionEnd || !caret || /paste|drop|history/i.test(inputType ?? '')) return
  const start = text.lastIndexOf('/', caret - 1)
  if (start < 0 || caret - start > 97 || (start && !/\s/.test(text[start - 1]!))) return
  if (caret < text.length && /[\p{L}\p{N}_./\\-]/u.test(text[caret]!)) return
  const query = text.slice(start + 1, caret)
  if (!/^[\p{L}\p{N}_-]*$/u.test(query)) return
  if (start) {
    const prefix = text.slice(0, start)
    for (const fence of codeFences(prefix)) if (!fence.closed) return
    if ((prefix.slice(prefix.lastIndexOf('\n') + 1).match(/\x60+/g)?.length ?? 0) % 2) return
  }
  return { start, end: caret, query, cursor: 0 }
}
