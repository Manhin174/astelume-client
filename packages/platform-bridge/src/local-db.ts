import {
  citationUrl,
  credentialField,
  redactSecrets,
  checkImage,
  replyVersions,
  type ChatMessage,
  type Conversation,
  type ConversationMetadata,
  type ConversationScope,
  type ConversationSummary,
  type ReasoningIntent,
  type LaneSettings,
} from '@astelume/core-sdk'
import type {
  AsyncJobStore,
  ConversationChange,
  ConversationStore,
  HistoryPage,
  LocalDb,
} from './types'

// v5 adds optional edges to JSON payloads. v2–v4 rows, vault and jobs stay in place.
export const schemaVersion = 5
export const CONFLICT = 'revision_conflict'
const names = { system: '系统', assistant: '助手', user: '我' }
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && !!v && redactSecrets(v) === v
const protocol = (v: unknown) =>
  v === 'openai-chat' || v === 'openai-responses' || v === 'anthropic-messages' || v === 'gemini'
function intent(v: unknown): v is ReasoningIntent {
  if (!object(v)) return false
  switch (v.mode) {
    case 'default':
    case 'off':
      return true
    case 'adaptive':
      return v.effort === undefined || typeof v.effort === 'string'
    case 'effort':
      return typeof v.effort === 'string'
    case 'budget':
      return Number.isSafeInteger(v.tokens)
    case 'custom':
      return typeof v.field === 'string' && typeof v.value === 'string'
    default:
      return false
  }
}
function lane(v: unknown): v is LaneSettings {
  return (
    object(v) &&
    typeof v.model === 'string' &&
    (v.group === undefined || id(v.group)) &&
    (v.webSearch === undefined || typeof v.webSearch === 'boolean') &&
    protocol(v.protocol) &&
    Number.isFinite(v.temperature) &&
    intent(v.reasoning)
  )
}
function agent(v: unknown) {
  return object(v) && typeof v.name === 'string' && typeof v.systemPrompt === 'string' && lane(v)
}
export function validPipeline(v: unknown): v is import('@astelume/core-sdk').PipelineTemplate {
  return (
    object(v) &&
    id(v.id) &&
    typeof v.name === 'string' &&
    Array.isArray(v.nodes) &&
    v.nodes.length > 0 &&
    v.nodes.every(agent)
  )
}
export function validMetadata(v: unknown): v is ConversationMetadata {
  return (
    object(v) &&
    id(v.id) &&
    typeof v.title === 'string' &&
    typeof v.updatedAt === 'string' &&
    !!v.updatedAt &&
    typeof v.systemPrompt === 'string' &&
    (v.source === 'live' || v.source === 'demo') &&
    (v.gateway === undefined || typeof v.gateway === 'string') &&
    (v.schemaVersion === 2 || v.schemaVersion === 3 || v.schemaVersion === 4) &&
    typeof v.revision === 'number' &&
    Number.isSafeInteger(v.revision) &&
    v.revision >= 0 &&
    (v.comparison === undefined || lane(v.comparison)) &&
    (v.extraLanes === undefined ||
      (Array.isArray(v.extraLanes) && v.extraLanes.length <= 2 && v.extraLanes.every(lane))) &&
    (v.pipeline === undefined || validPipeline(v.pipeline)) &&
    (v.judge === undefined || lane(v.judge)) &&
    [v.projectId, v.parentId, v.parentMessageId, v.branchRootId].every(
      (s) => s === undefined || id(s),
    ) &&
    [v.starred, v.pinned, v.includeMemory].every(
      (s) => s === undefined || typeof s === 'boolean',
    ) &&
    lane(v)
  )
}
function validAttachment(a: unknown) {
  if (!object(a) || typeof a.name !== 'string') return false
  if (a.kind === 'text')
    return (
      typeof a.text === 'string' &&
      [a.pages, a.sheets, a.rows].every(
        (v) => v === undefined || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0),
      )
    )
  if (a.kind !== 'image' || typeof a.dataUrl !== 'string') return false
  try {
    checkImage(a.dataUrl)
    return true
  } catch {
    return false
  }
}
export function validMessage(v: unknown): v is ChatMessage {
  return (
    object(v) &&
    id(v.id) &&
    (v.role === 'user' || v.role === 'assistant' || v.role === 'system') &&
    (v.parentId === undefined || (id(v.parentId) && v.parentId !== v.id)) &&
    (v.branchId === undefined || id(v.branchId)) &&
    (v.siblingBranchIds === undefined ||
      (Array.isArray(v.siblingBranchIds) &&
        v.siblingBranchIds.length <= 256 &&
        v.siblingBranchIds.every(id) &&
        (!v.branchId || !v.siblingBranchIds.includes(v.branchId)) &&
        new Set(v.siblingBranchIds).size === v.siblingBranchIds.length)) &&
    (v.attachments === undefined ||
      (v.role === 'user' &&
        Array.isArray(v.attachments) &&
        v.attachments.every(validAttachment))) &&
    (v.source === undefined || v.source === 'demo' || v.source === 'live') &&
    (v.channel === undefined ||
      (typeof v.channel === 'number' &&
        Number.isInteger(v.channel) &&
        v.channel >= 0 &&
        v.channel < 4)) &&
    (v.comparisonId === undefined || id(v.comparisonId)) &&
    (v.lane === undefined || v.lane === 'primary' || v.lane === 'secondary') &&
    [v.adopted, v.judge].every((s) => s === undefined || typeof s === 'boolean') &&
    (v.stage === undefined ||
      (object(v.stage) &&
        id(v.stage.run) &&
        typeof v.stage.index === 'number' &&
        Number.isSafeInteger(v.stage.index) &&
        v.stage.index >= 0 &&
        agent(v.stage.agent))) &&
    (v.versions === undefined ||
      (Array.isArray(v.versions) &&
        v.versions.every(
          (r) => object(r) && r.versions === undefined && r.version === undefined && validReply(r),
        ))) &&
    (v.version === undefined ||
      (Array.isArray(v.versions) &&
        typeof v.version === 'number' &&
        Number.isSafeInteger(v.version) &&
        v.version >= 0 &&
        v.version <= v.versions.length)) &&
    validReply(v)
  )
}
function validCost(cost: unknown) {
  return (
    cost === undefined ||
    (object(cost) &&
      typeof cost.total === 'number' &&
      Number.isFinite(cost.total) &&
      cost.total >= 0 &&
      typeof cost.minimum === 'boolean' &&
      (cost.currency === 'CNY' || cost.currency === 'USD'))
  )
}
function validReply(v: unknown) {
  return (
    object(v) &&
    (v.route === undefined || lane(v.route)) &&
    validCost(v.cost) &&
    (v.priorStages === undefined ||
      (Array.isArray(v.priorStages) &&
        v.priorStages.length <= 4 &&
        v.priorStages.every(
          (s) =>
            object(s) &&
            typeof s.model === 'string' &&
            !!s.model &&
            typeof s.usageEstimated === 'boolean' &&
            validCost(s.cost) &&
            object(s.usage) &&
            Object.values(s.usage).every(
              (n) =>
                n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0),
            ) &&
            Object.keys(s).every((key) =>
              ['model', 'usage', 'usageEstimated', 'cost'].includes(key),
            ),
        ))) &&
    (v.passages === undefined ||
      (Array.isArray(v.passages) &&
        v.passages.length <= 8 &&
        v.passages.every(
          (p) =>
            object(p) &&
            id(p.documentId) &&
            id(p.projectId) &&
            typeof p.title === 'string' &&
            typeof p.start === 'number' &&
            Number.isSafeInteger(p.start) &&
            p.start >= 0 &&
            typeof p.end === 'number' &&
            Number.isSafeInteger(p.end) &&
            p.end > p.start,
        ))) &&
    (v.citations === undefined ||
      (Array.isArray(v.citations) &&
        v.citations.length <= 32 &&
        v.citations.every(
          (c) =>
            object(c) &&
            typeof c.title === 'string' &&
            !!citationUrl(c.url) &&
            (c.endIndex === undefined || Number.isSafeInteger(c.endIndex)),
        ))) &&
    (v.continuedFrom === undefined ||
      (typeof v.continuedFrom === 'number' &&
        Number.isSafeInteger(v.continuedFrom) &&
        v.continuedFrom >= 0)) &&
    (v.failure === undefined ||
      v.failure === 'limited' ||
      v.failure === 'server' ||
      v.failure === 'timeout' ||
      v.failure === 'quota' ||
      v.failure === 'group' ||
      v.failure === 'protocol' ||
      v.failure === 'auth') &&
    (v.state === undefined ||
      (typeof v.state === 'string' &&
        ['queued', 'streaming', 'complete', 'stopped', 'error'].includes(v.state))) &&
    [v.elapsedMs, v.thinkingMs, v.ttftMs].every(
      (n) => n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= 0),
    ) &&
    typeof v.content === 'string' &&
    typeof v.createdAt === 'string' &&
    (v.reasoningContent === undefined || typeof v.reasoningContent === 'string') &&
    (v.model === undefined || typeof v.model === 'string') &&
    (v.usageEstimated === undefined || typeof v.usageEstimated === 'boolean') &&
    (v.usage === undefined ||
      (object(v.usage) &&
        Object.values(v.usage).every((n) => n === undefined || Number.isFinite(n)))) &&
    (v.steps === undefined ||
      (Array.isArray(v.steps) &&
        v.steps.every(
          (s) =>
            object(s) &&
            (s.key === undefined || typeof s.key === 'string') &&
            (s.kind === 'tool' || s.kind === 'diff') &&
            (s.state === undefined ||
              (typeof s.state === 'string' &&
                ['running', 'complete', 'failed', 'stopped'].includes(s.state))) &&
            [s.elapsedMs, s.startedMs].every(
              (n) => n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= 0),
            ) &&
            typeof s.title === 'string' &&
            typeof s.content === 'string',
        )))
  )
}
export function upgradeRecord(raw: unknown): Conversation | undefined {
  if (!object(raw) || !Array.isArray(raw.messages)) return
  const { thinking, messages, ...metadata } = raw
  if (metadata.schemaVersion === undefined || metadata.schemaVersion === 1) {
    if (typeof thinking !== 'boolean') return
    metadata.schemaVersion = 2
    metadata.revision = 1
    metadata.reasoning = !thinking
      ? { mode: 'default' }
      : metadata.protocol === 'anthropic-messages'
        ? { mode: 'budget', tokens: 2048 }
        : { mode: 'effort', effort: 'high' }
  }
  if (!validMetadata(metadata)) return
  const seen = new Set<string>()
  return {
    ...metadata,
    messages: messages.filter(validMessage).filter((m) => !seen.has(m.id) && seen.add(m.id)),
  }
}

export function scopeKey({ source, gateway }: ConversationScope) {
  return JSON.stringify([source, gateway ?? null])
}
export function summary({
  id,
  title,
  updatedAt,
  model,
  source,
  gateway,
  revision,
  projectId,
  pinned,
  starred,
  parentId,
  parentMessageId,
  branchRootId,
}: ConversationSummary): ConversationSummary {
  return {
    id,
    title,
    updatedAt,
    model,
    source,
    gateway,
    revision,
    projectId,
    pinned,
    starred,
    parentId,
    parentMessageId,
    branchRootId,
  }
}
export function historyPage(items: ConversationSummary[], limit: number): HistoryPage {
  const last = items[limit - 1]
  return {
    items: items.slice(0, limit),
    nextCursor: last && items.length > limit ? { updatedAt: last.updatedAt, id: last.id } : null,
  }
}

function scrub<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => {
      if (credentialField(key)) return undefined
      if (typeof v !== 'string') return v
      if (key === 'url' && citationUrl(v)) return v
      return redactSecrets(v)
    }),
  ) as T
}
export function checkChange(
  change: ConversationChange,
  prior?: ConversationMetadata,
): ConversationMetadata {
  const { metadata, revision, upserts, removed } = change
  if (revision !== (prior?.revision ?? 0) || (!prior && !metadata)) throw new Error(CONFLICT)
  if (
    !id(change.id) ||
    (metadata &&
      (!validMetadata(metadata) ||
        metadata.id !== change.id ||
        metadata.revision !== revision ||
        (prior && scopeKey(metadata) !== scopeKey(prior)))) ||
    !upserts.every(validMessage) ||
    !removed.every(id) ||
    new Set([...removed, ...upserts.map((m) => m.id)]).size !== removed.length + upserts.length
  )
    throw new Error('会话格式无效')
  const next = metadata ?? { ...prior!, updatedAt: new Date().toISOString() }
  return { ...next, revision: revision + 1 }
}
function markdown(c: Conversation): string {
  return [
    '# ' + c.title,
    c.updatedAt + ' · ' + c.model,
    ...c.messages.map((m) =>
      [
        '## ' + names[m.role] + (m.model ? ' · ' + m.model : ''),
        ...(m.reasoningContent ? ['### 推理过程', m.reasoningContent] : []),
        ...(m.steps ?? []).map((s) => '### ' + s.title + '\n\n' + s.content),
        ...(m.attachments ?? []).map((a) => '附件 · ' + a.name),
        m.content,
        ...(m.versions?.length
          ? replyVersions(m).flatMap((v, i) =>
              i === m.version ? [] : ['### 其他版本 ' + (i + 1), v.content],
            )
          : []),
      ].join('\n\n'),
    ),
  ].join('\n\n')
}

export function createLocalDb(store: ConversationStore, jobs: AsyncJobStore): LocalDb {
  let queue = Promise.resolve()
  function write<T>(action: () => Promise<T>) {
    const next = queue.then(action)
    queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  const applyChange = (change: ConversationChange) => {
    const sanitized = scrub(change)
    if (change.id !== sanitized.id) return Promise.reject(new Error('会话编号无效'))
    return write(() => store.applyChange(sanitized))
  }
  const get = async (id: string) => {
    await queue
    return store.getConversation(id)
  }
  const list = async () => {
    await queue
    return store.listConversations()
  }
  return {
    jobs,
    listSearchScopes: async () => {
      await queue
      return store.listSearchScopes?.() ?? []
    },
    listConversationSummaries: async (scope, cursor, limit) => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('分页范围为 1–100')
      await queue
      return store.listConversationSummaries(scope, cursor, limit)
    },
    listConversations: list,
    countConversations: async () => {
      await queue
      return store.countConversations()
    },
    getConversation: get,
    applyChange,
    saveConversation: ({ messages, ...metadata }, changed) =>
      applyChange({
        id: metadata.id,
        revision: metadata.revision,
        metadata,
        upserts: changed ?? messages,
        removed: [],
      }),
    deleteConversation: (id, revision) => write(() => store.deleteConversation(id, revision)),
    listMessages: async (id) => (await get(id))?.messages ?? [],
    saveMessage: (id, m, revision) => applyChange({ id, revision, upserts: [m], removed: [] }),
    deleteMessage: (id, messageId, revision) =>
      applyChange({ id, revision, upserts: [], removed: [messageId] }),
    async exportConversations(format, id) {
      const conversations = scrub(
        id === undefined ? await list() : [await get(id)].filter((c): c is Conversation => !!c),
      )
      return format === 'json'
        ? JSON.stringify(conversations, null, 2)
        : conversations.map(markdown).join('\n\n---\n\n')
    },
  }
}
