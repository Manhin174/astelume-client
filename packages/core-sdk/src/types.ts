import type { BillingExpression, Rates } from './billing-expr'

export type PricingGroup = string
export type VerificationStatus = 'verified' | 'untested' | 'degraded'
export type Protocol = 'openai-chat' | 'openai-responses' | 'anthropic-messages' | 'gemini'
export type ChatProtocol = Protocol
export type Capability =
  | '推理'
  | '视觉'
  | '工具调用'
  | '长上下文'
  | '生图'
  | '联网搜索'
  | '视频'
  | '文件'
  | '音频'
  | '开源权重'
  | '向量'
  | '多模态'
export type Source = 'live' | 'demo'
export type Currency = 'CNY' | 'USD'
export type QuotaDisplayType = 'USD' | 'CNY' | 'CUSTOM' | 'TOKENS'
export interface PricingStatus {
  price: number | null
  usdExchangeRate: number | null
  quotaPerUnit: number | null
  displayInCurrency: boolean | null
  quotaDisplayType?: QuotaDisplayType | null
  customCurrencySymbol?: string | null
  customCurrencyExchangeRate?: number | null
}
export interface Vendor {
  id: number
  name: string
  icon?: string
  description?: string
}
export interface CatalogGroup {
  name: string
  ratio: number | null
  description: string
  cautionGroup: boolean
}
export interface UsageExample {
  label: string
  facts: Record<string, string | number | boolean>
  price?: number
}
export interface Pricing {
  mode?: 'ratio' | 'request' | 'tiered_expr'
  expression?: BillingExpression | null
  rates?: Rates
  requestPrice?: number | null
  usageSchema?: Record<string, unknown>
  usageExamples?: UsageExample[]
  descriptions?: Record<string, string>
  cautionGroups?: readonly string[]
  status?: PricingStatus
  currency: Currency
  inputPerMillion: number | null
  outputPerMillion: number | null
  multipliers: Readonly<Partial<Record<PricingGroup, number | null>>>
}
export interface GroupQuote {
  model: string
  group: PricingGroup
  subject: string
  condition: string
  amount: number
  denominator: number
  currency: Currency
  unit: string
}
export interface Model {
  vendorId?: number
  icon?: string
  description?: string
  tags?: string[]
  endpoints?: string[]
  deprecated?: boolean
  pricingVersion?: string
  search?: boolean
  id: string
  groups?: string[]
  provider: string
  protocols: Protocol[]
  capabilities: Capability[]
  verification: VerificationStatus
  contextWindow: number | null
  pricing: Pricing
  quotes: GroupQuote[]
  source: Source
}
export interface ModelCatalog {
  pricingVersion?: string
  vendors?: Vendor[]
  groups?: CatalogGroup[]
  autoGroups?: string[]
  endpoints?: string[]
  status?: PricingStatus
  source: Source
  models: Model[]
  observedAt?: string
  validUntil?: string
  quotesUntil?: string
}
export interface ApiKey {
  id: string
  name: string
  masked: string
  group: PricingGroup
  status: 'active' | 'disabled' | 'revoked' | 'expired' | 'exhausted'
  quota: number | null
  used: number | null
  expiresAt: string | null
  source: Source
}
export interface NewKey {
  name: string
  group: PricingGroup
  quota: number | null
  expiresAt: string | null
}
export interface UsagePoint {
  date: string
  tokens: number | null
  spend: number | null
}
export type WeekUsage = [
  UsagePoint,
  UsagePoint,
  UsagePoint,
  UsagePoint,
  UsagePoint,
  UsagePoint,
  UsagePoint,
]
export interface Ledger {
  source: Source
  balance: number | null
  monthlySpend: number | null
  week: WeekUsage
  currency: Currency | 'quota'
  group: PricingGroup
  quotaLimit: number | null
  keys: ApiKey[]
}
export type HealthStatus = 'healthy' | 'degraded' | 'offline' | 'stale' | 'unknown'
export interface ServiceStatus {
  checkedAt: string | null
  status: HealthStatus
}
export interface ProbeResult {
  statusCode: number | null
  modelsCode: number | null
  latencyMs: number
  authenticated: boolean | null
}
export interface TokenUsage {
  /** Inclusive of cache reads and creations, regardless of wire protocol. */
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  /** Includes all durations. Long-lived writes are subsets, not extra tokens. */
  cacheWriteTokens?: number
  cacheWrite1hTokens?: number
  cacheWrite12hTokens?: number
}
export type FailureKind = 'limited' | 'server' | 'timeout' | 'quota' | 'group' | 'protocol' | 'auth'
export interface Citation {
  url: string
  title: string
  endIndex?: number
}
export interface CostEstimate {
  total: number
  currency: Currency
  minimum: boolean
}
export interface ExecutionStep {
  key?: string
  kind: 'tool' | 'diff'
  title: string
  content: string
  /** Only a local executor can report an outcome. Streamed arguments are observational. */
  state?: 'running' | 'complete' | 'failed' | 'stopped'
  startedMs?: number
  elapsedMs?: number
}
export type StreamEvent =
  | { type: 'citation'; citation: Citation }
  | { type: 'text' | 'reasoning'; text: string }
  | (Omit<ExecutionStep, 'key' | 'content' | 'startedMs'> & {
      type: 'step'
      key: string
      text: string
    })
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done' }
  | { type: 'error'; message: string; failure?: FailureKind }
export type Attachment =
  | { kind: 'text'; name: string; text: string; pages?: number; sheets?: number; rows?: number }
  | { kind: 'image'; name: string; dataUrl: string }
export interface Passage {
  projectId: string
  documentId: string
  title: string
  start: number
  end: number
}
export interface StageUsage {
  model: string
  usage: TokenUsage
  usageEstimated: boolean
  cost?: CostEstimate
}
export interface Reply {
  /** Earlier calls in a multi-agent turn. Never store their drafts or prompts. */
  priorStages?: StageUsage[]
  passages?: Passage[]
  cost?: CostEstimate
  failure?: FailureKind
  citations?: Citation[]
  continuedFrom?: number
  content: string
  reasoningContent?: string
  usage?: TokenUsage
  usageEstimated?: boolean
  model?: string
  createdAt: string
  state?: 'queued' | 'streaming' | 'complete' | 'stopped' | 'error'
  route?: LaneSettings
  elapsedMs?: number
  ttftMs?: number
  thinkingMs?: number
  steps?: ExecutionStep[]
}
export interface ChatMessage extends Reply {
  id: string
  /** Edges use stable message ids. Each conversation is an independently editable path. */
  parentId?: string
  branchId?: string
  siblingBranchIds?: string[]
  role: 'system' | 'user' | 'assistant'
  attachments?: Attachment[]
  versions?: Reply[]
  version?: number
  comparisonId?: string
  lane?: 'primary' | 'secondary'
  channel?: number
  judge?: boolean
  adopted?: boolean
  stage?: { run: string; index: number; agent: AgentNode }
  source?: Source
}
export type ReasoningIntent =
  | { mode: 'default' }
  | { mode: 'off' }
  | { mode: 'effort'; effort: string }
  | { mode: 'adaptive'; effort?: string }
  | { mode: 'budget'; tokens: number }
  | { mode: 'custom'; field: string; value: string }

export interface LaneSettings {
  webSearch?: boolean
  model: string
  group?: string
  protocol: ChatProtocol
  temperature: number
  reasoning: ReasoningIntent
}
export interface AgentNode extends LaneSettings {
  name: string
  systemPrompt: string
}
export interface PipelineTemplate {
  id: string
  name: string
  nodes: AgentNode[]
}
export interface Project {
  id: string
  name: string
  systemPrompt: string
  references: string[]
  embeddingModel?: string
}
export interface ConversationScope {
  source: Source
  gateway?: string
}
export interface ConversationSummary extends ConversationScope {
  id: string
  projectId?: string
  pinned?: boolean
  starred?: boolean
  parentId?: string
  parentMessageId?: string
  branchRootId?: string
  title: string
  updatedAt: string
  model: string
  revision: number
}
export interface ConversationMetadata extends ConversationSummary, LaneSettings {
  includeMemory?: boolean
  schemaVersion: 2 | 3 | 4
  systemPrompt: string
  comparison?: LaneSettings
  extraLanes?: LaneSettings[]
  judge?: LaneSettings
  pipeline?: PipelineTemplate
}
export interface Conversation extends ConversationMetadata {
  messages: ChatMessage[]
}
export interface CallableTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ text: string; failed: boolean }>
}
export interface ChatRequest extends LaneSettings {
  tools?: CallableTool[]
  messages: Pick<ChatMessage, 'role' | 'content' | 'attachments'>[]
  fallbacks?: string[]
  systemPrompt: string
  signal?: AbortSignal
}
export type ToolId = 'claude' | 'codex' | 'cursor' | 'cline' | 'cherry' | 'opencode'
export type ToolState = 'configured' | 'detected' | 'missing' | 'manual' | 'invalid'
export interface ToolDefinition {
  id: ToolId
  name: string
  path: string
  protocol: ChatProtocol
  credential: string
}
export interface LocalTool extends ToolDefinition {
  state: ToolState
}
export interface ToolConfig {
  tool: ToolId
  baseUrl: string
  group: PricingGroup
  keyId: string
}
export interface ConfigPreview {
  path: string
  lines: string[]
  credential: string
  changed: boolean
}
export interface Backup {
  id: string
  tool: ToolId
  createdAt: string
  checksum: string
  existed: boolean
}
