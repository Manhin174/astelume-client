import type {
  AsyncTask,
  Backup,
  ChatMessage,
  ConfigPreview,
  Conversation,
  ConversationScope,
  ConversationSummary,
  ConversationMetadata,
  LocalTool,
  ProbeResult,
  ScriptShell,
  ToolConfig,
  Transport,
} from '@astelume/core-sdk'

export type Runtime = 'web' | 'pwa' | 'tauri-desktop' | 'tauri-android'
export interface SecureStore {
  readonly protection: 'os' | 'encrypted' | 'memory'
  getSecret(name: string): Promise<string | null>
  loadGatewayProfile(id?: string): Promise<string | null>
  setSecret(name: string, value: string): Promise<void>
  deleteSecret(name: string): Promise<void>
}
export type ExportFormat = 'json' | 'markdown'
export type HistoryCursor = Pick<ConversationSummary, 'updatedAt' | 'id'>
export interface HistoryPage {
  items: ConversationSummary[]
  nextCursor: HistoryCursor | null
}
export interface ConversationChange {
  id: string
  revision: number
  metadata?: ConversationMetadata
  upserts: ChatMessage[]
  removed: string[]
  replaceMessages?: boolean
}
export interface ConversationStore {
  listSearchScopes?(): Promise<ConversationScope[]>
  listConversationSummaries(
    scope: ConversationScope,
    cursor: HistoryCursor | null,
    limit: number,
  ): Promise<HistoryPage>
  getConversation(id: string): Promise<Conversation | undefined>
  countConversations(): Promise<number>
  // Reserved for explicit export, never used for history navigation.
  listConversations(): Promise<Conversation[]>
  applyChange(change: ConversationChange): Promise<number>
  deleteConversation(id: string, revision: number): Promise<void>
}
export interface AsyncJobStore {
  list(): Promise<AsyncTask[]>
  save(task: AsyncTask): Promise<void>
  remove(id: string, revision: number): Promise<void>
}
export interface LocalDb extends ConversationStore {
  readonly jobs: AsyncJobStore
  saveConversation(conversation: Conversation, changed?: ChatMessage[]): Promise<number>
  listMessages(id: string): Promise<ChatMessage[]>
  saveMessage(conversationId: string, message: ChatMessage, revision: number): Promise<number>
  deleteMessage(conversationId: string, messageId: string, revision: number): Promise<number>
  exportConversations(format: ExportFormat, id?: string): Promise<string>
}
export type PatchResult = { kind: 'script'; script: string } | { kind: 'applied'; backup: Backup }
export interface ToolIntegrator {
  scanTools(profile?: Pick<ToolConfig, 'baseUrl' | 'keyId'>): Promise<LocalTool[]>
  previewPatch(config: ToolConfig): Promise<ConfigPreview & { revision?: string }>
  applyPatchWithBackup(
    config: ToolConfig,
    shell?: ScriptShell,
    revision?: string,
  ): Promise<PatchResult>
  listBackups(): Promise<Backup[]>
  rollbackBackup(id: string): Promise<void>
}
export interface DesktopStatus {
  version: string
  available: boolean
  resident: boolean
}
export interface DesktopUpdate {
  version: string
  newer: boolean
  notes: string
  checksums: { kind: string; sha256: string }[]
}
export interface FolderMount {
  id: string
  name: string
  files: string[]
  truncated: boolean
}
export interface Webpage {
  url: string
  contentType: string
  body: string
}
export interface Hotkeys {
  enabled: boolean
  screenshot: string
  selection: string
}
export type CompanionAction =
  | { kind: 'screenshot'; image: string }
  | { kind: 'selection'; text: string; action: 'translate' | 'explain' | 'polish' | 'continue' }
export interface PlatformAdapter {
  readonly projectIndex?: import('./project-index').ProjectIndex
  readonly desktop?: {
    webpage?(url: string): Promise<Webpage>
    folders?: {
      mount(): Promise<FolderMount | null>
      read(id: string, path: string): Promise<string>
      release(id: string): Promise<void>
    }
    hotkeys?(settings?: Hotkeys): Promise<Hotkeys>
    onCompanion?(callback: (action: CompanionAction) => void): Promise<() => void>
    traySettings(resident?: boolean): Promise<DesktopStatus>
    checkUpdate(): Promise<DesktopUpdate>
    onNotice(callback: (text: string) => void): Promise<() => void>
  }
  readonly runtime: Runtime
  readonly capabilities: import('./capabilities').PlatformCapabilities
  readonly secureStore: SecureStore
  readonly localDb: LocalDb
  readonly toolIntegrator: ToolIntegrator
  readonly transport: Transport
  gatewayProbe(baseUrl: string, apiKey?: string): Promise<ProbeResult>
  readonly shell: {
    openCitation?(url: string): Promise<void>
    openExternal(url: string, policy?: import('@astelume/core-sdk').NetworkPolicy): Promise<void>
    copyText(value: string): Promise<void>
    saveMedia?(
      id: string,
      bytes: Uint8Array,
      extension: 'mp4' | 'png' | 'jpg' | 'webp' | 'gif',
    ): Promise<boolean>
    saveExport?(filename: string, text: string): Promise<boolean>
    getQuickAskShortcut(): Promise<string | null>
    onTransfer?(callback: (id: string) => void): Promise<() => void>
  }
}
