import type { ChatMessage } from '@astelume/core-sdk'

type Hit = { id: string; index: number; offset: number; ordinal: number }
export function findHits(messages: ChatMessage[], value: string) {
  const search = value.trim().toLowerCase()
  // Keep the full hit count, but allocate only one bookmark per 256 matches
  // in each message. Next/previous can recover an exact offset from the nearest one.
  const bookmarks: (Hit & { start: number })[] = []
  let length = 0
  if (search)
    messages.forEach((m, index) => {
      if (m.role === 'system') return
      const text = m.content.toLowerCase()
      let ordinal = 0
      for (
        let offset = text.indexOf(search);
        offset !== -1;
        offset = text.indexOf(search, offset + search.length)
      ) {
        if (ordinal % 256 === 0) bookmarks.push({ id: m.id, index, offset, ordinal, start: length })
        length++
        ordinal++
      }
    })
  return {
    length,
    at(n: number): Hit | undefined {
      if (n < 0 || n >= length) return
      let lo = 0,
        hi = bookmarks.length
      while (lo + 1 < hi) {
        const middle = Math.floor((lo + hi) / 2)
        if (bookmarks[middle]!.start <= n) lo = middle
        else hi = middle
      }
      const { id, index, start, ordinal, offset } = bookmarks[lo]!
      const text = messages[index]!.content.toLowerCase()
      let found = offset
      for (let i = start; i < n; i++) found = text.indexOf(search, found + search.length)
      return { id, index, ordinal: ordinal + n - start, offset: found }
    },
  }
}

// The CSS Highlight API paints the existing rich text, including split syntax
// spans. It leaves the Markdown, copy/export payload and React tree untouched.
export function highlight(root: HTMLElement, value: string, active?: Hit) {
  if (!globalThis.CSS?.highlights || !globalThis.Highlight) return
  const search = value.trim().toLowerCase()
  const matches = new Highlight()
  const selected = new Highlight()
  for (const el of root.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const focused = el.dataset.messageId === active?.id
    if (matches.size >= 3000 && !focused) continue
    const body = el.querySelector('.user-text,.stream-text,.markdown')
    if (!body) continue
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const nodes: { node: Node; offset: number }[] = []
    let text = ''
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest('button,.katex-mathml')) continue
      nodes.push({ node: n, offset: text.length })
      text += n.textContent ?? ''
    }
    let i = 0,
      ordinal = 0
    const lower = text.toLowerCase()
    for (
      let start = lower.indexOf(search);
      start >= 0;
      start = lower.indexOf(search, start + search.length)
    ) {
      const current = focused && ordinal++ === active?.ordinal
      if (matches.size >= 3000 && !current) {
        if (!focused || selected.size) break
        continue
      }
      const end = start + search.length
      while (nodes[i + 1] && nodes[i + 1]!.offset <= start) i++
      const from = nodes[i]
      while (nodes[i + 1] && nodes[i + 1]!.offset < end) i++
      const to = nodes[i]
      if (!from || !to || end > text.length) break
      const range = new Range()
      range.setStart(from.node, start - from.offset)
      range.setEnd(to.node, end - to.offset)
      if (current) selected.add(range)
      else matches.add(range)
    }
  }
  CSS.highlights.set('astelume-results', matches)
  CSS.highlights.set('astelume-current', selected)
  return () => {
    CSS.highlights.delete('astelume-results')
    CSS.highlights.delete('astelume-current')
  }
}
