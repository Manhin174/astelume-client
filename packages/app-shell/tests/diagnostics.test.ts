// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest'
import {
  checkDirectory,
  matchingWorker,
  workerVersion,
  storageUsage,
  refreshShell,
  clientVersion,
} from '../src/settings/diagnostics'
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})
const base = location.origin + '/'
function registration(scope: string, scriptURL: string) {
  return {
    scope,
    active: {
      scriptURL,
      postMessage: vi.fn((_: string, ports: MessagePort[]) =>
        ports[0]!.postMessage({ version: clientVersion }),
      ),
    },
    unregister: vi.fn(async () => true),
  } as unknown as ServiceWorkerRegistration
}
it('measures status and pricing concurrently and reports one failing endpoint independently', async () => {
  let release!: (data: Record<string, unknown>) => void
  const status = vi.fn(
    () =>
      new Promise<Record<string, unknown>>((resolve) => {
        release = resolve
      }),
  )
  const pricing = vi.fn(async () => ({
    group_ratio: { normal: 1, slow: 2 },
    data: [{ model_name: 'a', model_ratio: 2, quota_type: 0 }],
  }))
  const result = checkDirectory({ status, pricing })
  expect(status).toHaveBeenCalledOnce()
  expect(pricing).toHaveBeenCalledOnce()
  release({ price: 1 })
  const report = await result
  expect(report[1]?.detail).toMatch(/1 个模型 · 2 个分组 · \d+ ms/)
  expect(report.every((item) => item.ok)).toBe(true)
  const failure = await checkDirectory({
    status: async () => {
      throw new Error('private HTTP 503')
    },
    pricing,
  })
  expect(failure[0]?.ok).toBe(false)
  expect(failure[0]?.detail).toContain('HTTP 503')
  expect(failure[0]?.detail).not.toContain('private')
  expect(failure[1]?.ok).toBe(true)
})
it('reports the active worker and separates IndexedDB from origin storage', async () => {
  const own = registration(base, base + 'sw.js')
  vi.stubGlobal('navigator', {
    storage: {
      estimate: async () => ({ usage: 32768, quota: 1048576, usageDetails: { indexedDB: 1024 } }),
    },
    serviceWorker: { getRegistrations: async () => [own] },
  })
  expect(clientVersion).toBe('0.5.0')
  expect(await workerVersion()).toMatchObject({ ok: true, detail: '已注册 · v0.5.0' })
  expect((await storageUsage())[1]?.detail).toContain('1.0 KiB · 站点用量 32.0 KiB / 1.00 MiB')
})
it('clears only the two catalog versions and only the exact app registration', async () => {
  const own = registration(base, base + 'sw.js')
  const other = registration(base + 'console/', base + 'console/sw.js')
  const parent = registration(base, base + 'other.js')
  expect(matchingWorker(own, base + 'client/')).toBe(false)
  expect(matchingWorker(parent, base)).toBe(false)
  expect(
    matchingWorker(registration(base + 'client/', base + 'client/sw.js?rev=1'), base + 'client/'),
  ).toBe(true)
  for (const k of [
    'astelume.catalog.v1',
    'astelume.catalog.v2',
    'astelume.theme',
    'astelume.knowledge.v1:local',
  ])
    localStorage.setItem(k, 'preserve')
  vi.stubGlobal('navigator', {
    onLine: true,
    serviceWorker: { getRegistrations: async () => [other, parent, own] },
  })
  const reload = vi.fn()
  await refreshShell(reload)
  expect(localStorage.getItem('astelume.catalog.v2')).toBeNull()
  expect(Object.keys(localStorage).sort()).toEqual([
    'astelume.knowledge.v1:local',
    'astelume.theme',
  ])
  expect(own.unregister).toHaveBeenCalledOnce()
  expect(other.unregister).not.toHaveBeenCalled()
  expect(parent.unregister).not.toHaveBeenCalled()
  expect(reload).toHaveBeenCalledOnce()
})
it('leaves offline installations intact when a reload cannot reacquire the shell', async () => {
  vi.stubGlobal('navigator', { onLine: false })
  const reload = vi.fn()
  await expect(refreshShell(reload)).rejects.toThrow(/联网/)
  expect(reload).not.toHaveBeenCalled()
})
