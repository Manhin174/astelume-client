import { ExternalLink } from 'lucide-react'
import { citationUrl, type Citation } from '@astelume/core-sdk'
import { useShell } from '../context'

export function safeSources(items?: Citation[]) {
  return items?.filter((item) => !!citationUrl(item.url)).slice(0, 32) ?? []
}
export function inlineSources(source: string, sources: Citation[]) {
  if (!sources.length) return source
  // Use only numeric fragment identifiers in Markdown. The actual URLs and
  // labels are never interpolated into model text or converted into raw HTML.
  const at = new Map<number, string[]>()
  const tail: string[] = []
  sources.forEach(({ endIndex }, i) => {
    const badge = '[' + (i + 1) + '](#astelume-source-' + (i + 1) + ')'
    if (
      !endIndex ||
      endIndex < 1 ||
      endIndex > source.length ||
      /[\uD800-\uDBFF]/.test(source[endIndex - 1]!) ||
      /[\x60~\[\]]/.test(source.slice(0, endIndex))
    ) {
      tail.push(badge)
      return
    }
    at.set(endIndex, [...(at.get(endIndex) ?? []), badge])
  })
  let result = source
  for (const [offset, badges] of [...at].sort(([x], [y]) => y - x))
    result = result.slice(0, offset) + badges.join('') + result.slice(offset)
  const separator = /[\x60~\[\]\n]/.test(source) ? '\n\n' : ''
  return result + (tail.length ? separator + tail.join('') : '')
}
export function SourceLink({
  source,
  index,
  card = false,
}: {
  source: Citation
  index: number
  card?: boolean
}) {
  const { adapter, notify } = useShell()
  const url = citationUrl(source.url)
  if (!url) return null
  return (
    <a
      className={card ? 'source-card' : 'citation-badge'}
      data-source-index={card ? index : undefined}
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      referrerPolicy="no-referrer"
      data-tooltip={source.title}
      aria-label={card ? undefined : '[' + index + '] 来源 · ' + source.title}
      onClick={(e) => {
        if (!card && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
          // Scope the lookup to this answer. Other lanes can cite the same URL.
          const rail = e.currentTarget
            .closest('.answer')
            ?.querySelector<HTMLDetailsElement>('.source-list')
          const target = rail?.querySelector<HTMLAnchorElement>(
            '[data-source-index="' + index + '"]',
          )
          if (rail && target) {
            e.preventDefault()
            rail.open = true
            target.focus({ preventScroll: true })
            target.scrollIntoView?.({ block: 'nearest' })
            return
          }
        }
        if (!adapter.shell.openCitation) return
        e.preventDefault()
        void adapter.shell.openCitation(url).catch(() => notify('无法打开来源'))
      }}
    >
      [{index}]
      {card && (
        <>
          <span>
            {source.title}
            <small>{new URL(url).hostname}</small>
          </span>
          <ExternalLink size={14} />
        </>
      )}
    </a>
  )
}
export function Sources({ items }: { items?: Citation[] }) {
  const sources = safeSources(items)
  if (!sources.length) return null
  return (
    <details className="source-list" aria-label="引用来源">
      <summary>搜索来源 · {sources.length}</summary>
      <div>
        {sources.map((source, i) => (
          <SourceLink source={source} index={i + 1} card key={i + source.url} />
        ))}
      </div>
    </details>
  )
}
