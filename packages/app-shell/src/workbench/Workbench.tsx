import {
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ArrowDown,
  AudioLines,
  ArrowUpRight,
  Boxes,
  Bug,
  Columns3,
  GitBranch,
  Menu,
  PanelRightClose,
  Pencil,
  SquareCode,
  SquarePen,
  View,
} from 'lucide-react'
import { AstelumePrismLogo, ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { useShell } from '../context'
import { DeferredPanel, OptionalPanel } from '../OptionalPanel'
import { variables } from '../knowledge/templateVars'
import { BudgetNotice, SpendBar } from './Usage'
import { sessionUsage } from './sessionUsage'
import { KeyNotice, SessionBar } from '../SessionBar'
import { Busy, GatewayHealth } from '../shared'
import { useConversations, type Chat, type Mode } from './useConversations'
import { HistoryPanel, Rename } from './HistoryPanel'
import { useNextMessage } from './queue'
import { Threads } from './Threads'
import { Composer, actions, emptyDraft, type ComposeAction, type Draft } from './Composer'
import type { CanvasDraft } from './ArtifactPane'
import type { SnapshotBook } from './snapshots'
import { createArtifactReader, type Artifact } from './artifacts'
import { useTranscriptTools } from './TranscriptTools'
import { useMobile } from './useMobile'
import { useCompanion } from './Companion'
import './workbench.css'
import './pro.css'

const WorkspaceDiffDrawer = lazy(() => import('./WorkspaceDiffDrawer'))
const VoiceConversation = lazy(() => import('./VoiceConversation'))
const Orchestrator = lazy(() => import('./Orchestrator'))
const BranchTree = lazy(() => import('./BranchTree'))
const Transcript = lazy(() => import('./Message').then((m) => ({ default: m.Transcript })))
const PromptFields = lazy(() =>
  import('../knowledge/PromptFields').then((m) => ({ default: m.PromptFields })),
)
const LibrarySearch = lazy(() => import('./LibrarySearch'))
const ArenaRoster = lazy(() => import('./LiveArena').then((m) => ({ default: m.ArenaRoster })))
const Inspector = lazy(() => import('./Panels').then((m) => ({ default: m.Inspector })))
const CommandPalette = lazy(() =>
  import('./CommandPalette').then((m) => ({ default: m.CommandPalette })),
)
const ArtifactPane = lazy(() => import('./ArtifactPane').then((m) => ({ default: m.ArtifactPane })))
const Collaboration = lazy(() => import('./Panels').then((m) => ({ default: m.Collaboration })))

function subscribe(listener: () => void) {
  const mq = window.matchMedia?.('(max-width: 1023px)')
  mq?.addEventListener?.('change', listener)
  return () => mq?.removeEventListener?.('change', listener)
}
function Welcome({ fill }: { fill: (action: ComposeAction) => void }) {
  const icons = [Boxes, SquareCode, Columns3, Bug]
  const details = [
    '梳理依赖，画出关键路径',
    '生成可交互的页面',
    '并排验证不同解法',
    '从日志定位根因',
  ]
  return (
    <div className="welcome">
      <div className="prism-mark">
        <AstelumePrismLogo size={84} />
      </div>
      <h1>你好，今天想探索什么？</h1>
      <p>
        选择一个起点，或输入 <kbd>/</kbd> 调用常用指令。
      </p>
      <div className="starter-grid" role="group" aria-label="新对话场景">
        {actions.slice(0, 4).map((action, i) => {
          const Icon = icons[i]!
          return (
            <button type="button" key={action.id} onClick={() => fill(action)}>
              <span className="scene-icon">
                <Icon size={19} />
              </span>
              <strong>{action.title}</strong>
              <small>{details[i]}</small>
              <ArrowUpRight size={14} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

type Pane = 'parameters' | 'collaboration' | { artifact: string; view?: 'edit' | 'preview' }
function SplitPane({
  title,
  children,
  close,
  mobile,
  full,
  toggle,
  resize,
  width,
}: {
  title: string
  children: ReactNode
  close: () => void
  mobile: boolean
  full: boolean
  toggle: () => void
  resize: (n: number) => void
  width: number
}) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (mobile || full) return
    const last = document.activeElement
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true })
    }
  }, [mobile, full])
  if (mobile || full)
    return (
      <ModalDrawer title={title} onClose={close}>
        <div className={'split-inner ' + (full ? 'expanded-pane' : '')}>{children}</div>
      </ModalDrawer>
    )
  return (
    <aside
      className="split-pane"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      <div
        className="split-handle"
        role="separator"
        tabIndex={0}
        aria-label="调整分屏宽度"
        aria-orientation="vertical"
        aria-valuemin={30}
        aria-valuemax={65}
        aria-valuenow={width}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            resize(width + (e.key === 'ArrowLeft' ? 3 : -3))
          }
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const box = e.currentTarget.closest('.workbench')!.getBoundingClientRect()
          resize(Math.round(((box.right - e.clientX) / box.width) * 100))
        }}
      />
      <header className="spread">
        <h2>{title}</h2>
        <div className="row">
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="切换分屏比例"
            title="切换分屏比例"
            onClick={toggle}
          >
            <View size={17} />
          </OpticalButton>
          <button
            ref={closeButton}
            className="opt-button opt-icon opt-ghost"
            type="button"
            aria-label="关闭分屏"
            onClick={close}
          >
            <PanelRightClose size={18} />
          </button>
        </div>
      </header>
      <div className="split-inner">{children}</div>
    </aside>
  )
}

type WorkbenchProps = {
  active: boolean
  focus: boolean
  palette: boolean
  closePalette: () => void
}

// Keep drafts below the conversation owner. Typing can reuse the same chat
// object, so the history list and transcript can skip the whole render.
export function Workbench(props: WorkbenchProps) {
  const chat = useConversations(props.active)
  return <WorkbenchView {...props} chat={chat} />
}

function PlainTranscript({
  messages,
  start,
}: {
  messages: Chat['current']['messages']
  start: number
}) {
  return messages.slice(start).map(
    (m) =>
      m.role !== 'system' && (
        <div key={m.id} data-message-id={m.id} className="stream-text">
          {m.content}
        </div>
      ),
  )
}

function WorkbenchView({
  active,
  focus,
  palette,
  closePalette,
  chat,
}: WorkbenchProps & { chat: Chat }) {
  const { adapter, gateway, destination, clearDestination } = useShell()
  const queue = useNextMessage(chat, active)
  const { current, busy } = chat
  const usage = useMemo(
    () => sessionUsage(current.messages, chat.price, chat.metrics.today, chat.metrics.monthly),
    [current.messages, chat.price, chat.metrics.today, chat.metrics.monthly],
  )
  const [studio, setStudio] = useState<'branches' | 'research' | 'voice'>()
  const closeStudio = () => setStudio(undefined)
  useEffect(closeStudio, [active, current.id])
  const [library, setLibrary] = useState<{ query: string; advanced?: boolean }>()
  const [drawer, setDrawer] = useState(false)
  const openSearch = useCallback(
    (query = '', advanced = false) => {
      setDrawer(false)
      closePalette()
      setLibrary({ query, advanced })
    },
    [closePalette],
  )
  useEffect(() => {
    function search(e: KeyboardEvent) {
      if (
        !e.isComposing &&
        !e.altKey &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === 'f' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        openSearch()
      }
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [openSearch])
  useMobile(active, drawer, setDrawer)
  const [renaming, setRenaming] = useState(false)
  const [account, setAccount] = useState<'account' | 'custom' | null>(null)
  const [pane, setPane] = useState<Pane | null>(null)
  const [width, setWidth] = useState(34)
  const [full, setFull] = useState(false)
  const [template, setTemplate] = useState<ComposeAction>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draft = drafts[current.id] ?? emptyDraft
  const update = (draft: Draft) => setDrafts((old) => ({ ...old, [current.id]: draft }))
  const [pinned, setPinned] = useState(true)
  const settledTurn = useRef<string | undefined>(undefined)
  const followingArena = useRef(false)
  function stopFollowingArena() {
    followingArena.current = false
  }
  const field = useRef<HTMLTextAreaElement>(null)
  useCompanion(draft, update, () => {
    setDrawer(false)
    close()
    field.current?.focus()
  })
  const canvas = useRef<HTMLDivElement>(null)
  const timeline = useTranscriptTools(current, active, canvas, () => setPinned(false))
  const mobile = useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.('(max-width: 1023px)').matches ?? false,
    () => false,
  )
  const readArtifacts = useMemo(createArtifactReader, [current.id])
  const items = useMemo(() => readArtifacts(current.messages), [readArtifacts, current.messages])
  // A change of presentation (split / fullscreen / phone) remounts the pane.
  // Keep only unsaved edits for this conversation, in memory.
  const canvasDrafts = useMemo(() => new Map<string, CanvasDraft>(), [current.id])
  const snapshots = useMemo<SnapshotBook>(
    () => new Map(),
    [gateway.profileId, gateway.account?.user.id],
  )
  const item =
    pane && typeof pane === 'object' ? items.find((a) => a.id === pane.artifact) : undefined
  const open = useMemo(
    () => (a: Artifact, view?: 'edit' | 'preview') => {
      setPane({ artifact: a.id, view })
      setWidth(46)
    },
    [],
  )
  function close() {
    setPane(null)
    setFull(false)
  }
  function bottom() {
    if (timeline.target) timeline.release()
    const el = canvas.current
    if (el) el.scrollTop = el.scrollHeight
    setPinned(true)
  }
  useEffect(() => {
    if (!active) {
      setDrawer(false)
      setAccount(null)
      setRenaming(false)
      close()
    }
  }, [active])
  useEffect(() => {
    setDrafts({})
    setAccount(null)
  }, [current.source, current.gateway, gateway.account?.user.id])
  useEffect(() => {
    setRenaming(false)
    setTemplate(undefined)
    close()
    stopFollowingArena()
    settledTurn.current = undefined
    if (timeline.target) return
    setPinned(true)
    if (canvas.current) canvas.current.scrollTop = canvas.current.scrollHeight
  }, [current.id])
  useEffect(() => {
    if (!active || !current.comparison || timeline.target) stopFollowingArena()
    if (!pinned || !active || timeline.target || !current.messages.length) return
    const tail = current.messages.at(-1)!
    // Once the comparison settles, show the responses from their first line.
    // A subsequent manual scroll to the bottom must stay there.
    if (!busy && current.comparison && tail.comparisonId && !tail.judge) {
      const root = canvas.current
      if (!root || settledTurn.current === tail.comparisonId) return
      // Never consume the scroll request on a plain-text Suspense fallback.
      // Wait only for the actual final turn, including on a cold/slow import.
      const settle = () => {
        const turn = root.querySelector<HTMLElement>('.arena-turn[data-arena-id]:last-child')
        if (!turn || turn.dataset.arenaId !== tail.comparisonId) return false
        settledTurn.current = tail.comparisonId
        stopFollowingArena()
        turn.scrollIntoView?.({ block: 'start', behavior: 'instant' })
        return true
      }
      if (settle() || typeof MutationObserver === 'undefined') return
      const observer = new MutationObserver(() => {
        if (settle()) observer.disconnect()
      })
      observer.observe(root, { childList: true, subtree: true })
      return () => observer.disconnect()
    }
    settledTurn.current = undefined
    bottom()
  }, [current.messages, active, pinned, busy, current.comparison, timeline.target])
  // Deferred messages, math and code can change height after the transcript
  // commit. Follow them only while the user is already at the newest reply.
  useEffect(() => {
    if (
      !active ||
      !pinned ||
      timeline.target ||
      current.comparison ||
      !current.messages.length ||
      typeof ResizeObserver === 'undefined'
    )
      return
    const root = canvas.current
    const flow = root?.querySelector('.message-flow')
    if (!root || !flow) return
    const observer = new ResizeObserver(() => {
      root.scrollTop = root.scrollHeight
    })
    observer.observe(flow)
    return () => observer.disconnect()
  }, [active, pinned, current.comparison, current.id, !!current.messages.length, timeline.target])
  useEffect(() => {
    if (!active || destination?.page !== 'workbench' || chat.switching || !chat.ready) return
    if (destination.voice) {
      setStudio('voice')
      clearDestination()
      return
    }
    update({ ...draft, text: [draft.text, destination.draft].filter(Boolean).join('\n') })
    clearDestination()
    requestAnimationFrame(() => field.current?.focus())
  }, [destination, active, chat.ready, chat.switching])
  function configure(mode: Mode) {
    setFull(false)
    setWidth(34)
    setPane(mode === 'single' ? 'parameters' : 'collaboration')
  }
  useEffect(() => {
    if (!active) return
    function shortcut(e: KeyboardEvent) {
      if (
        e.isComposing ||
        document.querySelector('dialog[open]') ||
        !(e.ctrlKey || e.metaKey) ||
        !e.shiftKey ||
        e.code !== 'Period'
      )
        return
      e.preventDefault()
      if (pane) close()
      else configure(chat.mode)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [active, pane, chat.mode])
  function fill(action: ComposeAction) {
    if (variables(action.prompt).length) {
      setTemplate(action)
      return
    }
    applyPrompt(action)
  }
  function applyPrompt(action: ComposeAction) {
    setTemplate(undefined)
    update({ ...draft, text: (action.prepend ?? '') + action.prompt + (action.append ?? '') })
    if (action.mode) {
      chat.setMode(action.mode)
      if (action.mode === 'pipeline') configure(action.mode)
    }
    field.current?.focus()
  }
  function compact() {
    const id = chat.compact()
    if (id) {
      setDrafts((old) => ({ ...old, [id]: draft }))
      requestAnimationFrame(() => field.current?.focus())
    }
  }
  const paneTitle = item
    ? '产物 · ' + item.title
    : pane === 'parameters'
      ? '会话参数'
      : chat.mode === 'arena'
        ? '多模型 Arena'
        : '多 Agent 流水线'
  const showPane = pane && (typeof pane === 'string' || item)
  const plainMessages = current.messages.length ? (
    <PlainTranscript messages={current.messages} start={timeline.start} />
  ) : null
  return (
    <div
      className={
        'workbench' +
        (chat.mode === 'arena' ? ' comparing' : '') +
        (showPane && !mobile && !full ? ' with-split' : '')
      }
      style={{ '--split': width + '%' } as CSSProperties}
    >
      {active && chat.tools.workspace && adapter.desktop?.workspace && (
        <OptionalPanel close={chat.tools.closeWorkspace} fallback={<Busy />}>
          <WorkspaceDiffDrawer
            key={current.id}
            chat={chat}
            service={adapter.desktop.workspace}
            initial={chat.tools.workspace.source}
            items={items}
            close={chat.tools.closeWorkspace}
          />
        </OptionalPanel>
      )}
      {active && studio && (
        <OptionalPanel close={closeStudio} fallback={<Busy />}>
          {studio === 'voice' && <VoiceConversation chat={chat} close={closeStudio} />}
          {studio === 'research' && (
            <Orchestrator chat={chat} close={closeStudio} draft={draft.text} />
          )}
          {studio === 'branches' && (
            <BranchTree chat={chat} close={closeStudio} locate={timeline.locate} />
          )}
        </OptionalPanel>
      )}
      {template && active && (
        <OptionalPanel close={() => setTemplate(undefined)}>
          <PromptFields
            prompt={template.prompt}
            close={() => setTemplate(undefined)}
            insert={(prompt) => applyPrompt({ ...template, prompt })}
          />
        </OptionalPanel>
      )}
      {library && (
        <ModalDrawer mode="modal" title="全库搜索" onClose={() => setLibrary(undefined)}>
          <DeferredPanel fallback={<Busy />}>
            <LibrarySearch
              chat={chat}
              {...library}
              close={() => setLibrary(undefined)}
              locate={timeline.locate}
            />
          </DeferredPanel>
        </ModalDrawer>
      )}
      {palette && (
        <OptionalPanel close={closePalette} fallback={<Busy />}>
          <CommandPalette
            openLibrary={(query) => openSearch(query, true)}
            chat={chat}
            close={closePalette}
            compact={compact}
            changeMode={(mode) => {
              chat.setMode(mode)
              if (mode === 'single') close()
              else configure(mode)
            }}
            insert={(action) => {
              fill({ ...action, append: draft.text ? '\n' + draft.text : '' })
              requestAnimationFrame(() => field.current?.focus())
            }}
          />
        </OptionalPanel>
      )}
      {!mobile && !focus && (
        <div className="side-slot">
          <HistoryPanel chat={chat} openSearch={openSearch} />
        </div>
      )}
      <div className="chat-main" aria-busy={chat.switching}>
        <header className="chat-heading">
          {(mobile || focus) && (
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label="会话列表"
              onClick={() => setDrawer(true)}
            >
              <Menu size={19} />
            </OpticalButton>
          )}
          {focus && !mobile && (
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label="新建对话"
              onClick={() => chat.start()}
            >
              <SquarePen size={17} />
            </OpticalButton>
          )}
          {renaming ? (
            <Rename
              value={current.title}
              save={(title) => chat.change({ title })}
              close={() => setRenaming(false)}
            />
          ) : (
            <button
              className="thread-title"
              type="button"
              disabled={busy}
              data-tooltip="重命名会话"
              aria-label={'重命名会话 ' + current.title}
              onClick={() => setRenaming(true)}
            >
              <span>{current.title}</span>
              <Pencil size={13} />
            </button>
          )}
          <div className="heading-actions">
            {timeline.controls}
            <Threads chat={chat} active={active} />
            <SessionBar
              busy={chat.threads.length > 0}
              open={account}
              onOpen={() => setAccount('account')}
              onClose={() => setAccount(null)}
            />
          </div>
        </header>
        {timeline.bar}
        {timeline.outline}
        <SpendBar key={current.id} chat={chat} usage={usage} active={active}>
          <button
            type="button"
            className="studio-trigger"
            aria-label="多智能体工作室 · 深度研究"
            title="多智能体工作室 · 深度研究"
            disabled={busy || chat.conflict || chat.switching || !chat.ready}
            onClick={() => setStudio('research')}
          >
            <Boxes size={16} />
            <span>深度研究</span>
          </button>
          <button
            type="button"
            className="studio-trigger"
            aria-label="实时语音对话"
            title="实时语音对话"
            disabled={busy || chat.conflict || chat.switching || !chat.ready || !!chat.review}
            onClick={() => setStudio('voice')}
          >
            <AudioLines size={16} />
            <span>语音对话</span>
          </button>
          {adapter.desktop?.workspace && (
            <button
              type="button"
              className="studio-trigger"
              aria-label="本地编码工作区"
              title="本地编码工作区"
              disabled={chat.switching || !chat.ready}
              onClick={() => chat.tools.openWorkspace()}
            >
              <SquareCode size={16} />
              <span>工作区</span>
            </button>
          )}
          {current.messages.length > 0 && (
            <button
              type="button"
              className="studio-trigger"
              aria-label="可视分支树"
              title="可视分支树"
              onClick={() => setStudio('branches')}
            >
              <GitBranch size={16} />
              <span>分支树</span>
            </button>
          )}
          {chat.mode === 'arena' ? (
            <DeferredPanel
              unavailable={
                <button
                  type="button"
                  className="arena-trigger"
                  onClick={() => chat.setMode('single')}
                >
                  退出竞技
                </button>
              }
            >
              <ArenaRoster
                chat={chat}
                jump={pinned ? undefined : bottom}
                inspecting={pane === 'collaboration'}
                exit={() => {
                  chat.setMode('single')
                  close()
                }}
              />
            </DeferredPanel>
          ) : (
            chat.mode === 'single' && (
              <button
                className="arena-trigger"
                type="button"
                aria-label="多模型并行竞技（2–3 路）"
                disabled={busy || !chat.ready || chat.switching || chat.conflict}
                onClick={() => {
                  close()
                  chat.setMode('arena')
                }}
              >
                <Columns3 size={15} />
                <span className="arena-label">并行竞技</span>
                <span>（2–3 路）</span>
              </button>
            )
          )}
        </SpendBar>
        {chat.conflict && (
          <div className="conflict-bar row wrap" role="alert">
            本地更改尚未保存
            <OpticalButton disabled={busy} onClick={() => void chat.select(current, true)}>
              重新载入
            </OpticalButton>
            <OpticalButton disabled={busy} onClick={() => void chat.fork()}>
              另存副本
            </OpticalButton>
          </div>
        )}
        <div
          className="chat-canvas"
          ref={canvas}
          role="log"
          aria-label="对话消息"
          aria-live="off"
          onWheel={stopFollowingArena}
          onTouchMove={stopFollowingArena}
          onPointerDown={stopFollowingArena}
          onKeyDown={stopFollowingArena}
          onScroll={(e) => {
            const el = e.currentTarget
            const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 64
            // Replacing plain rows can clamp scrollTop and dispatch a scroll
            // after the rich layout grows. User input always ends this grace.
            if (!atEnd && followingArena.current && !timeline.target) return
            // Expanding a folded search hit can briefly put the old scroll
            // offset at the end. Let the search finish positioning the line.
            if (atEnd && timeline.target && el.querySelector('[data-found]')) return
            if (atEnd && timeline.target) timeline.release()
            setPinned(atEnd)
          }}
        >
          <div className="message-flow" inert={chat.switching}>
            {current.parentId && chat.history?.some((row) => row.id === current.parentId) && (
              <button
                className="branch-back"
                type="button"
                onClick={() => void chat.select({ id: current.parentId! })}
              >
                <GitBranch size={15} />
                返回来源会话
              </button>
            )}
            {!chat.ready ? (
              <Busy />
            ) : current.messages.length ? (
              <>
                {timeline.earlier}
                <OptionalPanel fallback={plainMessages} unavailable={plainMessages}>
                  <Transcript
                    key={current.id}
                    start={timeline.start}
                    target={timeline.target}
                    reveal={timeline.reveal}
                    chat={chat}
                    items={items}
                    open={open}
                  />
                </OptionalPanel>
              </>
            ) : (
              <Welcome
                fill={(action) => {
                  const previous = actions.find((item) => draft.text.startsWith(item.prompt))
                  fill({ ...action, append: draft.text.slice(previous?.prompt.length ?? 0) })
                }}
              />
            )}
          </div>
        </div>
        <div className="compose-base">
          {!pinned && chat.mode !== 'arena' && (
            <OpticalButton
              variant="secondary"
              iconOnly
              className="jump-bottom"
              aria-label="滚动到底部"
              onClick={bottom}
            >
              <ArrowDown size={16} />
            </OpticalButton>
          )}
          <KeyNotice busy={chat.threads.length > 0} open={() => setAccount('custom')} />
          <BudgetNotice chat={chat} usage={usage} />
          <Composer
            queue={queue}
            key={current.id}
            field={field}
            chat={chat}
            active={active}
            configure={(mode, switchMode) => {
              if (mode === 'single' && switchMode) {
                if (pane === 'collaboration') close()
              } else configure(mode)
            }}
            draft={draft}
            compact={compact}
            update={update}
            fill={fill}
            sent={() => {
              followingArena.current = chat.mode === 'arena'
              if (chat.mode === 'arena' && pane === 'collaboration') close()
              bottom()
            }}
          />
        </div>
      </div>
      {showPane && (
        <SplitPane
          title={paneTitle}
          close={close}
          mobile={mobile}
          full={full}
          toggle={() => setWidth(width < 42 ? 48 : 34)}
          width={width}
          resize={(value) => setWidth(Math.max(30, Math.min(65, value)))}
        >
          {item ? (
            <OptionalPanel fallback={<Busy />}>
              <ArtifactPane
                key={item.id}
                request={typeof pane === 'object' ? pane : null}
                drafts={canvasDrafts}
                snapshots={snapshots}
                chat={chat}
                item={item}
                items={items}
                select={open}
                full={full}
                toggle={() => setFull(!full)}
              />
            </OptionalPanel>
          ) : pane === 'collaboration' ? (
            <OptionalPanel fallback={<Busy />}>
              <Collaboration chat={chat} />
            </OptionalPanel>
          ) : (
            <>
              <OptionalPanel fallback={<Busy />}>
                <Inspector chat={chat} close={close} />
              </OptionalPanel>
              <GatewayHealth />
            </>
          )}
        </SplitPane>
      )}
      {drawer && (
        <ModalDrawer title="会话列表" mode="left" onClose={() => setDrawer(false)}>
          <HistoryPanel chat={chat} openSearch={openSearch} close={() => setDrawer(false)} />
        </ModalDrawer>
      )}
    </div>
  )
}
