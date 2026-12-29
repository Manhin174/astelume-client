import {
  indexDocument,
  redactCredentials,
  redactPrivate,
  normalizeBaseUrl,
  type Conversation,
  type Project,
  type ConversationScope,
  type LaneSettings,
} from '@astelume/core-sdk'
import { validMessage, validMetadata } from './local-db'
import { encryptEnvelope, decryptEnvelope } from './backup-envelope'
import { importConversations } from './archive-import'
import type { PlatformAdapter } from './types'
export { conversationMarkdown } from './archive-import'

const format = 'astelume.library.v1'
const encrypted = 'astelume.library.encrypted.v1'
const prefix = 'astelume.workbench.v4.'
const suffix = '.projects'
export const archiveLimit = 128 * 1024 * 1024
type Document = { id: string; name: string; text: string }
type ProjectRecord = { scope: string; project: Project; documents: Document[] }
export type Archive = { format: string; conversations: Conversation[]; projects: ProjectRecord[] }
type Target = ConversationScope & LaneSettings
type Guard = (value: string) => boolean
function invalid(): never {
  throw new Error('无效的会话或备份包')
}
function validGateway(value: string) {
  if (/^profile:[0-9a-f-]{36}$/i.test(value)) return true
  try {
    return normalizeBaseUrl(value) === value
  } catch {
    return false
  }
}
function validScope(scope: string) {
  if (scope === 'demo') return true
  const pos = scope.lastIndexOf('#')
  return pos > 0 && /^(manual|\d+)$/.test(scope.slice(pos + 1)) && validGateway(scope.slice(0, pos))
}
// A local archive is deliberately separate from a sync envelope. Exclude
// runtime configuration, authorizations, MCP connections and arbitrary extras.
const fields = new Set(
  (
    'id projectId pinned starred parentId parentMessageId title updatedAt model revision source gateway schemaVersion systemPrompt includeMemory comparison extraLanes judge pipeline nodes name ' +
    'protocol group temperature reasoning webSearch mode effort tokens field value messages role attachments versions version comparisonId lane channel adopted stage run index agent ' +
    'usage usageEstimated inputTokens outputTokens totalTokens cacheReadTokens cacheWriteTokens cacheWrite1hTokens cacheWrite12hTokens ' +
    'cost total currency minimum failure citations url endIndex continuedFrom content reasoningContent createdAt state route elapsedMs ttftMs thinkingMs steps key kind startedMs text pages sheets rows dataUrl passages documentId start end'
  ).split(' '),
)
function conversation(raw: unknown, guard: Guard): Conversation {
  const data = JSON.stringify(raw, function (k, v: unknown) {
    if (k && !Array.isArray(this) && !fields.has(k)) return undefined
    if (
      typeof v === 'string' &&
      k !== 'dataUrl' &&
      ['content', 'text', 'reasoningContent', 'systemPrompt', 'title', 'name'].includes(k)
    )
      return redactPrivate(v)
    return v
  })
  if (!data || guard(data) || redactCredentials(data) !== data) invalid()
  const c: unknown = JSON.parse(data)
  if (
    !validMetadata(c) ||
    !('messages' in c) ||
    !Array.isArray(c.messages) ||
    c.messages.length > 50000 ||
    !c.messages.every(validMessage) ||
    new Set(c.messages.map((m) => m.id)).size !== c.messages.length ||
    (c.gateway !== undefined && !validGateway(c.gateway))
  )
    invalid()
  return {
    ...c,
    messages: c.messages.map((m) =>
      m.state === 'streaming' || m.state === 'queued' ? { ...m, state: 'stopped' as const } : m,
    ),
  }
}
function projectRecord(scope: string, p: Project, docs: Document[], guard: Guard): ProjectRecord {
  if (
    !validScope(scope) ||
    typeof p.id !== 'string' ||
    !p.id ||
    typeof p.name !== 'string' ||
    typeof p.systemPrompt !== 'string' ||
    !Array.isArray(docs)
  )
    invalid()
  // Keep lexical sources. Rebuild indexes locally and require fresh opt-in
  // before sending anything for embeddings or linking unrelated references.
  const project = { id: p.id, name: p.name, systemPrompt: p.systemPrompt, references: [] }
  const documents = docs.map(({ id, name, text }) => {
    if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof text !== 'string')
      return invalid()
    indexDocument(id, name, text)
    return { id, name, text }
  })
  const json = JSON.stringify({ scope, project, documents })
  if (guard(json) || redactCredentials(json) !== json || redactPrivate(json) !== json) invalid()
  return { scope, project, documents }
}
export async function exportLibrary(
  adapter: PlatformAdapter,
  storage: Storage,
  passphrase: string | undefined,
  guard: Guard,
) {
  const conversations = (await adapter.localDb.listConversations()).map((c) =>
    conversation(c, guard),
  )
  const projects: ProjectRecord[] = []
  for (const key of Object.keys(storage)) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue
    const scope = key.slice(prefix.length, -suffix.length)
    const list = JSON.parse(storage.getItem(key) ?? '[]')
    if (!validScope(scope) || !Array.isArray(list)) invalid()
    for (const p of list) {
      const docs = (await adapter.projectIndex?.list(scope, p.id)) ?? []
      projects.push(projectRecord(scope, p, docs, guard))
    }
  }
  const archive = { format, conversations, projects }
  const text =
    passphrase === undefined
      ? JSON.stringify(archive)
      : await encryptEnvelope(encrypted, archiveLimit, archive, passphrase)
  if (new TextEncoder().encode(text).length > archiveLimit) invalid()
  return text
}
export async function previewArchive(
  text: string,
  passphrase: string,
  target: Target,
  redact: (s: string) => string,
  guard: Guard,
): Promise<Archive> {
  if (text.length > archiveLimit) invalid()
  const input = text.replace(/^\uFEFF/, '').trim()
  let json = input[0] === '{' ? JSON.parse(input) : null
  if (json?.format === encrypted) {
    if (guard(passphrase)) invalid()
    json = await decryptEnvelope(encrypted, archiveLimit, input, passphrase)
    if (json?.format !== format) invalid()
  }
  if (json?.format !== format) {
    if (json?.format?.startsWith?.('astelume.')) invalid()
    return {
      format: 'import',
      conversations: importConversations(input, target, redact),
      projects: [],
    }
  }
  if (
    !Array.isArray(json.projects) ||
    !Array.isArray(json.conversations) ||
    json.conversations.length > 50000
  )
    invalid()
  const ids = new Map<string, string>()
  function fresh(id: string) {
    if (!ids.has(id)) ids.set(id, crypto.randomUUID())
    return ids.get(id)!
  }
  const projects: ProjectRecord[] = json.projects.map((r: ProjectRecord) => {
    const { scope, project, documents } = projectRecord(r.scope, r.project, r.documents, guard)
    return {
      scope,
      project: { ...project, id: fresh(project.id) },
      documents: documents.map((d) => ({ ...d, id: fresh(d.id) })),
    }
  })
  const conversations: Conversation[] = json.conversations.map((raw: unknown) => {
    const c = conversation(raw, guard)
    const copy = (p: NonNullable<(typeof c.messages)[number]['passages']>[number]) => ({
      ...p,
      documentId: fresh(p.documentId),
      projectId: fresh(p.projectId),
    })
    return {
      ...c,
      revision: 0,
      id: fresh(c.id),
      projectId: c.projectId && fresh(c.projectId),
      parentId: c.parentId && fresh(c.parentId),
      parentMessageId: c.parentMessageId && fresh(c.parentMessageId),
      messages: c.messages.map((m) => ({
        ...m,
        id: fresh(m.id),
        comparisonId: m.comparisonId && fresh(m.comparisonId),
        stage: m.stage && { ...m.stage, run: fresh(m.stage.run) },
        passages: m.passages?.map(copy),
        versions: m.versions?.map((v) => ({ ...v, passages: v.passages?.map(copy) })),
      })),
    }
  })
  if (
    (!conversations.length && !projects.length) ||
    new Set(conversations.map((c) => c.id)).size !== conversations.length ||
    new Set(projects.map((c) => c.project.id)).size !== projects.length
  )
    invalid()
  return { format, conversations, projects }
}

// Restore only as independent copies. A failed batch removes only new records
// whose initial CAS revision has not changed in the meantime.
export async function installArchive(archive: Archive, adapter: PlatformAdapter, storage: Storage) {
  const inserted: { id: string; revision: number }[] = []
  const saved: ProjectRecord[] = []
  const changes = new Map<string, { before: string | null; after: string }>()
  try {
    for (const r of archive.projects) {
      const { scope, project, documents } = r
      if (documents.length && !adapter.projectIndex) invalid()
      const key = prefix + scope + suffix
      const before = storage.getItem(key)
      const list = JSON.parse(changes.get(key)?.after ?? before ?? '[]')
      if (!Array.isArray(list) || list.some((p) => p.id === project.id)) invalid()
      changes.set(key, { before, after: JSON.stringify([...list, project]) })
      saved.push(r)
      for (const d of documents)
        await adapter.projectIndex!.save(scope, project.id, indexDocument(d.id, d.name, d.text))
    }
    for (const c of archive.conversations) {
      const revision = await adapter.localDb.saveConversation(c)
      inserted.push({ id: c.id, revision })
    }
    for (const [key, { before, after }] of changes) {
      if (storage.getItem(key) !== before) invalid()
      storage.setItem(key, after)
    }
  } catch {
    for (const { id, revision } of inserted)
      await adapter.localDb.deleteConversation(id, revision).catch(() => undefined)
    for (const { scope, project } of saved)
      await adapter.projectIndex?.remove(scope, project.id).catch(() => undefined)
    for (const [key, { before, after }] of changes)
      if (storage.getItem(key) === after) {
        if (before === null) storage.removeItem(key)
        else storage.setItem(key, before)
      }
    throw new Error('恢复中断，请核对存储空间和本机记录')
  }
}
