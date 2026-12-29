import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiClient,
  redactCredentials,
  DEFAULT_GATEWAY,
  normalizeBaseUrl,
  parseCatalog,
  restorePricing,
  type PricingCache,
  sampleCatalog,
  serviceHealth,
  type ModelCatalog,
  type ServiceStatus,
} from '@astelume/core-sdk'
import type { PlatformAdapter } from '@astelume/platform-bridge'
import { readPreference, savePreference } from './appearance'
import {
  credentialInMetadata,
  customCatalog,
  loadExtras,
  saveExtra,
  deleteExtra,
  replaceExtraKey,
  type ExtraProfile,
} from './profiles'
import { useSession } from './useSession'

export interface GatewaySettings {
  baseUrl: string
  apiKey: string
  token: string
  userId: string
}
const initial: GatewaySettings = { baseUrl: DEFAULT_GATEWAY, apiKey: '', token: '', userId: '' }
const noDirectory: ModelCatalog = { source: 'live', models: [] }
const unknown: ServiceStatus = { status: 'unknown', checkedAt: null }
export const primaryKey = 'gateway.primary'
export const profileName = 'gateway.profile.v1'
const syncKey = 'astelume.gateway.changed'

function validateProfile(value: GatewaySettings): GatewaySettings {
  const { apiKey, token, userId } = value
  if (
    [apiKey, token, userId].some((field) => typeof field !== 'string' || /[\s\0]/.test(field)) ||
    Boolean(token) !== Boolean(userId) ||
    (userId && !/^\d+$/.test(userId))
  )
    throw new Error('凭据格式无效')
  const baseUrl = normalizeBaseUrl(value.baseUrl)
  if (credentialInMetadata(baseUrl, (s) => [apiKey, token].some((key) => !!key && s.includes(key))))
    throw new Error('网关地址不可包含凭据')
  return { baseUrl, apiKey, token, userId }
}

export function useGateway(
  adapter: PlatformAdapter,
  notify: (message: string) => void,
  demand = true,
) {
  const [manual, setSettings] = useState(initial)
  const [extras, setExtras] = useState<ExtraProfile[]>([])
  const [selection, select] = useState('saved')
  const selected = extras.find((e) => e.id === selection)
  const profileId =
    selected?.id ??
    (selection === 'primary' || manual.baseUrl === DEFAULT_GATEWAY ? 'primary' : 'saved')
  const settings = useMemo(
    () =>
      selected
        ? { ...initial, baseUrl: selected.baseUrl }
        : profileId === 'primary' && manual.baseUrl !== DEFAULT_GATEWAY
          ? initial
          : manual,
    [manual, selected, profileId],
  )
  const privateKeys = [manual.apiKey, manual.token, ...extras.map((p) => p.apiKey)].filter(
    (k) => k.length >= 6,
  )
  const profileCatalog = useMemo(() => (selected ? customCatalog(selected) : undefined), [selected])
  const generation = useRef(0)
  const epoch = generation.current
  const [loading, setLoading] = useState(true)
  const [manualDemo, setDemo] = useState(true)
  const { sessionKey, sessionDemo, setSessionDemo, ...sync } = useSession(
    adapter.transport,
    !!adapter.transport.supportsSession && !loading && settings.baseUrl === DEFAULT_GATEWAY,
    notify,
  )
  const { account } = sync
  const publicVisitor =
    !!adapter.transport.supportsSession &&
    settings.baseUrl === DEFAULT_GATEWAY &&
    !selected &&
    !account &&
    !settings.apiKey &&
    !settings.token
  const containsSecret = (value: string) =>
    sync.containsSecret(value) || privateKeys.some((key) => value.includes(key))
  function acceptsCredential(baseUrl: string, value: string) {
    if (
      sync.containsSecret(value) ||
      credentialInMetadata(baseUrl, (s) => containsSecret(s) || (!!value && s.includes(value)))
    )
      return false
    if (extras.some((p) => !!p.apiKey && value.includes(p.apiKey))) return false
    return (
      manual.baseUrl === baseUrl ||
      ![manual.apiKey, manual.token].some((key) => !!key && value.includes(key))
    )
  }
  const demo = selected
    ? false
    : account
      ? sessionDemo || !account.token || !!account.keyError
      : manualDemo || !settings.apiKey
  const hasKey = selected ? true : account ? !!sessionKey?.() : !!settings.apiKey
  const [catalog, setCatalog] = useState<ModelCatalog>(sampleCatalog)
  const [refreshing, setRefreshing] = useState(false)
  const [cachedCatalog, setCachedCatalog] = useState(false)
  const [health, setHealth] = useState(unknown)
  const revision = useRef(0)
  const pricingVersion = useRef<string | undefined>(undefined)
  const { secureStore } = adapter
  const taskGroup = account?.token?.isDedicated ? 'auto' : account?.token?.group
  const [taskModule, setTaskModule] = useState<typeof import('./taskGateway')>()
  useEffect(() => {
    if (loading || demo || !hasKey || selected || taskModule) return
    let active = true
    void import('./taskGateway').then(
      (module) => {
        if (active) setTaskModule(module)
      },
      () => {
        if (active) notify('任务服务暂未载入，已保存的任务仍在本机')
      },
    )
    return () => {
      active = false
    }
  }, [loading, demo, hasKey, selected, taskModule, notify])
  const taskGateway = useMemo(() => {
    if (loading || demo || !hasKey || selected || !taskModule) return
    try {
      return new taskModule.TaskGateway(
        settings.baseUrl,
        sessionKey ?? settings.apiKey,
        adapter.transport,
        sync.dispatch,
        taskGroup,
      )
    } catch {
      return
    }
  }, [
    adapter,
    settings,
    sessionKey,
    hasKey,
    loading,
    demo,
    sync.dispatch,
    taskGroup,
    selected,
    taskModule,
  ])
  const client = useMemo(
    () =>
      new ApiClient({
        transport: adapter.transport,
        baseUrl: settings.baseUrl,
        apiKey: selected?.apiKey ?? (account ? undefined : settings.apiKey),
        localAnonymous: !!selected && !selected.apiKey,
        active: () => generation.current === epoch,
        sessionKey,
        dispatch: sync.dispatch,
        account:
          !account && settings.token && settings.userId
            ? { token: settings.token, userId: settings.userId }
            : undefined,
      }),
    [adapter, settings, sessionKey, !!account, sync.dispatch, selected, epoch],
  )
  const sessionModels = useMemo(() => {
    if (profileCatalog) return profileCatalog.models
    if (!account || demo) return
    const { models, token } = account
    const ids = token?.model_limits_enabled
      ? models.filter((m) => token.model_limits.includes(m))
      : models
    if (!ids.length) return []
    const directory = new Map(catalog.source === 'live' ? catalog.models.map((m) => [m.id, m]) : [])
    return parseCatalog({ models: ids.map((id) => ({ id })) }).models.map(
      (m) => directory.get(m.id) ?? m,
    )
  }, [account, demo, catalog, profileCatalog])
  useEffect(() => {
    let ticket = 0
    async function readProfile() {
      const id = ++ticket
      setLoading(true)
      try {
        const [saved, other] = await Promise.all([
          secureStore.loadGatewayProfile(),
          loadExtras(secureStore),
        ])
        if (id !== ticket) return
        const profile = saved ? validateProfile(JSON.parse(saved)) : initial
        generation.current++
        setExtras(other)
        // Preserve an existing manual override on upgrade. A fresh install and
        // the locked primary profile keep using Astelume same-origin sync.
        select(profile.baseUrl === DEFAULT_GATEWAY ? 'primary' : 'saved')
        setSettings(profile)
        setDemo(!profile.apiKey || readPreference('astelume.demo.enabled', false))
      } catch {
        if (id !== ticket) return
        setSettings(initial)
        setDemo(true)
        notify('密钥存储不可用，已进入本地演示')
      } finally {
        if (id === ticket) setLoading(false)
      }
    }
    const sync = (event: StorageEvent) => {
      if (event.key === syncKey && secureStore.protection !== 'memory') void readProfile()
    }
    void readProfile()
    window.addEventListener('storage', sync)
    return () => {
      ticket++
      window.removeEventListener('storage', sync)
    }
  }, [secureStore, notify])

  const refresh = useCallback(
    async (manual = true) => {
      if (selected) {
        if (manual) notify('此配置仅使用单独指定的模型列表')
        return
      }
      const request = ++revision.current
      setRefreshing(true)
      const checkedCache = () => {
        try {
          const value = localStorage.getItem('astelume.catalog.v2')
          if (!value || containsSecret(value) || redactCredentials(value) !== value) return
          const stored = JSON.parse(value)
          if (stored?.url === settings.baseUrl) return restorePricing(stored.data)
        } catch {
          /* Private mode or damaged data. No trusted cache. */
        }
      }
      const previous = checkedCache()
      try {
        if (!manual && previous) {
          setCachedCatalog(true)
          setCatalog(previous)
        }
        let cache: PricingCache | undefined
        const data = await client.catalog(undefined, (entry) => {
          cache = entry
        })
        if (request !== revision.current) return
        const json = JSON.stringify(data)
        if (containsSecret(json) || redactCredentials(json) !== json)
          throw new Error('目录包含敏感字段')
        if (cache && !containsSecret(JSON.stringify(cache)))
          savePreference('astelume.catalog.v2', { url: settings.baseUrl, data: cache })
        setCachedCatalog(false)
        setCatalog(data)
        // Expired prices stay unusable. Remember only the version for background refresh notices.
        const previousVersion = pricingVersion.current ?? previous?.pricingVersion
        pricingVersion.current = data.pricingVersion
        if (data.pricingVersion && previousVersion && data.pricingVersion !== previousVersion)
          notify('定价版本已更新，已重新计算分组报价')
        else if (manual)
          notify(
            data.groups?.length || data.models.some((m) => m.quotes.length)
              ? '模型目录与分组报价已更新'
              : '模型目录已更新，暂无可用报价',
          )
      } catch {
        if (request !== revision.current) return
        const cached = checkedCache()
        if (cached) {
          setCachedCatalog(true)
          setCatalog(cached)
          if (manual) notify('连接失败，显示有效期内的本地缓存')
        } else {
          setCachedCatalog(false)
          setCatalog(sampleCatalog)
          if (manual) notify('暂时无法获取目录，显示本地演示')
        }
      } finally {
        if (request === revision.current) setRefreshing(false)
      }
    },
    [client, notify, settings.baseUrl, selected],
  )
  useEffect(() => {
    setHealth(unknown)
    setCachedCatalog(false)
    setRefreshing(false)
    pricingVersion.current = undefined
    setCatalog(sampleCatalog)
    return () => {
      revision.current++
    }
  }, [client, loading, demo])
  // Catalogue access and inference are independent. The default gateway's
  // catalog() only issues two credential-free reads and has no fallback API.
  // No visibility polling or service-health probe for anonymous visitors.
  useEffect(() => {
    if (loading || !publicVisitor) return
    let mounted = true
    queueMicrotask(() => {
      if (mounted) void refresh(false)
    })
    return () => {
      mounted = false
    }
  }, [loading, publicVisitor, refresh])
  useEffect(() => {
    if (!demand || loading || (demo && !account && !settings.token) || selected) return
    let active = true
    const refreshVisible = () => {
      if (!active || document.visibilityState === 'hidden') return
      void client
        .health()
        .then((result) => {
          if (active) setHealth(result)
        })
        .catch(() => {
          if (active) setHealth(unknown)
        })
      void refresh(false)
    }
    // Defer one microtask so the StrictMode probe does not initiate duplicate requests.
    queueMicrotask(refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [client, loading, demo, !!account, demand, refresh, selected])
  useEffect(() => {
    if (catalog.source !== 'live') return
    const until = Math.min(
      ...[catalog.validUntil, catalog.quotesUntil]
        .map((t) => Date.parse(t ?? ''))
        .filter(Number.isFinite),
    )
    if (!Number.isFinite(until)) return
    const expire = window.setTimeout(
      () => {
        if (catalog.validUntil && Date.parse(catalog.validUntil) <= Date.now()) {
          if (
            demand &&
            !selected &&
            (!demo || account || settings.token) &&
            document.visibilityState !== 'hidden'
          )
            void refresh(false)
          else setCatalog(sampleCatalog)
        } else if (catalog.quotesUntil && Date.parse(catalog.quotesUntil) <= Date.now())
          setCatalog({
            ...catalog,
            quotesUntil: undefined,
            models: catalog.models.map((m) => ({ ...m, quotes: [] })),
          })
      },
      Math.min(2147483647, Math.max(0, until - Date.now() + 5)),
    )
    return () => window.clearTimeout(expire)
  }, [catalog, refresh, demand, selected, demo, account, settings.token])
  function toggleDemo(next: boolean) {
    if (selected) return
    if (account) {
      if (next || hasKey) setSessionDemo(next)
      return
    }
    if (!next && !settings.apiKey) return
    setDemo(next)
    savePreference('astelume.demo.enabled', next)
    if (next) {
      revision.current++
      setRefreshing(false)
    }
  }
  async function save(next: GatewaySettings) {
    const values = validateProfile(next)
    if (selected || (adapter.transport.supportsSession && values.baseUrl !== DEFAULT_GATEWAY))
      throw new Error('网关已锁定，请单独添加额外配置')
    if (![values.apiKey, values.token].every((key) => acceptsCredential(values.baseUrl, key)))
      throw new Error('更换网关需重新提供此站点的凭据')
    if (Object.values(values).some(sync.containsSecret)) throw new Error('网关会话凭据不能保存')
    // One vault transaction binds the endpoint, inference key and management identity.
    // A rejected OS or IndexedDB write cannot leave a mixed profile behind.
    if (!values.apiKey && !values.token && values.baseUrl === DEFAULT_GATEWAY)
      await secureStore.deleteSecret(profileName)
    else await secureStore.setSecret(profileName, JSON.stringify(values))
    generation.current++
    select('saved')
    setSettings(values)
    const nextDemo = !values.apiKey || (manualDemo && settings.apiKey === values.apiKey)
    setDemo(nextDemo)
    savePreference('astelume.demo.enabled', nextDemo)
    // Other main windows re-read the vault. This signal carries no profile data.
    if (secureStore.protection !== 'memory') savePreference(syncKey, crypto.randomUUID())
    notify(
      secureStore.protection === 'memory' ? '已保存到当前会话，关闭后密钥将清除' : '网关设置已保存',
    )
  }
  function switchProfile(id: string) {
    if (
      id === profileId ||
      (!['primary', 'saved'].includes(id) && !extras.some((e) => e.id === id))
    )
      return
    generation.current++
    revision.current++
    select(id)
    setCatalog(sampleCatalog)
    setHealth(unknown)
  }
  async function addProfile(input: Omit<ExtraProfile, 'id'>) {
    if (
      Object.values(input)
        .flat()
        .some((value) => typeof value === 'string' && credentialInMetadata(value, containsSecret))
    )
      throw new Error('请为此配置提供独立密钥，不能复用其他网关凭据')
    const saved = await saveExtra(secureStore, { ...input, id: crypto.randomUUID() })
    setExtras((old) => [...old, saved])
    generation.current++
    revision.current++
    select(saved.id)
  }
  async function removeProfile(id: string) {
    await deleteExtra(secureStore, id)
    if (id === profileId) switchProfile('primary')
    setExtras((old) => old.filter((p) => p.id !== id))
  }
  async function replaceProfileKey(apiKey: string) {
    if (!selected || !acceptsCredential(selected.baseUrl, apiKey.trim()))
      throw new Error('请使用此网关的独立密钥')
    const next = await replaceExtraKey(secureStore, selected, apiKey)
    generation.current++
    revision.current++
    setExtras((old) => old.map((p) => (p.id === next.id ? next : p)))
    notify('独立网关密钥已更新')
  }
  return {
    ...sync,
    profileId,
    custom: !!selected,
    profileName: selected?.name ?? (profileId === 'primary' ? 'Astelume' : '手动网关'),
    profiles: [
      { id: 'primary', name: 'Astelume', baseUrl: DEFAULT_GATEWAY },
      ...(manual.baseUrl === DEFAULT_GATEWAY
        ? []
        : [{ id: 'saved', name: '手动网关', baseUrl: manual.baseUrl }]),
      ...extras.map(({ id, name, baseUrl }) => ({ id, name, baseUrl })),
    ],
    switchProfile,
    addProfile,
    removeProfile,
    replaceProfileKey,
    customDetails: selected && {
      protocol: selected.protocol,
      models: selected.models,
      vision: selected.vision,
      authorized: !!selected.apiKey,
    },
    probeCustom: () => {
      if (!selected || generation.current !== epoch) throw new Error('网关档案已变更')
      return adapter.gatewayProbe(selected.baseUrl, selected.apiKey || undefined)
    },
    historyScope: selected ? 'profile:' + selected.id : settings.baseUrl,
    containsSessionSecret: sync.containsSecret,
    hasCredential: containsSecret,
    acceptsCredential,
    containsSecret: (value: string) => containsSecret(value) || redactCredentials(value) !== value,
    redact: (value: string) => {
      let text = sync.redact(value)
      for (const key of privateKeys)
        if (key.length >= 6) text = text.replaceAll(key, '[已隐藏凭据]')
      return redactCredentials(text)
    },
    taskGateway,
    hasKey,
    publicVisitor,
    sessionModels,
    client,
    settings,
    loading,
    demo,
    toggleDemo,
    save,
    health: serviceHealth(health),
    catalog: profileCatalog ?? catalog,
    // Demo prices must never become the routing policy of a live credential.
    routingCatalog:
      profileCatalog ??
      (catalog.source === 'live' || (!account && !settings.token && !settings.apiKey)
        ? catalog
        : noDirectory),
    invalidateCatalog: () => {
      // An earlier directory request must not repopulate storage during a forced reload.
      revision.current++
      setRefreshing(false)
      setCachedCatalog(false)
    },
    cachedCatalog: !selected && cachedCatalog,
    refresh,
    refreshing,
  }
}

export type Gateway = ReturnType<typeof useGateway>
