import { lazy, Suspense, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleStop,
  Clipboard,
  Copy,
  FileCode2,
  GitBranch,
  GitCompareArrows,
  ImageDown,
  PanelRightOpen,
  Pen,
  Play,
  RefreshCw,
  Scale,
  Trash2,
  Volume2,
  Square,
  TriangleAlert,
} from 'lucide-react'
import { AstelumePrismLogo, ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { branchPagers, channelOf, replyRate, laneOf, type ChatMessage } from '@astelume/core-sdk'
import { useShell } from '../context'
import { DeferredPanel, OptionalPanel } from '../OptionalPanel'
import type { Chat } from './useConversations'
import { AttachmentPreview } from './AttachmentPreview'
import { ModelStudio, money } from './ModelStudio'
import type { Artifact } from './artifacts'
import './messages.css'

type RowActions = Pick<
  Chat,
  | 'busy'
  | 'indexScope'
  | 'projects'
  | 'saveProject'
  | 'deleteProject'
  | 'price'
  | 'edit'
  | 'fork'
  | 'select'
  | 'answerFork'
  | 'retry'
  | 'version'
  | 'regenerate'
  | 'removeMessage'
> & {
  branchId: string
  pagers: Map<string, string[]>
  unanswered?: string
  voice: Pick<Chat['voice'], 'playing' | 'speak'>
  switchModel: (message: ChatMessage) => void
}
type ActionProps = { chat: RowActions; message: ChatMessage }
type Context = {
  chat: Chat
  items: Artifact[]
  open: (item: Artifact, view?: 'edit' | 'preview') => void
}
export type AnswerProps = ActionProps &
  Pick<Context, 'items' | 'open'> & {
    heading?: React.ReactNode
    retry: ReturnType<Chat['retryGroup']>
    protocol: ReturnType<Chat['retryProtocol']>
  }
// Event handlers must see the latest committed conversation, even on rows
// whose text and controls have not changed since the last stream update.
function useRowActions(chat: Chat, switchModel: RowActions['switchModel']) {
  const latest = useRef(chat)
  useLayoutEffect(() => {
    latest.current = chat
  }, [chat])
  const {
    busy,
    indexScope,
    projects,
    price,
    voice: { playing },
  } = chat
  const branchId = chat.current.id
  const unanswered =
    chat.mode === 'single' && chat.current.parentId ? chat.current.messages.at(-1)?.id : undefined
  const pagers = useMemo(() => branchPagers(chat.current, chat.history), [chat.history, branchId])
  return useMemo<RowActions>(
    () => ({
      busy,
      indexScope,
      projects,
      saveProject: (...args) => latest.current.saveProject(...args),
      deleteProject: (...args) => latest.current.deleteProject(...args),
      price,
      switchModel,
      edit: (...args) => latest.current.edit(...args),
      branchId,
      pagers,
      unanswered,
      select: (...args) => latest.current.select(...args),
      answerFork: (...args) => latest.current.answerFork(...args),
      fork: (...args) => latest.current.fork(...args),
      retry: (...args) => latest.current.retry(...args),
      version: (...args) => latest.current.version(...args),
      regenerate: (...args) => latest.current.regenerate(...args),
      removeMessage: (...args) => latest.current.removeMessage(...args),
      voice: { playing, speak: (...args) => latest.current.voice.speak(...args) },
    }),
    [busy, indexScope, projects, price, playing, switchModel, branchId, pagers, unanswered],
  )
}
const seconds = (ms: number) => (ms / 1000).toFixed(ms < 100 ? 2 : 1) + 's'
const phase = (m: ChatMessage) =>
  m.state === 'queued'
    ? '排队'
    : m.state === 'streaming'
      ? m.content
        ? '流式输出'
        : '思考中'
      : m.state === 'error'
        ? '失败'
        : m.state === 'stopped'
          ? '已停止'
          : '完成'
export function useElapsed(m: ChatMessage) {
  const [, update] = useState(0)
  useEffect(() => {
    if (m.state !== 'streaming') return
    const timer = setInterval(() => update((v) => v + 1), 150)
    return () => clearInterval(timer)
  }, [m.state])
  return m.state === 'streaming' ? Math.max(0, Date.now() - Date.parse(m.createdAt)) : m.elapsedMs
}

function BranchActions({ chat, message: m }: ActionProps) {
  const siblings = chat.pagers.get(m.id)
  const index = siblings?.indexOf(chat.branchId) ?? -1
  return (
    <>
      {siblings && index >= 0 && (
        <span className="branch-pager mono">
          <Action
            label="上一分支"
            icon={ChevronLeft}
            disabled={chat.busy || index === 0}
            onClick={() => void chat.select({ id: siblings[index - 1]! })}
          />
          <span>
            {index + 1} / {siblings.length}
          </span>
          <Action
            label="下一分支"
            icon={ChevronRight}
            disabled={chat.busy || index === siblings.length - 1}
            onClick={() => void chat.select({ id: siblings[index + 1]! })}
          />
        </span>
      )}
      {m.role === 'user' && chat.unanswered === m.id && (
        <OpticalButton variant="ghost" disabled={chat.busy} onClick={() => chat.answerFork(m)}>
          按当前模型重答
        </OpticalButton>
      )}
      <OpticalButton
        variant="ghost"
        className="fork-message"
        aria-label="从此分支（从此处分叉）"
        disabled={chat.busy}
        onClick={() => void chat.fork(m.id)}
      >
        <GitBranch size={15} />
        从此分支
      </OpticalButton>
    </>
  )
}

const UserMessage = memo(function UserMessage({ chat, message: m }: ActionProps) {
  const { copy } = useShell()
  const [recent, setRecent] = useState(() => Math.abs(Date.now() - Date.parse(m.createdAt)) < 1500)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.content)
  return (
    <div
      className="user-message"
      data-message-id={m.id}
      data-recent={recent}
      tabIndex={-1}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setRecent(false)
      }}
    >
      {m.attachments?.length ? (
        <div className="attachments">
          {m.attachments.map((a, i) => (
            <div className="file-chip" key={i}>
              {a.kind === 'image' && <AttachmentPreview image={a} files={m.attachments!} />}
              <span>{a.name}</span>
            </div>
          ))}
        </div>
      ) : null}
      {editing ? (
        <div className="edit-message">
          <textarea
            className="input"
            aria-label="编辑消息"
            autoFocus
            value={text}
            rows={4}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row wrap">
            <small>在新分支中重答，原对话保留。</small>
            <OpticalButton onClick={() => setEditing(false)}>取消</OpticalButton>
            <OpticalButton
              disabled={!text.trim() || chat.busy}
              variant="primary"
              onClick={() => {
                if (chat.edit(m, text)) setEditing(false)
              }}
            >
              编辑并重生成
            </OpticalButton>
          </div>
        </div>
      ) : (
        <>
          {m.content && <div className="user-text">{m.content}</div>}
          <div className="message-tools">
            <ShareMessage message={m} />
            <Action label="复制提问" icon={Copy} onClick={() => void copy(m.content)} />
            <Action
              label="编辑并重生成"
              icon={Pen}
              disabled={chat.busy}
              onClick={() => setEditing(true)}
            />
            <BranchActions chat={chat} message={m} />
          </div>
        </>
      )}
    </div>
  )
})
function Action({
  label,
  icon: Icon,
  onClick,
  disabled,
}: {
  label: string
  icon: typeof Copy
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <OpticalButton
      iconOnly
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={15} />
    </OpticalButton>
  )
}
const Timeline = lazy(() => import('./Timeline'))
function Telemetry({ chat, message: m }: ActionProps) {
  const elapsed = useElapsed(m)
  const usage = m.usage
  const speed = replyRate(m, elapsed)
  const price = useMemo(() => chat.price(m), [chat.price, m])
  return (
    <footer className="usage mono">
      {elapsed !== undefined && <span>用时 {seconds(elapsed)}</span>}
      {m.ttftMs !== undefined && <span data-tooltip="首字延迟">TTFT {seconds(m.ttftMs)}</span>}
      {speed && (
        <span data-tooltip="按输出 Token 与首字后耗时计算">
          {m.usageEstimated ? '≈ ' : ''}
          {speed} tok/s
        </span>
      )}
      {usage && (
        <>
          <span>
            入 {usage.inputTokens ?? '—'} · 出 {usage.outputTokens ?? '—'}
          </span>
          <span>
            {m.usageEstimated ? '≈ ' : ''}
            {usage.totalTokens ?? '—'} Tokens
          </span>
        </>
      )}
      {price && (
        <span
          data-tooltip={
            price.minimum
              ? '按最低已知分组报价估算，实际命中分组与结算以网关为准'
              : m.usageEstimated
                ? '按文本用量和请求时分组报价估算'
                : m.cost
                  ? '按请求时的分组报价与返回用量估算'
                  : '按所选分组的当前报价估算'
          }
        >
          约 {money(price.total, price.currency)}
          {price.minimum ? ' 起' : ''}
        </span>
      )}
      {!price && m.state === 'complete' && <span>费用待确认</span>}
      {m.source === 'demo' && <small>示例</small>}
    </footer>
  )
}
const PassageLinks = lazy(() => import('./PassageLinks'))
// Resolve the exporter when actions first appear, never in response to the
// export gesture. Preview, redaction and saving then need zero network requests.
const ShareAction = lazy(() => import('./Share').then((m) => ({ default: m.ShareMessage })))
function SharePlaceholder({ label }: { label: string }) {
  return (
    <OpticalButton iconOnly variant="ghost" disabled aria-label={label} data-tooltip={label}>
      <ImageDown size={15} />
    </OpticalButton>
  )
}
function ShareMessage({ message }: { message: ChatMessage }) {
  return (
    <OptionalPanel
      fallback={<SharePlaceholder label="正在载入长图导出" />}
      unavailable={<SharePlaceholder label="长图导出暂不可用，请联网后重新载入" />}
    >
      <ShareAction message={message} />
    </OptionalPanel>
  )
}
function PlainBody({ content }: { content: string }) {
  return <div className="stream-text">{content}</div>
}
// An offline first answer remains readable even before the optional renderer
// pack is ready. Streaming never reparses Markdown on each token.
const MarkdownBody = lazy<typeof import('./MarkdownBody').MarkdownBody>(() =>
  import('./MarkdownBody')
    .then((m) => ({ default: m.MarkdownBody }))
    .catch(() => ({ default: PlainBody })),
)
const Body = memo(
  MarkdownBody,
  (a, b) =>
    a.content === b.content &&
    a.citations === b.citations &&
    a.onPreview === b.onPreview &&
    a.items?.length === b.items?.length &&
    !!a.items?.every((item, i) => item === b.items?.[i]),
)
const Sources = lazy(() => import('./Citations').then((m) => ({ default: m.Sources })))
const Failover = lazy(() => import('./Failover'))
export const Answer = memo(
  function Answer({ chat, message: m, items, open, retry, protocol, heading }: AnswerProps) {
    const { copy } = useShell()
    const [confirm, setConfirm] = useState(false)
    const ref = useRef<HTMLDivElement>(null)
    const count = (m.versions?.length ?? 0) + 1
    const version = m.version ?? count - 1
    const own = useMemo(() => items.filter((a) => a.version === version), [items, version])
    const inProgress = m.state === 'queued' || m.state === 'streaming'
    const [recent, setRecent] = useState(
      () => inProgress || Math.abs(Date.now() - Date.parse(m.createdAt)) < 1500,
    )
    const plain = () => {
      const node = ref.current?.querySelector('.markdown')?.cloneNode(true) as
        HTMLElement | undefined
      node?.querySelectorAll('.code-head,button,.katex-html').forEach((el) => el.remove())
      node?.querySelectorAll('p,li,h1,h2,h3,pre,tr,blockquote').forEach((el) => el.append('\n'))
      void copy(node?.textContent?.trim() || m.content)
    }
    return (
      <article
        data-message-id={m.id}
        data-streaming={m.state === 'streaming'}
        tabIndex={-1}
        className={'answer' + (m.adopted ? ' adopted' : '')}
      >
        {heading ?? (
          <header className="answer-heading">
            {m.judge ? <Scale size={20} /> : <AstelumePrismLogo size={28} />}
            <strong>
              {m.judge ? '裁判汇总' : m.comparisonId ? '通道 ' + (channelOf(m) + 1) : 'Astelume'}
            </strong>
            <span
              className="answer-model mono"
              data-tooltip={[m.model, m.route?.group].filter(Boolean).join(' · ')}
            >
              {m.model}
              {m.route?.group && ' · ' + m.route.group}
            </span>
            {m.adopted && (
              <small className="adopted-label">
                <Check size={14} />
                已采纳
              </small>
            )}
          </header>
        )}
        <div
          className="answer-body"
          ref={ref}
          data-recent={recent && Boolean(m.content || m.reasoningContent)}
          onAnimationEnd={(e) => {
            if (e.target === e.currentTarget) setRecent(false)
          }}
        >
          {(m.reasoningContent || !!m.steps?.length) && (
            <DeferredPanel
              fallback={<small>正在加载执行时间线…</small>}
              unavailable={<small>时间线暂不可用</small>}
            >
              <Timeline message={m} />
            </DeferredPanel>
          )}
          {m.content &&
            (inProgress ? (
              <div className="stream-text">{m.content}</div>
            ) : (
              <Suspense fallback={<PlainBody content={m.content} />}>
                <Body content={m.content} citations={m.citations} items={own} onPreview={open} />
              </Suspense>
            ))}
          {inProgress && (
            <span
              className="stream-caret"
              role="status"
              aria-label={m.state === 'queued' ? '排队' : '正在生成'}
            />
          )}
          {m.state === 'stopped' && (
            <span className="row subtle">
              <CircleStop size={14} />
              已停止生成
            </span>
          )}
          {m.state === 'error' && m.failure && (
            <DeferredPanel fallback={<span className="subtle">请求未完成</span>}>
              <Failover chat={chat} message={m} retry={retry} protocol={protocol} />
            </DeferredPanel>
          )}
          {m.state === 'error' && !m.failure && (
            <span className="row signal">
              <TriangleAlert size={15} />
              请求未完成，请检查模型、协议和连接。
            </span>
          )}
          {own.map((a) => (
            <button type="button" key={a.id} className="artifact-card" onClick={() => open(a)}>
              <span className="assistive">预览 </span>
              <FileCode2 size={23} />
              <span>
                <strong>
                  {a.title} · {a.filename}
                </strong>
                <small>{a.source.split('\n').length} 行 · 在右侧预览</small>
              </span>
              <PanelRightOpen size={17} />
            </button>
          ))}
          {!inProgress && !!m.citations?.length && (
            <DeferredPanel unavailable={<small>引用来源暂不可用</small>}>
              <Sources items={m.citations} />
            </DeferredPanel>
          )}
          {!inProgress && !!m.passages?.length && (
            <OptionalPanel unavailable={<small className="subtle">知识库引用暂不可用</small>}>
              <PassageLinks passages={m.passages} chat={chat} />
            </OptionalPanel>
          )}
          {!heading && <Telemetry chat={chat} message={m} />}
          {!inProgress && (
            <div className="answer-actions">
              {count > 1 && (
                <div className="version-nav mono">
                  <Action
                    icon={ChevronLeft}
                    label="上一版本"
                    disabled={chat.busy || version === 0}
                    onClick={() => chat.version(m, version - 1)}
                  />
                  <span>
                    {version + 1} / {count}
                  </span>
                  <Action
                    icon={ChevronRight}
                    label="下一版本"
                    disabled={chat.busy || version >= count - 1}
                    onClick={() => chat.version(m, version + 1)}
                  />
                </div>
              )}
              <div className="message-tools">
                {m.content && (
                  <Action
                    icon={chat.voice.playing === m.id ? Square : Volume2}
                    label={chat.voice.playing === m.id ? '停止朗读' : '朗读回答'}
                    onClick={() => void chat.voice.speak(m)}
                  />
                )}
                <ShareMessage message={m} />
                <Action icon={Copy} label="复制 Markdown" onClick={() => void copy(m.content)} />
                <Action icon={Clipboard} label="复制纯文本" onClick={plain} />
                <Action
                  icon={Play}
                  label="继续生成"
                  disabled={chat.busy || !m.content}
                  onClick={() => chat.regenerate(m, undefined, m.content)}
                />
                {!m.stage && (
                  <Action
                    icon={RefreshCw}
                    label="重新生成"
                    disabled={chat.busy}
                    onClick={() => chat.regenerate(m)}
                  />
                )}
                <Action
                  icon={GitCompareArrows}
                  label="切换模型或分组重答"
                  disabled={chat.busy}
                  onClick={() => chat.switchModel(m)}
                />
                <BranchActions chat={chat} message={m} />
                <Action
                  icon={Trash2}
                  label="删除回答"
                  disabled={chat.busy}
                  onClick={() => setConfirm(true)}
                />
              </div>
              {m.stage && (
                <OpticalButton
                  variant="ghost"
                  disabled={chat.busy}
                  onClick={() => chat.regenerate(m)}
                >
                  {m.state === 'error' ? '重试此步' : '从此步重跑'}
                </OpticalButton>
              )}
            </div>
          )}
        </div>
        {confirm && (
          <ModalDrawer
            title="删除回答"
            mode="modal"
            onClose={() => setConfirm(false)}
            footer={
              <>
                <OpticalButton onClick={() => setConfirm(false)}>取消</OpticalButton>
                <OpticalButton
                  variant="danger"
                  onClick={() => {
                    chat.removeMessage(m.id)
                    setConfirm(false)
                  }}
                >
                  确认删除
                </OpticalButton>
              </>
            }
          >
            这会从本机会话删除此回答及其所有版本。
          </ModalDrawer>
        )}
      </article>
    )
  },
  (a, b) =>
    a.message === b.message &&
    a.chat === b.chat &&
    a.open === b.open &&
    a.heading === b.heading &&
    a.retry === b.retry &&
    a.protocol === b.protocol &&
    a.items.length === b.items.length &&
    a.items.every((item, i) => item === b.items[i]),
)

function Stage({ message: m, ...context }: AnswerProps) {
  const elapsed = useElapsed(m)
  const [open, setOpen] = useState<boolean>()
  useEffect(() => setOpen(undefined), [m.state])
  return (
    <details
      className="agent-stage"
      open={open ?? (m.state !== 'queued' && m.state !== 'stopped')}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <b className="step-number mono">{m.stage!.index + 1}</b>
        <strong>{m.stage!.agent.name}</strong>
        <span>{phase(m)}</span>
        {elapsed !== undefined && <span className="mono">{seconds(elapsed)}</span>}
        <ChevronDown size={15} />
      </summary>
      <Answer {...context} message={m} />
    </details>
  )
}
const ArenaTurn = lazy(() => import('./LiveArena'))
const noArtifacts: Artifact[] = []
export const Transcript = memo(function Transcript({
  start = 0,
  target,
  reveal,
  chat,
  items,
  open,
}: Context & { start?: number; target?: string; reveal?: () => void }) {
  useLayoutEffect(() => {
    if (target) reveal?.()
  }, [])
  const [switching, setSwitching] = useState<ChatMessage>()
  const actions = useRowActions(chat, setSwitching)
  const { messages, comparisons, byMessage, interactive } = useMemo(() => {
    let first = start
    const at = chat.current.messages[first]?.comparisonId
    while (at && chat.current.messages[first - 1]?.comparisonId === at) first--
    const messages = chat.current.messages.slice(first)
    const comparisons = new Map<string, ChatMessage[]>()
    const byMessage = new Map<string, Artifact[]>()
    for (const message of messages) {
      if (!message.comparisonId) continue
      const peers = comparisons.get(message.comparisonId)
      if (peers) peers.push(message)
      else comparisons.set(message.comparisonId, [message])
    }
    for (const item of items) {
      const matches = byMessage.get(item.messageId)
      if (matches) matches.push(item)
      else byMessage.set(item.messageId, [item])
    }
    return {
      messages,
      comparisons,
      byMessage,
      interactive: comparisons.size > 0 || messages.some((m) => m.failure),
    }
  }, [chat.current.messages, start, items])
  return (
    <>
      <Rows
        interactive={interactive ? chat : undefined}
        messages={messages}
        comparisons={comparisons}
        byMessage={byMessage}
        open={open}
        actions={actions}
        target={target}
        long={chat.current.messages.length >= 60}
      />
      {switching && messages.includes(switching) && (
        <ModelStudio
          chat={chat}
          lane={switching.route ?? laneOf(chat.current)}
          onPick={(lane) => chat.regenerate(switching, lane)}
          close={() => setSwitching(undefined)}
        />
      )}
    </>
  )
})

// Defer the entire historical answer, including syntax trees, math and action
// buttons. Once revealed it stays mounted so folding, focus and run output
// survive scrolling. User prompts, incomplete answers and all jumps are eager.
const observers = new WeakMap<Element, () => void>()
const viewportObservers = new WeakMap<Element, IntersectionObserver>()
function HistoryAnswer({ deferred, ...props }: AnswerProps & { deferred: boolean }) {
  const [ready, reveal] = useState(() => !deferred || typeof IntersectionObserver === 'undefined')
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (ready) return
    if (!deferred) {
      reveal(true)
      return
    }
    const el = ref.current!
    const root = el.closest('.chat-canvas') ?? document.documentElement
    let near = viewportObservers.get(root)
    if (!near) {
      near = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) observers.get(entry.target)?.()
          }
        },
        // Keep a screenful ready without loading an extra math-heavy reply
        // while the most recent answers are still acquiring their full height.
        { root, rootMargin: '900px 0px' },
      )
      viewportObservers.set(root, near)
    }
    observers.set(el, () => reveal(true))
    near.observe(el)
    return () => {
      near?.unobserve(el)
      observers.delete(el)
    }
  }, [deferred, ready])
  if (ready || !deferred) return <Answer {...props} />
  const { id, content } = props.message
  return (
    <article
      ref={ref}
      className="answer history-preview"
      data-message-id={id}
      style={{ minHeight: Math.min(960, 160 + Math.ceil(content.length / 48) * 20) }}
    >
      <button className="link" type="button" onClick={() => reveal(true)}>
        显示历史回答
      </button>
    </article>
  )
}

// Draft inputs change the Workbench's chat facade every keystroke. Only rows
// with retry or council tools need that facade. Plain turns use stable actions.
const Rows = memo(function Rows({
  interactive,
  messages,
  comparisons,
  byMessage,
  open,
  actions,
  target,
  long,
}: {
  interactive?: Chat
  messages: ChatMessage[]
  comparisons: Map<string, ChatMessage[]>
  byMessage: Map<string, Artifact[]>
  open: Context['open']
  actions: RowActions
  target?: string
  long: boolean
}) {
  function row(message: ChatMessage): AnswerProps {
    return {
      chat: actions,
      message,
      open,
      items: byMessage.get(message.id) ?? noArtifacts,
      retry: message.failure ? interactive?.retryGroup(message) : undefined,
      protocol: message.failure ? interactive?.retryProtocol(message) : undefined,
    }
  }
  const seen = new Set<string>()
  return (
    <>
      {messages.map((m, i) => {
        if (m.role === 'system') return null
        if (m.role === 'user') return <UserMessage key={m.id} chat={actions} message={m} />
        if (m.stage) return <Stage key={m.id} {...row(m)} />
        const turn = m.comparisonId
        if (!turn)
          return (
            <HistoryAnswer
              key={m.id}
              {...row(m)}
              deferred={
                long && i < messages.length - 6 && m.id !== target && m.state === 'complete'
              }
            />
          )
        if (seen.has(turn)) return null
        seen.add(turn)
        const chat = interactive!
        const group = comparisons.get(turn)!
        const plain = (
          <div className="arena-turn">
            {group.map((a) => (
              <div key={a.id} data-message-id={a.id} className="stream-text" tabIndex={-1}>
                <strong>{a.model}</strong>
                {'\n'}
                {a.content}
              </div>
            ))}
          </div>
        )
        return (
          <DeferredPanel key={turn} fallback={plain} unavailable={plain}>
            <ArenaTurn chat={chat} group={group} row={row} target={target} />
          </DeferredPanel>
        )
      })}
    </>
  )
})
