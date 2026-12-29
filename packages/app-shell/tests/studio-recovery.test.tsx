// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  newTask,
  TaskGateway,
  transitionTask,
  type TaskSpec,
  type Transport,
  validTask,
  parseTaskResponse,
} from '@astelume/core-sdk'
import { AsyncTaskQueue, WebPlatformAdapter } from '@astelume/platform-bridge'
import { useTaskMonitor } from '../src/useTaskMonitor'

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z8AAAAASUVORK5CYII='
const image: TaskSpec = {
  kind: 'image',
  model: 'photo',
  prompt: 'copper petals',
  quality: 'low',
  size: '1024x1024',
}
const video: TaskSpec = {
  kind: 'video',
  model: 'film',
  prompt: 'morning light',
  seconds: 4,
  size: '1280x720',
}
const idKey = 'astelume.studio.watching.v1'
const queue = () => new AsyncTaskQueue(new WebPlatformAdapter().localDb.jobs)
const notify = vi.fn()
const ticks = new Map<number, () => Promise<void>>()
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const clock: Window = window
  const interval = clock.setInterval.bind(window)
  const clear = clock.clearInterval.bind(window)
  let id = 800
  vi.spyOn(clock, 'setInterval').mockImplementation((fn, ms, ...args) => {
    if (ms !== 10000 || typeof fn !== 'function') return interval(fn, ms, ...args)
    ticks.set(++id, fn as () => Promise<void>)
    return id
  })
  vi.spyOn(clock, 'clearInterval').mockImplementation((id) => {
    if (!id || !ticks.delete(id)) clear(id)
  })
})
afterEach(() => {
  cleanup()
  ticks.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([image, video])(
  'reopens a pending $kind in IndexedDB, polls only its original binding, and retains the completed result',
  async (spec) => {
    const transport = vi.fn<Transport>(async (_url, init) =>
      Response.json(
        init.method === 'POST'
          ? { id: 'job_100', status: 'pending', authorization: 'sensitive' }
          : {
              id: 'job_100',
              status: 'completed',
              data: [{ b64_json: png, seed: 12, url: 'https://unused.invalid/?key=sensitive' }],
              cost_cny: 0.045,
              secret: 'sensitive',
            },
      ),
    )
    const gateway = new TaskGateway('https://mock.example', 'fixture-local-alpha', transport)
    const tasks = queue()
    const submitted = await tasks.enqueue(spec, { source: 'live', confirmed: true, gateway })
    await tasks.settled(submitted.id)
    const first = renderHook(() => useTaskMonitor(tasks, gateway, notify, false, true))
    act(() => first.result.current.followMedia(submitted))
    await waitFor(() => expect(first.result.current.watching).toEqual([submitted.id]))
    first.unmount()
    expect(ticks.size).toBe(0)
    expect(JSON.parse(localStorage.getItem(idKey)!)).toEqual([submitted.id])
    const reopen = queue()
    const wrong = new TaskGateway(gateway.baseUrl, 'other-binding', transport)
    const second = renderHook(
      (key: TaskGateway | undefined) => useTaskMonitor(reopen, key, notify, false, true),
      { initialProps: undefined as TaskGateway | undefined },
    )
    await waitFor(() => expect(second.result.current.items[0]?.remoteId).toEqual('job_100'))
    second.rerender(wrong)
    await act(async () => {
      await wrong.binding()
    })
    expect(ticks.size).toBe(0)
    expect(transport).toHaveBeenCalledTimes(1)
    second.rerender(gateway)
    await waitFor(() => expect(ticks.size).toBe(1))
    await act(async () => {
      await [...ticks.values()][0]!()
    })
    await waitFor(() => expect(second.result.current.items[0]?.status).toBe('completed'))
    expect(ticks.size).toBe(0)
    expect(transport.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET'])
    expect(transport.mock.calls[1]?.[0]).toMatch(/\/job_100$/)
    const recovered = await queue().list()
    expect(recovered[0]?.result).toEqual(
      spec.kind === 'image'
        ? {
            type: 'image',
            mime: 'image/png',
            base64: png,
            seed: 12,
            cost: { value: 0.045, currency: 'CNY' },
          }
        : { type: 'video' },
    )
    expect(JSON.stringify([localStorage, recovered])).not.toMatch(
      /sensitive|fixture-local-alpha|unused\.invalid/,
    )
    expect(localStorage.getItem(idKey)).toBe('[]')
  },
)
it('never restores a paused job, desktop preference, missing receipt, or a persistent reasoning task', async () => {
  const tasks = queue()
  const send = vi.fn<Transport>(async () => Response.json({ id: 'allow_pause', status: 'pending' }))
  const gateway = new TaskGateway('https://mock.example', 'fixture-local-alpha', send)
  const job = await tasks.enqueue(image, { source: 'live', confirmed: true, gateway })
  await tasks.settled(job.id)
  const persistent = await tasks.enqueue(
    { kind: 'persistent', format: 'gateway', prompt: 'x', model: 'gpt-6-3-astra' },
    { source: 'demo' },
  )
  const queued = newTask(video, await gateway.binding())
  const db = new WebPlatformAdapter().localDb
  await db.jobs.save(queued)
  await db.jobs.save(transitionTask(queued, { status: 'running' }))
  localStorage.setItem(idKey, JSON.stringify([persistent.id, queued.id, job.id]))
  const desktop = renderHook(() => useTaskMonitor(tasks, gateway, notify, true, false))
  await waitFor(() => expect(desktop.result.current.items.length).toBe(3))
  expect(desktop.result.current.watching).toEqual([])
  desktop.unmount()
  const web = renderHook(() => useTaskMonitor(tasks, gateway, notify, false, true))
  await waitFor(() => expect(web.result.current.watching).toEqual([job.id]))
  act(() => web.result.current.pause(job.id))
  web.unmount()
  const restored = renderHook(() => useTaskMonitor(tasks, gateway, notify, false, true))
  await waitFor(() => expect(restored.result.current.items.length).toBe(3))
  expect(restored.result.current.watching).toEqual([])
  expect(ticks.size).toBe(0)
  expect(send).toHaveBeenCalledTimes(1)
})
it('preserves unrelated watches and honors a pause from another tab before the next GET', async () => {
  const jobs = queue()
  const transport = vi.fn<Transport>(async () =>
    Response.json({ id: 'pending_1', status: 'pending' }),
  )
  const gateway = new TaskGateway('https://mock.example', 'fixture-local-alpha', transport)
  const job = await jobs.enqueue(video, { source: 'live', gateway, confirmed: true })
  await jobs.settled(job.id)
  const monitor = renderHook(() => useTaskMonitor(jobs, gateway, notify, false, true))
  await waitFor(() => expect(monitor.result.current.items).toHaveLength(1))
  const other = crypto.randomUUID()
  localStorage.setItem(idKey, JSON.stringify([other, 'untrusted metadata']))
  act(() => monitor.result.current.followMedia(job))
  await waitFor(() => expect(monitor.result.current.watching).toEqual([job.id]))
  expect(JSON.parse(localStorage.getItem(idKey)!)).toEqual([other, job.id])
  const stale = [...ticks.values()][0]!
  localStorage.setItem(idKey, JSON.stringify([other]))
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: idKey }))
    await stale()
  })
  expect(monitor.result.current.watching).toEqual([])
  expect(monitor.result.current.tracked).toEqual([])
  expect(ticks.size).toBe(0)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(JSON.parse(localStorage.getItem(idKey)!)).toEqual([other])
})
it('allows disabling recovery while the original credential is unavailable', async () => {
  const jobs = queue()
  const transport = vi.fn<Transport>(async () =>
    Response.json({ id: 'image_receipt', status: 'pending' }),
  )
  const gateway = new TaskGateway('https://mock.example', 'fixture-local-alpha', transport)
  const job = await jobs.enqueue(image, { source: 'live', gateway, confirmed: true })
  await jobs.settled(job.id)
  localStorage.setItem(idKey, JSON.stringify([job.id]))
  const monitor = renderHook(
    (key: TaskGateway | undefined) => useTaskMonitor(jobs, key, notify, false, true),
    { initialProps: undefined as TaskGateway | undefined },
  )
  await waitFor(() => expect(monitor.result.current.items).toHaveLength(1))
  expect(monitor.result.current.tracked).toEqual([job.id])
  expect(ticks.size).toBe(0)
  act(() => monitor.result.current.pause(job.id))
  monitor.rerender(gateway)
  await act(async () => {
    await gateway.binding()
  })
  expect(ticks.size).toBe(0)
  expect(localStorage.getItem(idKey)).toBe('[]')
  expect(transport).toHaveBeenCalledTimes(1)
})
it('keeps only measured numeric seeds and explicit nonnegative currency amounts', () => {
  const unsafe = parseTaskResponse('image', {
    data: [{ b64_json: png, seed: 'query-string', cost: 99 }],
    cost: -1,
    currency: 'USD',
  })
  expect(unsafe.result).toEqual({ type: 'image', base64: png, mime: 'image/png' })
  expect(
    parseTaskResponse('image', { data: [{ b64_json: png }], cost_cny: null, cost_usd: 0.01 })
      .result,
  ).toMatchObject({ cost: { currency: 'USD', value: 0.01 } })
  expect(
    parseTaskResponse('image', { data: [{ b64_json: png }], cost_cny: null, cost: 0.01 }).result,
  ).not.toHaveProperty('cost')
  const parsed = parseTaskResponse('image', {
    data: [{ b64_json: png, seed: 0, cost: 0, currency: 'USD' }],
  })
  const started = transitionTask(newTask(image, '0'.repeat(64)), { status: 'running' })
  const completed = transitionTask(started, parsed)
  expect(completed.result).toMatchObject({ seed: 0, cost: { value: 0, currency: 'USD' } })
  for (const mutation of [
    { seed: 0.4 },
    { cost: { currency: 'USDT', value: 1 } },
    { cost: { currency: 'USD', value: 0, token: 'injected' } },
  ])
    expect(validTask({ ...completed, result: { ...completed.result, ...mutation } })).toBe(false)
})
