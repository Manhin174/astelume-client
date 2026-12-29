import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import { demoConversations } from '@astelume/core-sdk'
import { WebPlatformAdapter } from '../src/web'

it('persists a non-extractable master and a fresh, authenticated AES-GCM envelope per write', async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('indexedDB', new IDBFactory())
  const a = new WebPlatformAdapter()
  const secret = 'private-value'
  await a.secureStore.setSecret('a', secret)
  expect(a.secureStore.protection).toBe('encrypted')
  const db = await new Promise<IDBDatabase>((resolve) => {
    const req = indexedDB.open('astelume.client.v1')
    req.onsuccess = () => resolve(req.result)
  })
  const get = <T>(name: string) =>
    new Promise<T>((resolve) => {
      const req = db.transaction('vault').objectStore('vault').get(name)
      req.onsuccess = () => resolve(req.result as T)
    })
  const key = await get<CryptoKey>('master')
  expect(key.algorithm.name).toBe('AES-GCM')
  expect(key.extractable).toBe(false)
  type Record = { data: ArrayBuffer; iv: Uint8Array }
  const before = await get<Record>('secret:a')
  expect(new TextDecoder().decode(before.data)).not.toContain(secret)
  await a.secureStore.setSecret('a', secret)
  expect((await get<Record>('secret:a')).iv).not.toEqual(before.iv)
  const b = new WebPlatformAdapter('pwa')
  expect(await b.secureStore.getSecret('a')).toBe(secret)
  db.transaction('vault', 'readwrite').objectStore('vault').put(before, 'secret:b')
  await expect(b.secureStore.getSecret('b')).rejects.toThrow()
  await b.secureStore.deleteSecret('a')
  expect(await a.secureStore.getSecret('a')).toBeNull()
  const c = demoConversations()[0]!
  await a.localDb.saveConversation(c)
  expect((await b.localDb.getConversation(c.id))?.title).toBe(c.title)
  await b.localDb.deleteConversation(c.id,1)
  expect(await a.localDb.listConversations()).toEqual([])
  db.close()
})
