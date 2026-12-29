import type { IndexedDocument } from '@astelume/core-sdk'
import type { Invoke } from './network'
export interface ProjectIndex {
  list(scope: string, project: string): Promise<IndexedDocument[]>
  save(scope: string, project: string, document: IndexedDocument): Promise<void>
  remove(scope: string, project: string, id?: string): Promise<void>
}
export function nativeIndex(call: Invoke): ProjectIndex {
  return {
    list: (scope, project) => call('astelume_kb_list', { scope, project }),
    save: (scope, project, document) => call('astelume_kb_save', { scope, project, document }),
    remove: (scope, project, id) => call('astelume_kb_delete', { scope, project, id: id ?? null }),
  }
}
// Separate from the conversation and credential stores. No document or
// vector is a candidate for the sync snapshot.
export function webIndex(): ProjectIndex {
  let db: Promise<IDBDatabase> | undefined
  function open() {
    return (db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('astelume.project-index.v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('documents')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(new Error('本机索引不可用'))
    }))
  }
  async function transact<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>,
  ) {
    const database = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = database.transaction('documents', mode)
      const request = action(tx.objectStore('documents'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = tx.onerror = () => reject(new Error('本机索引读写失败'))
    })
  }
  const range = (scope: string, project: string) =>
    IDBKeyRange.bound([scope, project], [scope, project, []], false, true)
  return {
    list: (scope, project) => transact('readonly', (store) => store.getAll(range(scope, project))),
    save: async (scope, project, document) => {
      await transact('readwrite', (store) => store.put(document, [scope, project, document.id]))
    },
    remove: async (scope, project, id) => {
      await transact('readwrite', (store) =>
        store.delete(id ? [scope, project, id] : range(scope, project)),
      )
    },
  }
}
