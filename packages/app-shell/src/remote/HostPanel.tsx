import { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, MonitorSmartphone, RefreshCw } from 'lucide-react'
import {
  appendEvents,
  type RemoteHost,
  type RemoteOverview,
  type HostEvent,
  type RemoteTask,
  type Approval,
  type ApprovalDecision,
} from '@astelume/core-sdk'
import type { RemoteService } from '@astelume/platform-bridge'
import { StatusPill, OpticalButton, ModalDrawer } from '@astelume/ui-kit'
import { useShell } from '../context'
import { readPreference, savePreference } from '../appearance'
import { SectionTitle, SelectField } from '../shared'
import { TaskComposer, TaskList, agents } from './Tasks'

function EventLog({ view, events }: { view: RemoteOverview; events: HostEvent[] }) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(100)
  const filtered = events.filter((e) => !filter || e.session_id === filter)
  return (
    <section className="panel padded stack">
      <SectionTitle title="会话事件流" icon={Activity}>
        <code>seq {events.at(-1)?.seq ?? 0}</code>
      </SectionTitle>
      <SelectField
        label="会话筛选"
        value={filter}
        onChange={(id) => {
          setFilter(id)
          setLimit(100)
        }}
        options={[
          { value: '', label: '全部会话与任务' },
          { value: 'audit', label: '脱敏审计' },
          ...view.sessions.map((s) => ({
            value: s.id,
            label: agents[s.agent] + ' · ' + s.workspace + ' · ' + s.id.slice(0, 8),
          })),
          ...view.tasks.map((t) => ({ value: t.task_id, label: '任务 · ' + t.path })),
        ]}
      />
      {!filtered.length && (
        <p className="subtle">暂无事件。主机只观察获准工作区内的 Codex 与 Claude Code 会话记录。</p>
      )}
      <ol className="remote-events" aria-label="结构化事件">
        {filtered
          .slice(-limit)
          .reverse()
          .map((e) => (
            <li key={e.seq}>
              <span className="row wrap">
                <code>#{e.seq}</code>
                <time className="mono">{new Date(e.time * 1000).toLocaleTimeString('zh-CN')}</time>
                <span className="tag">{e.kind}</span>
              </span>
              <p>{e.summary}</p>
            </li>
          ))}
      </ol>
      {filtered.length > limit && (
        <OpticalButton variant="ghost" onClick={() => setLimit(limit + 100)}>
          显示更早的事件
        </OpticalButton>
      )}
    </section>
  )
}

export function HostPanel({
  host,
  service,
  reload,
}: {
  host: RemoteHost
  service: RemoteService
  reload: () => Promise<void>
}) {
  const { notify, adapter, observeRemote } = useShell()
  const [view, setView] = useState<RemoteOverview>()
  const [events, setEvents] = useState<HostEvent[]>([])
  const log = useRef<HostEvent[]>([])
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    observeRemote(
      connected
        ? (view?.tasks ?? [])
            .filter((t) => t.approvals.at(-1)?.status === 'pending')
            .map((t) => ({ id: t.task_id, label: t.workspace + ' / ' + t.path }))
        : null,
    )
  }, [connected, view, observeRemote])
  useEffect(() => () => observeRemote(null), [observeRemote])
  const [online, setOnline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<{ id: string; label: string } | null>(null)
  const key = 'astelume.approval.' + host.id + '.' + host.device_id
  const [uncertain, setUncertain] = useState(() => {
    const saved = readPreference<unknown>(key, '')
    return typeof saved === 'string' && /^[a-z0-9-]{1,64}$/i.test(saved) ? saved : ''
  })
  const pendingId = useRef(uncertain)
  const executing = useRef(false)
  const revision = useRef(0)
  const merge = useCallback((task: RemoteTask) => {
    revision.current++
    setView((v) =>
      v ? { ...v, tasks: [task, ...v.tasks.filter((t) => t.task_id !== task.task_id)] } : v,
    )
  }, [])
  const reconcile = useCallback(
    async (approvalId: string) => {
      try {
        const task = await service.reconcile(host.id, approvalId)
        merge(task)
        if (pendingId.current === approvalId) {
          pendingId.current = ''
          savePreference(key, '')
          setUncertain('')
        }
        setError('')
      } catch {
        setError('主机暂未确认审批结果，请重连后再次查询。')
      }
    },
    [service, host.id, merge, key],
  )
  const refresh = useCallback(async () => {
    const ticket = ++revision.current
    try {
      const data = await service.overview(host.id)
      if (ticket !== revision.current) return
      setView(data)
      setError('')
      if (pendingId.current && !executing.current) await reconcile(pendingId.current)
    } catch {
      if (ticket === revision.current) setError('无法获取主机状态，请核对通道及设备授权。')
    }
  }, [host.id, service, key, reconcile])
  useEffect(() => {
    if (!connected) return
    let live = true,
      timer: number | undefined,
      backoff = 1000,
      stop: (() => void) | undefined
    function connect() {
      if (!live) return
      let established = false,
        closed = false
      const stream = service.watch(host.id, log.current.at(-1)?.seq ?? 0, (items) => {
        if (!live || closed) return
        if (items.length) {
          try {
            log.current = appendEvents(log.current, items)
            setEvents(log.current)
          } catch {
            closed = true
            stop?.()
            return
          }
        }
        if (
          !established ||
          items.some((e) => e.kind === 'status' || e.kind === 'audit' || e.kind === 'diff')
        )
          void refresh()
        if (!established) {
          established = true
          adapter.capabilities.remote.state = 'running'
          backoff = 1000
          setOnline(true)
        }
      })
      stop = stream.stop
      void stream.done
        .catch(() => undefined)
        .finally(() => {
          if (!live) return
          closed = true
          setOnline(false)
          adapter.capabilities.remote.state = 'degraded'
          setError('事件流已断开，将从上次游标重连。若设备已撤销，请移除本机记录。')
          timer = window.setTimeout(connect, backoff)
          backoff = Math.min(30000, backoff * 2)
        })
    }
    connect()
    return () => {
      live = false
      window.clearTimeout(timer)
      stop?.()
      revision.current++
      adapter.capabilities.remote.state = 'available'
    }
  }, [service, host.id, connected, adapter, refresh])
  async function run(operation: () => Promise<void>) {
    if (executing.current) return false
    executing.current = true
    setBusy(true)
    setError('')
    try {
      await operation()
      return true
    } catch {
      setError('操作未确认，请刷新核对主机状态。客户端不会自动重派。')
      return false
    } finally {
      executing.current = false
      setBusy(false)
    }
  }
  const decide = (a: Approval, decision: ApprovalDecision) =>
    void run(async () => {
      if (pendingId.current) return
      pendingId.current = a.approval_id
      setUncertain(a.approval_id)
      savePreference(key, a.approval_id)
      const result = await service.decide(host.id, a, decision)
      merge(result)
      pendingId.current = ''
      savePreference(key, '')
      setUncertain('')
      if (result.approvals.find((s) => s.approval_id === a.approval_id)?.status === 'pending')
        notify('主机仍显示待审批，请先检查操作内容')
    })
  return (
    <div className="stack">
      <section className="panel padded stack">
        <SectionTitle title="已配对主机" icon={MonitorSmartphone}>
          <StatusPill tone={online ? 'positive' : connected ? 'caution' : 'neutral'}>
            {online ? '已连接' : connected ? '正在连接' : '未连接'}
          </StatusPill>
        </SectionTitle>
        <div className="spread wrap">
          <div className="stack remote-tight">
            <code>{host.address}</code>
            <small className="mono">主机指纹 · {host.id}</small>
            <small>本机 · {host.label}</small>
          </div>
          <div className="row wrap">
            {online && (
              <OpticalButton disabled={busy} onClick={() => void refresh()}>
                <RefreshCw size={15} />
                刷新状态
              </OpticalButton>
            )}
            <OpticalButton
              disabled={busy}
              variant="primary"
              onClick={() => {
                setConnected(!connected)
                setOnline(false)
                setError('')
              }}
            >
              {connected ? '断开连接' : '连接并观察'}
            </OpticalButton>
            <OpticalButton
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirm({ id: '', label: host.label })}
            >
              移除本机记录
            </OpticalButton>
          </div>
        </div>
        {connected && (
          <small>切换页面后仍观察此主机，待审批任务会出现在工作台。断开连接可停止观察。</small>
        )}
        {view?.devices.map((d) => (
          <div className="spread wrap remote-device" key={d.id}>
            <span>
              {d.label} {d.id === host.device_id ? '· 当前设备' : ''} <code>{d.id}</code>
            </span>
            <OpticalButton variant="ghost" disabled={!online || busy} onClick={() => setConfirm(d)}>
              撤销设备
            </OpticalButton>
          </div>
        ))}
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
      </section>
      {view && (
        <div className="remote-grid">
          <div className="stack">
            <TaskComposer
              view={view}
              busy={busy || !online || !!uncertain}
              submit={(task) => run(async () => merge(await service.submit(host.id, task)))}
            />
            <EventLog view={view} events={events} />
          </div>
          <TaskList
            tasks={view.tasks}
            busy={busy || !online}
            uncertain={uncertain}
            decide={decide}
            reconcile={(id) => void reconcile(id)}
            cancel={(id) => void run(async () => merge(await service.cancel(host.id, id)))}
          />
        </div>
      )}
      {confirm && (
        <ModalDrawer
          mode="modal"
          title={confirm.id ? '撤销设备' : '移除本机配对记录'}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <OpticalButton onClick={() => setConfirm(null)}>取消</OpticalButton>
              <OpticalButton
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (confirm.id) await service.revoke(host.id, confirm.id)
                    if (!confirm.id || confirm.id === host.device_id) {
                      setConnected(false)
                      await service.forget(host.id)
                      await reload()
                    } else await refresh()
                    setConfirm(null)
                  })
                }
              >
                确认{confirm.id ? '撤销' : '移除'}
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <strong>{confirm.label}</strong>
            <p>
              {confirm.id
                ? '立即终止此设备的访问并取消待执行动作。再次配对需生成新密钥。'
                : '将删除本机设备私钥。此操作无法撤销主机上的记录，建议先在主机或已连接的设备上撤销。'}
            </p>
          </div>
        </ModalDrawer>
      )}
    </div>
  )
}
