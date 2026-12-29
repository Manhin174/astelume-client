import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { replyVersions } from '@astelume/core-sdk'
import { Download, History, Maximize2, Minimize2 } from 'lucide-react'
import { CodeFrame, ModalDrawer, OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import { CopyButton, SelectField } from '../shared'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { checkpoint, type SnapshotBook } from './snapshots'
import './artifact.css'
import type { Artifact } from './artifacts'
import type { Chat } from './useConversations'
import { canvasPrompt, replacement } from './canvasModel'
import type { EditState } from './Canvas'
type Mode = 'preview' | 'edit' | 'split' | 'diff'
export type CanvasDraft = { base: string; mode: Mode; state: EditState }
const PreviewTools = lazy(() => import('./PreviewTools'))
const Review = lazy(() => import('./ReviewBar'))
const Canvas = lazy(() => import('./Canvas'))
const Compare = lazy(() => import('./Canvas').then((m) => ({ default: m.Diff })))

function Sandbox({ item }: { item: Artifact }) {
  const [result, setResult] = useState<{ html: string; scripts: boolean; svg?: string } | null>()
  const { adapter } = useShell()
  useEffect(() => {
    let mounted = true
    // Coalesce keystrokes, and never let an older asynchronous diagram win.
    const timer = window.setTimeout(
      () => {
        void import('./preview')
          .then((module) => module.preview(item))
          .then((data) => {
            if (mounted) setResult(data)
          })
          .catch(() => {
            if (mounted) setResult(null)
          })
      },
      item.kind === 'mermaid' ? 260 : 110,
    )
    return () => {
      mounted = false
      window.clearTimeout(timer)
    }
  }, [item.source, item.kind])
  if (result === undefined) return <p role="status">正在生成离线预览…</p>
  if (!result)
    return (
      <div className="stack">
        <p className="signal" role="alert">
          预览失败，请检查语法或离线资源。已显示源码。
        </p>
        <CodeFrame code={item.source} language={item.language} copy={adapter.shell.copyText} />
      </div>
    )
  return (
    <Suspense fallback={<p role="status">正在加载视口…</p>}>
      <PreviewTools item={item} svg={result.svg}>
        <iframe
          title={item.title + ' 隔离预览'}
          sandbox={result.scripts ? 'allow-scripts' : ''}
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; display-capture 'none'"
          srcDoc={result.html}
        />
      </PreviewTools>
    </Suspense>
  )
}

export function ArtifactPane({
  request,
  drafts,
  snapshots,
  chat,
  item,
  items,
  select,
  full,
  toggle,
}: {
  request?: { view?: 'edit' | 'preview' } | null
  item: Artifact
  drafts: Map<string, CanvasDraft>
  snapshots: SnapshotBook
  chat: Chat
  items: Artifact[]
  select: (a: Artifact) => void
  full: boolean
  toggle: () => void
}) {
  const { adapter, notify, gateway } = useShell()
  const [compare, setCompare] = useState<{ label: string; source: string }>()
  const [, refreshHistory] = useState(0)
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [custom, setCustom] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const saved = drafts.get(item.id)
  const initial = saved?.base === item.source ? saved : undefined
  const [mode, setMode] = useState<Mode>(request?.view ?? initial?.mode ?? 'preview')
  const [source, showSource] = useState(false)
  useEffect(() => {
    if (!request?.view) return
    setMode(request.view)
    showSource(false)
  }, [request])
  const [state, setState] = useState<EditState>(initial?.state ?? { draft: item.source })
  useEffect(() => {
    if (state.draft === item.source && state.proposed === undefined && !state.pending)
      drafts.delete(item.id)
    else drafts.set(item.id, { base: item.source, mode, state })
  }, [drafts, item.id, item.source, state, mode])
  const text = state.proposed ?? state.draft
  const current = chat.current.messages.find((m) => m.id === item.messageId)
  const replies = current ? replyVersions(current) : []
  const active = current?.version ?? Math.max(0, replies.length - 1)
  const past = active !== item.version
  const disabled = chat.busy || chat.switching || chat.conflict
  const selected = (mode === 'edit' || mode === 'split') && range[1] > range[0] ? range : undefined
  const locked =
    disabled ||
    !!state.pending ||
    !!chat.review ||
    chat.mode !== 'single' ||
    current?.state !== 'complete'
  function assist(instruction: string) {
    if (locked || !item.range || !instruction.trim()) return
    try {
      const [start, end] = selected ?? [0, text.length]
      const question = canvasPrompt(item, text, instruction, selected)
      chat.send(question, [], chat.current, [], 'send', (answerId) => {
        setState({ draft: text, pending: { answerId, start, end } })
        setCustom('')
        setCustomOpen(false)
      })
    } catch {
      notify('请检查产物和所选范围', { tone: 'caution' })
    }
  }
  useEffect(() => {
    if (!state.pending || chat.busy) return
    const { answerId, start, end } = state.pending
    const result = chat.current.messages.find((m) => m.id === answerId)
    try {
      if (!result || result.state !== 'complete' || !result.content.trim()) throw new Error()
      const next = replacement(state.draft, start, end, result.content)
      if (next === state.draft) {
        notify('本次修改没有差异')
        setState({ draft: state.draft })
        return
      }
      if (next.length > 512000) throw new Error()
      setState({ draft: state.draft, proposed: next, responseId: answerId })
      setMode('diff')
      showSource(false)
    } catch {
      setState({ draft: state.draft })
      notify('未获得可用的修改，已保留原稿', { tone: 'caution' })
    }
  }, [chat.busy, chat.current.messages, state.pending])
  useEffect(
    () => () => {
      if (chat.review?.canvas) chat.cancelReview()
    },
    [item.id, chat.review],
  )
  const versions = items.filter((a) => a.kind === item.kind)
  const siblings = versions.filter(
    (a) => a.messageId === item.messageId && a.language === item.language,
  )
  const ordinal = siblings
    .filter((a) => a.version === item.version)
    .findIndex((a) => a.id === item.id)
  const timeline = replies.flatMap((reply, i) => {
    const artifact = siblings.filter((a) => a.version === i)[ordinal]
    return artifact ? [{ artifact, reply }] : []
  })
  const canSplit = item.range && !['code', 'diff'].includes(item.kind)
  const historyKey = JSON.stringify([
    chat.current.id,
    item.messageId,
    item.kind,
    item.language,
    ordinal,
  ])
  const history = snapshots.get(historyKey) ?? []
  const saveSnapshot = useRef<() => boolean>(() => false)
  saveSnapshot.current = () =>
    text !== item.source &&
    checkpoint(snapshots, historyKey, text, state.proposed !== undefined, gateway.containsSecret)
  useEffect(() => {
    if (!item.range || text === item.source) return
    const timer = window.setTimeout(
      () => {
        if (saveSnapshot.current()) refreshHistory((n) => n + 1)
      },
      state.proposed !== undefined ? 0 : 650,
    )
    return () => window.clearTimeout(timer)
  }, [text, item.source, state.proposed])
  useEffect(
    () => () => {
      saveSnapshot.current()
    },
    [],
  )
  function restore(source: string) {
    if (disabled || state.pending || !item.range) return
    saveSnapshot.current()
    setCompare(undefined)
    setState({ draft: source })
    setRange([0, 0])
    setMode(canSplit ? 'split' : 'edit')
    showSource(false)
    notify('已恢复到编辑器，原回答保留')
  }
  function download(value: string, filename = item.filename) {
    if (gateway.containsSecret(value) || gateway.containsSecret(filename)) {
      notify('文件可能包含凭据，请移除后再下载', { tone: 'caution' })
      return
    }
    void exportFile(adapter, filename, value, 'application/octet-stream').catch(() =>
      notify('下载失败'),
    )
  }
  function rollback(a: Artifact) {
    if (!current || disabled || a.version === active) return
    chat.version(current, a.version)
    select(a)
    notify('已恢复此回答版本')
  }
  return (
    <div className="artifact-pane">
      <header>
        {item.kind === 'diff' && mode === 'preview' && adapter.desktop?.workspace && (
          <OpticalButton disabled={disabled} onClick={() => chat.tools.openWorkspace(text)}>
            审阅工作区补丁
          </OpticalButton>
        )}
        <SegmentedPill<Mode>
          label="产物视图"
          value={mode}
          onChange={(v) => {
            setMode(v)
            showSource(false)
          }}
          options={[
            { label: '编辑', value: 'edit' },
            ...(canSplit ? [{ label: '实时分屏', value: 'split' as const }] : []),
            { label: '预览', value: 'preview' },
            { label: '差异 Diff', value: 'diff' },
          ]}
        />
        <SelectField
          label="产物版本"
          value={item.id}
          onChange={(v) => select(versions.find((a) => a.id === v)!)}
          options={versions.map((a, i) => ({
            value: a.id,
            label: 'v' + (a.version + 1) + ' · ' + a.title + ' ' + (i + 1),
          }))}
        />
        <div className="row">
          <OpticalButton
            variant="ghost"
            aria-pressed={source}
            onClick={() => {
              setMode('preview')
              showSource(!source)
            }}
          >
            源码
          </OpticalButton>
          <CopyButton value={text} label="复制产物" />
          <OpticalButton
            variant="ghost"
            iconOnly
            title="下载文件"
            aria-label="下载产物"
            onClick={() => download(text)}
          >
            <Download size={16} />
          </OpticalButton>
          <OpticalButton
            variant="ghost"
            iconOnly
            title="全屏"
            aria-label={full ? '退出全屏' : '全屏预览'}
            onClick={toggle}
          >
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </OpticalButton>
        </div>
      </header>
      {item.range && mode !== 'diff' && mode !== 'split' && (
        <div className="canvas-assist">
          <div className="row wrap">
            <small>
              {selected ? '修改选区' : '修改整份'} ·{' '}
              {gateway.demo ? '本地示例' : '发至当前对话，按量计费'}
            </small>
            {['局部润色', '修复问题', '优化排版/性能', '精简注释'].map((label) => (
              <OpticalButton
                key={label}
                variant="tint"
                disabled={locked}
                onClick={() => assist(label)}
              >
                {label}
              </OpticalButton>
            ))}
            <OpticalButton
              disabled={locked}
              aria-expanded={customOpen}
              onClick={() => setCustomOpen(!customOpen)}
            >
              自定义指令
            </OpticalButton>
          </div>
          {chat.mode !== 'single' && (
            <small>请切换到单对话后使用对话修改，避免多路重复计费。</small>
          )}
          {customOpen && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                assist(custom)
              }}
            >
              <input
                className="input"
                aria-label="Canvas 修改指令"
                placeholder="例如，调整移动端留白"
                autoFocus
                maxLength={600}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
              <OpticalButton variant="primary" type="submit" disabled={locked || !custom.trim()}>
                发送至对话
              </OpticalButton>
            </form>
          )}
          {state.pending && (
            <div className="row">
              <span role="status">正在对话中生成修改…</span>
              <OpticalButton onClick={() => chat.stop()}>停止修改</OpticalButton>
            </div>
          )}
          {chat.review?.canvas && (
            <Suspense>
              <Review
                chat={chat}
                compact={() => {
                  chat.compact()
                }}
                onDone={() => {}}
              />
            </Suspense>
          )}
        </div>
      )}
      {compare && (
        <ModalDrawer
          title={compare.label + ' 与当前草稿的差异'}
          onClose={() => setCompare(undefined)}
          footer={
            <>
              <OpticalButton onClick={() => setCompare(undefined)}>返回</OpticalButton>
              <OpticalButton
                variant="primary"
                disabled={disabled || !!state.pending}
                onClick={() => restore(compare.source)}
              >
                恢复到编辑器
              </OpticalButton>
            </>
          }
        >
          <Suspense fallback={<small>正在比较…</small>}>
            <Compare before={compare.source} after={text} />
          </Suspense>
        </ModalDrawer>
      )}
      {(timeline.length > 1 || !!history.length || text !== item.source) && (
        <details className="canvas-timeline">
          <summary>
            <History size={14} />
            版本记录 · 当前 v{active + 1}
            {history.length ? ' · ' + history.length + ' 个会话快照' : ''}
          </summary>
          <div>
            {history.map((snapshot, i) => {
              const label = '快照 ' + (history.length - i)
              return (
                <div className="spread wrap" key={label}>
                  <span>
                    {label} · {snapshot.generated ? '生成' : '编辑'}
                    <time dateTime={snapshot.createdAt}>
                      {new Date(snapshot.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}
                    </time>
                  </span>
                  <div className="row">
                    <OpticalButton
                      variant="ghost"
                      aria-label={'比较' + label}
                      disabled={snapshot.source === text}
                      onClick={() => setCompare({ label, source: snapshot.source })}
                    >
                      比较
                    </OpticalButton>
                    <OpticalButton
                      variant="tint"
                      aria-label={'恢复' + label}
                      disabled={snapshot.source === text || disabled || !!state.pending}
                      onClick={() => restore(snapshot.source)}
                    >
                      恢复
                    </OpticalButton>
                    <OpticalButton
                      variant="ghost"
                      iconOnly
                      aria-label={'下载' + label}
                      onClick={() => download(snapshot.source)}
                    >
                      <Download size={15} />
                    </OpticalButton>
                  </div>
                </div>
              )
            })}
            {timeline.map(({ artifact: a, reply }) => (
              <div className="spread wrap" key={a.id}>
                <button type="button" aria-pressed={item.id === a.id} onClick={() => select(a)}>
                  <strong>v{a.version + 1}</strong>
                  <time dateTime={reply.createdAt}>
                    {new Date(reply.createdAt).toLocaleString('zh-CN', { hour12: false })}
                  </time>
                </button>
                <div className="row wrap">
                  <OpticalButton
                    variant="ghost"
                    disabled={a.source === text}
                    aria-label={'比较回答 v' + (a.version + 1)}
                    onClick={() =>
                      setCompare({ label: '回答 v' + (a.version + 1), source: a.source })
                    }
                  >
                    比较
                  </OpticalButton>
                  <OpticalButton
                    variant="ghost"
                    iconOnly
                    aria-label={'下载回答 v' + (a.version + 1) + ' 产物'}
                    onClick={() => download(a.source, a.filename)}
                  >
                    <Download size={15} />
                  </OpticalButton>
                  {a.version === active ? (
                    <small>当前版本</small>
                  ) : (
                    <OpticalButton variant="tint" disabled={disabled} onClick={() => rollback(a)}>
                      恢复回答 v{a.version + 1}
                    </OpticalButton>
                  )}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
      {(past || text !== item.source) && (
        <div className="row wrap">
          <History size={14} />
          <small>{past ? '正在查看历史版本 · 回退会恢复整条回答' : '未应用的更改'}</small>
          {current && past && (
            <OpticalButton disabled={disabled} onClick={() => rollback(item)}>
              回退到此版本
            </OpticalButton>
          )}
        </div>
      )}
      <div className={'artifact-content' + (mode === 'split' ? ' artifact-split' : '')}>
        {mode !== 'preview' && (
          <Suspense fallback={<p role="status">正在打开编辑器…</p>}>
            {item.range ? (
              <Canvas
                chat={chat}
                item={item}
                state={state}
                onSelection={setRange}
                setState={setState}
                select={(a) => {
                  drafts.delete(item.id)
                  select(a)
                }}
                split={mode === 'split'}
                diff={mode === 'diff'}
                changeMode={(v) => setMode(v ? 'diff' : 'edit')}
              />
            ) : (
              <p>工具输出为只读，请复制到回答中再编辑。</p>
            )}
          </Suspense>
        )}
        {(mode === 'preview' || mode === 'split') &&
          (source || item.kind === 'code' || item.kind === 'diff' ? (
            <CodeFrame
              key={item.id}
              code={text}
              language={item.language}
              copy={adapter.shell.copyText}
            />
          ) : (
            <div className="artifact-output">
              <Sandbox key={item.id} item={{ ...item, source: text }} />
            </div>
          ))}
      </div>
      <small>
        {(mode === 'preview' || mode === 'split') &&
        !source &&
        (item.kind === 'html' || item.kind === 'javascript')
          ? '隔离预览 · 仅支持本地脚本与有限 DOM 操作，禁用网络。下载的源码请检查后再运行。'
          : item.filename}
      </small>
    </div>
  )
}
