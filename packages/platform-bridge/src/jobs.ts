import { pendingTask, type AsyncTask } from '@astelume/core-sdk'
import type { AsyncJobStore } from './types'
import type { Invoke } from './network'
import { CONFLICT } from './local-db'
async function sorted(rows: unknown[]): Promise<AsyncTask[]> {
  if (!rows.length) return []
  const { validTask } = await import('./jobPolicy')
  return rows
    .filter(validTask)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}
export function nativeJobs(call: Invoke): AsyncJobStore {
  return {
    list: async () => sorted(await call<unknown[]>('astelume_db_jobs')),
    save: async (task) => {
      const { validTask } = await import('./jobPolicy')
      if (!validTask(task)) throw new Error('任务数据不安全')
      await call('astelume_db_save_job', { task })
    },
    remove: (id, revision) => call('astelume_db_remove_job', { id, revision }),
  }
}
export function indexedJobs(database: Promise<IDBDatabase | null>): AsyncJobStore {
  async function edit(id: string, mutation: (old?: AsyncTask) => AsyncTask | undefined) {
    const db = await database
    if (!db) throw new Error('请启用 IndexedDB 后再提交可恢复的任务')
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction('async_jobs', 'readwrite')
      const table = tx.objectStore('async_jobs')
      const read = table.get(id)
      read.onsuccess = () => {
        try {
          const next = mutation(read.result)
          if (next) table.put(next)
          else table.delete(id)
        } catch (e) {
          tx.abort()
          reject(e)
        }
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(new Error('异步任务写入失败'))
    })
  }
  return {
    async list() {
      const db = await database
      if (!db) return []
      return new Promise((resolve, reject) => {
        const tx = db.transaction('async_jobs', 'readonly')
        const req = tx.objectStore('async_jobs').getAll()
        tx.oncomplete = () => resolve(sorted(req.result))
        tx.onabort = () => reject(new Error('任务列表读取失败'))
      })
    },
    async save(task) {
      // Resolve policy before starting the transaction. No awaits inside a CAS.
      const { checkTaskWrite } = await import('./jobPolicy')
      return edit(task.id, (old) => {
        checkTaskWrite(task, old)
        return task
      })
    },
    async remove(id, rev) {
      const { validTask } = await import('./jobPolicy')
      return edit(id, (old) => {
        if (!old || !validTask(old) || pendingTask(old) || old.revision !== rev)
          throw new Error(CONFLICT)
        return undefined
      })
    },
  }
}
