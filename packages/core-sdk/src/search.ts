import type { Citation, ChatProtocol, Model, StreamEvent } from './types'
import { asRecord } from './health'
import { unsafeUrlPart, redactSecrets } from './security'

export function supportsSearch(
  model: Pick<Model, 'id' | 'capabilities' | 'search'>,
  protocol: ChatProtocol,
) {
  if (model.search !== undefined) return model.search
  if (model.capabilities.includes('联网搜索')) return true
  const id = model.id.split('/').at(-1)!.toLowerCase()
  if (protocol === 'openai-chat')
    return /^gpt-(?:4o(?:-mini)?-search-preview|5-search-api)(?:-|$)/.test(id)
  if (protocol === 'anthropic-messages')
    return /^claude-(?:3[-.]7-sonnet|(?:opus|sonnet|haiku)-[45])(?:[.-]|$)/.test(id)
  return (
    /^(?:gpt-(?:4o|4[.-]1|5|6)|o3|o4-mini)(?:[.-]|$)/.test(id) &&
    !/(?:nano|codex|search-api|search-preview)/.test(id)
  )
}
export function searchOptions(protocol: ChatProtocol) {
  if (protocol === 'openai-responses') return { tools: [{ type: 'web_search' }] }
  if (protocol === 'anthropic-messages')
    return { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] }
  return { web_search_options: {} }
}
export function citationUrl(raw: unknown): string | undefined {
  if (
    typeof raw !== 'string' ||
    raw.length > 4096 ||
    !/^https?:\/\/[^/\\\s]/i.test(raw) ||
    /[\s\\\u0000-\u001f\u007f]/.test(raw)
  )
    return
  try {
    if (raw.split('://')[1]?.split(/[/?#]/)[0]?.includes('@')) return
    const url = new URL(raw)
    if (
      !url.hostname ||
      url.username ||
      url.password ||
      !['http:', 'https:'].includes(url.protocol)
    )
      return
    return unsafeUrlPart(raw) || unsafeUrlPart(url.href) ? undefined : url.href
  } catch {
    return
  }
}

export function collectCitations(data: Record<string, unknown>): StreamEvent[] {
  const events: StreamEvent[] = []
  const array = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 64) : [])
  const seen = new Set<string>()
  function add(value: unknown) {
    const parent = asRecord(value)
    const row = asRecord(parent.url_citation ?? parent.web ?? value)
    const url = citationUrl(row.url ?? row.uri ?? value)
    if (!url || seen.has(url) || seen.size >= 32) return
    seen.add(url)
    const title =
      typeof row.title === 'string'
        ? redactSecrets(row.title.replace(/\s+/g, ' ').trim()).slice(0, 240)
        : ''
    const citation: Citation = { url, title: title || new URL(url).hostname }
    const end = row.end_index ?? row.endIndex
    if (typeof end === 'number' && Number.isSafeInteger(end) && end > 0) citation.endIndex = end
    events.push({ type: 'citation', citation })
  }
  function block(value: unknown) {
    const row = asRecord(value)
    if (row.annotation) add(row.annotation)
    if (row.citation) add(row.citation)
    array(row.citations).forEach(add)
    array(row.annotations).forEach(add)
    const grounding = asRecord(row.groundingMetadata ?? row.grounding_metadata)
    array(grounding.groundingChunks ?? grounding.grounding_chunks).forEach(add)
  }
  block(data)
  if (data.delta && typeof data.delta === 'object') block(data.delta)
  if (data.content_block) block(data.content_block)
  const choice = asRecord(array(data.choices)[0])
  if (choice.delta || choice.message) block(choice.delta ?? choice.message)
  for (const item of [data.item, ...array(asRecord(data.response).output)]) {
    const message = asRecord(item)
    array(message.content).forEach(block)
    array(asRecord(message.action).sources).forEach(add)
  }
  for (const candidate of array(data.candidates)) block(candidate)
  return events
}
