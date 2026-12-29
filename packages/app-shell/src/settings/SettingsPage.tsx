import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { ChevronRight, Download, Search, X } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { useShell } from '../context'
import { PageHeading, SectionTitle } from '../shared'
import { AppearancePanel } from './AppearancePanel'
import { useGatewayEditor } from './useGatewayEditor'
import { OptionalPanel } from '../OptionalPanel'
import { filterSettings, sections, type SettingsItem, type SettingsSection } from './settingsIndex'
import './settings.css'

const narrow = () => window.matchMedia?.('(width < 900px)')
const PersonalPanel = lazy(() =>
  import('./PersonalPanel').then((m) => ({ default: m.PersonalPanel })),
)
const ConnectionPanel = lazy(() =>
  import('./GatewayPanel').then((m) => ({ default: m.ConnectionPanel })),
)
const GatewayPanel = lazy(() => import('./GatewayPanel').then((m) => ({ default: m.GatewayPanel })))
const DataPanel = lazy(() => import('./DataPanel').then((m) => ({ default: m.DataPanel })))
const RendererCache = lazy(() => import('./DataPanel').then((m) => ({ default: m.RendererCache })))
const DesktopPanel = lazy(() => import('./DesktopPanel').then((m) => ({ default: m.DesktopPanel })))
const SystemCheck = lazy(() => import('./SystemCheck').then((m) => ({ default: m.SystemCheck })))
function subscribe(changed: () => void) {
  const mq = narrow()
  mq?.addEventListener?.('change', changed)
  return () => mq?.removeEventListener?.('change', changed)
}

// Keep in-progress forms and ongoing imports alive across searches without opening
// the native bridge or downloading the archive tools on the initial appearance tab.
function Group({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible)
  useEffect(() => {
    if (visible) setVisited(true)
  }, [visible])
  if (!visible && !visited) return null
  return (
    <div className="settings-group stack" hidden={!visible}>
      <OptionalPanel fallback={<small role="status">正在载入设置…</small>}>
        {children}
      </OptionalPanel>
    </div>
  )
}

export function SettingsPage() {
  const { adapter, gateway, destination, clearDestination } = useShell()
  const editor = useGatewayEditor()
  const desktop = adapter.runtime === 'tauri-desktop' && !!adapter.desktop
  const [section, setSection] = useState<SettingsSection>('appearance')
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<SettingsItem>()
  const search = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const tabs = useRef<HTMLDivElement>(null)
  const mobile = useSyncExternalStore(
    subscribe,
    () => narrow()?.matches ?? false,
    () => false,
  )
  const filter = filterSettings(query, desktop, target)
  const { searching, results, row } = filter
  const visible = (id: SettingsSection) =>
    searching ? results.some((result) => result.section === id) : section === id

  function select(next: SettingsSection, item?: SettingsItem) {
    setSection(next)
    setTarget(item)
    setQuery('')
  }

  useLayoutEffect(() => {
    if (destination?.page !== 'settings') return
    if (destination.section === 'check') select('maintenance')
    else {
      select(destination.section)
      clearDestination()
    }
  }, [destination])

  useLayoutEffect(() => {
    if (!mobile) return
    function revealTab() {
      const bar = tabs.current
      const current = bar?.querySelector<HTMLElement>('[aria-selected=true]')
      if (!bar || !current) return
      // Resizing within the mobile range can hide the last category. Scroll only
      // the tab strip, leaving the reader's vertical position and active draft intact.
      const left = current.offsetLeft - 4
      const right = current.offsetLeft + current.offsetWidth + 4
      if (left < bar.scrollLeft) bar.scrollLeft = left
      else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth
    }
    revealTab()
    window.addEventListener('resize', revealTab)
    return () => window.removeEventListener('resize', revealTab)
  }, [section, mobile])

  useLayoutEffect(() => {
    const main = content.current?.closest('main')
    if (main) main.scrollTop = 0
    if (!target) return
    const focusTarget = () => {
      const item = document.getElementById('setting-' + target)
      if (!item) return false
      item.focus({ preventScroll: true })
      item.scrollIntoView?.({ block: 'center' })
      return true
    }
    if (focusTarget() || !content.current) return
    const observer = new MutationObserver(() => {
      if (focusTarget()) observer.disconnect()
    })
    observer.observe(content.current, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [section, searching, target])

  function clearSearch() {
    setQuery('')
    setTarget(undefined)
    search.current?.focus()
  }
  return (
    <div className="settings-center">
      <PageHeading title="系统设置与诊断">
        <div className="settings-search input-wrap">
          <Search size={17} />
          <input
            ref={search}
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label="搜索设置项"
            aria-controls="settings-content"
            placeholder="搜索设置项，如预算、代理"
            value={query}
            onChange={(e) => {
              setTarget(undefined)
              setQuery(e.currentTarget.value)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') clearSearch()
              if (e.key === 'Enter' && searching && results[0])
                select(results[0].section, results[0].id)
            }}
          />
          {query && (
            <OpticalButton variant="ghost" iconOnly aria-label="清空搜索" onClick={clearSearch}>
              <X size={16} />
            </OpticalButton>
          )}
        </div>
      </PageHeading>
      <div className="settings-layout">
        <div
          role="tablist"
          aria-label="设置分类"
          ref={tabs}
          aria-orientation={mobile ? 'horizontal' : 'vertical'}
          className="settings-tabs"
        >
          {sections.map(({ id, name, icon: Icon }, index) => (
            <button
              key={id}
              id={'settings-tab-' + id}
              type="button"
              role="tab"
              aria-selected={section === id}
              aria-controls="settings-content"
              tabIndex={section === id ? 0 : -1}
              onClick={() => select(id)}
              onKeyDown={(e) => {
                const key = e.key
                const next =
                  key === 'Home'
                    ? 0
                    : key === 'End'
                      ? sections.length - 1
                      : key === (mobile ? 'ArrowRight' : 'ArrowDown')
                        ? (index + 1) % sections.length
                        : key === (mobile ? 'ArrowLeft' : 'ArrowUp')
                          ? (index + sections.length - 1) % sections.length
                          : -1
                if (next === -1) return
                e.preventDefault()
                const group = sections[next]!
                select(group.id)
                document.getElementById('settings-tab-' + group.id)?.focus()
              }}
            >
              <Icon size={17} />
              <span>{name}</span>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
        <div
          id="settings-content"
          ref={content}
          className="settings-content stack"
          role={searching ? 'region' : 'tabpanel'}
          aria-label={searching ? '设置搜索结果' : undefined}
          aria-labelledby={searching ? undefined : 'settings-tab-' + section}
        >
          {searching && (
            <div className="settings-results">
              <p role="status">
                {results.length
                  ? '找到 ' + results.length + ' 项设置'
                  : '没有匹配的设置，请换个关键词。'}
              </p>
              <div className="row wrap">
                {results.map(({ id, section, name }) => (
                  <button
                    key={id}
                    type="button"
                    className="tag"
                    aria-label={'定位到' + name}
                    onClick={() => select(section, id)}
                  >
                    {name}
                    <ChevronRight size={13} />
                  </button>
                ))}
              </div>
            </div>
          )}
          <Group visible={visible('appearance')}>
            <AppearancePanel filter={filter} />
          </Group>
          <Group visible={visible('conversation')}>
            <PersonalPanel filter={filter} />
          </Group>
          <Group visible={visible('gateway')}>
            <GatewayPanel editor={editor} filter={filter} />
          </Group>
          <Group visible={visible('data')}>
            <DataPanel filter={filter} />
          </Group>
          <Group visible={visible('maintenance')}>
            <div {...row('health')}>
              <Suspense fallback={<small role="status">正在载入系统诊断…</small>}>
                <SystemCheck
                  key={[gateway.profileId, gateway.historyScope, gateway.account?.user.id].join(
                    '#',
                  )}
                />
              </Suspense>
            </div>
            <div {...row('probe')}>
              <ConnectionPanel editor={editor} />
            </div>
            <section {...row('offline')} className="panel padded stack">
              <SectionTitle title="离线渲染资源" icon={Download} />
              <RendererCache />
            </section>
            {desktop && (
              <div {...row('desktop')}>
                <Suspense>
                  <DesktopPanel />
                </Suspense>
              </div>
            )}
          </Group>
        </div>
      </div>
    </div>
  )
}
