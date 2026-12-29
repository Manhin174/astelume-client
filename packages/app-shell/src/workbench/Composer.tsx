import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import {
  Globe,
  Wrench,
  Brain,
  ArrowUp,
  AtSign,
  ChevronDown,
  Columns3,
  UploadCloud,
  Folder,
  MessageSquare,
  Paperclip,
  Plus,
  SlidersHorizontal,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import {
  hasVision as supportsImages,
  safeFallbacks,
  estimateTokens,
  fileAccept,
  laneOf,
  estimateRouteCost,
  createLaneTokenCounter,
  withTextFiles,
  type Attachment,
} from '@astelume/core-sdk'
import type { KnowledgeItem } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { DeferredPanel, OptionalPanel } from '../OptionalPanel'
import { slashToken, type SlashToken } from './slashToken'
import { ModelPicker, money } from './ModelStudio'
import { clipboardFiles, messageFiles, pastedSnippet, type DraftAttachment } from './paste'
import { FavoriteModels, ReasoningCapsule } from './ReasoningCapsule'
import { Persistent } from './Persistent'
import { Dictation } from './Voice'
import type { Queue, Waiting } from './queue'
import { useRetrieval } from './useRetrieval'
import { ContextMeter } from './Usage'
import type { Chat, Mode } from './useConversations'
import './composer.css'

const AttachmentChips = lazy(() => import('./AttachmentChips'))
const SlashMenu = lazy(() => import('./SlashMenu'))
const Tools = lazy(() => import('./Tools'))
const KnowledgePicker = lazy(() => import('./KnowledgePicker'))
const ReviewBar = lazy(() => import('./ReviewBar'))
const modes = [
  { mode: 'single', label: '单对话', icon: MessageSquare },
  { mode: 'arena', label: '多模型 Arena', icon: Columns3 },
  { mode: 'pipeline', label: '多 Agent 流水线', icon: Workflow },
] as const
export const actions = [
  {
    id: 'architecture',
    title: '架构设计审查',
    prompt:
      '请作为架构师审查下面的系统设计。沿一次请求梳理依赖，标出单点故障、容量瓶颈和数据边界。按风险排序给出改进方案，用 Mermaid 标明关键路径，并列出验证步骤。\n\n',
  },
  {
    id: 'prototype',
    title: '前端组件原型',
    prompt:
      '请按以下需求设计一个可直接预览的交互式前端原型。用一个完整的 HTML 代码块交付，内含 CSS 与 JavaScript。适配手机和桌面，支持键盘操作，并提供空态和错误反馈。仅使用本地示例数据。\n\n',
  },
  {
    id: 'arena',
    title: '多模型对比评测',
    prompt:
      '请独立分析以下问题。先用一句话给出结论，再列出关键假设、支持证据和最强反例。最后给出可复现的验证步骤，便于逐项对比不同解法。\n\n',
    mode: 'arena' as const,
  },
  {
    id: 'debug',
    title: '代码深度 Debug',
    prompt:
      '请根据以下现象和日志排查故障。给出最短复现路径，按证据强弱排列根因，说明如何逐项排除。最后提供最小修复 Diff、回归测试和回滚方案。\n\n',
  },
  {
    id: 'pipeline',
    title: '软件工程流水线',
    prompt: '请规划、实现并审查以下功能。\n\n',
    mode: 'pipeline' as const,
  },
]
export type Draft = { text: string; attachments: DraftAttachment[] }
export const emptyDraft: Draft = { text: '', attachments: [] }
export type ComposeAction = { prompt: string; mode?: Mode; prepend?: string; append?: string }
type Props = {
  queue: Queue
  chat: Chat
  field: RefObject<HTMLTextAreaElement | null>
  draft: Draft
  update: (draft: Draft) => void
  fill: (action: ComposeAction) => void
  configure: (mode: Mode, switchMode?: boolean) => void
  compact: () => void
  sent: () => void
  active: boolean
}

function Modes({ chat, configure }: Pick<Props, 'chat' | 'configure'>) {
  const [open, setOpen] = useState(false)
  const current = modes.find((m) => m.mode === chat.mode)!
  const label =
    chat.mode === 'single'
      ? current.label
      : chat.mode === 'arena'
        ? chat.lanes.length + ' 路 Arena'
        : chat.current.pipeline?.name
  return (
    <div
      className="mode-menu"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <button
        type="button"
        className="mode-btn"
        disabled={chat.busy}
        aria-expanded={open}
        aria-label={'协作模式 ' + current.label + (label !== current.label ? ' · ' + label : '')}
        onClick={() => setOpen(!open)}
      >
        <current.icon size={15} />
        <span>{label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="mode-choices" role="group" aria-label="选择协作模式">
          {modes.map((m) => (
            <button
              key={m.mode}
              type="button"
              aria-pressed={chat.mode === m.mode}
              onClick={() => {
                setOpen(false)
                chat.setMode(m.mode)
                configure(m.mode, true)
              }}
            >
              <m.icon size={16} />
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function Composer({
  chat,
  queue,
  field,
  draft,
  update,
  fill,
  configure,
  sent,
  active,
  compact,
}: Props) {
  const { adapter, gateway, notify, personal } = useShell()
  const { current, busy } = chat
  const { text, attachments } = draft
  const primary = chat.targets[0] ?? current
  const searchLabel =
    chat.mode === 'pipeline'
      ? '首步联网搜索'
      : chat.mode === 'arena'
        ? '通道 1 联网搜索'
        : '联网搜索'
  const file = useRef<HTMLInputElement>(null)
  const [mounts, setMounts] = useState<KnowledgeItem[] | null>(null)
  const [showTools, setShowTools] = useState(false)
  const pageRequest = useRef<AbortController>(undefined)
  const [fetchError, fetchFail] = useState('')
  const [recording, setRecording] = useState(false)
  const [loading, setLoading] = useState(false)
  const [drag, setDrag] = useState(false)
  const commandsId = useId()
  const [slash, setSlash] = useState<SlashToken>()
  const selection = useRef<{ start: number; end: number } | undefined>(undefined)
  useLayoutEffect(() => {
    // Keyboard acceptance may be queued by the nested menu during this commit.
    // Only select once React has written the replacement text to the field.
    if (slash || !selection.current || !field.current) return
    const { start, end } = selection.current
    selection.current = undefined
    field.current.focus()
    field.current.setSelectionRange(start, end)
  }, [text, slash, field])
  const latest = useRef(draft)
  latest.current = draft
  const mounted = useRef(true)
  const reading = useRef(false)
  const project = chat.projects.find((p) => p.id === current.projectId)
  const waiting = queue.item
  const pendingReview = useRef<Waiting | undefined>(undefined)
  const handled = useRef<AbortSignal | undefined>(undefined)
  const kb = useRetrieval(chat.indexScope, project, text, waiting?.draft.text)
  const embedding = useRef<AbortController>(undefined)
  const hasImages = attachments.some((a) => a.kind === 'image')
  const needsVision =
    (hasImages || current.messages.some((m) => m.attachments?.some((a) => a.kind === 'image'))) &&
    chat.targets.some((l) => !supportsImages(chat.entries.get(l.model)))
  const hasVision = chat.models.some((m) => !m.deprecated && supportsImages(m))
  const composed = useMemo(() => withTextFiles(text, attachments), [text, attachments])
  const countHistory = useMemo(createLaneTokenCounter, [current.id])
  // Count the same visible versions and adopted routes as the inference body.
  // Later pipeline output, image pricing and protocol overhead are unknown.
  const historyCost = useMemo(() => {
    if (!active) return []
    try {
      const base = estimateTokens(chat.projectPrompt(current))
      return chat.targets.map((_, i) => {
        const extra = current.pipeline?.nodes[i]?.systemPrompt
        const streaming = current.messages.find(
          (m) => m.state === 'streaming' && (m.channel ?? 0) === i,
        )
        return (
          estimateTokens(streaming?.content ?? '') +
          base +
          estimateTokens(extra ?? '') +
          countHistory(current, i)
        )
      })
    } catch {
      return []
    }
  }, [current, chat.projects, personal.prompt, active, countHistory])
  const draftTokens = useMemo(
    () => estimateTokens(composed) + estimateTokens(kb.prompt),
    [composed, kb.prompt],
  )
  const counts = chat.targets.map((_, i) => (historyCost[i] ?? 0) + draftTokens)
  const tokens = counts.reduce((total, n) => total + n, 0)
  const costs = chat.targets.map((lane, i) =>
    estimateRouteCost(chat.groups(lane.model), lane.group, {
      inputTokens: counts[i]!,
      outputTokens: 0,
    }),
  )
  const currency = costs[0]?.currency
  const cost =
    currency && costs.every((c) => c?.currency === currency)
      ? money(
          costs.reduce((total, c) => total + (c?.total ?? 0), 0),
          currency,
        )
      : null
  const minimum = costs.some((c) => c?.minimum)
  const scope = historyCost.length ? '含历史、项目资料与本次输入' : '仅当前草稿'
  const details =
    (chat.targets.length > 1 ? chat.targets.length + ' 路合计，' : '') +
    scope +
    '，仅估算文本。图像、协议开销和后续接力内容未计入。' +
    (minimum ? '自动优选取最低已知参考价。' : '')
  const canSend =
    !chat.switching &&
    !kb.pending &&
    !loading &&
    !recording &&
    !needsVision &&
    (!busy || !waiting) &&
    chat.ready &&
    !chat.conflict &&
    !!current.model &&
    (!!text.trim() || !!attachments.length) &&
    (gateway.demo || gateway.hasKey)
  function library() {
    try {
      return adapter.capabilities.knowledge.service?.list() ?? []
    } catch {
      notify('本地资料暂不可用')
      return []
    }
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      embedding.current?.abort()
      pageRequest.current?.abort()
    }
  }, [])
  useEffect(() => {
    if (!active) {
      setMounts(null)
      setSlash(undefined)
    }
    const input = field.current
    // Native content sizing also handles width changes without reading
    // scrollHeight and forcing a second synchronous layout on every input.
    if (input && !Reflect.has(input.style, 'fieldSizing')) {
      input.style.height = 'auto'
      input.style.height = Math.min(input.scrollHeight || 48, 150) + 'px'
    }
  }, [text, active, field])
  async function addFiles(files: File[]) {
    if (!files.length || reading.current) return
    reading.current = true
    setLoading(true)
    try {
      if (attachments.length + files.length > 8) throw new Error('单次最多添加 8 个附件')
      const { readFile } = await import('./files')
      const items: Attachment[] = []
      for (const f of files) {
        if (!mounted.current) return
        items.push(await readFile(f))
      }
      if (!mounted.current) return
      if (latest.current.attachments.length + items.length > 8)
        throw new Error('单次最多添加 8 个附件')
      update({ ...latest.current, attachments: [...latest.current.attachments, ...items] })
      field.current?.focus()
    } catch (e) {
      if (mounted.current) notify(e instanceof Error ? e.message : '无法读取附件')
    } finally {
      reading.current = false
      if (mounted.current) setLoading(false)
    }
  }
  const attach = useRef(addFiles)
  attach.current = addFiles
  useEffect(() => {
    const canvas = field.current?.closest<HTMLElement>('.chat-main')
    if (!canvas || !active || !chat.ready || chat.switching) return
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      setDrag(true)
    }
    function leave(e: DragEvent) {
      if (!(e.relatedTarget instanceof Node) || !canvas?.contains(e.relatedTarget)) setDrag(false)
    }
    function drop(e: DragEvent) {
      setDrag(false)
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      void attach.current(Array.from(e.dataTransfer.files))
    }
    canvas.addEventListener('dragenter', over)
    canvas.addEventListener('dragover', over)
    canvas.addEventListener('dragleave', leave)
    canvas.addEventListener('drop', drop)
    return () => {
      canvas.removeEventListener('dragenter', over)
      canvas.removeEventListener('dragover', over)
      canvas.removeEventListener('dragleave', leave)
      canvas.removeEventListener('drop', drop)
    }
  }, [active, field, chat.ready, chat.switching])
  useEffect(() => {
    if (chat.review) chat.cancelReview()
  }, [text, attachments])
  const clear = () => {
    update(emptyDraft)
    setSlash(undefined)
    field.current?.focus()
  }
  const fetchCommand = /^\/fetch(?:\s|$)/i.test(text)
  const urls = useMemo(
    () =>
      text.match(/https?:\/\/[^\s<>"'，。；）]+/gi)?.map((u) => {
        let end = u.length
        while (end > 0 && '.,;)'.includes(u[end - 1]!)) end--
        return u.slice(0, end)
      }) ?? [],
    [text],
  )
  async function fetchPages() {
    if (loading || pageRequest.current) return
    fetchFail('')
    if (
      !urls.length ||
      (fetchCommand &&
        text
          .trim()
          .split(/\s+/)
          .slice(1)
          .some((v) => !/^(https?):\/\//i.test(v)))
    ) {
      fetchFail('请输入 /fetch 和公开 HTTP(S) 网页地址')
      return
    }
    if (urls.length + attachments.length > 8) {
      fetchFail('单次最多挂载 8 份资料')
      return
    }
    const ctrl = new AbortController()
    pageRequest.current = ctrl
    setLoading(true)
    try {
      const { fetchArticles } = await import('./webpage')
      const pages = await fetchArticles(urls, adapter, ctrl.signal, gateway.hasCredential)
      if (!mounted.current || ctrl.signal.aborted) return
      const next = latest.current
      if (pages.length + next.attachments.length > 8) throw new Error('单次最多挂载 8 份资料')
      update({
        text: next.text === text && fetchCommand ? '' : next.text,
        attachments: [...next.attachments, ...pages],
      })
      field.current?.focus()
    } catch (e) {
      if (mounted.current)
        fetchFail(
          e instanceof Error && /^(仅可|浏览器|无法安全|请选择网页|网页没有|单次)/.test(e.message)
            ? e.message
            : '网页正文读取失败，请粘贴需要的段落',
        )
    } finally {
      pageRequest.current = undefined
      if (mounted.current) setLoading(false)
    }
  }
  async function submit(job?: Waiting) {
    if (chat.review || embedding.current || loading) return
    if (!job) {
      if (fetchCommand) {
        await fetchPages()
        return
      }
      if (!canSend) return
      if (busy) {
        if (queue.add(draft)) clear()
        return
      }
    }
    if (job) {
      if (
        busy ||
        !active ||
        chat.conflict ||
        chat.switching ||
        !chat.ready ||
        job.editing ||
        kb.queued.pending
      )
        return
      queue.put({ ...job, paused: true })
    }
    const query = job ? kb.queued : kb
    const input = job?.draft ?? draft
    const files = messageFiles(input.attachments)
    pendingReview.current = job
    let matches = query.local
    if (query.hybrid) {
      // Validate locally before a potentially billable embedding lookup.
      if (!chat.send(input.text, files, current, matches, 'preflight')) return
      const ctrl = new AbortController()
      embedding.current = ctrl
      setLoading(true)
      try {
        matches = await query.search(ctrl.signal)
      } finally {
        embedding.current = undefined
        if (mounted.current) setLoading(false)
      }
      if (
        ctrl.signal.aborted ||
        (!job && latest.current !== draft) ||
        chat.latest.current !== current
      )
        return
    }
    if (chat.send(input.text, files, current, matches)) {
      if (job) queue.put()
      else clear()
      sent()
    }
  }
  useEffect(() => {
    if (
      !active ||
      !waiting ||
      !queue.ready ||
      handled.current === waiting.signal ||
      kb.queued.pending ||
      loading
    )
      return
    handled.current = waiting.signal
    if (chat.review || recording) {
      queue.put({ ...waiting, paused: true })
      return
    }
    void submit(waiting)
  }, [active, waiting, queue.ready, kb.queued.pending, loading])
  return (
    <div className="composer-wrap">
      {showTools && (
        <Suspense>
          <Tools chat={chat} close={() => setShowTools(false)} />
        </Suspense>
      )}
      {chat.tools.pending.map((p) => (
        <section className="pro-review" key={p.id} role="region" aria-label="工具单次审批">
          <strong>
            核对本次调用 · {p.tool.server} · {p.tool.name}
          </strong>
          <p>可能产生写入或其他副作用。仅批准下列参数，结果将返回模型。</p>
          <pre>{p.args}</pre>
          <div className="row wrap">
            <OpticalButton onClick={() => p.decide(false)}>拒绝调用</OpticalButton>
            <OpticalButton variant="primary" onClick={() => p.decide(true)}>
              仅批准本次
            </OpticalButton>
          </div>
        </section>
      ))}
      {chat.review && !chat.review.canvas && (
        <Suspense>
          <ReviewBar
            chat={chat}
            compact={compact}
            onDone={() => {
              if (pendingReview.current) queue.put()
              else clear()
              sent()
            }}
          />
        </Suspense>
      )}
      {waiting && (
        <section className="next-message" aria-label="待发消息">
          <div className="spread">
            <strong>
              {waiting.paused
                ? '已暂停 · 待确认'
                : waiting.editing
                  ? '编辑待发消息'
                  : '已排队 · 正常结束后发送'}
            </strong>
            <div className="row">
              {waiting.paused && !busy && !waiting.editing && (
                <OpticalButton
                  variant="tint"
                  disabled={loading || !!chat.review || kb.queued.pending}
                  onClick={() => void submit(waiting)}
                >
                  继续发送
                </OpticalButton>
              )}
              <OpticalButton
                disabled={
                  loading ||
                  !!chat.review ||
                  (waiting.editing &&
                    !waiting.draft.text.trim() &&
                    !waiting.draft.attachments.length)
                }
                variant="ghost"
                onClick={() =>
                  queue.put({
                    ...waiting,
                    editing: !waiting.editing,
                    paused: waiting.paused || !busy,
                  })
                }
              >
                {waiting.editing ? '保存排队' : '编辑排队'}
              </OpticalButton>
              <OpticalButton
                aria-label="取消排队"
                iconOnly
                variant="ghost"
                onClick={() => {
                  if (pendingReview.current) {
                    chat.cancelReview()
                    embedding.current?.abort()
                  }
                  queue.put()
                }}
              >
                <X size={15} />
              </OpticalButton>
            </div>
          </div>
          {waiting.editing ? (
            <textarea
              autoFocus
              className="input"
              aria-label="编辑待发内容"
              value={waiting.draft.text}
              rows={2}
              onChange={(e) =>
                queue.put({ ...waiting, draft: { ...waiting.draft, text: e.target.value } })
              }
            />
          ) : (
            <p>
              {waiting.draft.text || '附件消息'}
              {waiting.draft.attachments.length
                ? ' · ' + waiting.draft.attachments.length + ' 个附件'
                : ''}
            </p>
          )}
        </section>
      )}
      {needsVision && (
        <div className="vision-warning" role="alert">
          所选模型未标注视觉能力。
          {hasVision ? (
            <button type="button" disabled={busy} onClick={chat.chooseVision}>
              换用视觉模型
            </button>
          ) : (
            '请移除图片或切换模型。'
          )}
        </div>
      )}
      <div className="composer-shortcuts">
        <FavoriteModels chat={chat} />
        {chat.mode === 'single' && chat.capability(current).persistent && (
          <Persistent
            key={current.model + gateway.settings.baseUrl + gateway.demo}
            disabled={busy || !chat.ready || chat.conflict || hasImages || !current.group}
            requested={chat.persistentFor === current.id}
            dismiss={() => chat.setPersistentFor('')}
            prompt={composed.trim()}
            model={current.model}
            group={current.group}
            fallbacks={safeFallbacks(chat.groups(current.model))}
            conversationId={current.id}
            onDone={clear}
          />
        )}
      </div>
      <form
        className={'composer' + (drag ? ' dragging' : '')}
        inert={chat.switching}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {drag && (
          <span role="status" className="drop-hint">
            <UploadCloud size={26} />
            <strong>松开以添加图片或文本文件</strong>
            <small>支持截图、PDF、Word 与 Excel · 最多 8 个</small>
          </span>
        )}
        {slash && active && (
          <DeferredPanel
            fallback={
              <span className="slash-loading" role="status">
                载入快捷指令…
              </span>
            }
            unavailable={<small role="alert">快捷指令暂不可用，按 Esc 继续输入</small>}
          >
            <SlashMenu
              id={commandsId}
              field={field}
              token={slash}
              value={text}
              library={library}
              fill={fill}
              close={() => setSlash(undefined)}
              insert={(next, mode) => {
                setSlash(undefined)
                selection.current = next
                update({ text: next.text, attachments })
                if (mode) {
                  chat.setMode(mode)
                  if (mode === 'pipeline') configure(mode)
                }
              }}
            />
          </DeferredPanel>
        )}
        {(fetchCommand || !!urls.length) && (
          <div className="row wrap webpage-action">
            <OpticalButton variant="tint" disabled={loading} onClick={() => void fetchPages()}>
              <Globe size={15} />
              读取网页正文{urls.length ? ' · ' + urls.length : ''}
            </OpticalButton>
            {fetchError ? (
              <small className="signal" role="alert">
                {fetchError}
              </small>
            ) : (
              <small>点击后访问网址，不携带登录信息</small>
            )}
          </div>
        )}
        {(loading || attachments.length > 0 || project) && (
          <div className="attachments">
            {project && (
              <span className="project-chip">
                <Folder size={15} />
                {project.name}
                {kb.pending
                  ? ' · 检索中'
                  : kb.hybrid
                    ? ' · RRF'
                    : kb.local.length
                      ? ' · KB ' + kb.local.length
                      : ''}
              </span>
            )}
            {loading && <small role="status">读取附件中…</small>}
            {!!attachments.length && (
              <DeferredPanel
                fallback={<small role="status">正在准备附件…</small>}
                unavailable={
                  <button type="button" onClick={() => update({ ...draft, attachments: [] })}>
                    预览不可用 · 清除附件
                  </button>
                }
              >
                <AttachmentChips
                  files={attachments}
                  remove={(index) =>
                    update({ ...draft, attachments: attachments.filter((_, j) => index !== j) })
                  }
                />
              </DeferredPanel>
            )}
          </div>
        )}
        <div className="context-tools">
          <ContextMeter chat={chat} counts={counts} compact={compact} />
          <div className="context-options">
            <button
              type="button"
              className="feature-pill"
              aria-label={`工具${chat.tools.choices.length || ''} Tools · MCP`}
              aria-pressed={!!chat.tools.choices.length}
              data-title="会话工具 · 单对话可用"
              disabled={busy || chat.mode !== 'single'}
              onClick={() => setShowTools(true)}
            >
              <Wrench size={15} />
              <span>工具{chat.tools.choices.length || ''}</span>
            </button>
            <Dictation
              active={active && chat.ready && !chat.switching && !chat.conflict}
              group={primary.group}
              onBusy={setRecording}
              append={(transcript) => {
                const current = latest.current
                update({ ...current, text: current.text + (current.text ? ' ' : '') + transcript })
                field.current?.focus()
              }}
            />
            {(chat.canSearch(primary) || primary.webSearch) && (
              <button
                type="button"
                className="feature-pill"
                aria-label={searchLabel}
                data-title={searchLabel + ' · 可能额外计费'}
                aria-pressed={!!primary.webSearch}
                disabled={busy || !chat.ready || chat.switching || chat.conflict}
                onClick={() => chat.configure(0, { webSearch: !primary.webSearch })}
              >
                <Globe size={14} />
                <span>{searchLabel}</span>
              </button>
            )}
            <button
              type="button"
              className="feature-pill memory-toggle"
              aria-label="使用记忆与全局指令"
              aria-pressed={current.includeMemory !== false}
              disabled={busy || !chat.ready || chat.switching || chat.conflict}
              data-title={personal.prompt ? '使用记忆与全局指令' : '可在设置中添加记忆与全局指令'}
              onClick={() => chat.change({ includeMemory: current.includeMemory === false })}
            >
              <Brain size={15} />
              <span>记忆</span>
            </button>
          </div>
        </div>
        <textarea
          ref={field}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          onBlur={() => setSlash(undefined)}
          onSelect={(e) => {
            const { selectionStart, selectionEnd } = e.currentTarget
            setSlash((open) =>
              open && selectionStart === open.end && selectionEnd === open.end ? open : undefined,
            )
          }}
          disabled={!chat.ready || chat.switching}
          aria-label="消息输入框"
          rows={1}
          placeholder="有什么想法？输入 / 查看快捷指令"
          value={text}
          onPaste={(e) => {
            const files = clipboardFiles(e.clipboardData)
            if (files.length) {
              e.preventDefault()
              void addFiles(files)
              return
            }
            try {
              const snippet = pastedSnippet(e.clipboardData.getData('text/plain'), attachments)
              if (!snippet) return
              e.preventDefault()
              setSlash(undefined)
              update({ ...draft, attachments: [...attachments, snippet] })
            } catch (error) {
              e.preventDefault()
              notify(error instanceof Error ? error.message : '片段读取失败')
            }
          }}
          onChange={(e) => {
            const next = e.target.value
            fetchFail('')
            update({ text: next, attachments })
            if (/(^|\s)@$/.test(next) || (adapter.desktop?.folders && /(^|\s)@[^@\s]+$/.test(next)))
              setMounts(library())
            const { selectionStart, selectionEnd } = e.currentTarget
            setSlash(
              slashToken(
                next,
                selectionStart,
                selectionEnd,
                (e.nativeEvent as InputEvent).inputType,
              ),
            )
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (slash && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              setSlash({ ...slash, accept: true, fill: true })
              return
            }
            if (slash && !e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setSlash(undefined)
                return
              }
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                setSlash({ ...slash, cursor: slash.cursor + (e.key === 'ArrowUp' ? -1 : 1) })
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                setSlash({ ...slash, accept: true, fill: e.key === 'Tab' ? false : undefined })
                return
              }
            }
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !window.matchMedia?.('(pointer: coarse)').matches
            ) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="composer-actions">
          <div className="composer-tools">
            <input
              type="file"
              disabled={!chat.ready || chat.switching}
              hidden
              multiple
              ref={file}
              accept={fileAccept}
              aria-label="上传图片或文本文件"
              onChange={(e) => {
                void addFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label="添加附件"
              title="图片、PDF、DOCX、XLSX、CSV 与文本 · 本机解析"
              disabled={loading || !chat.ready || chat.switching}
              onClick={() => file.current?.click()}
            >
              {attachments.length ? <Plus size={18} /> : <Paperclip size={18} />}
            </OpticalButton>
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label="挂载本地资料"
              title="挂载本地资料"
              onClick={() => setMounts(library())}
            >
              <AtSign size={17} />
            </OpticalButton>
          </div>
          {chat.mode !== 'pipeline' ? (
            <div className="composer-route">
              {chat.ready ? (
                <ModelPicker
                  chat={chat}
                  lane={laneOf(current)}
                  onPick={(lane, level) => chat.configure(0, lane, level)}
                />
              ) : (
                <span className="subtle">正在载入模型…</span>
              )}
              {active && <ReasoningCapsule key={current.id + current.model} chat={chat} />}
            </div>
          ) : (
            <button type="button" className="pipeline-chip" onClick={() => configure('pipeline')}>
              <Workflow size={16} />
              {chat.targets.length} 步接力
            </button>
          )}
          <div className="composer-end">
            <Modes chat={chat} configure={configure} />
            <OpticalButton
              iconOnly
              variant="ghost"
              title="会话参数"
              aria-label="会话参数"
              onClick={() => configure(chat.mode)}
            >
              <SlidersHorizontal size={17} />
            </OpticalButton>
            {busy && !waiting && (
              <OpticalButton
                type="submit"
                variant="tint"
                disabled={!canSend || fetchCommand}
                className="queue-button"
              >
                排队发送
              </OpticalButton>
            )}
            {busy ? (
              <OpticalButton
                iconOnly
                variant="primary"
                className="send"
                aria-label="停止生成"
                onClick={chat.stop}
              >
                <Square size={15} fill="currentColor" />
              </OpticalButton>
            ) : (
              <OpticalButton
                iconOnly
                type="submit"
                variant="primary"
                className="send"
                disabled={!canSend}
                aria-label="发送消息"
              >
                <ArrowUp size={21} />
              </OpticalButton>
            )}
          </div>
        </div>
      </form>
      <div className="composer-note">
        <span className="source-hint">
          <i className={'work-dot' + (gateway.demo ? ' demo' : '')} />
          {!chat.ready ? '正在载入会话…' : gateway.demo ? '本地演示模式' : '实时会话'}
        </span>
        <span className="fine-print">
          {gateway.demo ? '仅在本机生成，不消耗额度' : '按实际用量计费，请核实重要信息'}
        </span>
        <span className="estimate mono" data-title={details}>
          ≈ {tokens} Tokens · {cost ? cost + (minimum ? ' 起' : '') : '价格待确认'}
        </span>
      </div>
      {mounts && (
        <OptionalPanel close={() => setMounts(null)}>
          <KnowledgePicker
            chat={chat}
            draft={draft}
            update={update}
            fill={fill}
            field={field}
            mounts={mounts}
            close={() => setMounts(null)}
          />
        </OptionalPanel>
      )}
    </div>
  )
}
