import { useCallback, useEffect, useRef, useState } from 'react'
import { pendingTask, type AsyncTask, type TaskGateway } from '@astelume/core-sdk'
import type { AsyncTaskQueue } from '@astelume/platform-bridge'
import { readPreference, savePreference } from './appearance'

const seenKey = 'astelume.workbench.seenTasks'
const localId = (id: unknown): id is string =>
  typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const mediaKey = 'astelume.studio.watching.v1'
function localIds(key: string) {
  const ids = readPreference<unknown>(key, [])
  return Array.isArray(ids) ? ids.filter(localId).slice(-256) : []
}

// Jobs live in IndexedDB. Only opaque local UUIDs of active Web media jobs
// persist here. A saved preference can never submit a request or supply auth.
// A timer follows one job, independent of other updates and the visible module.
export function useTaskMonitor(
  tasks: AsyncTaskQueue,
  client: TaskGateway | undefined,
  notify: (message: string) => void,
  background = false,
  recoverMedia = false,
) {
  const [items, setItems] = useState<AsyncTask[]>([])
  const [error, setError] = useState('')
  const [watching, setWatching] = useState<string[]>([])
  const [polling, setPolling] = useState<string[]>([])
  const [seen, setSeen] = useState(() => localIds(seenKey))
  const [tracked, setTracked] = useState(() => (recoverMedia ? localIds(mediaKey) : []))
  const activeIds = useRef(tracked)
  const report = useRef(notify)
  report.current = notify
  const record = useCallback(
    (id: string, follow: boolean) => {
      if (!recoverMedia || !localId(id) || activeIds.current.includes(id) === follow) return
      // Keep another tab's unrelated jobs, but do not start polling its new
      // submissions in this tab. Only a reload can restore the whole list.
      const update = (ids: string[]) => {
        const others = ids.filter((item) => item !== id)
        return follow ? [...others.slice(-255), id] : others
      }
      const next = update(activeIds.current)
      activeIds.current = next
      setTracked(next)
      if (!savePreference(mediaKey, update(localIds(mediaKey))))
        report.current('浏览器未保存轮询偏好，重载后请手动核对任务。')
    },
    [recoverMedia],
  )
  const followMedia = useCallback(
    (task: AsyncTask) => {
      if (task.spec.kind !== 'persistent' && pendingTask(task)) record(task.id, true)
    },
    [record],
  )
  const latest = useRef<AsyncTask[]>([])
  const ticket = useRef(0)
  const timers = useRef(new Map<string, number>())
  const pending = useRef(new Set<string>())
  const stopTimer = useCallback((id: string) => {
    window.clearInterval(timers.current.get(id))
    if (timers.current.delete(id)) setWatching([...timers.current.keys()])
  }, [])
  const pause = useCallback(
    (id: string) => {
      record(id, false)
      stopTimer(id)
    },
    [record, stopTimer],
  )
  const refresh = useCallback(async () => {
    const id = ++ticket.current
    try {
      const records = await tasks.list()
      if (id !== ticket.current) return
      latest.current = records
      for (const task of records) {
        if (!pendingTask(task) || task.spec.kind === 'persistent' || tasks.needsSave(task.id))
          record(task.id, false)
      }
      for (const key of timers.current.keys()) {
        const task = records.find((t) => t.id === key)
        if (!task || !pendingTask(task) || tasks.needsSave(key)) pause(key)
      }
      setItems(records)
      setError('')
    } catch {
      if (id !== ticket.current) return
      for (const key of timers.current.keys()) pause(key)
      setError('无法读取异步任务，请检查本地数据库。')
    }
  }, [tasks, pause, record])
  useEffect(() => {
    if (!recoverMedia) return
    function syncWatches(event: StorageEvent) {
      if (event.key !== mediaKey && event.key !== null) return
      const saved = new Set(localIds(mediaKey))
      const previous = activeIds.current
      const next = previous.filter((id) => saved.has(id))
      if (next.length === previous.length) return
      activeIds.current = next
      for (const id of previous) if (!saved.has(id)) stopTimer(id)
      setTracked(next)
      void refresh()
    }
    window.addEventListener('storage', syncWatches)
    return () => window.removeEventListener('storage', syncWatches)
  }, [recoverMedia, refresh, stopTimer])
  useEffect(() => {
    void refresh()
    const off = tasks.subscribe(() => void refresh())
    function update() {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    return () => {
      off()
      ticket.current++
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
    }
  }, [refresh, tasks])
  useEffect(() => {
    const active = timers.current
    setWatching([])
    return () => {
      active.forEach((timer) => window.clearInterval(timer))
      active.clear()
    }
  }, [tasks, client])

  const resume = useCallback(
    (task: AsyncTask) => {
      const { id } = task
      if (
        timers.current.has(id) ||
        !pendingTask(task) ||
        tasks.needsSave(id) ||
        (task.source === 'live' && (!client || !task.remoteId))
      )
        return
      followMedia(task)
      const timer = window.setInterval(
        async () => {
          if (
            (!background && document.hidden) ||
            pending.current.has(id) ||
            timers.current.get(id) !== timer
          )
            return
          const job = latest.current.find((t) => t.id === id)
          if (!job || !pendingTask(job) || tasks.needsSave(id)) return pause(id)
          pending.current.add(id)
          setPolling([...pending.current])
          try {
            const next = await tasks.advance(job, 'poll', client)
            // save() notifies subscribers before their asynchronous list() has
            // completed. Never poll the old revision during that gap.
            latest.current = latest.current.map((item) =>
              item.id === id && item.revision < next.revision ? next : item,
            )
            if (timers.current.get(id) === timer && (next.notice || !pendingTask(next))) pause(id)
          } catch {
            if (timers.current.get(id) === timer) {
              pause(id)
              notify('轮询暂停，请在工坊核对任务与原推理密钥。')
              await refresh()
            }
          } finally {
            pending.current.delete(id)
            setPolling([...pending.current])
          }
        },
        task.source === 'demo' ? 1400 : 10000,
      )
      timers.current.set(id, timer)
      setWatching([...timers.current.keys()])
    },
    [tasks, client, pause, refresh, background, notify, followMedia],
  )
  useEffect(() => {
    if (!recoverMedia || !tracked.length || error) return
    let cancelled = false
    const waiting = items.filter(
      (task) =>
        tracked.includes(task.id) &&
        !timers.current.has(task.id) &&
        task.spec.kind !== 'persistent' &&
        pendingTask(task) &&
        !tasks.needsSave(task.id) &&
        !task.notice,
    )
    for (const task of waiting) if (task.source === 'demo') resume(task)
    // Verify once for the batch and again in advance() immediately before GET.
    // A missing remote receipt stays idle, even after a crash during submission.
    if (client && waiting.some((t) => t.source === 'live' && t.remoteId))
      void client
        .binding()
        .then((binding) => {
          if (cancelled) return
          for (const task of waiting) {
            if (
              task.source === 'live' &&
              task.remoteId &&
              task.binding === binding &&
              activeIds.current.includes(task.id)
            )
              resume(task)
          }
        })
        .catch(() => {
          /* credential was revoked or changed */
        })
    return () => {
      cancelled = true
    }
  }, [items, client, recoverMedia, resume, tasks, tracked, error])
  const markSeen = useCallback((id: string) => {
    if (localId(id))
      setSeen((previous) => (previous.includes(id) ? previous : [...previous.slice(-255), id]))
  }, [])
  useEffect(() => {
    if (seen.length) savePreference(seenKey, seen)
  }, [seen])
  return {
    items,
    refresh,
    error,
    watching,
    tracked,
    polling,
    resume,
    pause,
    seen,
    markSeen,
    followMedia,
    recoverMedia,
  }
}
