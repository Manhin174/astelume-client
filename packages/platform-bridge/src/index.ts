import { WebPlatformAdapter } from './web'
import type { Transport } from '@astelume/core-sdk'
import { TauriPlatformAdapter } from './tauri'
import type { PlatformAdapter } from './types'
export * from './types'
export type { ProjectIndex } from './project-index'
export { summary as conversationSummary, validPipeline } from './local-db'
export * from './async-tasks'
export * from './sync'
export * from './sync-policy'
export * from './capabilities'
export type * from './network'
export type * from './workspace'
export type * from './remote'
export type * from './mcp'
export { encryptMcpBackup, decryptMcpBackup } from './mcp-backup'
export { WebPlatformAdapter, TauriPlatformAdapter }

export function detectPlatformAdapter(transport?: Transport): PlatformAdapter {
  if (typeof window === 'undefined') return new WebPlatformAdapter()
  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) {
    return new TauriPlatformAdapter(
      /Android/i.test(navigator.userAgent) ? 'tauri-android' : 'tauri-desktop',
    )
  }
  return browserAdapter(transport)
}

export function browserAdapter(transport?: Transport): PlatformAdapter {
  const installed =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone
  return new WebPlatformAdapter(installed ? 'pwa' : 'web', transport)
}
