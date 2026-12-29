import { beforeEach, it, expect, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import {
  newTask,
  TaskGateway,
  transitionTask,
  taskLifetime,
  demoConversations,
  type TaskSpec,
  type Transport,
} from '@astelume/core-sdk'
import { AsyncTaskQueue, importTaskAnswer, WebPlatformAdapter } from '../src'
import { openDatabase } from '../src/history-store'
import { scopeKey } from '../src/local-db'
const spec: TaskSpec = {
  kind: 'persistent',
  model: 'gpt-6-3-astra',
  format: 'gateway',
  prompt: '处理样例',
}
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
})
it('upgrades an actual v2 header, sequence, vault and quarantined data without rewriting any of them', async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('astelume.client.v1', 2)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('vault').put('marker', 'id')
      r.result.createObjectStore('quarantine').put('bad', 'id')
      r.result
        .createObjectStore('conversations', { keyPath: 'id' })
        .createIndex('recent', ['scope', 'updatedAt', 'id'], { unique: true })
      r.result
        .createObjectStore('messages', { keyPath: ['conversationId', 'id'] })
        .createIndex('sequence', ['conversationId', 'position'], { unique: true })
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  const c = demoConversations()[0]!
  const { messages, ...meta } = c
  const tx = db.transaction(['conversations', 'messages'], 'readwrite')
  tx.objectStore('conversations').put({
    ...meta,
    scope: scopeKey(c),
    nextPosition: messages.length,
  })
  messages.forEach((payload, position) =>
    tx.objectStore('messages').put({ id: payload.id, conversationId: c.id, position, payload }),
  )
  db.close()
  const upgraded = await openDatabase()
  expect(upgraded?.version).toBe(5)
  for (const [table, expected] of [
    ['vault', 'marker'],
    ['quarantine', 'bad'],
  ] as const) {
    expect(
      await new Promise((resolve) => {
        const req = upgraded!.transaction(table).objectStore(table).get('id')
        req.onsuccess = () => resolve(req.result)
      }),
    ).toBe(expected)
  }
  upgraded?.close()
  const local = new WebPlatformAdapter().localDb
  expect(await local.getConversation(c.id)).toEqual(c)
  expect(await local.jobs.list()).toEqual([])
})
it('reopens pending tasks with explicit, idempotent import and rejects stale or terminal mutations', async () => {
  const db = new WebPlatformAdapter().localDb
  const a = new AsyncTaskQueue(db.jobs)
  const item = await a.enqueue(spec, { source: 'demo' })
  const b = new AsyncTaskQueue(new WebPlatformAdapter().localDb.jobs)
  expect((await b.list())[0]).toEqual(item)
  await expect(b.remove(item)).rejects.toThrow()
  const next = await a.advance(item, 'poll')
  await expect(b.advance(item, 'cancel')).rejects.toThrow('revision_conflict')
  const done = await b.advance(next, 'poll')
  expect(done.status).toBe('completed')
  const id = await importTaskAnswer(db, done)
  await importTaskAnswer(db, done)
  expect((await db.getConversation(id))?.messages).toHaveLength(2)
  await expect(a.advance(done, 'cancel')).rejects.toThrow()
  await a.remove(done)
  expect(await b.list()).toEqual([])
})
it('requires confirmation, binds the exact submitting credential, and does not repeat POST on reopen', async () => {
  const db = new WebPlatformAdapter().localDb
  const queue = new AsyncTaskQueue(db.jobs)
  const send = vi.fn<Transport>(async (url) =>
    Response.json({ id: 'resp_job', status: url.endsWith('cancel') ? 'cancelled' : 'in_progress' }),
  )
  const gateway = new TaskGateway('https://mock.example', 'fixture-1', send)
  await expect(
    queue.enqueue(spec, { source: 'live', gateway, confirmed: false as true }),
  ).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  const start = await queue.enqueue(spec, { source: 'live', gateway, confirmed: true })
  await queue.settled(start.id)
  const resumed = new AsyncTaskQueue(new WebPlatformAdapter().localDb.jobs)
  const [job] = await resumed.list()
  expect(job?.remoteId).toBe('resp_job')
  expect(JSON.stringify(job)).not.toContain('fixture-1')
  await expect(
    resumed.advance(job!, 'poll', new TaskGateway('https://elsewhere.example', 'fixture-1', send)),
  ).rejects.toThrow()
  await expect(
    resumed.advance(job!, 'poll', new TaskGateway('https://mock.example', 'fixture-2', send)),
  ).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(1)
  expect((await resumed.advance(job!, 'cancel', gateway)).status).toBe('cancelled')
  expect(send).toHaveBeenCalledTimes(2)
})
it('keeps uncertain cancellation pollable and reports an unknown submission without retry', async () => {
  const queue = new AsyncTaskQueue(new WebPlatformAdapter().localDb.jobs)
  const send = vi.fn<Transport>(async () => {
    throw new Error('private response')
  })
  send.mockResolvedValueOnce(Response.json({ id: 'resp_a', status: 'queued' }))
  const gateway = new TaskGateway('https://mock.example', 'fixture', send)
  const first = await queue.enqueue(spec, { source: 'live', gateway, confirmed: true })
  await queue.settled(first.id)
  const [job] = await queue.list()
  const unconfirmed = await queue.advance(job!, 'cancel', gateway)
  expect(unconfirmed).toMatchObject({ status: 'polling', notice: 'cancel_unknown' })
  const second = await queue.enqueue(spec, { source: 'live', gateway, confirmed: true })
  await queue.settled(second.id)
  const all = await queue.list()
  expect(all.find((t) => t.id === second.id)).toMatchObject({
    status: 'failed',
    notice: 'submission_unknown',
  })
  expect(JSON.stringify(all)).not.toContain('private response')
  expect(send).toHaveBeenCalledTimes(3)
})
it('expires locally after the 25 hour retrieval window and supports queued cancellation without a real submission', async () => {
  const db = new WebPlatformAdapter().localDb
  const q = new AsyncTaskQueue(db.jobs)
  const job = newTask(spec, undefined, Date.now() - taskLifetime)
  await db.jobs.save(job)
  expect((await q.list())[0]?.status).toBe('expired')
  const pending = newTask(spec)
  await db.jobs.save(pending)
  expect((await q.advance(pending, 'cancel')).status).toBe('cancelled')
  await expect(db.jobs.save(transitionTask(pending, { status: 'running' }))).rejects.toThrow()
})
it('retains a volatile receipt on storage failure, freezes submitted parameters and retries only the write', async () => {
  const storage = new WebPlatformAdapter().localDb.jobs
  let full = true
  const queue = new AsyncTaskQueue({
    ...storage,
    save: async (job) => {
      if (job.remoteId && full) throw new Error('quota')
      return storage.save(job)
    },
  })
  const send = vi.fn<Transport>(async () =>
    Response.json({ id: 'resp_receipt', status: 'in_progress' }),
  )
  const gateway = new TaskGateway('https://fixture.example', 'fixture-key', send)
  const request = { ...spec }
  const promise = queue.enqueue(request, { source: 'live', gateway, confirmed: true })
  request.prompt = 'changed after clicking'
  const item = await promise
  await queue.settled(item.id)
  expect(JSON.parse(String(send.mock.calls[0]![1].body)).input).toBe(spec.prompt)
  expect(queue.needsSave(item.id)).toBe(true)
  expect((await queue.list())[0]?.remoteId).toBe('resp_receipt')
  expect((await storage.list())[0]?.remoteId).toBeUndefined()
  await expect(queue.retrySave(item.id)).rejects.toThrow()
  full = false
  await queue.retrySave(item.id)
  expect(queue.needsSave(item.id)).toBe(false)
  expect((await storage.list())[0]?.remoteId).toBe('resp_receipt')
  expect(send).toHaveBeenCalledTimes(1)
})
