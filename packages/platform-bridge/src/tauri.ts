import { nativeWorkspace } from './workspace'
import { nativeIndex } from './project-index'
import { invoke, Channel } from '@tauri-apps/api/core'
import {
  platformCapabilities,
  checkXboard,
  validSyncCode,
  publicPlan,
  type Plan,
} from './capabilities'
import { nativeNetwork, type Invoke } from './network'
import { nativeRemote } from './remote'
import { nativeMcp } from './mcp'
import { listen } from '@tauri-apps/api/event'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { openUrl } from '@tauri-apps/plugin-opener'
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile, writeTextFile } from '@tauri-apps/plugin-fs'
import {
  citationUrl,
  normalizeBaseUrl,
  networkPolicy,
  type Backup,
  type ConfigPreview,
  type LocalTool,
  type ProbeResult,
  type Transport,
} from '@astelume/core-sdk'
import type { DownloadProgress, PlatformAdapter, SecureStore, ToolIntegrator } from './types'
import { checkedSyncEndpoint } from './sync-policy'
import { nativeJobs } from './jobs'
import { createLocalDb } from './local-db'
import { externalUrl, scriptIntegrator } from './web'

interface ScanResult {
  tools: LocalTool[]
  shortcut: string | null
}

export class TauriPlatformAdapter implements PlatformAdapter {
  readonly projectIndex
  readonly capabilities
  readonly desktop: PlatformAdapter['desktop']
  readonly hubSync: NonNullable<PlatformAdapter['hubSync']>
  readonly secureStore: SecureStore
  readonly localDb
  readonly toolIntegrator: ToolIntegrator
  readonly shell: PlatformAdapter['shell']
  readonly transport: Transport = async (url, init, policy) => {
    const { purpose, route, outboundId } = networkPolicy(
      policy.purpose,
      policy.route,
      policy.outboundId,
    )
    if (!['gateway-inference', 'gateway-account', 'diagnostic', 'workspace-sync'].includes(purpose))
      throw new Error('请通过专用原生服务发起请求')
    if (purpose === 'workspace-sync') checkedSyncEndpoint(url)
    const target = new URL(url)
    const port = this.capabilities.network.service
      ? await this.call<number | null>('astelume_network_route', {
          purpose,
          route,
          outboundId: outboundId ?? null,
          host: target.hostname,
          port: Number(target.port || (target.protocol === 'https:' ? 443 : 80)),
        })
      : null
    if (route !== 'direct' && !port) throw new Error('托管出站不可用')
    // reqwest can still inherit HTTP(S)_PROXY when the plugin is built
    // without system-proxy. Adding an explicit matcher disables inheritance.
    // Exclude names AND both IP families. Port 0 fails closed if unmatched.
    const all = port
      ? 'http://127.0.0.1:' + port
      : { url: 'http://127.0.0.1:0', noProxy: '*,0.0.0.0/0,::/0' }
    return nativeFetch(url, { ...init, maxRedirections: 0, connectTimeout: 10000, proxy: { all } })
  }
  constructor(
    readonly runtime: 'tauri-desktop' | 'tauri-android' = 'tauri-desktop',
    private readonly call: Invoke = invoke,
  ) {
    this.projectIndex = nativeIndex(call)
    this.hubSync = {
      token: (action, value) => call('astelume_sync_token', { action, value: value ?? null }),
      vault: (body, expected) =>
        call('astelume_sync_vault', { body: body ?? null, expected: expected ?? null }),
    }
    if (runtime === 'tauri-desktop')
      this.desktop = {
        webpage: (url) => call('astelume_webpage', { url }),
        workspace: nativeWorkspace(call),
        folders: {
          mount: (workspace = false) => call('astelume_folder_mount', { workspace }),
          read: (id, path) => call('astelume_folder_read', { id, path }),
          release: (id) => call('astelume_folder_release', { id }),
        },
        hotkeys: (settings) => call('astelume_companion_settings', { settings: settings ?? null }),
        onCompanion: (callback) =>
          listen<import('./types').CompanionAction>('astelume://companion', (event) =>
            callback(event.payload),
          ),
        traySettings: (resident) => call('astelume_tray_settings', { resident: resident ?? null }),
        checkUpdate: () => call('astelume_check_update'),
        downloadUpdate: (version, sha256, onProgress) => {
          const progress = new Channel<DownloadProgress>()
          progress.onmessage = onProgress
          return call('astelume_download_update', { version, sha256, progress })
        },
        launchInstaller: (id, confirmed) => call('astelume_launch_installer', { id, confirmed }),
        onNotice: async (callback) =>
          listen<string>('astelume://tray-notice', (e) => callback(e.payload)),
      }
    this.capabilities = platformCapabilities(
      {
        persistence: 'keyring',
        sync:
          runtime === 'tauri-desktop'
            ? {
                status: (discard = false) => call('astelume_xboard_sync_status', { discard }),
                async snapshot() {
                  const summary = await call<Plan | null>('astelume_xboard_plan', {
                    profile: null,
                    snapshotOnly: true,
                  })
                  return summary?.snapshot === true ? publicPlan(summary) : null
                },
                onLink: (ready) => listen('astelume://sync-ready', () => ready()),
                async withCode(code) {
                  if (code !== undefined && !validSyncCode(code)) throw 'invalid_code'
                  return publicPlan(
                    await call<Plan>('astelume_xboard_sync_with_code', { code: code ?? null }),
                    code,
                  )
                },
              }
            : undefined,
        async plan(profile) {
          const summary = await call<Plan | null>('astelume_xboard_plan', {
            profile: profile ? checkXboard(profile) : null,
          })
          return summary ? publicPlan(summary, profile?.authorization) : null
        },
        forget: () => call('astelume_xboard_forget'),
      },
      runtime === 'tauri-desktop',
    )
    if (
      runtime === 'tauri-desktop' &&
      typeof navigator !== 'undefined' &&
      /Windows|Win32|Win64/i.test(navigator.userAgent + ' ' + navigator.platform)
    )
      this.capabilities.network = { state: 'not_installed', service: nativeNetwork(call) }
    if (runtime === 'tauri-desktop')
      this.capabilities.inspectPrivileges = async () => {
        const result = await call<import('./capabilities').NetworkPrivileges>(
          'astelume_network_capabilities',
        )
        this.capabilities.privileges = result
        return result
      }
    this.secureStore = {
      protection: 'os',
      async getSecret(name) {
        if (/^gateway\.|^token\./i.test(name)) throw new Error('通用读取接口不接受网关与业务凭据')
        return call('astelume_secret_get', { name })
      },
      async loadGatewayProfile(id) {
        if (id === undefined) return call('astelume_primary_profile')
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
          throw new Error('无效的网关编号')
        return call('astelume_extra_profile', { id })
      },
      setSecret: (name, value) => call('astelume_secret_set', { name, value }),
      deleteSecret: (name) => call('astelume_secret_delete', { name }),
    }
    if (runtime === 'tauri-desktop')
      this.capabilities.remote = { state: 'permission_required', service: nativeRemote(call) }
    if (runtime === 'tauri-desktop')
      this.capabilities.mcp = { state: 'available', service: nativeMcp(call) }
    this.localDb = createLocalDb(
      {
        listSearchScopes: () => call('astelume_db_scopes'),
        listConversationSummaries: (scope, cursor, limit) =>
          call('astelume_db_summaries', { scope, cursor, limit }),
        countConversations: () => call('astelume_db_count'),
        listConversations: () => call('astelume_db_list_conversations'),
        getConversation: async (id) =>
          (await call<import('@astelume/core-sdk').Conversation | null>('astelume_db_get', {
            id,
          })) ?? undefined,
        applyChange: (change) => call('astelume_db_apply', { change }),
        deleteConversation: (id, revision) =>
          call('astelume_db_delete_conversation', { id, revision }),
      },
      nativeJobs(call),
    )
    const scan = (profile?: Parameters<ToolIntegrator['scanTools']>[0], shortcutOnly = false) =>
      call<ScanResult>('astelume_tools_scan', { profile: profile ?? null, shortcutOnly })
    this.toolIntegrator =
      runtime === 'tauri-android'
        ? scriptIntegrator()
        : {
            async scanTools(profile) {
              return (await scan(profile)).tools
            },
            previewPatch: (config) =>
              call<ConfigPreview & { revision: string }>('astelume_tools_apply', {
                config,
                previewOnly: true,
                revision: null,
              }),
            async applyPatchWithBackup(config, _shell, revision) {
              if (!revision) throw new Error('请先核对配置差异')
              const backup = await call<Backup>('astelume_tools_apply', {
                config,
                previewOnly: false,
                revision,
              })
              return { kind: 'applied', backup }
            },
            listBackups: () => call('astelume_tools_list_backups'),
            rollbackBackup: (id) => call('astelume_tools_rollback', { id }),
          }
    this.shell = {
      openCitation: async (raw) => {
        const url = citationUrl(raw)
        if (!url) throw new Error('来源地址无效')
        await call('astelume_open_citation', { url })
      },
      openExternal: async (url, policy) => openUrl(externalUrl(url, policy)),
      copyText: writeText,
      async saveMedia(id, bytes, extension) {
        if (
          !/^[a-zA-Z0-9_-]{1,180}$/.test(id) ||
          !['mp4', 'png', 'jpg', 'webp', 'gif'].includes(extension)
        )
          throw new Error('文件名或类型无效')
        const path = await save({
          defaultPath: 'astelume-' + id + '.' + extension,
          filters: [{ name: 'Astelume', extensions: [extension] }],
        })
        if (!path) return false
        if (!path.toLowerCase().endsWith('.' + extension)) throw new Error('请选择相符的文件扩展名')
        await writeFile(path, bytes)
        return true
      },
      async saveExport(filename, text) {
        const path = await save({
          defaultPath: filename,
          filters: [
            {
              name: 'Astelume',
              extensions: [
                /\.(yaml|json|html|js|css|svg|mmd|diff|md|csv|txt)$/.exec(filename)?.[1] ?? 'md',
              ],
            },
          ],
        })
        if (!path) return false
        await writeTextFile(path, text)
        return true
      },
      getQuickAskShortcut: async () =>
        runtime === 'tauri-desktop' ? (await scan(undefined, true)).shortcut : null,
      onTransfer: async (callback) =>
        listen<string>('astelume://open-main', (e) => callback(e.payload)),
    }
  }
  gatewayProbe(baseUrl: string, apiKey?: string) {
    return this.call<ProbeResult>('astelume_probe_gateway', {
      baseUrl: normalizeBaseUrl(baseUrl),
      apiKey: apiKey || null,
    })
  }
}
