export const taskStates = [
  'queued',
  'running',
  'polling',
  'completed',
  'failed',
  'cancelled',
  'expired',
] as const
export type TaskState = (typeof taskStates)[number]
export const flow: Record<TaskState, TaskState[]> = {
  queued: ['running', 'failed', 'cancelled', 'expired'],
  running: ['polling', 'completed', 'failed', 'cancelled', 'expired'],
  polling: ['polling', 'completed', 'failed', 'cancelled', 'expired'],
  completed: [],
  failed: [],
  cancelled: [],
  expired: [],
}
export const pendingTask = (task: { status: TaskState }) => flow[task.status].length > 0
