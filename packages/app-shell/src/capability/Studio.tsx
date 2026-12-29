import { lazy, useEffect, useRef, useState } from 'react'
import { Aperture, Clapperboard, Images, ListChecks, RefreshCw, AudioLines } from 'lucide-react'
import {
  bindOpticalEffects,
  ModalDrawer,
  OpticalButton,
  SegmentedPill,
  StatusPill,
} from '@astelume/ui-kit'
import { DeferredPanel } from '../OptionalPanel'
import { MediaSelector, useMediaModel, type MediaChoice, type Medium } from './MediaSelector'
import { type AsyncTask, pendingTask, taskBody, mediaKind, type TaskSpec } from '@astelume/core-sdk'
import { PageHeading, SectionTitle, SelectField } from '../shared'
import { useShell } from '../context'
import { useTaskGateway } from './useTaskGateway'
import { TaskCard } from './TaskCard'
import '../utilities.css'
import './studio.css'

const VoiceStudio = lazy(() => import('./VoiceStudio').then((m) => ({ default: m.VoiceStudio })))
const Gallery = lazy(() => import('./Gallery').then((m) => ({ default: m.Gallery })))
type ImageSpec = Extract<TaskSpec, { kind: 'image' }>
type VideoSpec = Extract<TaskSpec, { kind: 'video' }>
const imageSizes = ['1024x1024', '1536x1024', '1024x1536'] as const
const videoSizes = ['1280x720', '720x1280'] as const
const dimension = (value: string) => ({ value, label: value.replace('x', ' × ') })

function MediaForm({ reuse }: { reuse?: { task: AsyncTask } }) {
  const input = useRef<HTMLTextAreaElement>(null)
  const {
    tasks,
    monitor,
    navigate,
    gateway,
    notify,
    destination,
    clearDestination,
    openDestination,
  } = useShell()
  const client = useTaskGateway()
  const [type, setType] = useState<'image' | 'video'>('image')
  const [voice, setVoice] = useState(false)
  const [voiceModel, setVoiceModel] = useState<
    MediaChoice & { kind: Extract<Medium, 'tts' | 'stt'> }
  >()
  const route = useMediaModel(type)
  useEffect(() => {
    if (destination?.page !== 'studio') return
    const entry = gateway.catalog.models.find((m) => m.id === destination.model)
    const kind = mediaKind(destination.model, entry?.endpoints)
    if (kind === 'tts' || kind === 'stt') {
      setVoice(true)
      setVoiceModel({ ...destination, kind })
    } else {
      const medium = kind ?? 'image'
      setVoice(false)
      setType(medium)
      route.choose(destination, medium)
    }
    clearDestination()
  }, [destination])
  const [prompt, setPrompt] = useState('')
  const [quality, setQuality] = useState<ImageSpec['quality']>('auto')
  const [imageSize, setImageSize] = useState<ImageSpec['size']>('1024x1024')
  const [videoSize, setVideoSize] = useState<VideoSpec['size']>('1280x720')
  const [seconds, setSeconds] = useState<VideoSpec['seconds']>(4)
  const [live, setLive] = useState(false)
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const { model, group, permitted } = route
  const image = type === 'image'
  const spec: TaskSpec = image
    ? { kind: 'image', model, prompt: prompt.trim(), size: imageSize, quality }
    : { kind: 'video', model, prompt: prompt.trim(), size: videoSize, seconds }
  const path = image ? '/v1/images/generations' : '/v1/videos'
  let preview = ''
  try {
    preview = JSON.stringify(taskBody(spec), null, 2)
  } catch {
    /* disabled until valid */
  }
  useEffect(() => {
    setLive(false)
    setReview(false)
  }, [client])
  useEffect(() => {
    setReview(false)
  }, [group, model, permitted, gateway.catalog])
  useEffect(() => {
    const task = reuse?.task
    if (!task || task.spec.kind === 'persistent') return
    const s = task.spec
    setType(s.kind)
    setVoice(false)
    route.choose({ model: s.model }, s.kind)
    setPrompt(s.prompt)
    if (s.kind === 'image') {
      setQuality(s.quality)
      setImageSize(s.size)
    } else {
      setSeconds(s.seconds)
      setVideoSize(s.size)
    }
    setLive(task.source === 'live' && !!client)
    setReview(false)
    setError('')
    requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true })
      input.current?.scrollIntoView?.({ block: 'center' })
    })
  }, [reuse])
  async function submit() {
    if (pending.current || !preview || (live && !client)) return
    if (gateway.containsSecret(preview) || (live && !permitted)) {
      setError('请检查输入中的凭据和当前密钥允许的模型。')
      return
    }
    if (live && !review) {
      setReview(true)
      return
    }
    pending.current = true
    setBusy(true)
    setReview(false)
    setError('')
    try {
      const job = await tasks.enqueue(
        spec,
        live && client
          ? { source: 'live', gateway: client.forGroup(group, route.fallbacks), confirmed: true }
          : { source: 'demo' },
      )
      if (live) monitor.followMedia(job)
      notify(live ? '已入队，请核对远端回执' : '演示任务已入队，可手动推进或恢复轮询')
      setPrompt('')
      setLive(false)
    } catch {
      setError('未能保存任务，请检查参数及本地存储。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <section className="panel padded stack studio-form opt-spotlight">
      <SectionTitle title="生成参数" icon={Aperture} />
      {gateway.account && (
        <div className="row wrap">
          <StatusPill tone={client ? 'positive' : 'neutral'}>
            {client
              ? gateway.account.token?.isDedicated
                ? '工作台专属密钥'
                : '已选账号密钥'
              : '未启用实时密钥'}
          </StatusPill>
          <button type="button" className="link" onClick={() => navigate('workbench')}>
            管理账号密钥
          </button>
        </div>
      )}
      <SegmentedPill<'image' | 'video' | 'voice'>
        label="媒体类型"
        value={voice ? 'voice' : type}
        onChange={(v) => {
          setVoice(v === 'voice')
          if (v !== 'voice') setType(v)
          setLive(false)
          setError('')
        }}
        options={[
          {
            value: 'image',
            label: (
              <>
                <Images size={16} />
                图像
              </>
            ),
          },
          {
            value: 'video',
            label: (
              <>
                <Clapperboard size={16} />
                视频
              </>
            ),
          },
          {
            value: 'voice',
            label: (
              <>
                <AudioLines size={16} />
                语音工坊
              </>
            ),
          },
        ]}
      />
      {voice ? (
        <DeferredPanel fallback={<small role="status">正在载入语音工具…</small>}>
          <VoiceStudio initial={voiceModel} />
        </DeferredPanel>
      ) : (
        <>
          <MediaSelector route={route} disabled={busy} />
          <div className="utility-pair">
            <div className="field">
              尺寸
              {image ? (
                <SelectField<ImageSpec['size']>
                  label="图像尺寸"
                  value={imageSize}
                  onChange={setImageSize}
                  options={imageSizes.map((v) => ({ ...dimension(v), value: v }))}
                />
              ) : (
                <SelectField<VideoSpec['size']>
                  label="视频尺寸"
                  value={videoSize}
                  onChange={setVideoSize}
                  options={videoSizes.map((v) => ({ ...dimension(v), value: v }))}
                />
              )}
            </div>
            {image ? (
              <div className="field">
                质量
                <SelectField<ImageSpec['quality']>
                  label="图像质量"
                  value={quality}
                  onChange={setQuality}
                  options={[
                    { value: 'auto', label: '自动' },
                    { value: 'low', label: '低' },
                    { value: 'medium', label: '中' },
                    { value: 'high', label: '高' },
                  ]}
                />
              </div>
            ) : (
              <div className="field">
                时长
                <SelectField
                  label="视频时长"
                  value={String(seconds)}
                  onChange={(v) => setSeconds(Number(v) as VideoSpec['seconds'])}
                  options={['4', '8', '12'].map((value) => ({ value, label: value + ' 秒' }))}
                />
              </div>
            )}
          </div>
          <label className="field">
            创作提示词
            <textarea
              className="input"
              rows={5}
              ref={input}
              maxLength={32000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述画面、光线、构图或镜头运动…"
            />
          </label>
          <details className="studio-details">
            <summary>查看请求参数</summary>
            <code>POST {path}</code>
            <pre>{preview || '请填写有效模型与提示词，请勿包含凭据或私密链接。'}</pre>
          </details>
          <SegmentedPill<'demo' | 'live'>
            label="提交方式"
            value={live ? 'live' : 'demo'}
            onChange={(v) => setLive(v === 'live')}
            options={[
              { value: 'demo', label: '本地演示' },
              { value: 'live', label: '实时网关', disabled: !client },
            ]}
          />
          {live ? (
            <p className="signal">
              提交可能计费。
              {image ? '图像仅接收内嵌 PNG、JPEG 或 WebP。' : '仅对接支持视频任务的兼容网关。'}{' '}
              远端取消依赖网关能力。
            </p>
          ) : (
            <p className="subtle">
              演示只模拟队列并预览参数，不生成真实媒体，不发送请求。
              {!client && '实时提交需配置推理密钥并退出演示模式。'}
            </p>
          )}
          {reuse && prompt === reuse.task.spec.prompt && (
            <small role="status">已复用参数，核对后可再次提交。</small>
          )}
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
          <OpticalButton
            variant="primary"
            disabled={busy || !preview || (live && (!client || !permitted))}
            onClick={() => void submit()}
          >
            {live ? '核对实时请求' : '提交演示任务'}
          </OpticalButton>
          {!client && (
            <OpticalButton
              variant="ghost"
              onClick={() => openDestination({ page: 'settings', section: 'gateway' })}
            >
              前往网关设置
            </OpticalButton>
          )}
          {review && live && client && (
            <ModalDrawer title="确认实时生成请求" mode="modal" onClose={() => setReview(false)}>
              <div className="stack">
                <p className="signal">
                  该请求可能产生费用。关闭客户端不会取消远端生成。请核对网关与参数。
                </p>
                <code>
                  {client.baseUrl}
                  {path}
                </code>
                <p>请求分组 · {group === 'auto' ? '自动优选' : group}</p>
                <pre className="async-prompt">{preview}</pre>
                <OpticalButton variant="primary" disabled={busy} onClick={() => void submit()}>
                  确认提交可能计费的生成任务
                </OpticalButton>
              </div>
            </ModalDrawer>
          )}
        </>
      )}
    </section>
  )
}

export default function Studio() {
  useEffect(() => bindOpticalEffects(document), [])
  const {
    monitor: { items, refresh, error, recoverMedia },
    navigate,
    adapter,
    focusTask,
  } = useShell()
  const [reused, setReused] = useState<{ task: AsyncTask }>()
  const reuse = (task: AsyncTask) => setReused({ task })
  const [filter, setFilter] = useState<'all' | 'pending' | 'done'>('all')
  useEffect(() => {
    if (focusTask) setFilter('all')
  }, [focusTask])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const pending = items.filter(pendingTask).length
  const visible = items.filter((t) => filter === 'all' || (filter === 'pending') === pendingTask(t))
  const works = visible.filter(
    (t) => t.status === 'completed' && (t.result?.type === 'image' || t.result?.type === 'video'),
  )
  const queue = visible.filter((t) => !works.includes(t))
  return (
    <>
      <PageHeading title="多模态工坊">
        <OpticalButton variant="ghost" onClick={() => navigate('workbench')}>
          对话工作台
        </OpticalButton>
      </PageHeading>
      <div className="studio-grid">
        <MediaForm reuse={reused} />
        <section className="panel padded stack studio-results">
          <SectionTitle icon={ListChecks} title="异步任务队列">
            <OpticalButton
              iconOnly
              aria-label="刷新本地任务"
              variant="ghost"
              onClick={() => void refresh()}
            >
              <RefreshCw size={16} />
            </OpticalButton>
          </SectionTitle>
          <div className="spread wrap">
            <SegmentedPill<'all' | 'pending' | 'done'>
              label="任务筛选"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: '全部' },
                { value: 'pending', label: '未完成' },
                { value: 'done', label: '已结束' },
              ]}
            />
            <StatusPill>{pending} 项未完成</StatusPill>
          </div>
          <p className="subtle">
            {recoverMedia
              ? '实时图像与视频收到回执后自动查询。刷新后仅恢复已启用的媒体轮询，实时任务须使用原网关与密钥。'
              : '选择「恢复轮询」后，切换模块仍会查询，重载或切换密钥后需重新启用。'}
            {adapter.runtime === 'tauri-desktop' ? '最小化到托盘后继续。' : '窗口隐藏时暂停。'}
            25 小时后停止本地跟踪，含持续思考的结果取回时间。
          </p>
          {error && (
            <p role="alert" className="signal">
              {error}
            </p>
          )}
          {!error && !visible.length && (
            <div className="studio-empty opt-spotlight">
              <ListChecks size={29} aria-hidden />
              <h3>{items.length ? '此分组暂无任务' : '还没有异步任务'}</h3>
              <p>在这里跟踪图像、视频和对话工作台的持续思考。</p>
            </div>
          )}
          {works.length > 0 && (
            <DeferredPanel fallback={<small role="status">正在载入画廊…</small>}>
              <Gallery works={works} reuse={reuse} refresh={refresh} />
            </DeferredPanel>
          )}
          {queue.map((task) => (
            <TaskCard key={task.id} task={task} refresh={refresh} reuse={reuse} />
          ))}
        </section>
      </div>
    </>
  )
}
