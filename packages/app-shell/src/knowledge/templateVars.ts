const pattern = /\{\{([^{}\r\n]{1,64})\}\}/gu
/** UTF-16 offsets, including the braces, for textarea.setSelectionRange. */
export function firstVariable(text: string) {
  for (const match of text.matchAll(pattern)) {
    if (match[1]!.trim()) return { start: match.index, end: match.index + match[0].length }
  }
}
export function variables(text: string) {
  return [...new Set(Array.from(text.matchAll(pattern), (m) => m[1]!.trim()).filter(Boolean))]
}
export function renderTemplate(text: string, values: Map<string, string>) {
  return text.replace(pattern, (raw, key: string) => values.get(key.trim()) ?? raw)
}
