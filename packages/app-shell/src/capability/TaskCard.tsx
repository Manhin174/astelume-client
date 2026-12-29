import { useEffect, useRef, useState } from 'react'
import type { Reuse } from './Gallery'
import { Maximize2, RotateCcw, Clock3, Download, Trash2 } from 'lucide-react'
import {
  decodeBase64Bytes,
  pendingTask,
  type TaskState,
  type TaskNotice,
  type AsyncTask,
} from '@astelume/core-sdk'
import { importTaskAnswer } from '@astelume/platform-bridge'
import { OpticalButton, StatusPill } from '@astelume/ui-kit'
import { useShell } from '../context'
import { useTaskGateway } from './useTaskGateway'
import { exportFile } from '../exportFile'
import ImageLightbox from '../ImageLightbox'

const labels: Record<TaskState, string> = {
  queued: '已入队',
  running: '提交中',
  polling: '等待结果',
  completed: '已完成',
  failed: '未完成请求',
  cancelled: '已取消',
  expired: '已过期',
}
const notices: Record<TaskNotice, string> = {
  submission_unknown: '未取得可靠回执，服务端可能已经受理。请先核对订单，切勿重复提交。',
  rejected: '远端未完成请求，请检查模型、参数及授权。',
  poll_failed: '未取得有效状态，请稍后重试查询。没有重新提交任务。',
  cancel_unknown: '远端未确认取消，任务可能仍在执行或计费。请查询状态或在网关核对。',
  local_only: '仅停止本地跟踪，无法确认远端是否已停止，仍可能计费。',
  unavailable: '结果暂不可用。',
}
const types = { image: '图像', video: '视频', persistent: '持续思考' }
function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((t) => String(t).padStart(2, '0'))
    .join(':')
}
export interface ArtControls {
  view: (video?: string) => void
  selected: number
  disabled: boolean
  choose: () => void
}
function ResultView({ task, art }: { task: AsyncTask; art?: ArtControls }) {
  const { tasks, adapter, notify, gateway } = useShell()
  const client = useTaskGateway()
  const [media, setMedia] = useState<{
    url: string
    bytes: Uint8Array<ArrayBuffer>
    extension: 'png' | 'jpg' | 'webp' | 'mp4'
  }>()
  const [busy, setBusy] = useState(false)
  const [lightbox, setLightbox] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const result = task.result
  useEffect(() => {
    const { result: r } = task
    if (r?.type !== 'image') return
    const bytes = decodeBase64Bytes(r.base64)
    const url = URL.createObjectURL(new Blob([bytes], { type: r.mime }))
    setMedia({
      url,
      bytes,
      extension: r.mime === 'image/jpeg' ? 'jpg' : r.mime === 'image/png' ? 'png' : 'webp',
    })
    return () => URL.revokeObjectURL(url)
  }, [task.id])
  useEffect(
    () => () => {
      if (media?.extension === 'mp4') URL.revokeObjectURL(media.url)
    },
    [media],
  )
  useEffect(
    () => () => {
      controller.current?.abort()
    },
    [],
  )
  async function perform(op: 'save' | 'import' | 'load') {
    if (!result || busy) return
    setBusy(true)
    setError('')
    try {
      if (op === 'import') {
        if ((task.source === 'demo') !== gateway.demo) throw new Error()
        const id = await importTaskAnswer(adapter.localDb, task, client)
        window.dispatchEvent(new CustomEvent('astelume:open-conversation', { detail: id }))
        window.dispatchEvent(new Event('astelume:history'))
        notify('任务回答已保存到对话')
      } else if (op === 'load') {
        const abort = new AbortController()
        controller.current = abort
        const bytes = await tasks.video(task, client, abort.signal)
        if (abort.signal.aborted) return
        setMedia({
          url: URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' })),
          bytes,
          extension: 'mp4',
        })
      } else if (media) {
        if (adapter.shell.saveMedia) {
          if (!(await adapter.shell.saveMedia(task.id, media.bytes, media.extension))) return
        } else {
          const link = document.createElement('a')
          link.href = media.url
          link.download = 'astelume-' + task.id + '.' + media.extension
          document.body.append(link)
          link.click()
          link.remove()
        }
        notify('已导出本地产物')
      } else if ('text' in result) {
        const demo = result.type === 'preview'
        if (
          await exportFile(
            adapter,
            'astelume-' + task.id + (demo ? '.json' : '.md'),
            result.text,
            demo ? 'application/json' : 'text/markdown',
          )
        )
          notify('已导出任务结果')
      }
    } catch {
      setError(
        op === 'import'
          ? '无法导入，请检查原会话、演示模式和提交时的网关身份。'
          : op === 'load'
            ? '无法获取 MP4，请核对网关身份、有效期及 64 MiB 上限。'
            : '未能导出，请检查文件类型与写入权限。',
      )
    } finally {
      setBusy(false)
    }
  }
  if (!result) return null
  return (
    <div className="utility-result">
      {!art && (
        <strong>{result.type === 'preview' ? '演示参数预览 · 未生成媒体' : '任务结果'}</strong>
      )}
      {'text' in result && <pre>{result.text}</pre>}
      {media &&
        (media.extension === 'mp4' ? (
          <video controls preload="metadata" src={media.url} aria-label="视频产物" />
        ) : (
          <button
            className="art-preview"
            type="button"
            aria-label={'放大预览 ' + task.spec.prompt.slice(0, 48)}
            onClick={() => (art ? art.view() : setLightbox(true))}
          >
            <img alt="生成的图像" loading="lazy" decoding="async" src={media.url} />
            <Maximize2 size={19} />
          </button>
        ))}
      {lightbox && result.type === 'image' && (
        <ImageLightbox
          initial={0}
          images={[
            {
              src: 'data:' + result.mime + ';base64,' + result.base64,
              name: task.spec.model,
              caption: task.spec.prompt,
              alt: '生成的图像',
            },
          ]}
          close={() => setLightbox(false)}
        />
      )}
      <div className="row wrap">
        {art && media && media.extension === 'mp4' && (
          <OpticalButton onClick={() => art.view(media.url)}>放大视频</OpticalButton>
        )}
        {art && result.type === 'image' && (
          <OpticalButton
            disabled={art.disabled}
            aria-pressed={art.selected !== -1}
            onClick={art.choose}
          >
            {art.selected === -1 ? '加入对比' : art.selected === 0 ? '已选 A' : '已选 B'}
          </OpticalButton>
        )}
        {result.type === 'video' && !media && (
          <OpticalButton disabled={busy || !client} onClick={() => void perform('load')}>
            从原网关加载 MP4
          </OpticalButton>
        )}
        {result.type === 'text' && (
          <OpticalButton variant="tint" disabled={busy} onClick={() => void perform('import')}>
            导入对话
          </OpticalButton>
        )}
        {('text' in result || media) && (
          <OpticalButton disabled={busy} onClick={() => void perform('save')}>
            <Download size={15} />
            {result.type === 'preview' ? '导出参数' : '导出结果'}
          </OpticalButton>
        )}
      </div>
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
    </div>
  )
}
export function TaskCard({
  task,
  refresh,
  reuse,
  art,
}: {
  task: AsyncTask
  refresh: () => Promise<void>
  reuse: Reuse
  art?: ArtControls
}) {
  const { tasks, monitor } = useShell()
  const client = useTaskGateway()
  const [acting, setBusy] = useState(false)
  const auto = monitor.watching.includes(task.id)
  // A user can opt out of restoration even before the original gateway
  // credential is back. Pausing never invokes the provider.
  const restoring = !auto && !!task.remoteId && monitor.tracked.includes(task.id)
  const busy = acting || monitor.polling.includes(task.id)
  const card = useRef<HTMLElement>(null)
  const { markSeen } = monitor
  useEffect(() => {
    if (task.status !== 'completed' || !card.current) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !document.hidden) {
        markSeen(task.id)
        observer.disconnect()
      }
    })
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [task.id, task.status, markSeen])
  const [remove, setRemove] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)
  const pending = pendingTask(task)
  const demo = task.source === 'demo'
  const canPoll = demo || !!(task.remoteId && client)
  const canCancel = demo || !!client || !task.remoteId
  const submitting = tasks.isSubmitting(task.id)
  const needsSave = tasks.needsSave(task.id)
  const action = async (op: 'poll' | 'cancel' | 'remove' | 'save') => {
    if (busy) return
    setBusy(true)
    setError('')
    monitor.pause(task.id)
    try {
      if (op === 'remove') await tasks.remove(task)
      else if (op === 'save') await tasks.retrySave(task.id)
      else {
        const next = await tasks.advance(task, op, client)
        if (auto && op === 'poll' && !next.notice && pendingTask(next)) monitor.resume(next)
      }
    } catch {
      monitor.pause(task.id)
      setError(
        op === 'save'
          ? '本地保存失败，请检查剩余空间。没有重新发送请求。'
          : '操作未完成，请刷新并确认仍在使用提交时的网关与推理密钥。',
      )
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => {
      if (!document.hidden) {
        setNow(Date.now())
        if (Date.now() >= task.expiresAt) void refresh()
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [pending, task.expiresAt, refresh])
  return (
    <article
      ref={card}
      className={'studio-task stack opt-spotlight' + (art ? ' art-card' : '')}
      id={'task-' + task.id}
      tabIndex={-1}
      aria-label={types[task.spec.kind] + '任务'}
    >
      {art && <ResultView task={task} art={art} />}
      {!art && (
        <div className="spread wrap">
          <h3>
            {types[task.spec.kind]} <span className="subtle">{demo ? '本地演示' : '实时网关'}</span>
          </h3>
          <StatusPill
            tone={
              task.status === 'completed'
                ? 'positive'
                : task.status === 'failed'
                  ? 'negative'
                  : 'neutral'
            }
          >
            {labels[task.status]}
          </StatusPill>
        </div>
      )}
      <div className="spread wrap mono">
        <code>{task.spec.model}</code>
        <span className="row">
          <Clock3 size={14} />
          {elapsed((pending ? now : task.updatedAt) - task.createdAt)}
        </span>
      </div>
      <p className="task-prompt">{task.spec.prompt}</p>
      {pending && task.progress !== undefined && (
        <div className="row mono">
          <progress aria-label="任务进度" max={100} value={task.progress} />
          {task.progress}%
        </div>
      )}
      {!art && (
        <ol aria-label="步骤时间线" className="task-timeline">
          {task.timeline.map((entry, i) => (
            <li key={i}>
              <span>{labels[entry.status]}</span>
              <time className="mono" dateTime={new Date(entry.at).toISOString()}>
                {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}
              </time>
            </li>
          ))}
        </ol>
      )}
      {!art && task.remoteId && <small className="mono">ID · {task.remoteId}</small>}
      {task.notice && (
        <p role="status" className="signal">
          {notices[task.notice]}
        </p>
      )}
      {pending && !demo && !task.remoteId && !submitting && (
        <p className="signal">缺少远端编号，提交结果未知，请前往网关核对，勿重复提交。</p>
      )}
      {pending && !demo && !client && <p className="subtle">请切回提交时的网关与实时模式。</p>}
      {pending && restoring && <p className="subtle">已保存轮询偏好，等待原网关和密钥。</p>}
      {error && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
      {needsSave && (
        <p role="alert" className="signal">
          网关回执尚未写入本地数据库。请先导出结果或释放空间后重试本地保存，关闭应用将丢失本次回执。
        </p>
      )}
      {!art && task.result && <ResultView task={task} />}
      <div className="row wrap">
        {task.spec.kind !== 'persistent' && !pending && (
          <OpticalButton variant="tint" onClick={() => reuse(task)}>
            <RotateCcw size={15} />
            复用参数再生成
          </OpticalButton>
        )}
        {needsSave ? (
          <OpticalButton disabled={busy} onClick={() => void action('save')}>
            重试本地保存
          </OpticalButton>
        ) : pending ? (
          <>
            <OpticalButton
              disabled={busy || (!canPoll && !restoring)}
              variant="tint"
              onClick={() => (auto || restoring ? monitor.pause(task.id) : monitor.resume(task))}
            >
              {auto || restoring ? '暂停轮询' : '恢复轮询'}
            </OpticalButton>
            <OpticalButton disabled={busy || !canPoll} onClick={() => void action('poll')}>
              查询一次
            </OpticalButton>
            <OpticalButton
              disabled={busy || !canCancel}
              variant="ghost"
              onClick={() => void action('cancel')}
            >
              {!demo && !task.remoteId ? '仅停止本地跟踪' : '取消任务'}
            </OpticalButton>
          </>
        ) : (
          <>
            <OpticalButton
              variant="ghost"
              disabled={busy}
              onClick={() => (remove ? void action('remove') : setRemove(true))}
            >
              <Trash2 size={15} />
              {remove ? '确认删除本地记录' : '删除记录'}
            </OpticalButton>
            {remove && <OpticalButton onClick={() => setRemove(false)}>保留</OpticalButton>}
          </>
        )}
      </div>
    </article>
  )
}
