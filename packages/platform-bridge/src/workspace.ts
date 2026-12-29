import { Channel } from '@tauri-apps/api/core'
import type { Invoke } from './network'

export interface WorkspaceEdit {
  path: string
  expectedSha256: string | null
  content: string | null
}
export interface SnapshotInfo {
  snapshotId: string
  createdAt: number
  files: number
  changes: [string, boolean][]
  pending: boolean
}
export interface SearchOptions {
  query: string
  regex: boolean
  caseSensitive: boolean
}
export interface SearchHit {
  path: string
  line: number
  column: number
  preview: string
}
export interface SearchResult {
  hits: SearchHit[]
  scanned: number
  truncated: boolean
}
export interface CheckRequest {
  argv: string[]
  approved: true
  timeoutSeconds: number
  runId: string
}
export interface CheckLine {
  stream: 'stdout' | 'stderr'
  text: string
}
export interface CheckOutcome {
  exitCode: number | null
  cancelled: boolean
  timedOut: boolean
  truncated: boolean
  elapsedMs: number
}
export interface WorkspaceService {
  search(id: string, options: SearchOptions): Promise<SearchResult>
  apply(id: string, edits: WorkspaceEdit[], approved: true): Promise<SnapshotInfo>
  rollback(id: string, snapshotId: string, approved: true): Promise<SnapshotInfo>
  snapshots(id: string): Promise<SnapshotInfo[]>
  run(id: string, request: CheckRequest, write: (line: CheckLine) => void): Promise<CheckOutcome>
  cancel(runId: string): Promise<void>
}
export function nativeWorkspace(call: Invoke): WorkspaceService {
  return {
    search: (id, searchOptions) => call('astelume_workspace_search', { id, searchOptions }),
    apply: (id, edits, approved) => call('astelume_workspace_apply_patch', { id, edits, approved }),
    rollback: (id, snapshotId, approved) =>
      call('astelume_workspace_rollback', { id, snapshotId, approved }),
    snapshots: (id) => call('astelume_workspace_snapshots', { id }),
    run: (id, request, write) => {
      const output = new Channel<CheckLine>()
      output.onmessage = write
      return call('astelume_workspace_run_check', { id, request, output })
    },
    cancel: (runId) => call('astelume_workspace_cancel_check', { runId }),
  }
}
