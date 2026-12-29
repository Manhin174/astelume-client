//! Portable data only. This module has no platform, keychain or remote-host imports.
import { decodeBase64Bytes, redactSecrets, safePreferenceLabel } from './security'
import { clean, invalid, object, personalData } from './sync-policy'
import type { ChatMessage, ChatProtocol, LaneSettings, ReasoningIntent } from './types'

export const syncFormat = 'astelume.sync.v1'
export const syncIterations = 600_000
export const maxEnvelopeBytes = 25 * 1024 * 1024
export type PortableAppearance = {
  accent?: 'cobalt' | 'pine' | 'amber' | 'slate'
  fontSize?: 'small' | 'standard' | 'large'
  theme: 'system' | 'light' | 'dark' | 'daybreak' | 'nebula' | 'parchment' | 'obsidian'
  glassBlur?: number
  baseFontSize?: number
  reasoningNebula?: boolean
  motion?: 'fluid' | 'full' | 'soft' | 'minimal'
  density: 'standard' | 'compact' | 'comfortable'
  reducedTransparency: boolean
}
export type ModelPreference = { model: string; protocol: ChatProtocol }
export type PortableNote = {
  category?: string
  name: string
  text: string
  type: 'prompt' | 'reference'
}
export type PortableConversation = LaneSettings & {
  branchRootId?: string
  parentId?: string
  parentMessageId?: string
  starred?: boolean
  pinned?: boolean
  title: string
  systemPrompt: string
  includeMemory?: boolean
  comparison?: LaneSettings
  messages: ChatMessage[]
}
export interface SyncData {
  favorites: { models: string[] }
  reasoning: { values: { model: string; level: string | number }[] }
  memory: { text: string }
  instructions: { text: string }
  knowledge: PortableNote
  conversation: PortableConversation
  appearance: PortableAppearance
  model: ModelPreference
}
export type SyncKind = keyof SyncData
export type SyncRecord = {
  [K in SyncKind]: {
    kind: K
    id: string
    updatedAt: number
    revision: number
    contentHash: string
    data: SyncData[K] | null
  }
}[SyncKind]
export interface SyncSnapshot {
  records: SyncRecord[]
}
export interface SyncEnvelope {
  format: typeof syncFormat
  deviceId: string
  createdAt: number
  kdf: 'PBKDF2-SHA256'
  iterations: number
  cipher: 'AES-256-GCM'
  salt: string
  iv: string
  ciphertext: string
}
export type SyncChoice = 'local' | 'remote' | 'both'
export interface SyncConflict {
  key: string
  local: SyncRecord
  remote: SyncRecord
}
export interface SyncMerge {
  records: SyncRecord[]
  conflicts: SyncConflict[]
}
const kinds: SyncKind[] = [
  'favorites',
  'reasoning',
  'knowledge',
  'conversation',
  'appearance',
  'model',
  'memory',
  'instructions',
]
const validId = (id: string) =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,180}$/.test(id) && redactSecrets(id) === id
const checkId = (id: string) => (validId(id) ? id : invalid())
const integer = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000
function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (object(v))
    return (
      '{' +
      Object.keys(v)
        .filter((k) => v[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    )
  if (
    v === null ||
    typeof v === 'boolean' ||
    typeof v === 'string' ||
    (typeof v === 'number' && Number.isFinite(v))
  )
    return JSON.stringify(v)
  return invalid()
}
function portableModel(value: unknown) {
  if (
    !safePreferenceLabel(value, 160) ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,159}$/.test(value) ||
    value.includes('://') ||
    clean(value, 160) !== value ||
    ['constructor', 'prototype', '__proto__'].includes(value)
  )
    return invalid()
  return value
}
function preference(v: ModelPreference): ModelPreference {
  if (
    !v ||
    typeof v.model !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,159}$/.test(v.model) ||
    v.model.includes('://') ||
    clean(v.model, 160) !== v.model ||
    !['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini'].includes(v.protocol)
  )
    return invalid()
  return { model: v.model, protocol: v.protocol }
}
function intent(v: ReasoningIntent): ReasoningIntent {
  switch (v.mode) {
    case 'off':
    case 'default':
      return { mode: v.mode }
    case 'budget':
      if (Number.isSafeInteger(v.tokens) && v.tokens >= 0 && v.tokens <= 1000000)
        return { mode: 'budget', tokens: v.tokens }
      break
    case 'effort':
    case 'adaptive':
      if (v.mode === 'adaptive' && v.effort === undefined) return { mode: 'adaptive' }
      if (
        typeof v.effort === 'string' &&
        ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(v.effort)
      )
        return { mode: v.mode, effort: v.effort }
      break
  }
  // Never export free-form gateway extensions or replay them after import.
  return { mode: 'default' }
}
function lane(v: LaneSettings): LaneSettings {
  if (!Number.isFinite(v.temperature) || v.temperature < 0 || v.temperature > 2) return invalid()
  return { ...preference(v), temperature: v.temperature, reasoning: intent(v.reasoning) }
}
function message(v: ChatMessage): ChatMessage {
  if (
    typeof v.createdAt !== 'string' ||
    !['user', 'assistant', 'system'].includes(v.role) ||
    !/^\d[\dTZ:+.-]{3,40}$/.test(v.createdAt) ||
    !Number.isFinite(Date.parse(v.createdAt))
  )
    return invalid()
  return {
    id: checkId(v.id),
    ...(v.parentId !== undefined
      ? { parentId: v.parentId === v.id ? invalid() : checkId(v.parentId) }
      : {}),
    ...(v.branchId !== undefined ? { branchId: checkId(v.branchId) } : {}),
    ...(v.siblingBranchIds !== undefined
      ? {
          siblingBranchIds:
            Array.isArray(v.siblingBranchIds) &&
            v.siblingBranchIds.length <= 256 &&
            !v.siblingBranchIds.includes(v.branchId!) &&
            new Set(v.siblingBranchIds).size === v.siblingBranchIds.length
              ? v.siblingBranchIds.map(checkId)
              : invalid(),
        }
      : {}),
    role: v.role,
    createdAt: v.createdAt,
    content: clean(v.content, 1_000_000),
    ...(v.reasoningContent !== undefined
      ? { reasoningContent: clean(v.reasoningContent, 1_000_000) }
      : {}),
    ...(v.model ? { model: preference({ model: v.model, protocol: 'openai-chat' }).model } : {}),
    ...(v.comparisonId ? { comparisonId: checkId(v.comparisonId) } : {}),
    ...(v.lane === 'primary' || v.lane === 'secondary' ? { lane: v.lane } : {}),
    ...(v.state && ['stopped', 'complete', 'error'].includes(v.state) ? { state: v.state } : {}),
  }
}
/** Copy individual fields including nested messages. Never spread local settings, headers, secrets or step bodies. */
export function portableData(kind: SyncKind, input: unknown): SyncData[SyncKind] {
  if (!object(input)) return invalid()
  switch (kind) {
    case 'favorites': {
      const { models } = input
      if (!Array.isArray(models) || models.length > 4096 || new Set(models).size !== models.length)
        return invalid()
      return { models: models.map(portableModel) }
    }
    case 'reasoning': {
      const { values } = input
      if (
        !Array.isArray(values) ||
        values.length > 4096 ||
        new Set(values.map((row) => row?.model)).size !== values.length
      )
        return invalid()
      return {
        values: values.map((row) => {
          if (!object(row)) return invalid()
          const { level } = row
          if (typeof level !== 'string' && typeof level !== 'number') return invalid()
          if (
            typeof level === 'string'
              ? ![
                  'default',
                  'off',
                  'minimal',
                  'low',
                  'medium',
                  'high',
                  'xhigh',
                  'max',
                  'ultra',
                ].includes(level)
              : typeof level !== 'number' ||
                !Number.isInteger(level) ||
                level < 1024 ||
                level > 30720
          )
            return invalid()
          return { model: portableModel(row.model), level }
        }),
      }
    }
    case 'instructions':
    case 'memory':
      return personalData(kind, input)
    case 'knowledge': {
      const note = input as PortableNote
      if (!['prompt', 'reference'].includes(note.type) || !note.name?.trim() || !note.text?.trim())
        return invalid()
      return {
        type: note.type,
        name: clean(note.name, 120),
        text: clean(note.text, 32000),
        ...(note.category !== undefined ? { category: clean(note.category, 32) } : {}),
      }
    }
    case 'appearance': {
      const {
        theme,
        density,
        reducedTransparency,
        accent,
        fontSize,
        glassBlur,
        baseFontSize,
        motion,
        reasoningNebula,
      } = input as PortableAppearance
      if (
        !['light', 'dark', 'system', 'daybreak', 'nebula', 'parchment', 'obsidian'].includes(
          theme,
        ) ||
        (glassBlur !== undefined &&
          (!Number.isInteger(glassBlur) || glassBlur < 0 || glassBlur > 48)) ||
        (baseFontSize !== undefined &&
          (typeof baseFontSize !== 'number' ||
            !Number.isInteger(baseFontSize * 2) ||
            baseFontSize < 13 ||
            baseFontSize > 20)) ||
        (motion !== undefined && !['full', 'soft', 'minimal', 'fluid'].includes(motion)) ||
        (reasoningNebula !== undefined && typeof reasoningNebula !== 'boolean') ||
        !['compact', 'standard', 'comfortable'].includes(density) ||
        (accent !== undefined && !['cobalt', 'pine', 'amber', 'slate'].includes(accent)) ||
        (fontSize !== undefined && !['small', 'standard', 'large'].includes(fontSize)) ||
        typeof reducedTransparency !== 'boolean'
      )
        return invalid()
      return {
        theme,
        density,
        reducedTransparency,
        ...(glassBlur !== undefined ? { glassBlur } : {}),
        ...(baseFontSize !== undefined ? { baseFontSize } : {}),
        ...(motion !== undefined ? { motion } : {}),
        ...(reasoningNebula !== undefined ? { reasoningNebula } : {}),
        ...(accent ? { accent } : {}),
        ...(fontSize ? { fontSize } : {}),
      }
    }
    case 'model':
      return preference(input as ModelPreference)
    case 'conversation': {
      const row = input as unknown as PortableConversation
      if (
        !Array.isArray(row.messages) ||
        row.messages.length > 50000 ||
        row.messages.some((m) => m.state === 'streaming' || m.state === 'queued') ||
        new Set(row.messages.map((m) => m.id)).size !== row.messages.length
      )
        return invalid()
      return {
        ...lane(row),
        title: clean(row.title, 500),
        ...(row.parentId !== undefined ? { parentId: checkId(row.parentId) } : {}),
        ...(row.parentMessageId !== undefined
          ? { parentMessageId: checkId(row.parentMessageId) }
          : {}),
        ...(row.branchRootId !== undefined ? { branchRootId: checkId(row.branchRootId) } : {}),
        ...(row.starred === true ? { starred: true } : {}),
        ...(row.pinned === true ? { pinned: true } : {}),
        ...(row.includeMemory === false ? { includeMemory: false } : {}),
        systemPrompt: clean(row.systemPrompt, 128000),
        ...(row.comparison ? { comparison: lane(row.comparison) } : {}),
        messages: row.messages.map(message),
      }
    }
    default:
      return invalid()
  }
}

const utf8 = new TextEncoder()
async function hash(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', utf8.encode(canonical(value)))
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
}
export async function syncRecord(
  kind: SyncKind,
  id: string,
  input: unknown,
  updatedAt = Date.now(),
  revision = 1,
): Promise<SyncRecord> {
  if (
    !kinds.includes(kind) ||
    !validId(id) ||
    !integer(updatedAt) ||
    !integer(revision) ||
    (kind === 'appearance' && id === 'default' && input === null)
  )
    return invalid()
  const data = input === null ? null : portableData(kind, input)
  return {
    kind,
    id,
    updatedAt,
    revision,
    data,
    contentHash: await hash({ kind, data }),
  } as SyncRecord
}
export const recordKey = ({ kind, id }: Pick<SyncRecord, 'kind' | 'id'>) => kind + ':' + id
function compare(a: SyncRecord, b: SyncRecord) {
  return recordKey(a) < recordKey(b) ? -1 : recordKey(a) > recordKey(b) ? 1 : 0
}
function index(records: SyncRecord[]) {
  if (!Array.isArray(records) || records.length > 10000) return invalid()
  const byKey = new Map<string, SyncRecord>()
  for (const row of records) {
    const key = recordKey(row)
    if (byKey.has(key) || !validId(row.id) || !kinds.includes(row.kind)) return invalid()
    byKey.set(key, row)
  }
  return byKey
}
async function verified(records: SyncRecord[]) {
  const result: SyncRecord[] = []
  for (const row of index(records).values()) {
    const checked = await syncRecord(row.kind, row.id, row.data, row.updatedAt, row.revision)
    if (canonical(checked) !== canonical(row)) return invalid()
    result.push(checked)
  }
  return result.sort(compare)
}
export async function verifySyncSnapshot(snapshot: SyncSnapshot): Promise<SyncSnapshot> {
  if (!object(snapshot) || Object.keys(snapshot).length !== 1) return invalid()
  return { records: await verified(snapshot.records) }
}
/** Timestamps order identical revisions. They never silently resolve divergent content. */
export function mergeSync(
  local: SyncRecord[],
  remote: SyncRecord[],
  choices: ReadonlyMap<string, SyncChoice> = new Map(),
): SyncMerge {
  const rows = index(local)
  const other = index(remote)
  const conflicts: SyncConflict[] = []
  for (const incoming of [...other.values()].sort(compare)) {
    const key = recordKey(incoming)
    const old = rows.get(key)
    if (!old) {
      rows.set(key, incoming)
      continue
    }
    if (old.contentHash === incoming.contentHash) {
      if (
        incoming.revision > old.revision ||
        (incoming.revision === old.revision && incoming.updatedAt > old.updatedAt)
      )
        rows.set(key, incoming)
      continue
    }
    const choice = choices.get(key)
    if (!choice) {
      conflicts.push({ key, local: old, remote: incoming })
      continue
    }
    if (!['local', 'remote', 'both'].includes(choice)) return invalid()
    const revision = Math.max(old.revision, incoming.revision) + 1
    const updatedAt = Math.max(old.updatedAt, incoming.updatedAt) + 1
    if (!integer(revision) || !integer(updatedAt)) return invalid()
    const selected = choice === 'remote' ? incoming : old
    rows.set(key, { ...selected, revision, updatedAt })
    if (choice === 'both') {
      // For a tombstone keep the original ID deleted and retain the live
      // document under a reproducible ID. Never overwrite an unrelated copy.
      if (!incoming.data) rows.set(key, { ...incoming, revision, updatedAt })
      const source = incoming.data ? incoming : old
      const stem = source.id.slice(0, 130) + '-copy-' + source.contentHash.slice(0, 20)
      for (let n = 0; ; n++) {
        const id = stem + (n ? '-' + n : '')
        const candidate = { ...source, id, revision, updatedAt }
        const copyKey = recordKey(candidate)
        const prior = rows.get(copyKey) ?? other.get(copyKey)
        if (!prior) {
          rows.set(copyKey, candidate)
          break
        }
        if (prior.contentHash === source.contentHash) break
      }
    }
  }
  return { records: [...rows.values()].sort(compare), conflicts }
}
function base64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(s)
}
function decode(s: unknown, size?: number) {
  if (typeof s !== 'string' || s.length > maxEnvelopeBytes || !s) return invalid()
  if (size && s.length !== Math.ceil(size / 3) * 4) return invalid()
  const bytes = decodeBase64Bytes(s)
  if ((size && bytes.length !== size) || base64(bytes) !== s) return invalid()
  return bytes
}
async function derive(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  if (
    !crypto.subtle ||
    typeof passphrase !== 'string' ||
    passphrase.trim().length < 12 ||
    passphrase.length > 256
  )
    throw new Error('请使用 12 至 256 字符的独立同步口令和安全上下文')
  const bytes = utf8.encode(passphrase)
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: syncIterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  } finally {
    bytes.fill(0)
  }
}
function parameters(meta: Omit<SyncEnvelope, 'ciphertext'>) {
  if (
    !validId(meta.deviceId) ||
    !integer(meta.createdAt) ||
    meta.format !== syncFormat ||
    meta.kdf !== 'PBKDF2-SHA256' ||
    meta.cipher !== 'AES-256-GCM' ||
    meta.iterations !== syncIterations ||
    Object.keys(meta).length !== 8
  )
    return invalid()
  const iv = decode(meta.iv, 12)
  return { name: 'AES-GCM', iv, tagLength: 128, additionalData: utf8.encode(canonical(meta)) }
}
export async function encryptSync(
  snapshot: SyncSnapshot,
  passphrase: string,
  deviceId: string,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const meta: Omit<SyncEnvelope, 'ciphertext'> = {
    format: syncFormat,
    deviceId,
    createdAt: Date.now(),
    kdf: 'PBKDF2-SHA256',
    iterations: syncIterations,
    cipher: 'AES-256-GCM',
    salt: base64(salt),
    iv: base64(iv),
  }
  const params = parameters(meta)
  const payload = utf8.encode(JSON.stringify(await verifySyncSnapshot(snapshot)))
  try {
    if (payload.length > maxEnvelopeBytes * 0.74) throw new Error('同步数据过大，请缩小同步范围')
    const key = await derive(passphrase, salt)
    const ciphertext = base64(new Uint8Array(await crypto.subtle.encrypt(params, key, payload)))
    return JSON.stringify({ ...meta, ciphertext })
  } finally {
    payload.fill(0)
  }
}
export async function decryptSync(text: string, passphrase: string): Promise<SyncSnapshot> {
  try {
    if (typeof text !== 'string' || text.length > maxEnvelopeBytes) return invalid()
    const { ciphertext, ...meta } = JSON.parse(text) as SyncEnvelope
    const params = parameters(meta)
    const cipher = decode(ciphertext)
    const key = await derive(passphrase, decode(meta.salt, 16))
    const bytes = new Uint8Array(await crypto.subtle.decrypt(params, key, cipher))
    try {
      const data = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ) as SyncSnapshot
      return await verifySyncSnapshot(data)
    } finally {
      bytes.fill(0)
    }
  } catch {
    throw new Error('无法验证同步包，请检查独立口令、格式与完整性')
  }
}
