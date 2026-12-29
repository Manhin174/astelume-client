import '@astelume/ui-kit/tokens.css'
import './shell.css'
import './motion.css'
import { OpticalTooltip, ToastQueue, useToastQueue } from '@astelume/ui-kit'
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { usePersonal } from './personal'
import { Navigation } from './Navigation'
import { OptionalPage, pages } from './routes'
import {
  DEFAULT_GATEWAY,
  isChatModel,
  modelGroups,
  safeGroup,
  type ApiKey,
  type Model,
} from '@astelume/core-sdk'
import { AsyncTaskQueue, type PlatformAdapter } from '@astelume/platform-bridge'
import { AppearanceContext, useAppearance, readPreference, savePreference } from './appearance'
import { useTaskMonitor } from './useTaskMonitor'
import { useGateway } from './gateway'
import { useLedger } from './ledger'
import { ShellContext, type Destination, type ModelTarget, type Page } from './context'
import { DeferredPanel } from './OptionalPanel'
import { Busy } from './shared'

const loadWorkbench = () => import('./workbench/Workbench')
const Workbench = lazy(() => loadWorkbench().then((m) => ({ default: m.Workbench })))
const Shortcuts = lazy(() => import('./Shortcuts').then((m) => ({ default: m.Shortcuts })))

function OfflineNotice() {
  const [offline, setOffline] = useState(() => navigator.onLine === false)
  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return offline ? (
    <span role="status" className="offline-badge">
      离线 · 正在使用本地资源
    </span>
  ) : null
}
function currentPage(): Page {
  const key = location.hash.slice(1)
  if (key === 'chat') return 'workbench'
  return pages.find((page) => page.id === key)?.id ?? 'workbench'
}

// Appearance changes update CSS variables and the few controls that read their
// values. The live conversation, directory and network state remain untouched.
function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const settings = useAppearance()
  return <AppearanceContext.Provider value={settings}>{children}</AppearanceContext.Provider>
}
export function AppShell({ adapter }: { adapter: PlatformAdapter }) {
  return (
    <AppearanceProvider>
      <Workspace adapter={adapter} />
    </AppearanceProvider>
  )
}
function Workspace({ adapter }: { adapter: PlatformAdapter }) {
  const [destination, setDestination] = useState<Destination>()
  const [palette, setPalette] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)
  const [page, setPage] = useState<Page>(currentPage)
  // An unopened chat must never boot behind the Plaza. After its first visit
  // keep it mounted so drafts, streams, keyboard commands and timers survive.
  const [visitedChat, keepChat] = useState(false)
  // Native hosts must listen for Quick Ask transfers even on other pages.
  const needsChat = page === 'workbench' || palette || !!adapter.desktop
  useEffect(() => {
    if (!needsChat || visitedChat) return
    keepChat(true)
    // Start fetching alongside local settings/IndexedDB, before mounting.
    void loadWorkbench().catch(() => undefined)
  }, [needsChat, visitedChat])
  const [focus, setFocus] = useState(() => readPreference('astelume.workbench.focus', false))
  function toggleFocus() {
    savePreference('astelume.workbench.focus', !focus)
    setFocus(!focus)
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || !(e.ctrlKey || e.metaKey)) return
      if (e.key === '/' || e.code === 'Slash') {
        e.preventDefault()
        if (shortcuts || !document.querySelector('dialog[open]')) setShortcuts(!shortcuts)
      } else if (
        page === 'workbench' &&
        e.shiftKey &&
        e.key.toLowerCase() === 'l' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        toggleFocus()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [shortcuts, focus, page])
  const { items, finish, notify } = useToastQueue()
  useEffect(() => {
    const subscription = adapter.desktop
      ?.onNotice((message) => {
        notify(message)
        window.dispatchEvent(new Event('astelume:proxy'))
      })
      .catch(() => undefined)
    return () => {
      void subscription?.then((off) => off?.())
    }
  }, [adapter, notify])
  const tasks = useMemo(() => new AsyncTaskQueue(adapter.localDb.jobs), [adapter])
  const [remoteTasks, observeRemote] = useState<{ id: string; label: string }[] | null>(null)
  const [focusTask, setFocusTask] = useState<string>()
  const gateway = useGateway(
    adapter,
    notify,
    ['workbench', 'models', 'toolbox', 'eval', 'connect', 'keys', 'studio'].includes(page),
  )
  const personal = usePersonal(gateway.containsSecret, notify)
  const monitor = useTaskMonitor(
    tasks,
    gateway.taskGateway,
    notify,
    adapter.runtime === 'tauri-desktop',
    adapter.runtime === 'web' || adapter.runtime === 'pwa',
  )
  const wallet = useLedger(adapter, gateway, notify, page === 'connect' || page === 'keys')
  const [selectedKey, setSelectedKey] = useState<ApiKey | null>(null)
  const [selectedModel, setSelectedModel] = useState<
    (ModelTarget & { peers?: ModelTarget[] }) | null
  >(null)
  const main = useRef<HTMLElement>(null)
  const copy = useCallback(
    async (value: string, label = '已复制') => {
      try {
        await adapter.shell.copyText(value)
        notify(label)
      } catch {
        notify('无法访问剪贴板，请手动复制')
      }
    },
    [adapter, notify],
  )
  useEffect(() => {
    // Do not let an out-of-target file drop navigate the WebView away from a running thread.
    function preventNavigation(event: DragEvent) {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('drop', preventNavigation)
    window.addEventListener('dragover', preventNavigation)
    return () => {
      window.removeEventListener('drop', preventNavigation)
      window.removeEventListener('dragover', preventNavigation)
    }
  }, [])
  useEffect(() => {
    const onHash = () => {
      setDestination(undefined)
      setPage(currentPage())
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
    }
  }, [])
  useEffect(() => {
    document.title = (pages.find((p) => p.id === page)?.title ?? 'Astelume') + ' · Astelume'
    if (main.current) main.current.scrollTop = 0
  }, [page])
  useEffect(() => {
    if (!focusTask || !main.current) return
    const observer = new MutationObserver(focus)
    function focus() {
      const item = document.getElementById('task-' + focusTask)
      if (!item?.getClientRects().length) return
      item.focus({ preventScroll: true })
      item.scrollIntoView({ block: 'center' })
      observer.disconnect()
      setFocusTask(undefined)
    }
    observer.observe(main.current, { subtree: true, childList: true })
    focus()
    return () => observer.disconnect()
  }, [focusTask, page])
  const navigate = useCallback((next: Page) => {
    if (currentPage() === next) return
    setDestination(undefined)
    history.pushState(null, '', '#' + next)
    setFocusTask(undefined)
    setPage(next)
    if (next !== 'workbench') setSelectedModel(null)
    if (next !== 'connect') setSelectedKey(null)
  }, [])
  useEffect(() => {
    const sync = adapter.capabilities.xboard.service?.sync
    if (!sync) return
    let active = true
    const check = () => {
      void sync
        .status()
        .then((state) => {
          if (active && state?.pending) {
            navigate('network')
            window.dispatchEvent(new Event('astelume:sync-ready'))
          }
        })
        .catch(() => undefined)
    }
    // A cold launch can precede the listener. Neither notification contains the code.
    const listener = sync.onLink(check).catch(() => undefined)
    check()
    return () => {
      active = false
      void listener.then((off) => off?.())
    }
  }, [adapter, navigate])
  useEffect(() => {
    setSelectedKey(null)
    setSelectedModel(null)
    setDestination(undefined)
  }, [gateway.profileId, gateway.account?.user.id])
  const { hubLink, catalog, session, loading, refreshing, profileId, account, sessionModels } =
    gateway
  useEffect(() => {
    if (!hubLink || loading) return
    if (
      currentPage() !== hubLink.page ||
      profileId !== 'primary' ||
      gateway.settings.baseUrl !== DEFAULT_GATEWAY
    ) {
      gateway.clearHubLink()
      return
    }
    // popstate can deliver the scrubbed intent before hashchange navigates.
    if (page !== hubLink.page) return
    // Never accept an arbitrary model ID as a custom route. Resolve once,
    // after the actual directory and the active key restrictions are known.
    if (
      session.status === 'checking' ||
      session.status === 'disabled' ||
      refreshing ||
      catalog.source !== 'live'
    )
      return
    gateway.clearHubLink()
    const model = catalog.models.find((m) => m.id === hubLink.model)
    const group = hubLink.group
    const chat = page === 'workbench'
    const sessionAccount = chat && gateway.demo ? undefined : account
    const groups = modelGroups(model, sessionAccount, chat ? sessionAccount?.token : undefined)
    if (
      !model ||
      model.deprecated ||
      gateway.containsSecret(hubLink.model + ' ' + (group ?? '')) ||
      (chat &&
        (!isChatModel(model) ||
          (sessionModels && !sessionModels.some((m) => m.id === model.id)))) ||
      (group && !groups.some((g) => g.name === group && safeGroup(g)))
    ) {
      notify('链接中的模型或分组不可用，请重新选择')
      return
    }
    if (chat) setSelectedModel({ ...model, selectedGroup: group })
    else
      setDestination({
        page: 'models',
        model: model.id,
        group: group === 'auto' ? undefined : group,
      })
  }, [
    hubLink,
    page,
    loading,
    refreshing,
    profileId,
    session.status,
    catalog,
    account,
    sessionModels,
  ])
  function connect(key?: ApiKey) {
    setSelectedKey(key ?? null)
    navigate('connect')
  }
  function tryModel(model: Model, selectedGroup?: string, peers?: ModelTarget[]) {
    if (model.source === 'demo' && !gateway.demo) gateway.toggleDemo(true)
    setSelectedModel({ ...model, selectedGroup, peers })
    navigate('workbench')
  }
  return (
    <ShellContext.Provider
      value={{
        adapter,
        tasks,
        monitor,
        personal,
        remoteTasks: remoteTasks ?? [],
        observeRemote,
        focusTask,
        openTask: (page, id) => {
          navigate(page)
          setFocusTask(id)
        },
        navigate,
        openShortcuts: () => setShortcuts(true),
        destination,
        openDestination: (next) => {
          navigate(next.page)
          setDestination(next)
        },
        clearDestination: () => setDestination(undefined),
        notify,
        copy,
        gateway,
        session: gateway.session,
        wallet,
        selectedKey,
        selectedModel,
        connect,
        tryModel,
      }}
    >
      <div className="app-shell" data-page={page} data-focus={focus}>
        <OfflineNotice />
        {shortcuts && (
          <DeferredPanel close={() => setShortcuts(false)}>
            <Shortcuts close={() => setShortcuts(false)} />
          </DeferredPanel>
        )}
        <Navigation
          openCommand={() => setPalette(true)}
          page={page}
          focus={focus}
          toggleFocus={toggleFocus}
        />
        <main ref={main} className={page === 'workbench' ? 'workbench-main' : 'content-main'}>
          {gateway.loading ? (
            <div className="pending">
              <Busy text="正在载入本地工作区" />
            </div>
          ) : (
            <>
              <section
                className="workbench-host"
                aria-label="AI 对话工作台"
                hidden={page !== 'workbench'}
              >
                {(needsChat || visitedChat) && (
                  <DeferredPanel fallback={<Busy text="正在载入对话工作台" />}>
                    <Workbench
                      key={
                        gateway.demo
                          ? 'demo'
                          : JSON.stringify([
                              gateway.profileId,
                              gateway.historyScope,
                              gateway.account?.user.id,
                            ])
                      }
                      palette={palette}
                      closePalette={() => setPalette(false)}
                      active={page === 'workbench'}
                      focus={focus}
                    />
                  </DeferredPanel>
                )}
              </section>
              {(page === 'remote' || remoteTasks !== null) && (
                <div
                  hidden={page !== 'remote'}
                  className={page === 'remote' ? 'content-page' : 'remote-cache'}
                >
                  <OptionalPage page="remote" />
                </div>
              )}
              {page !== 'workbench' && page !== 'remote' && (
                <div className="content-page" key={page}>
                  <OptionalPage page={page} />
                </div>
              )}
            </>
          )}
        </main>
        <ToastQueue items={items} finish={finish} />
        <OpticalTooltip />
      </div>
    </ShellContext.Provider>
  )
}
