import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  activeToken,
  safePreferenceLabel,
  unsafeUrlPart,
  type GatewaySessionManager,
  type DedicatedKeyConfig,
  type ToolIssue,
  type ToolId,
  type SessionSnapshot,
  type Transport,
  type UserTokenSummary,
} from '@astelume/core-sdk'
import { readPreference, savePreference } from './appearance'

const channelName = 'new-api:auth-session'
const tokenPref = 'astelume.activeTokenId'
const groupPref = 'astelume.activeGroup'
const dedicatedPref = 'astelume.dedicatedTokenId'
// Read a previous installation's numeric IDs once, then isolate the preferences
// by verified account ID. Never use another login's binding to mutate a key.
const ownerPref = 'astelume.sessionPreferenceOwner'
function preference<T>(key: string, owner: number) {
  const legacy = readPreference<number | undefined>(ownerPref, undefined)
  const fromLegacy =
    legacy === undefined ? readPreference<T | undefined>(key, undefined) : undefined
  return readPreference<T | undefined>(key + '.' + owner, fromLegacy)
}
async function lockRoute<T>(run: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request('astelume.workbench.route', run)
  return run()
}

type Selection = { id?: number; group?: string; model?: string }
type HubLink = { page: 'models' | 'workbench'; model: string; group?: string }
type Session =
  | { status: 'disabled' | 'checking' | 'anonymous' | 'error' }
  | (SessionSnapshot & {
      group: string
      token?: UserTokenSummary
      model?: string
      keyError?: boolean
    })
type Controls = {
  write: (
    operation: (service: GatewaySessionManager) => Promise<SessionSnapshot>,
    activate: boolean,
  ) => Promise<void>
  select: (group: string, token?: UserTokenSummary) => Promise<void>
  refresh: () => Promise<void>
  logout: () => Promise<void>
}
function readLink(): { selection?: Selection; hub?: HubLink } {
  const url = new URL(location.href)
  const params = url.searchParams
  const hub = url.hash === '#models' || url.hash === '#chat'
  const names = hub ? ['group', 'model'] : ['tokenId', 'group', 'model']
  const present = names.some((k) => params.has(k))
  const rawId = hub ? null : params.get('tokenId')
  const validId =
    rawId !== null && /^[1-9]\d{0,15}$/.test(rawId) && Number.isSafeInteger(Number(rawId))
  const invalid =
    names.some((key) => params.getAll(key).length > 1) ||
    (rawId !== null && !validId) ||
    ['model', 'group'].some((key) => {
      const value = params.get(key)
      return value !== null && (!safePreferenceLabel(value) || unsafeUrlPart(value))
    })
  // Keep an invalid explicit selection blocked, even with a saved or dedicated key.
  const selection: Selection = invalid
    ? { id: 0 }
    : {
        id: rawId === null ? undefined : Number(rawId),
        group: params.get('group') ?? undefined,
        model: params.get('model') ?? undefined,
      }
  // The Hub has no authority to change the active credential. Only legacy
  // account links can select a token. Consume the entire Hub query, including
  // unknown fields, before loading any external UI.
  if (hub) url.search = ''
  else
    for (const [k, v] of [...params.entries()]) {
      if (names.includes(k) || unsafeUrlPart(k, 'name') || unsafeUrlPart(v)) params.delete(k)
    }
  if (unsafeUrlPart(url.hash.slice(1), 'fragment')) url.hash = ''
  if (location.href !== url.href) history.replaceState(history.state, '', url)
  if (hub)
    return selection.model
      ? {
          hub: {
            page: url.hash === '#models' ? 'models' : 'workbench',
            model: selection.model,
            group: selection.group,
          },
        }
      : {}
  return present ? { selection } : {}
}

export function useSession(transport: Transport, enabled: boolean, notify: (text: string) => void) {
  const [state, setState] = useState<Session>({ status: 'disabled' })
  const [generation, setGeneration] = useState(0)
  const [billingRevision, refreshBilling] = useState(0)
  const [redeeming, setRedeeming] = useState<GatewaySessionManager>()
  const [pending, setPending] = useState(false)
  const [demo, setDemo] = useState(false)
  const controls = useRef<Controls>(undefined)
  const link = useRef<Selection>(undefined)
  const [hubLink, setHubLink] = useState<HubLink>()
  const manager = useRef<GatewaySessionManager>(undefined)
  const [serviceModule, setServiceModule] = useState<typeof import('./sessionManager')>()
  const signedOut = useRef(false)
  const channel = useRef<BroadcastChannel>(undefined)
  useLayoutEffect(() => {
    function consume(initial = false) {
      const clean = readLink()
      if (!transport.supportsSession) return
      if (initial) link.current ??= clean.selection
      if (clean.hub) setHubLink(clean.hub)
    }
    consume(true)
    const onLocation = () => consume()
    window.addEventListener('popstate', onLocation)
    window.addEventListener('hashchange', onLocation)
    return () => {
      window.removeEventListener('popstate', onLocation)
      window.removeEventListener('hashchange', onLocation)
    }
  }, [transport])
  // Keep the sign-out signal alive across profile switches. An independent gateway
  // has no account manager, and must not trigger a first-party credential refresh.
  useEffect(() => {
    if (!transport.supportsSession) return
    function sessionEvent(event: unknown) {
      if (event && typeof event === 'object' && 'kind' in event) {
        if (event.kind === 'signed_out') {
          signedOut.current = true
          link.current = undefined
        } else if (event.kind === 'authenticated') signedOut.current = false
      }
      manager.current?.handleSessionEvent(event)
    }
    try {
      channel.current = new BroadcastChannel(channelName)
      channel.current.onmessage = (event) => sessionEvent(event.data)
    } catch {
      /* Storage events also work when BroadcastChannel is unavailable. */
    }
    function storage(event: StorageEvent) {
      if (event.key !== channelName + ':event' || !event.newValue) return
      try {
        sessionEvent(JSON.parse(event.newValue))
      } catch {
        /* unrelated data */
      }
    }
    window.addEventListener('storage', storage)
    return () => {
      channel.current?.close()
      channel.current = undefined
      window.removeEventListener('storage', storage)
    }
  }, [transport])
  useEffect(() => {
    if (!enabled) {
      setState({ status: 'disabled' })
      return
    }
    if (!serviceModule) {
      let active = true
      setState({ status: 'checking' })
      void import('./sessionManager').then(
        (module) => {
          if (active) setServiceModule(module)
        },
        () => {
          if (active) setState({ status: 'error' })
        },
      )
      return () => {
        active = false
      }
    }
    let revision = 0
    let mounted = true
    let writing = false
    const dedicatedId = (userId: number) => preference<number>(dedicatedPref, userId)
    let snapshot: SessionSnapshot | undefined
    let choice: Selection | undefined
    const service = new serviceModule.GatewaySessionManager(
      transport,
      (resync) => {
        revision++
        writing = false
        snapshot = choice = undefined
        setRedeeming(undefined)
        setGeneration((n) => n + 1)
        setState({ status: 'anonymous' })
        setPending(false)
        setDemo(false)
        if (resync)
          queueMicrotask(() => {
            if (mounted) void refresh()
          })
      },
      lockRoute,
    )
    manager.current = service
    async function select(
      group: string,
      token?: UserTokenSummary,
      model?: string,
      requestedId?: number,
    ) {
      if (!snapshot || !mounted) return
      const ticket = ++revision
      choice = { id: token?.id ?? requestedId, group, model }
      service.selectToken(token?.id)
      const next: Session = { ...snapshot, group, token, model }
      setState(next)
      if (!service.containsSecret(group)) savePreference(groupPref + '.' + snapshot.user.id, group)
      savePreference(tokenPref + '.' + snapshot.user.id, token?.id ?? null)
      if (!token) {
        setPending(false)
        return
      }
      setPending(true)
      try {
        await service.revealTokenKey(token.id)
      } catch {
        if (ticket === revision) setState({ ...next, keyError: true })
      } finally {
        if (ticket === revision) setPending(false)
      }
    }
    async function apply(data: SessionSnapshot, activate = false) {
      snapshot = data
      const dedicated = data.tokens.find((t) => t.isDedicated)
      if (dedicated) savePreference(dedicatedPref + '.' + data.user.id, dedicated.id)
      const available = data.tokens.filter((t) => activeToken(t))
      const preferred = choice ?? link.current
      const explicit = preferred?.id ? available.find((t) => t.id === preferred.id) : undefined
      const primary = dedicated && activeToken(dedicated) ? dedicated : undefined
      // An explicit choice wins for this visit. Never fall through to another business key.
      const savedId = preference<number>(tokenPref, data.user.id)
      const savedGroup = preference<string>(groupPref, data.user.id)
      if (!readPreference(ownerPref, 0)) savePreference(ownerPref, data.user.id)
      let token = primary
      if (!activate) {
        // A window awaiting activation can pick up another window's new dedicated
        // key. An expired or revoked explicit selection stays blocked on refresh.
        if (preferred?.id !== undefined) token = explicit
        else if (!choice) token ??= available.find((t) => t.id === savedId)
      }
      const group =
        (token?.isDedicated &&
        preferred?.group &&
        (preferred.group === 'auto' || data.groups.some((g) => g.name === preferred.group))
          ? preferred.group
          : token?.group) ??
        data.groups.find((g) => g.name === (preferred?.group ?? savedGroup))?.name ??
        data.groups.find((g) => g.name === data.user.group)?.name ??
        data.groups[0]?.name ??
        data.user.group
      link.current = undefined
      if (activate) setDemo(false)
      await select(
        group,
        token,
        data.models.find((m) => m === preferred?.model),
        activate ? undefined : preferred?.id,
      )
    }
    const write: Controls['write'] = async (operation, activate) => {
      if (writing || !mounted || !snapshot) throw new Error()
      writing = true
      const ticket = ++revision
      setPending(true)
      try {
        const data = await lockRoute(async () => {
          if (ticket !== revision || !mounted) throw new Error()
          const result = await operation(service)
          if (ticket !== revision || !mounted) throw new Error()
          savePreference(
            dedicatedPref + '.' + result.user.id,
            result.tokens.find((t) => t.isDedicated)?.id ?? null,
          )
          return result
        })
        if (ticket !== revision) throw new Error()
        await apply(data, activate)
      } catch {
        if (ticket === revision) {
          setPending(false)
          if (choice?.id && !service.currentKey(choice.id)) {
            service.selectToken()
            setState({ status: 'error' })
          }
        }
        throw new Error('请先刷新核对密钥状态')
      } finally {
        writing = false
      }
    }
    async function refresh(manual = false) {
      if (writing) return
      const ticket = ++revision
      setPending(true)
      try {
        const data = await service.syncAccount(dedicatedId)
        if (!data || ticket !== revision) return
        await apply(data)
      } catch {
        if (ticket !== revision) return
        if (!snapshot) setState({ status: 'error' })
        else if (manual) notify('账号刷新失败，暂时显示上次同步的数据')
      } finally {
        if (ticket === revision) setPending(false)
      }
    }
    controls.current = {
      select: async (...args) => {
        if (!writing) await select(...args)
      },
      write,
      refresh: () => refresh(true),
      logout: async () => {
        if (!mounted || !snapshot || signedOut.current) return
        signedOut.current = true
        link.current = undefined
        const response = service.logout()
        const event = { kind: 'signed_out' }
        try {
          if (!channel.current) throw new Error()
          channel.current.postMessage(event)
        } catch {
          // Older browsers can still signal peers without persisting any account data.
          try {
            localStorage.setItem(channelName + ':event', JSON.stringify(event))
            localStorage.removeItem(channelName + ':event')
          } catch {
            notify('无法通知其他标签页，请关闭其他工作台窗口')
          }
        }
        try {
          await response
          notify('已退出登录')
        } catch {
          notify('工作台已退出，未能确认中转站会话已注销。请前往中转站核对。')
        }
      },
    }
    if (signedOut.current) service.handleSessionEvent({ kind: 'signed_out' })
    else setState({ status: 'checking' })
    setDemo(false)
    queueMicrotask(() => {
      if (mounted && !signedOut.current) void refresh()
    })
    function visible() {
      if (!signedOut.current && document.visibilityState === 'visible') void refresh()
    }
    const poll = window.setInterval(() => {
      if (snapshot) visible()
    }, 60000)
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted = false
      revision++
      service.clear()
      controls.current = manager.current = undefined
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [transport, enabled, notify, serviceModule])
  const session: Session = enabled ? state : { status: 'disabled' }
  const account = session.status === 'authenticated' ? session : undefined
  const id = account?.token?.id
  const dedicated = account?.tokens.find((t) => t.isDedicated)
  const write: Controls['write'] = (operation, activate) => {
    if (!controls.current || !account || pending) return Promise.reject(new Error())
    return controls.current.write(operation, activate)
  }
  const service = manager.current
  const billing = useMemo(
    () =>
      service && account?.user.id
        ? {
            usageWeek: service.usageWeek.bind(service),
            usageLogs: service.usageLogs.bind(service),
            async redeem(code: string) {
              // Navigation may unmount the form while the gateway is applying credit.
              // Keep the one-shot request and the balance refresh at session scope.
              const request = service.redeem(code)
              code = ''
              setRedeeming(service)
              try {
                const credited = await request
                if (manager.current !== service) throw new Error('会话已变更')
                refreshBilling((n) => n + 1)
                void controls.current?.refresh()
                return credited
              } finally {
                setRedeeming((current) => (current === service ? undefined : current))
              }
            },
          }
        : undefined,
    [service, account?.user.id, generation],
  )
  const sessionKey = useMemo(
    () => (service && id ? service.keyReader(id) : undefined),
    [service, id, generation],
  )
  const dispatch = useMemo(
    () => (service && id ? service.dispatcher(id) : undefined),
    [service, id, generation],
  )
  return {
    session,
    hubLink,
    clearHubLink: () => setHubLink(undefined),
    billing,
    billingRevision,
    redeeming: !!service && redeeming === service,
    account,
    dedicated,
    createToolToken: (config: ToolIssue) => write((s) => s.createToolToken(config), false),
    issuedTool: (tool: ToolId) => (account ? service?.issuedTool(tool) : undefined),
    createDedicatedToken: (config: DedicatedKeyConfig) =>
      write((s) => s.createDedicatedToken(config), true),
    updateDedicatedToken: (id: number, config: DedicatedKeyConfig) =>
      write((s) => s.updateDedicatedToken(id, config), false),
    toggleDedicatedToken: (id: number, enabled: boolean) =>
      write((s) => s.toggleDedicatedToken(id, enabled), enabled),
    revokeDedicatedToken: (id: number) => write((s) => s.revokeDedicatedToken(id), false),
    sessionKey,
    dispatch,
    sessionPending: enabled && pending,
    sessionDemo: demo,
    setSessionDemo: setDemo,
    containsSecret: (value: string) => service?.containsSecret(value) ?? false,
    redact: (value: string) => service?.redact(value) ?? value,
    refreshSession: () => controls.current?.refresh(),
    logout: () => controls.current?.logout(),
    selectToken: (id: number) => {
      const token = account?.tokens.find((t) => t.id === id && activeToken(t))
      if (!token) return
      setDemo(false)
      return controls.current?.select(token.group, token)
    },
  }
}
