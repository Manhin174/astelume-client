import type { ApiKey, Conversation, Ledger, Model, ModelCatalog, Pricing } from './types'
import { weekFrom } from './ledger'

/** Offline illustrations only. Do not merge these values into live API responses. */
function demoModel(
  id: string,
  provider: string,
  protocols: Model['protocols'],
  capabilities: Model['capabilities'],
  verification: Model['verification'],
  contextWindow: number,
  input: number,
  output: number,
  multipliers: Pricing['multipliers'],
): Model {
  return {
    id,
    provider,
    protocols,
    capabilities,
    verification,
    contextWindow,
    quotes: [],
    source: 'demo',
    pricing: {
      currency: 'CNY',
      inputPerMillion: input,
      outputPerMillion: output,
      multipliers,
      // An illustrative cache rate for local exercises only.
      rates: { p: input, c: output, cr: input / 10 },
    },
  }
}
export const sampleCatalog: ModelCatalog = {
  source: 'demo',
  models: [
    demoModel(
      'claude-sonnet-4-5',
      'Anthropic',
      ['anthropic-messages', 'openai-chat'],
      ['推理', '视觉', '工具调用'],
      'verified',
      200000,
      21,
      105,
      { default: 1, plus: 0.85, vip: null },
    ),
    demoModel(
      'gpt-5.2',
      'OpenAI',
      ['openai-responses', 'openai-chat'],
      ['推理', '视觉', '工具调用'],
      'verified',
      400000,
      12,
      96,
      { default: 1, plus: 0.9, vip: 0.75 },
    ),
    demoModel(
      'gemini-3-pro-preview',
      'Google',
      ['gemini', 'openai-chat'],
      ['视觉', '长上下文', '推理'],
      'untested',
      1000000,
      14,
      84,
      { default: 1, plus: null, vip: 0.8 },
    ),
    demoModel(
      'deepseek-reasoner',
      'DeepSeek',
      ['openai-chat'],
      ['推理', '长上下文'],
      'verified',
      128000,
      4,
      16,
      { default: 1, plus: 0.7, vip: 0 },
    ),
    demoModel(
      'claude-opus-4-5',
      'Anthropic',
      ['anthropic-messages'],
      ['推理', '视觉', '长上下文'],
      'degraded',
      200000,
      35,
      175,
      { default: null, plus: null, vip: null },
    ),
    demoModel(
      'gpt-5.1-codex',
      'OpenAI',
      ['openai-responses'],
      ['推理', '工具调用'],
      'untested',
      400000,
      9,
      72,
      { default: 1, plus: 0.85, vip: 0.75 },
    ),
  ],
}

export function demoConversations(now = new Date()): Conversation[] {
  const initial: Conversation = {
    id: 'demo-prism',
    title: '流式响应与事件解析',
    updatedAt: now.toISOString(),
    model: 'claude-sonnet-4-5',
    protocol: 'anthropic-messages',
    temperature: 0.7,
    systemPrompt: '',
    schemaVersion: 2,
    revision: 0,
    reasoning: { mode: 'budget', tokens: 2048 },
    source: 'demo',
    messages: [
      {
        id: 'demo-user',
        role: 'user',
        content: '如何用 TypeScript 处理流式响应中的推理内容？',
        createdAt: now.toISOString(),
        source: 'demo',
      },
      {
        id: 'demo-ai',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        createdAt: now.toISOString(),
        source: 'demo',
        reasoningContent:
          '先按空行拆分 SSE 事件，再判断增量类型。推理与正文需要分开累积，才能独立控制显示。',
        content:
          "可以用 **两个独立的缓冲区** 分别收集推理和正文。以 OpenAI Chat 协议为例，先从每个完整事件中取出 `delta`，再按字段追加内容。\n\n```typescript\nconst delta = event.choices[0]?.delta\nif (delta?.reasoning_content) {\n  thinking += delta.reasoning_content\n}\nanswer += delta?.content ?? ''\n```\n\n收到 `[DONE]` 时结束读取，并将两部分保存到同一条消息中。",
        usage: { inputTokens: 186, outputTokens: 328, totalTokens: 514 },
        state: 'complete',
      },
    ],
  }
  return [
    initial,
    ...['比较三种推理协议', '设计一套模型路由策略', '长文档的上下文管理', '本地工具接入指南'].map(
      (title, i) => {
        const date = new Date(now.getTime() - (i === 0 ? 2 : 24 * i + 3) * 3600000).toISOString()
        return {
          ...initial,
          id: 'demo-' + i,
          title,
          updatedAt: date,
          model: sampleCatalog.models[i + 1]!.id,
          protocol: sampleCatalog.models[i + 1]!.protocols.find((p) => p !== 'gemini')!,
          reasoning: { mode: 'default' as const },
          messages: [
            {
              id: 'question-' + i,
              role: 'user' as const,
              content: title,
              createdAt: date,
              source: 'demo' as const,
            },
            {
              id: 'answer-' + i,
              role: 'assistant' as const,
              content: [
                'Chat 暴露消息增量，Responses 使用命名事件，Messages 使用内容块。三者都可以流式返回结果。',
                '先根据协议和上下文筛选候选模型，再比较已知的分组价格。',
                '按标题切分段落，保留小节摘要，并为答案预留足够的输出空间。',
                '打开一键接入中心，选择本机工具，核对差异与备份位置后再应用。',
              ][i]!,
              createdAt: date,
              source: 'demo' as const,
            },
          ],
        }
      },
    ),
  ]
}
export function demoLedger(today = new Date()): Ledger {
  const keys: ApiKey[] = ['工作台默认密钥', 'Claude Code · 开发', 'Codex CLI', '测试环境'].map(
    (name, index) => ({
      id: 'demo-' + index,
      name,
      masked: 'demo-...' + ['9f2a', '7d4b', '81fa', 'bc92'][index],
      group: Object.keys(sampleCatalog.models[0]!.pricing.multipliers)[index] ?? 'default',
      status: index === 3 ? 'disabled' : 'active',
      quota: [500, 300, null, 50][index]!,
      used: [93.2, 128, 42, 10][index]!,
      expiresAt: null,
      source: 'demo',
    }),
  )
  return {
    source: 'demo',
    keys,
    balance: 1286.4,
    quotaLimit: 2000,
    monthlySpend: 286.52,
    currency: 'CNY',
    group: 'plus',
    week: weekFrom(today, (_, index) => ({
      spend: [12.45, 21.1, 15.8, 26.3, 18.95, 32.5, 22.8][index]!,
      tokens: [43200, 68120, 37280, 57230, 89600, 73420, 61400][index]!,
    })),
  }
}
