import type { ReactNode } from 'react'
import { CodeFrame } from '@astelume/ui-kit'

// Quick Ask deliberately supports only local text formatting. Links, embeds
// and inline markup remain text, so a reply cannot initiate a network request.
function inline(text: string) {
  return text
    .split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)
    .map((part, i) =>
      i % 2 === 0 ? (
        part
      ) : part.startsWith('**') ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : (
        <code key={i}>{part.slice(1, -1)}</code>
      ),
    )
}
export function QuickMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/)
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const start = i
    const line = lines[i++]!
    if (!line.trim()) continue
    const fence = /^\s*\x60{3}([\w+.-]*)\s*$/.exec(line)
    const heading = /^(#{1,6})\s+(.+)/.exec(line)
    const marker = /^\s*(?:[-*+]|\d+\.)\s+/
    if (fence) {
      const body = i
      while (i < lines.length && !/^\s*\x60{3}\s*$/.test(lines[i]!)) i++
      blocks.push(
        <CodeFrame
          key={start}
          language={fence[1] || 'text'}
          code={lines.slice(body, i).join('\n')}
        />,
      )
      i++
    } else if (heading) {
      const Heading = heading[1]!.length === 1 ? 'h2' : heading[1]!.length === 2 ? 'h3' : 'h4'
      blocks.push(<Heading key={start}>{inline(heading[2]!)}</Heading>)
    } else if (marker.test(line)) {
      const ordered = /^\s*\d+\./
      const List = ordered.test(line) ? 'ol' : 'ul'
      while (
        i < lines.length &&
        marker.test(lines[i]!) &&
        ordered.test(lines[i]!) === (List === 'ol')
      )
        i++
      blocks.push(
        <List key={start}>
          {lines.slice(start, i).map((l, index) => (
            <li key={index}>{inline(l.replace(marker, ''))}</li>
          ))}
        </List>,
      )
    } else blocks.push(<p key={start}>{inline(line)}</p>)
  }
  return <div className="quick-answer">{blocks}</div>
}
