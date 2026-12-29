import { indexedJobs } from './jobs'
import type { AsyncJobStore, ConversationStore, SecureStore } from './types'
import { historyStore, openDatabase } from './history-store'

function transaction<T>(
  db: IDBDatabase,
  table: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(table, mode)
    const req = run(tx.objectStore(table))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(new Error('浏览器存储事务失败'))
  })
}

export function webStorage(): {
  store: ConversationStore
  secrets: SecureStore
  jobs: AsyncJobStore
} {
  const database = openDatabase()
  const memory = new Map<string, string>()
  const store = historyStore(database)

  // Keep an origin-bound, non-extractable key in IndexedDB. In unsupported browsers
  // fail closed to memory instead of writing a reversible key or plaintext to storage.
  const subtle = globalThis.crypto?.subtle
  let protection: SecureStore['protection'] =
    subtle && typeof indexedDB !== 'undefined' ? 'encrypted' : 'memory'
  const master = async (db: IDBDatabase): Promise<CryptoKey> => {
    const find = () =>
      transaction<CryptoKey | undefined>(db, 'vault', 'readonly', (s) => s.get('master'))
    const saved = await find()
    if (saved) return saved
    const fresh = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    try {
      await transaction(db, 'vault', 'readwrite', (s) => s.add(fresh, 'master'))
      return fresh
    } catch {
      // A second tab may have initialized the store while generateKey was running.
      const other = await find()
      if (other) return other
      throw new Error('当前环境不支持安全密钥持久化')
    }
  }
  const vault = database
    .then(async (db) => {
      if (db && subtle) return { db, key: await master(db) }
      protection = 'memory'
      return null
    })
    .catch(() => {
      protection = 'memory' as const
      return null
    })
  type Cipher = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
  async function read(name: string) {
    const persistent = await vault
    if (!persistent) return memory.get(name) ?? null
    const saved = await transaction<Cipher | undefined>(persistent.db, 'vault', 'readonly', (s) =>
      s.get('secret:' + name),
    )
    if (!saved) return null
    const data = await subtle.decrypt(
      { name: 'AES-GCM', iv: saved.iv, additionalData: new TextEncoder().encode(name) },
      persistent.key,
      saved.data,
    )
    return new TextDecoder().decode(data)
  }
  const secrets: SecureStore = {
    get protection() {
      return protection
    },
    async setSecret(name, value) {
      const persistent = await vault
      if (!persistent) {
        memory.set(name, value)
        return
      }
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encoded = new TextEncoder()
      const data = await subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoded.encode(name) },
        persistent.key,
        encoded.encode(value),
      )
      await transaction(persistent.db, 'vault', 'readwrite', (s) =>
        s.put({ iv, data }, 'secret:' + name),
      )
    },
    async getSecret(name) {
      if (/^gateway\.|^token\./i.test(name)) throw new Error('通用读取接口不接受网关与业务凭据')
      return read(name)
    },
    async loadGatewayProfile(id) {
      if (id === undefined) return read('gateway.profile.v1')
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
        throw new Error('无效的网关编号')
      return read('gateway.extra.v1.' + id)
    },
    async deleteSecret(name) {
      const persistent = await vault
      if (!persistent) {
        memory.delete(name)
        return
      }
      await transaction(persistent.db, 'vault', 'readwrite', (s) => s.delete('secret:' + name))
    },
  }
  return { store, secrets, jobs: indexedJobs(database) }
}
