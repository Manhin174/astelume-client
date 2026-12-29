import { literal } from './library'

// Locate text even when Markdown or the syntax highlighter split it across
// adjacent spans. A DOM Range keeps the source and React tree untouched.
function textRange(element: HTMLElement, pattern: RegExp) {
  const match = pattern.exec(element.textContent ?? '')
  if (!match) return
  const range = new Range()
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let offset = 0
  const end = match.index + match[0].length
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const next = offset + (text.textContent?.length ?? 0)
    if (offset <= match.index && match.index < next) range.setStart(text, match.index - offset)
    if (next >= end) {
      range.setEnd(text, end - offset)
      return range
    }
    offset = next
  }
}

/** Only opened from the lazy library. Keep one result mounted and compensate
 * for late Markdown, font and math heights until the user takes over. */
export function revealHit(term: string, code: boolean) {
  return (root: HTMLElement, node: HTMLElement) => reveal(root, node, term, code)
}

function reveal(root: HTMLElement, node: HTMLElement, term: string, code: boolean) {
  const reduced =
    document.documentElement.dataset.motion === 'minimal' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const pattern = term ? literal(term) : undefined
  const stop = new AbortController()
  const end = () => stop.abort()
  let frame = 0
  let last = NaN
  const mark = 'astelume-library'
  function align() {
    if (stop.signal.aborted || !node.isConnected) return
    let focus = node
    let matched: Range | undefined
    if (pattern) {
      for (const block of node.querySelectorAll<HTMLElement>('.code-frame')) {
        if (!pattern.test(block.querySelector('pre code')?.textContent ?? '')) continue
        const folded = block.querySelector<HTMLButtonElement>('.code-toggle[aria-expanded="false"]')
        if (folded) {
          folded.click()
          return
        }
        const line = Array.from(block.querySelectorAll<HTMLElement>('.syntax-line')).find((line) =>
          pattern.test(line.textContent ?? ''),
        )
        if (line) {
          focus = line
          matched = textRange(line, pattern)
        }
        break
      }
      if (!matched && !code) {
        for (const body of node.querySelectorAll<HTMLElement>(
          '.user-text,.stream-text,.markdown :is(p,li,td,h1,h2,h3,h4,h5,h6)',
        )) {
          matched = textRange(body, pattern)
          if (matched) break
        }
      }
    }
    if (matched && globalThis.CSS?.highlights && globalThis.Highlight)
      CSS.highlights.set(mark, new Highlight(matched))
    const hit = matched?.getBoundingClientRect()
    const pre = focus.closest('pre')
    if (pre && hit) {
      const bounds = pre.getBoundingClientRect()
      if (hit.left < bounds.left || hit.right > bounds.right)
        pre.scrollLeft += hit.left - bounds.left - Math.max(12, (bounds.width - hit.width) / 2)
    }
    const rect =
      hit?.height && (code || node.offsetHeight > root.clientHeight)
        ? hit
        : focus.getBoundingClientRect()
    const offset = rect.top - root.getBoundingClientRect().top
    const top = Math.max(
      0,
      Math.min(
        root.scrollHeight - root.clientHeight,
        root.scrollTop + offset - Math.max(18, (root.clientHeight - rect.height) / 2),
      ),
    )
    if (Math.abs(top - last) < 1) return
    // Skip the offscreen distance in a single frame. A smooth traversal of
    // the entire log would trigger every deferred answer along the way.
    const delta = top - root.scrollTop
    if (!reduced && Math.abs(delta) > root.clientHeight)
      root.scrollTop = top - Math.sign(delta) * Math.min(160, root.clientHeight / 3)
    root.scrollTo({ top, behavior: reduced || Number.isFinite(last) ? 'instant' : 'smooth' })
    last = top
  }
  function queue() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(align)
  }
  node.dataset.found = ''
  const clear = () => {
    node.removeAttribute('data-found')
    globalThis.CSS?.highlights?.delete(mark)
  }
  const fade = window.setTimeout(clear, 1600)
  const expiry = window.setTimeout(end, 1500)
  const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(queue)
  const flow = root.querySelector('.message-flow')
  if (flow) size?.observe(flow)
  size?.observe(node)
  const content = new MutationObserver(queue)
  content.observe(node, { childList: true, subtree: true })
  const first = requestAnimationFrame(() => {
    if (stop.signal.aborted) return
    node.focus({ preventScroll: true })
    align()
  })
  for (const event of ['touchstart', 'wheel', 'pointerdown', 'keydown'])
    window.addEventListener(event, end, { capture: true, passive: true, signal: stop.signal })
  stop.signal.onabort = () => {
    cancelAnimationFrame(first)
    cancelAnimationFrame(frame)
    size?.disconnect()
    content.disconnect()
    window.clearTimeout(expiry)
  }
  return () => {
    end()
    window.clearTimeout(fade)
    clear()
  }
}
