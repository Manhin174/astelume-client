import {
  ApiClient,
  citationUrl,
  networkPolicy,
  type NetworkPolicy,
  type Transport,
} from '@astelume/core-sdk'
import type { PlatformAdapter, ToolIntegrator } from './types'
import { platformCapabilities, sessionXboard } from './capabilities'
import { checkedSyncEndpoint } from './sync-policy'
import { webIndex } from './project-index'
import { webStorage } from './web-storage'
import { createLocalDb } from './local-db'

export function scriptIntegrator(): ToolIntegrator {
  return {
    async scanTools() {
      const { TOOL_TARGETS } = await import('./provisioning')
      return TOOL_TARGETS.map((tool) => ({ ...tool, state: 'manual' as const }))
    },
    async previewPatch(config) {
      const { previewPatch } = await import('./provisioning')
      return previewPatch(config)
    },
    async applyPatchWithBackup(config, shell = 'powershell') {
      const { backupScript } = await import('./provisioning')
      return { kind: 'script', script: backupScript(config, shell) }
    },
    async listBackups() {
      return []
    },
    async rollbackBackup() {
      throw new Error('浏览器无法读取本机备份，请使用配置旁的备份文件恢复')
    },
  }
}

function subscriptionPath(path: string) {
  // Check encoded separators too, without ever opening a decoded URL.
  for (let i = 0; i < 4; i++) {
    if (/\/(?:s\/|hub-api\/subscription\/|api\/v1\/client\/subscribe\b)/i.test(path)) return true
    if (!/%[\da-f]{2}/i.test(path)) return false
    path = decodeURIComponent(path)
  }
  return true
}

export function externalUrl(url: string, policy?: NetworkPolicy) {
  if (policy && networkPolicy(policy.purpose, policy.route, policy.outboundId).route !== 'system')
    throw new Error('此链接应通过专用服务打开')
  const parsed = new URL(url)
  if (
    !citationUrl(url) ||
    (parsed.hostname.replace(/\.+$/, '') === 'sub.astelume.cc.cd' &&
      url !== 'https://sub.astelume.cc.cd/') ||
    subscriptionPath(parsed.pathname) ||
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw new Error('链接不安全')
  return parsed.href
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      /* Try legacy clipboard. */
    }
  }
  const field = document.createElement('textarea')
  const focus = document.activeElement
  field.value = value
  field.readOnly = true
  field.style.cssText = 'position:fixed;inset:0;opacity:0;width:1px;height:1px;'
  document.body.append(field)
  try {
    field.select()
    if (!document.execCommand?.('copy')) throw new Error('无法访问剪贴板，请手动复制')
  } finally {
    field.remove()
    if (focus instanceof HTMLElement) focus.focus()
  }
}

export class WebPlatformAdapter implements PlatformAdapter {
  readonly projectIndex = webIndex()
  readonly capabilities
  readonly secureStore
  readonly localDb
  readonly toolIntegrator = scriptIntegrator()
  readonly shell = {
    copyText,
    async openExternal(url: string, policy?: NetworkPolicy) {
      window.open(externalUrl(url, policy), '_blank', 'noopener,noreferrer')
    },
    async getQuickAskShortcut() {
      return null
    },
  }
  constructor(
    readonly runtime: 'web' | 'pwa' = 'web',
    readonly transport: Transport = (url, init, policy) => {
      if (networkPolicy(policy.purpose, policy.route, policy.outboundId).route !== 'direct')
        throw new Error('浏览器不支持指定出站')
      if (policy.purpose === 'workspace-sync') checkedSyncEndpoint(url)
      return fetch(url, init)
    },
  ) {
    this.capabilities = platformCapabilities(sessionXboard(transport))
    const { store, secrets, jobs } = webStorage()
    this.secureStore = secrets
    this.localDb = createLocalDb(store, jobs)
  }
  gatewayProbe(baseUrl: string, apiKey?: string) {
    return new ApiClient({ baseUrl, apiKey, transport: this.transport }).probe()
  }
}
