import { redactCredentials, type Transport } from '@astelume/core-sdk'

export type CapabilityState =
  'unsupported' | 'not_installed' | 'permission_required' | 'available' | 'running' | 'degraded'
export interface Plan {
  origin: string
  name: string | null
  quota: number | null
  used: number | null
  expiresAt: number | null
  resetAt: number | null
  /** Local-only view of the last exchange, without a live feed request. */
  snapshot?: boolean
}
export interface XboardCredentials {
  origin: string
  authorization: string
}
export interface Xboard {
  persistence: 'session' | 'keyring'
  sync?: {
    status(discard?: boolean): Promise<{ origin: string; pending: boolean }>
    /** Local Keyring summary only. Never fetches a feed or account. */
    snapshot(): Promise<Plan | null>
    onLink(ready: () => void): Promise<() => void>
    withCode(code?: string): Promise<Plan>
  }
  plan(profile?: XboardCredentials): Promise<Plan | null>
  forget(): Promise<void>
}

export function validSyncCode(input: string) {
  return (
    typeof input === 'string' &&
    input.length === 32 &&
    /^[A-Za-z0-9_-]+$/.test(input) &&
    !/^sk-/i.test(input)
  )
}
export interface KnowledgeItem {
  category?: string
  id: string
  type: 'prompt' | 'reference'
  name: string
  text: string
}
export interface Knowledge {
  list(): KnowledgeItem[]
  save(item: KnowledgeItem): void
  remove(id: string): void
}
export interface Domain<T> {
  state: CapabilityState
  service?: T
}
export interface Privilege {
  state: CapabilityState
  guidance: string
  conflicts: string[]
  destinations: string[]
}
export interface NetworkPrivileges {
  windowsTun: Privilege
  macosNetworkExtension: Privilege
  linuxNetAdmin: Privilege
}
const unsupported = (): Privilege => ({
  state: 'unsupported',
  guidance: '当前平台无此能力',
  conflicts: [],
  destinations: [],
})
export interface PlatformCapabilities {
  privileges: NetworkPrivileges
  inspectPrivileges?: () => Promise<NetworkPrivileges>
  knowledge: Domain<Knowledge>
  xboard: Domain<Xboard>
  tools: Domain<never>
  network: Domain<import('./network').NetworkService>
  remote: Domain<import('./remote').RemoteService>
  mcp: Domain<import('./mcp').McpService>
  multimodal: Domain<never>
}
export function platformCapabilities(xboard: Xboard, nativeTools = false): PlatformCapabilities {
  return {
    privileges: {
      windowsTun: unsupported(),
      macosNetworkExtension: unsupported(),
      linuxNetAdmin: unsupported(),
    },
    knowledge: { state: 'available', service: localKnowledge() },
    xboard: { state: 'permission_required', service: xboard },
    tools: { state: nativeTools ? 'available' : 'unsupported' },
    network: { state: 'unsupported' },
    remote: { state: 'unsupported' },
    mcp: { state: 'unsupported' },
    multimodal: { state: 'available' },
  }
}

export { checkXboard, xboardOrigin, publicPlan } from './xboard'

export function sessionXboard(transport: Transport): Xboard {
  let session: XboardCredentials | undefined
  let current: AbortController | undefined
  return {
    persistence: 'session',
    async plan(profile = session) {
      if (!profile) return null
      current?.abort()
      const request = (current = new AbortController())
      try {
        const { readWebPlan, checkXboard } = await import('./web-xboard')
        if (request.signal.aborted) throw new Error('套餐授权已更新')
        const auth = checkXboard(profile)
        const plan = await readWebPlan(
          transport,
          auth,
          AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        )
        if (request.signal.aborted) throw new Error('套餐授权已更新')
        session = auth
        return plan
      } finally {
        if (current === request) current = undefined
      }
    },
    async forget() {
      current?.abort()
      session = undefined
    },
  }
}

export const MAX_ATTACHMENT = 32000
function localKnowledge(): Knowledge {
  const namespace = 'astelume.knowledge.v1:'
  const valid = (v: KnowledgeItem) =>
    v &&
    typeof v.id === 'string' &&
    !!v.id &&
    (v.type === 'prompt' || v.type === 'reference') &&
    typeof v.name === 'string' &&
    (v.category === undefined || (typeof v.category === 'string' && v.category.length <= 32)) &&
    !!v.name.trim() &&
    v.name.length <= 120 &&
    typeof v.text === 'string' &&
    !!v.text.trim() &&
    v.text.length <= MAX_ATTACHMENT
  return {
    list() {
      const items: KnowledgeItem[] = []
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(namespace)) continue
        try {
          const item = JSON.parse(localStorage.getItem(key) ?? 'null')
          if (valid(item) && key === namespace + item.id) items.push(item)
        } catch {
          /* One malformed local entry must not break the chooser. */
        }
      }
      return items.sort((a, b) => a.name.localeCompare(b.name))
    },
    save(item) {
      const data = JSON.stringify(item)
      if (!valid(item) || redactCredentials(data) !== data)
        throw new Error('请检查名称和正文长度，移除敏感凭据')
      localStorage.setItem(namespace + item.id, data)
    },
    remove(id) {
      localStorage.removeItem(namespace + id)
    },
  }
}
