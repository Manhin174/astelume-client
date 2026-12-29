import {
  redactPrivate,
  redactSecrets,
  type ChatMessage,
  type Conversation,
  type LaneSettings,
  type ConversationScope,
} from '@astelume/core-sdk'

type Row = Record<string, unknown>
type Target = LaneSettings & ConversationScope
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (s: unknown) => (typeof s === 'string' ? s : '')
const clean = (s: string) => redactSecrets(redactPrivate(s))
function date(value: unknown, fallback: string) {
  const n =
    typeof value === 'number' || (typeof value === 'string' && /^\d{10,13}(\.\d+)?$/.test(value))
      ? Number(value)
      : undefined
  const d = new Date(n === undefined ? text(value) : n < 1e12 ? n * 1000 : n)
  return Number.isFinite(d.getTime()) ? d.toISOString() : fallback
}
function role(name: unknown): ChatMessage['role'] | undefined {
  const r = text(name).toLowerCase().trim()
  if (['human', 'user', 'you', '我', '用户', '提问'].includes(r)) return 'user'
  if (['assistant', 'bot', 'model', 'ai', 'chatgpt', 'claude', '助手', '回答'].includes(r))
    return 'assistant'
  if (['system', '系统'].includes(r)) return 'system'
}
function body(v: unknown) {
  if (record(v)) v = v.parts ?? v.text
  return Array.isArray(v)
    ? v
        .map((p) => (record(p) ? text(p.text) : text(p)))
        .filter(Boolean)
        .join('\n')
    : text(v)
}
// A ChatGPT mapping can have regenerated siblings. Follow the active ancestry
// to avoid splicing mutually exclusive turns into the next prompt.
function mapping(row: Row) {
  if (!record(row.mapping)) return []
  const map = row.mapping
  const entries = Object.values(map).filter(record)
  if (!row.current_node)
    return entries
      .map((n) => n.message)
      .filter(record)
      .sort((a, b) => Number(a.create_time) - Number(b.create_time))
  const ordered: unknown[] = [],
    seen = new Set<string>()
  let at = text(row.current_node)
  while (at) {
    const node = map[at]
    if (seen.has(at) || !Object.hasOwn(map, at) || !record(node)) throw new Error('会话路径无效')
    seen.add(at)
    ordered.push(node.message)
    at = text(node.parent)
  }
  return ordered.reverse()
}
function markdown(source: string) {
  const groups: Row[] = []
  let title = '',
    messages: Row[] = [],
    lines: string[] = [],
    sender = '',
    createdAt = '',
    fence = ''
  function finish() {
    if (lines.join('').trim())
      messages.push({ role: sender || 'assistant', content: lines.join('\n').trim(), createdAt })
    sender = ''
    createdAt = ''
    lines = []
  }
  function save() {
    finish()
    if (messages.length) groups.push({ title, messages })
    title = ''
    messages = []
  }
  const parts = source.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!
    const marker = /^\s{0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker || fence) {
      if (!fence) fence = marker!
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      lines.push(line)
      continue
    }
    if (line.trim() === '---' && /^# /.test(parts[i + 1] || parts[i + 2] || '')) {
      save()
      continue
    }
    if (!title && !sender && !messages.length && /^#\s+/.test(line)) {
      title = line.slice(2).trim()
      continue
    }
    if (!sender && !messages.length && /^\d{4}-\d\d-\d\dT.+ · /.test(line)) continue
    const label = line
      .replace(/^#{1,4}\s+/, '')
      .replace(/^\*\*/, '')
      .trim()
      .replace(/(?:\*\*)?[:：]?(?:\*\*)?$/, '')
      .trim()
    const heading =
      /^(user|human|assistant|ai|bot|chatgpt|claude|system|我|用户|助手|系统|提问|回答)(?: *· *(.*))?$/i.exec(
        label,
      )
    const inline =
      /^(?:\*\*)?(user|human|assistant|ai|bot|chatgpt|claude|system|我|用户|助手|系统|提问|回答)(?:\*\*)?[:：](?:\*\*)?\s*(.+)$/i.exec(
        line,
      )
    if (heading || inline) {
      finish()
      sender = (heading ?? inline)![1]!
      if (inline) lines.push(inline[2]!)
      const stamp = heading?.[2]?.split(' · ').at(-1)
      createdAt = stamp ?? ''
    } else lines.push(line)
  }
  save()
  return groups
}
export function importConversations(
  source: string,
  target: Target,
  redact: (s: string) => string = (s) => s,
): Conversation[] {
  const data = source.replace(/^\uFEFF/, '').trim()
  if (!data || data.length > 128 * 1024 * 1024) throw new Error('无效的文件长度')
  const json: unknown = /^[\[{]/.test(data) ? JSON.parse(data) : markdown(data)
  const list: unknown = record(json) ? (json.conversations ?? json.chats ?? [json]) : json
  if (!Array.isArray(list) || list.length > 50000) throw new Error('无法解析会话列表')
  const rows = list.some((r) => record(r) && (r.role || r.sender || r.author))
    ? [{ messages: list }]
    : list
  const result: Conversation[] = []
  const now = new Date().toISOString()
  const safe = (s: string) => redact(clean(s))
  for (const row of rows) {
    if (!record(row)) continue
    const messages: ChatMessage[] = []
    const raw = row.messages ?? row.chat_messages ?? mapping(row)
    if (!Array.isArray(raw) || raw.length > 50000) throw new Error('消息列表无效')
    const time = date(row.created_at ?? row.create_time ?? row.createdAt, now)
    for (const m of raw) {
      if (!record(m)) continue
      const sender = role(m.role ?? m.sender ?? (record(m.author) ? m.author.role : m.author))
      const value = text(m.text) || body(m.content) || body(m.parts)
      if (
        !sender ||
        !value.trim() ||
        (record(m.metadata) && m.metadata.is_visually_hidden_from_conversation === true)
      )
        continue
      const model = text(m.model) || (record(m.metadata) ? text(m.metadata.model_slug) : '')
      messages.push({
        id: crypto.randomUUID(),
        role: sender,
        source: target.source,
        content: safe(value),
        model: model ? safe(model.slice(0, 180)) : undefined,
        createdAt: date(
          m.created_at ?? m.create_time ?? m.createdAt ?? m.timestamp ?? m.time,
          time,
        ),
        state: 'complete',
      })
    }
    if (!messages.length) continue
    const title = text(row.title) || text(row.name) || messages[0]!.content.slice(0, 38)
    result.push({
      ...target,
      id: crypto.randomUUID(),
      title: safe(title).slice(0, 500) || '导入的会话',
      schemaVersion: 2,
      revision: 0,
      systemPrompt: '',
      includeMemory: false,
      messages,
      updatedAt: date(
        row.update_time ?? row.updated_at ?? row.updatedAt,
        messages.at(-1)!.createdAt,
      ),
    })
  }
  if (!result.length) throw new Error('未找到可导入的消息')
  return result
}
export function conversationMarkdown(c: Conversation) {
  const roles = { assistant: '助手', user: '我', system: '系统' }
  return (
    [
      '# ' + clean(c.title).replace(/[\r\n]+/g, ' '),
      redactSecrets(c.updatedAt) + ' · ' + redactSecrets(c.model),
      ...c.messages
        .filter((m) => m.role !== 'system')
        .flatMap((m) => [
          '## ' +
            roles[m.role] +
            (m.model ? ' · ' + redactSecrets(m.model) : '') +
            ' · ' +
            redactSecrets(m.createdAt),
          ...(m.attachments ?? []).map((a) => '> 附件 · ' + clean(a.name).replace(/[\r\n]/g, ' ')),
          clean(m.content),
        ]),
    ].join('\n\n') + '\n'
  )
}
