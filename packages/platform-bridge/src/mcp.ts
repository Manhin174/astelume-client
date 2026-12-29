import type { McpCatalog, McpSource } from '@astelume/core-sdk'
import type { Invoke } from './network'

export interface McpReport extends McpCatalog {
  source: McpSource
  status: 'missing' | 'available' | 'blocked'
  revision: string
  snapshots: { id: string; createdAt: string }[]
}
export type McpRequest = Pick<McpReport, 'source' | 'revision'> & { confirmed: true }
export type McpChange =
  { action: 'add'; name: string; endpoint: string } | { action: 'remove'; name: string }
export interface McpProbe {
  status: number | null
  elapsedMs: number
  timedOut: boolean
  snapshotId: string
}
export interface MountedTool {
  handle: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  readOnly: boolean
}
export type ToolOutcome =
  | { status: 'approval'; ticket: string }
  | { status: 'result'; text: string; failed: boolean }
  | { status: 'rejected' }
export interface McpService {
  tools(request: McpRequest, name: string, conversation: string): Promise<MountedTool[]>
  allow(conversation: string, handle: string, enabled: boolean): Promise<void>
  call(conversation: string, handle: string, args: Record<string, unknown>): Promise<ToolOutcome>
  decide(conversation: string, ticket: string, approved: boolean): Promise<ToolOutcome>
  scan(): Promise<McpReport[]>
  apply(request: McpRequest, change: McpChange): Promise<McpReport>
  snapshot(request: McpRequest): Promise<McpReport>
  rollback(request: McpRequest, id: string): Promise<McpReport>
  probe(request: McpRequest, name: string): Promise<McpProbe>
}
export function nativeMcp(call: Invoke): McpService {
  return {
    tools: (request, name, conversation) =>
      call('astelume_mcp_tools', { request, name, conversation }),
    allow: (conversation, handle, enabled) =>
      call('astelume_mcp_allow', { conversation, handle, enabled }),
    call: (conversation, handle, args) =>
      call('astelume_mcp_call', { conversation, handle, arguments: args }),
    decide: (conversation, ticket, approved) =>
      call('astelume_mcp_decide', { conversation, ticket, approved }),
    scan: () => call('astelume_mcp_scan'),
    apply: (request, change) => call('astelume_mcp_apply', { request, change }),
    snapshot: (request) => call('astelume_mcp_snapshot', { request }),
    rollback: (request, id) => call('astelume_mcp_rollback', { request, id }),
    probe: (request, name) => call('astelume_mcp_probe', { request, name }),
  }
}
