import { useEffect, useState, useSyncExternalStore } from 'react'
import { ChevronDown, Ellipsis, Network, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { AstelumePrismLogo, LiquidGlassSurface, ModalDrawer } from '@astelume/ui-kit'
import { readPreference, savePreference } from './appearance'
import { pages, sections, type Page, type PageEntry } from './routes'
import { useShell } from './context'
import { EcosystemSwitcher } from './GatewayActions'
import './navigation.css'

const desktopDock: Partial<Record<Page, string>> = {
  workbench: '对话',
  network: '网络',
  remote: '远控',
  keys: '资产',
}
function subscribe(onChange: () => void) {
  const mq = window.matchMedia?.('(max-width: 1023px)')
  mq?.addEventListener?.('change', onChange)
  return () => mq?.removeEventListener?.('change', onChange)
}
export function Navigation({
  page,
  focus,
  toggleFocus,
  openCommand,
}: {
  page: Page
  focus: boolean
  toggleFocus: () => void
  openCommand: () => void
}) {
  const { navigate, adapter } = useShell()
  const web = adapter.runtime !== 'tauri-desktop'
  const dock: Partial<Record<Page, string>> = web
    ? { workbench: '对话', models: '模型广场', studio: '多模态', keys: '资产' }
    : desktopDock
  const mobile = useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.('(max-width: 1023px)').matches ?? false,
    () => false,
  )
  const [collapsed, setCompact] = useState(() => readPreference('astelume.sidebar.compact', false))
  const workbench = page === 'workbench'
  const compact = workbench || collapsed
  const folded = workbench ? focus : compact
  const [closed, setClosed] = useState<string[]>(() => {
    const v = readPreference('astelume.sidebar.groups', web ? ['网络与远控'] : [])
    return Array.isArray(v) ? v : []
  })
  const [dialog, setDialog] = useState<'more' | null>(null)
  useEffect(() => {
    function listener(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault()
        if (!document.querySelector('dialog[open]')) openCommand()
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [openCommand])
  function go(id: Page) {
    setDialog(null)
    navigate(id)
  }
  function entry(item: PageEntry, mode: 'side' | 'dock' | 'palette') {
    const exclusive = web && ['network', 'remote', 'mcp'].includes(item.id)
    const exclusiveLabel = exclusive ? (item.id === 'mcp' ? '本机·' : '') + '桌面版专属' : ''
    const Icon = item.icon
    const label = mode === 'dock' ? (dock[item.id] ?? item.label) : item.label
    return (
      <button
        key={item.id}
        type="button"
        data-tooltip={
          item.title +
          (exclusive ? (item.id === 'mcp' ? ' · 本机 MCP 桌面版专属' : ' · 桌面版专属') : '')
        }
        aria-label={[
          item.title.includes(label) ? item.title : label + ' · ' + item.title,
          exclusiveLabel,
        ]
          .filter(Boolean)
          .join(' ')}
        className={'nav-entry ' + (mode === 'palette' ? 'option-' : 'nav-') + item.id}
        aria-current={page === item.id ? 'page' : undefined}
        onClick={() => go(item.id)}
      >
        <Icon size={mode === 'dock' ? 20 : 17} />
        <span>{label}</span>
        {exclusive && <small className="desktop-only">{exclusiveLabel}</small>}
      </button>
    )
  }
  return (
    <>
      <LiquidGlassSurface
        className={'nav-rail ' + (mobile ? 'mobile-dock' : compact ? 'compact' : 'expanded')}
      >
        {!mobile && (
          <>
            <div className="rail-brand">
              <AstelumePrismLogo label="Astelume" size={36} />
              <span className="wordmark">Astelume</span>
              <button
                type="button"
                aria-label={folded ? '展开导航' : '收起导航'}
                data-tooltip={workbench ? (focus ? '展开会话侧栏' : '专注模式') : undefined}
                onClick={() => {
                  if (workbench) return toggleFocus()
                  setCompact(!compact)
                  savePreference('astelume.sidebar.compact', !compact)
                }}
              >
                {folded ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
              </button>
            </div>
            <button
              type="button"
              className="palette-trigger"
              aria-label="查找模块 Ctrl K · 命令面板"
              data-tooltip="命令面板 Ctrl+K"
              onClick={openCommand}
            >
              <Search size={16} />
              <span>查找模块</span>
              <kbd>Ctrl K</kbd>
            </button>
          </>
        )}
        <nav aria-label="主导航">
          {mobile ? (
            <>
              {Object.keys(dock).map((id) =>
                entry(
                  pages.find((p) => p.id === id)!,
                  'dock',
                ),
              )}
              <button
                type="button"
                aria-label="更多"
                className={'nav-entry ' + (!dock[page] ? 'selected' : '')}
                onClick={() => setDialog('more')}
              >
                <Ellipsis size={20} />
                <span>更多</span>
              </button>
            </>
          ) : (
            sections.map((group, i) => {
              const desktopOnly = web && group.name === '网络与远控'
              const open = (compact && !desktopOnly) || !closed.includes(group.name)
              return (
                <section key={group.name}>
                  {(!compact || desktopOnly) && (
                    <button
                      type="button"
                      className="group-toggle"
                      aria-label={group.name}
                      data-tooltip={desktopOnly ? '网络与远控 · 桌面版专属' : undefined}
                      aria-expanded={open}
                      aria-controls={'group-' + i}
                      onClick={() => {
                        const next = open
                          ? [...closed, group.name]
                          : closed.filter((k) => k !== group.name)
                        setClosed(next)
                        savePreference('astelume.sidebar.groups', next)
                      }}
                    >
                      {compact ? <Network size={16} /> : group.name}
                      <ChevronDown size={compact ? 11 : 14} />
                    </button>
                  )}
                  <div hidden={!open} id={'group-' + i}>
                    {group.items.map((item) => entry(item, 'side'))}
                  </div>
                </section>
              )
            })
          )}
        </nav>
        {!mobile && <EcosystemSwitcher compact={compact} />}
      </LiquidGlassSurface>
      {dialog && (
        <ModalDrawer title="更多模块" mode="drawer" onClose={() => setDialog(null)}>
          <div className="route-options">
            <EcosystemSwitcher />
            <button
              type="button"
              className="nav-entry"
              onClick={() => {
                setDialog(null)
                openCommand()
              }}
            >
              <Search size={17} />
              命令面板
            </button>
            {sections.map((g) => {
              const items = g.items.filter((i) => !dock[i.id])
              if (web && g.name === '网络与远控')
                return (
                  <details key={g.name} className="mobile-native">
                    <summary>
                      {g.name}
                      <small className="desktop-only">桌面版专属</small>
                    </summary>
                    {items.map((item) => entry(item, 'palette'))}
                  </details>
                )
              return items.length ? (
                <section key={g.name}>
                  <h3>{g.name}</h3>
                  {items.map((item) => entry(item, 'palette'))}
                </section>
              ) : null
            })}
          </div>
        </ModalDrawer>
      )}
    </>
  )
}
