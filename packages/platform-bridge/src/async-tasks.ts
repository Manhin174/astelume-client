import {
  pendingTask,
  type TaskGateway,
  type AsyncTask,
  type TaskSpec,
  type TaskUpdate,
  type ChatMessage,
  type Conversation,
} from '@astelume/core-sdk'
import type { AsyncJobStore, LocalDb } from './types'

export type Submission =
  { source: 'demo' } | { source: 'live'; gateway: TaskGateway; confirmed: true }
const failed = '任务已变化，请刷新队列核对'
const credentials = '请切回提交任务时的网关与推理密钥'
async function demoUpdate(job: AsyncTask): Promise<TaskUpdate> {
  const { taskBody } = await import('./jobPolicy')
  const spec = job.spec
  if (job.status === 'running') return { status: 'polling', progress: 20 }
  if ((job.progress ?? 0) < 65) return { status: 'polling', progress: 65 }
  return {
    status: 'completed',
    result:
      spec.kind === 'persistent'
        ? {
            type: 'text',
            text: '本地演示 · 持续思考任务已完成。\n\n这是一条用于验证轮询、取消与导入流程的示例回复，没有调用模型。',
          }
        : {
            type: 'preview',
            text: JSON.stringify({ demo: true, request: taskBody(spec) }, null, 2),
          },
  }
}
async function verify(job: AsyncTask, gateway?: TaskGateway) {
  if (job.source !== 'live' || !gateway || (await gateway.binding()) !== job.binding)
    throw new Error(credentials)
  return gateway
}
/** Only enqueue can submit. Neither mount, polling nor a lost acknowledgement
 * ever repeats the POST. CAS in the backing store arbitrates multiple tabs. */
export class AsyncTaskQueue {
  private submissions = new Map<string, { abort: AbortController; done: Promise<void> }>()
  private listeners = new Set<() => void>()
  // Keep a receipt in this session if the disk fills after a provider call.
  // Re-saving it must never repeat a POST or overwrite a newer revision.
  private receipts = new Map<string, AsyncTask>()
  constructor(private jobs: AsyncJobStore) {}
  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private emit() {
    for (const fn of this.listeners) fn()
  }
  private async write(task: AsyncTask) {
    await this.jobs.save(task)
    this.emit()
    return task
  }
  private async receive(job: AsyncTask, update: TaskUpdate) {
    const { transitionTask } = await import('./jobPolicy')
    const next = transitionTask(job, update)
    try {
      return await this.write(next)
    } catch (e) {
      if (e === 'revision_conflict' || (e instanceof Error && e.message === 'revision_conflict'))
        throw e
      this.receipts.set(next.id, next)
      this.emit()
      return next
    }
  }
  needsSave(id: string) {
    return this.receipts.has(id)
  }
  async retrySave(id: string) {
    const item = this.receipts.get(id)
    if (!item) throw new Error(failed)
    await this.jobs.save(item)
    this.receipts.delete(id)
    this.emit()
  }
  async list() {
    const items = await this.jobs.list()
    for (const [i, t] of items.entries()) {
      const receipt = this.receipts.get(t.id)
      if (receipt) {
        if (
          receipt.revision === t.revision + 1 &&
          receipt.binding === t.binding &&
          t.createdAt === receipt.createdAt
        ) {
          items[i] = receipt
          continue
        }
        if (t.revision >= receipt.revision) this.receipts.delete(t.id)
      }
      if (pendingTask(t) && t.expiresAt <= Date.now()) {
        const { transitionTask } = await import('./jobPolicy')
        const expired = transitionTask(t, {
          status: 'expired',
          notice: t.source === 'live' ? 'local_only' : undefined,
        })
        try {
          await this.jobs.save(expired)
          items[i] = expired
        } catch {
          return this.jobs.list()
        }
      }
    }
    return items
  }
  async enqueue(spec: TaskSpec, mode: Submission) {
    if (
      mode.source !== 'demo' &&
      (mode.source !== 'live' || mode.confirmed !== true || !mode.gateway)
    )
      throw new Error('需先确认可能产生费用的实时请求')
    // Capture the exact request and destination before the first asynchronous operation.
    const request = { ...spec }
    const gateway = mode.source === 'live' ? mode.gateway : undefined
    gateway?.checkSubmission(request)
    const binding = await gateway?.binding()
    const { newTask, transitionTask } = await import('./jobPolicy')
    const queued = await this.write(newTask(request, binding))
    const running = await this.write(transitionTask(queued, { status: 'running' }))
    if (!gateway) return this.write(transitionTask(running, await demoUpdate(running)))
    const abort = new AbortController()
    const done = this.submit(running, gateway, abort.signal).finally(() => {
      this.submissions.delete(running.id)
      this.emit()
    })
    this.submissions.set(running.id, { abort, done })
    return running
  }
  private async submit(job: AsyncTask, gateway: TaskGateway, signal: AbortSignal) {
    const { TaskHttpError } = await import('./jobPolicy')
    if (signal.aborted) return
    let update: TaskUpdate
    try {
      update = await gateway.run(job.spec, 'submit', undefined, signal)
    } catch (e) {
      const rejected =
        e instanceof TaskHttpError && e.status >= 400 && e.status < 500 && e.status !== 408
      update = { status: 'failed', notice: rejected ? 'rejected' : 'submission_unknown' }
    }
    if (signal.aborted) return
    // A concurrent cancellation may already have won. Never replay the POST.
    try {
      await this.receive(job, update)
    } catch {
      this.emit()
    }
  }
  async settled(id: string) {
    await this.submissions.get(id)?.done
  }
  isSubmitting(id: string) {
    return this.submissions.has(id)
  }
  async advance(job: AsyncTask, op: 'poll' | 'cancel', gateway?: TaskGateway) {
    if (!pendingTask(job) || this.needsSave(job.id)) throw new Error(failed)
    const { transitionTask, TaskHttpError } = await import('./jobPolicy')
    if (Date.now() >= job.expiresAt)
      return this.write(
        transitionTask(job, {
          status: 'expired',
          notice: job.source === 'live' ? 'local_only' : undefined,
        }),
      )
    if (job.source === 'demo') {
      const update: TaskUpdate =
        op === 'cancel'
          ? { status: 'cancelled' }
          : job.status === 'queued'
            ? { status: 'running' }
            : await demoUpdate(job)
      return this.write(transitionTask(job, update))
    }
    if (!job.remoteId) {
      if (op !== 'cancel') throw new Error('无远端编号，提交结果未知，请手动核对，切勿重复提交')
      this.submissions.get(job.id)?.abort.abort()
      return this.write(transitionTask(job, { status: 'cancelled', notice: 'local_only' }))
    }
    const client = await verify(job, gateway)
    let update: TaskUpdate
    try {
      update = await client.run(job.spec, op, job.remoteId)
      if (op === 'cancel' && update.status === 'polling') update.notice = 'cancel_unknown'
    } catch (e) {
      update =
        e instanceof TaskHttpError && e.status === 410
          ? { status: 'expired' }
          : { status: 'polling', notice: op === 'cancel' ? 'cancel_unknown' : 'poll_failed' }
    }
    return this.receive(job, update)
  }
  async video(job: AsyncTask, gateway?: TaskGateway, signal?: AbortSignal) {
    if (!job.remoteId || job.result?.type !== 'video' || job.status !== 'completed')
      throw new Error(failed)
    const client = await verify(job, gateway)
    return client.video(job.spec, job.remoteId, signal)
  }
  async remove(job: AsyncTask) {
    if (pendingTask(job) || this.needsSave(job.id)) throw new Error('请先保存或取消任务')
    await this.jobs.remove(job.id, job.revision)
    this.emit()
  }
}
export async function importTaskAnswer(db: LocalDb, task: AsyncTask, gateway?: TaskGateway) {
  const { spec, source, result } = task
  if (task.status !== 'completed' || result?.type !== 'text' || spec.kind !== 'persistent')
    throw new Error(failed)
  const endpoint = source === 'live' ? (await verify(task, gateway)).baseUrl : undefined
  const id = spec.conversationId ?? task.id
  const original = await db.getConversation(id)
  if (
    original &&
    (original.source !== source ||
      original.gateway !== endpoint ||
      original.messages.some((m) => m.state === 'streaming'))
  )
    throw new Error('目标会话正在生成或工作区已变化')
  const now = new Date().toISOString()
  const messages: ChatMessage[] = [
    {
      id: task.id + '-question',
      role: 'user',
      content: spec.prompt,
      source,
      createdAt: new Date(task.createdAt).toISOString(),
    },
    {
      id: task.id + '-answer',
      role: 'assistant',
      model: spec.model,
      content: result.text,
      source,
      state: 'complete',
      createdAt: now,
    },
  ]
  if (original?.messages.some((m) => m.id === messages[1]!.id)) return id
  const conversation: Conversation = original ?? {
    id,
    source,
    gateway: endpoint,
    title: spec.prompt.slice(0, 30),
    model: spec.model,
    protocol: 'openai-responses',
    schemaVersion: 2,
    revision: 0,
    systemPrompt: '',
    reasoning: { mode: 'default' },
    temperature: 0.7,
    updatedAt: now,
    messages: [],
  }
  await db.saveConversation(
    { ...conversation, updatedAt: now, messages: [...conversation.messages, ...messages] },
    messages,
  )
  return id
}
