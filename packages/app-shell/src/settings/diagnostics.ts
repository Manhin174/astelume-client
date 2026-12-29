import { parsePricing, type ApiClient } from '@astelume/core-sdk'
import { version } from '../../package.json'

export const clientVersion = version
const ms = (start: number) => Math.max(0, Math.round(performance.now() - start))
export type Check = { name: string; detail: string; ok?: boolean }

async function measure(name: string, read: () => Promise<string>): Promise<Check> {
  const start = performance.now()
  try {
    const detail = await read()
    return { name, detail: detail + ' · ' + ms(start) + ' ms', ok: true }
  } catch (error) {
    const status = error instanceof Error ? error.message.match(/\bHTTP \d{3}\b/)?.[0] : undefined
    return { name, detail: (status || '无法读取或响应无效') + ' · ' + ms(start) + ' ms', ok: false }
  }
}
export function checkDirectory(client: Pick<ApiClient, 'status' | 'pricing'>) {
  return Promise.all([
    measure('/api/status', async () => {
      const data = await client.status()
      if (!Object.keys(data).length) throw new Error('空响应')
      return '已连接'
    }),
    measure('/api/pricing', async () => {
      const data = parsePricing(await client.pricing())
      return data.models.length + ' 个模型 · ' + (data.groups?.length ?? 0) + ' 个分组'
    }),
  ])
}

function amount(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1048576).toFixed(2) + ' MiB'
}
export async function storageUsage(): Promise<Check[]> {
  const rows: Check[] = []
  try {
    const bytes = Object.keys(localStorage).reduce(
      (total, key) => total + 2 * (key.length + (localStorage.getItem(key)?.length ?? 0)),
      0,
    )
    rows.push({ name: 'localStorage', detail: '约 ' + amount(bytes) })
  } catch {
    rows.push({ name: 'localStorage', detail: '访问受限', ok: false })
  }
  try {
    const estimate = (await navigator.storage.estimate()) as StorageEstimate & {
      usageDetails?: { indexedDB?: number }
    }
    const db = estimate.usageDetails?.indexedDB
    const usage =
      estimate.usage == null
        ? '未提供'
        : amount(estimate.usage) + (estimate.quota ? ' / ' + amount(estimate.quota) : '')
    rows.push({
      name: 'IndexedDB',
      detail: (db == null ? '浏览器未单列' : amount(db)) + ' · 站点用量 ' + usage,
    })
  } catch {
    rows.push({ name: 'IndexedDB', detail: '浏览器未提供用量' })
  }
  return rows
}

export function matchingWorker(reg: ServiceWorkerRegistration, base: string) {
  // The console and the workbench can share an origin. Never unregister a parent or sibling app.
  const scope = new URL(base)
  if (reg.scope !== scope.href) return false
  const worker = reg.active ?? reg.waiting ?? reg.installing
  if (!worker) return false
  const url = new URL(worker.scriptURL)
  return url.origin === scope.origin && url.pathname === scope.pathname + 'sw.js'
}
async function registration() {
  if (!navigator.serviceWorker) return
  const base = new URL(import.meta.env.BASE_URL || '/', location.href)
  if (base.origin !== location.origin) return
  const registrations = await navigator.serviceWorker.getRegistrations()
  return registrations.find((r) => matchingWorker(r, base.href))
}
export async function workerVersion(): Promise<Check> {
  const name = 'PWA Service Worker'
  try {
    if (!navigator.serviceWorker) return { name, detail: '当前环境不可用' }
    const reg = await registration()
    if (!reg) return { name, detail: '未注册' }
    if (!reg.active) return { name, detail: '正在安装' }
    const worker = reg.active
    const value = await new Promise<string>((resolve) => {
      const ch = new MessageChannel()
      function finish(version: string) {
        ch.port1.close()
        clearTimeout(timeout)
        resolve(version)
      }
      const timeout = setTimeout(() => finish(''), 1500)
      ch.port1.onmessage = ({ data }) =>
        finish(
          typeof data?.version === 'string' && /^\d+\.\d+\.\d+$/.test(data.version)
            ? data.version
            : '',
        )
      try {
        worker.postMessage('astelume:version', [ch.port2])
      } catch {
        finish('')
      }
    })
    return {
      name,
      detail: value
        ? '已注册 · v' + value + (value !== clientVersion ? ' · 版本不一致' : '')
        : '已注册 · 旧版未提供版本',
      ok: value === clientVersion,
    }
  } catch {
    return { name, detail: '注册状态不可用', ok: false }
  }
}
export async function runDiagnostics(client: Pick<ApiClient, 'status' | 'pricing'>) {
  const [directory, storage, worker] = await Promise.all([
    checkDirectory(client),
    storageUsage(),
    workerVersion(),
  ])
  return [...directory, ...storage, worker, { name: '客户端版本', detail: 'v' + clientVersion }]
}

export async function refreshShell(reload = () => location.reload()) {
  if (navigator.onLine === false) throw new Error('请联网后刷新，避免离线缓存不可用。')
  const reg = await registration()
  localStorage.removeItem('astelume.catalog.v1')
  localStorage.removeItem('astelume.catalog.v2')
  if (reg) await reg.unregister()
  reload()
}
