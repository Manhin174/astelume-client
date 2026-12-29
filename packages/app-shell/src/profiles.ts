import {
  DEFAULT_GATEWAY,
  normalizeBaseUrl,
  parseCatalog,
  redactCredentials,
  redactPrivate,
  type ChatProtocol,
} from '@astelume/core-sdk'
import type { SecureStore } from '@astelume/platform-bridge'
import { readPreference, savePreference } from './appearance'

export type ExtraProfile = {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  protocol: ChatProtocol
  models: string[]
  vision: boolean
}
const index = 'astelume.extra-profiles.v1'
const vault = (id: string) => 'gateway.extra.v1.' + id
const isId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
function ids() {
  const rows = readPreference<unknown>(index, [])
  return Array.isArray(rows) ? [...new Set(rows.filter(isId))].slice(0, 20) : []
}
/** Endpoint metadata is reused in routing, cache keys and UI. Reject embedded
 * secrets even if an endpoint percent-encodes the credential in a path. */
export function credentialInMetadata(value: string, contains: (text: string) => boolean) {
  for (let depth = 0; depth <= 4; depth++) {
    if (contains(value)) return true
    if (!/%[a-f0-9]{2}/i.test(value)) return false
    try {
      value = decodeURIComponent(value)
    } catch {
      return true
    }
  }
  return true
}
export function validateExtra(p: ExtraProfile): ExtraProfile {
  const baseUrl = normalizeBaseUrl(p.baseUrl)
  const apiKey = p.apiKey.trim()
  const name = p.name.trim()
  const models = [...new Set(p.models.map((id) => id.trim()).filter(Boolean))]
  if (
    !isId(p.id) ||
    !name ||
    name.length > 40 ||
    !models.length ||
    models.length > 24 ||
    models.some((id) => !/^[\w][\w./:-]{0,119}$/.test(id)) ||
    !['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini'].includes(p.protocol) ||
    (p.protocol === 'gemini' && models.some((m) => !/^[\w.-]+$/.test(m)))
  )
    throw new Error('请填写有效的配置名、协议和模型 ID')
  if (new URL(baseUrl).origin === DEFAULT_GATEWAY)
    throw new Error('官方地址仅使用锁定的 Astelume 主配置')
  if (!apiKey && !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(baseUrl).hostname))
    throw new Error('远程配置需要独立密钥')
  const meta = JSON.stringify([name, baseUrl, ...models])
  if (
    /[\s\0]/.test(apiKey) ||
    (apiKey && (apiKey.length < 6 || credentialInMetadata(meta, (s) => s.includes(apiKey)))) ||
    redactCredentials(meta) !== meta ||
    redactPrivate(meta) !== meta
  )
    throw new Error('请检查密钥，配置名、地址和模型不得含有凭据')
  const result = {
    id: p.id,
    baseUrl,
    name,
    apiKey,
    models,
    protocol: p.protocol,
    vision: p.vision === true,
  }
  if (new TextEncoder().encode(JSON.stringify(result)).length > 2000)
    throw new Error('配置过长，请减少模型数量')
  return result
}
export async function loadExtras(store: SecureStore) {
  const rows = await Promise.allSettled(
    ids().map(async (id) => {
      const raw = await store.loadGatewayProfile(id)
      if (!raw) throw new Error()
      const value = validateExtra(JSON.parse(raw))
      if (value.id !== id) throw new Error()
      return value
    }),
  )
  return rows.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
}
export async function saveExtra(store: SecureStore, p: ExtraProfile) {
  const all = ids()
  if (all.length >= 20) throw new Error('最多保存 20 个额外网关')
  const next = validateExtra(p)
  if (all.includes(p.id)) throw new Error('请重新添加配置')
  await store.setSecret(vault(p.id), JSON.stringify(next))
  if (!savePreference(index, [...all, p.id])) {
    await store.deleteSecret(vault(p.id))
    throw new Error('无法保存网关索引')
  }
  return next
}
export async function deleteExtra(store: SecureStore, id: string) {
  if (!isId(id)) throw new Error()
  await store.deleteSecret(vault(id))
  savePreference(
    index,
    ids().filter((n) => n !== id),
  )
}
export async function replaceExtraKey(store: SecureStore, profile: ExtraProfile, apiKey: string) {
  if (!ids().includes(profile.id)) throw new Error('网关档案已移除')
  const next = validateExtra({ ...profile, apiKey })
  await store.setSecret(vault(next.id), JSON.stringify(next))
  return next
}
export function customCatalog(profile: ExtraProfile) {
  return parseCatalog({
    models: profile.models.map((id) => ({
      id,
      provider: profile.name,
      protocols: [profile.protocol],
      capabilities: ['工具调用', ...(profile.vision ? ['视觉'] : [])],
    })),
  })
}
