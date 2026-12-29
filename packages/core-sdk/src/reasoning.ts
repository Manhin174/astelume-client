import { searchOptions } from './search'
import { safeReasoningWord } from './reasoning-levels'
import { serializeMessage, checkImage, withTextFiles } from './attachments'
import type { ChatRequest, LaneSettings, Model, Protocol, ReasoningIntent } from './types'

export type TemperaturePolicy = 'allowed' | 'omit' | 'conditional'
export interface GatewayCapabilities {
  protocols?: readonly Protocol[]
  persistent?: boolean
  efforts?: readonly string[]
  temperaturePolicy?: TemperaturePolicy
  allowExtensions?: boolean
  maxOutputTokens?: number
}
export interface ReasoningCapability {
  persistent: boolean
  supported: boolean
  label: string
  efforts: readonly string[]
  off: boolean
  adaptive: boolean
  budget: boolean
  maxBudget: number
  temperaturePolicy: TemperaturePolicy
  customField?: (typeof fields)[Protocol]
  maxOutputTokens: number
}
export const customWarning = '网关自定义扩展，未经官方协议验证'
export const deferredReasoning = {
  mode: 'persistent',
  available: true,
  description:
    '持续思考 persistent 仅限支持的 Responses 异步任务，请在指令台单独提交。单次流式请求不支持。',
} as const

const basic = ['low', 'medium', 'high']
const extended = [...basic, 'xhigh']
const labels = {
  'openai-chat': 'Chat',
  'openai-responses': 'Responses',
  'anthropic-messages': 'Messages',
  gemini: 'Gemini',
}
const fields = {
  'openai-chat': 'reasoning_effort',
  'openai-responses': 'reasoning.effort',
  'anthropic-messages': 'output_config.effort',
  gemini: 'thinkingConfig.thinkingLevel',
} as const

export function gatewayExtensionsAllowed(baseUrl: string) {
  try {
    const url = new URL(baseUrl)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !['api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com'].includes(
        url.hostname.replace(/\.+$/, ''),
      )
    )
  } catch {
    return false
  }
}
export function reasoningCapability(
  model: string,
  protocol: Protocol,
  gateway: GatewayCapabilities = {},
): ReasoningCapability {
  const name = model.toLowerCase().split('/').at(-1)!.replaceAll('.', '-')
  const gemini = name.startsWith('gemini')
  const messages = protocol === 'anthropic-messages'
  const declared = gateway.protocols
  const supported =
    (protocol !== 'gemini' || !!declared?.includes('gemini')) &&
    (!declared?.length || declared.includes(protocol)) &&
    (!gemini || protocol === 'openai-chat' || protocol === 'gemini')
  const label =
    gemini && protocol === 'openai-chat' ? 'Gemini · OpenAI Chat 兼容' : labels[protocol]
  let off = false,
    adaptive = false,
    budget = false
  let efforts: string[] = []
  let policy: TemperaturePolicy = 'allowed'
  let output = 32768
  if (protocol === 'gemini') {
    efforts = /^gemini-4(?:-|$)/.test(name) ? ['minimal', ...basic] : []
  } else if (messages) {
    const modern =
      /^claude-(?:(?:opus|sonnet)-4-[78]|(?:opus|sonnet|haiku|mythos|fable)-5|mythos-preview)(?:-|$)/.test(
        name,
      )
    const v46 = /^claude-(opus|sonnet)-4-6(?:-|$)/.test(name)
    adaptive = modern || v46
    budget =
      /^claude-3-7-sonnet(?:-|$)/.test(name) ||
      /^claude-(?:opus|sonnet|haiku)-4(?:$|-(?:[0156]|[0-9]{8}|latest)(?:-|$))/.test(name)
    off = (budget || adaptive) && !/^claude-(?:fable|mythos|(?:opus|sonnet)-5-[56])/.test(name)
    efforts = adaptive
      ? [...(v46 || name.includes('mythos-preview') ? basic : extended), 'max']
      : []
    policy = modern ? 'omit' : 'conditional'
    if (/^claude-3/.test(name)) output = 8192
  } else if (/^gpt-6(?:-|$)/.test(name)) {
    efforts = [...extended, 'max']
    policy = 'omit'
  } else if (/^gpt-5-[1-6](?:-|$)/.test(name)) {
    const fixed = name.includes('codex') || name.includes('-pro')
    off = !fixed
    efforts = name.startsWith('gpt-5-1') && !name.includes('max') ? basic : extended
    if (name.includes('-pro')) efforts = ['medium', 'high', 'xhigh']
    policy = off ? 'conditional' : 'omit'
  } else if (/^gpt-5(?:-|$)/.test(name)) {
    efforts = name.includes('codex') ? basic : ['minimal', ...basic]
    policy = 'omit'
  } else if (/^o[134](?:-|$)/.test(name)) {
    efforts = basic
    policy = 'omit'
  } else if (/^gemini-[34](?:-|$)/.test(name)) {
    efforts = basic
  } else if (/^deepseek-reasoner/.test(name)) {
    policy = 'omit'
  } else if (gateway.efforts && !/^gpt-4/.test(name)) {
    // A private model ID alone is not evidence of support.
    efforts = basic
  }
  if (gateway.efforts) efforts = efforts.filter((v) => gateway.efforts!.includes(v))
  if (
    gateway.temperaturePolicy === 'omit' ||
    (gateway.temperaturePolicy === 'conditional' && policy === 'allowed')
  )
    policy = gateway.temperaturePolicy
  if (Number.isSafeInteger(gateway.maxOutputTokens))
    output = Math.max(0, Math.min(output, gateway.maxOutputTokens!))
  return {
    supported,
    persistent:
      supported &&
      protocol === 'openai-responses' &&
      (gateway.persistent ??
        (/^gpt-6(?:-|$)/.test(name) ||
          (gateway.allowExtensions !== false && !!gateway.protocols?.includes(protocol)))),
    label,
    off:
      supported &&
      off &&
      (!gateway.efforts || gateway.efforts.some((e) => e === 'off' || e === 'none')),
    adaptive: supported && adaptive,
    budget: supported && budget && output >= 3072,
    maxOutputTokens: output,
    maxBudget: output - 2048,
    efforts: supported ? efforts : [],
    temperaturePolicy: policy,
    customField: supported && gateway.allowExtensions !== false ? fields[protocol] : undefined,
  }
}
export type PersistentFormat = 'gateway' | 'openai'
export function persistentBody(
  model: string,
  input: string,
  format: PersistentFormat = 'gateway',
  gateway: GatewayCapabilities = {},
) {
  const cap = reasoningCapability(model, 'openai-responses', gateway)
  if (!cap.persistent || !model.trim() || !input.trim() || !['gateway', 'openai'].includes(format))
    throw new Error('模型或网关不支持异步持续思考')
  // These two dialects are mutually exclusive. Never retry a submission
  // with the other dialect after a timeout or a provider rejection.
  return {
    model,
    input,
    background: true,
    ...(format === 'openai' ? { tools: [{ type: 'clock' }] } : {}),
    reasoning:
      format === 'gateway'
        ? { effort: 'persistent', summary: 'auto' }
        : { experimental: { persistent: { deadline: '24h' } }, summary: 'auto' },
  }
}
export function defaultLane(model: string, entry?: Model): LaneSettings {
  const protocol = entry?.protocols[0] ?? 'openai-chat'
  return { model, protocol, reasoning: { mode: 'default' }, temperature: 0.7 }
}
export function allowedTemperature(cap: ReasoningCapability, intent: ReasoningIntent) {
  return (
    cap.temperaturePolicy === 'allowed' ||
    (cap.temperaturePolicy === 'conditional' &&
      (intent.mode === 'default' || intent.mode === 'off'))
  )
}

function parameters(req: ChatRequest, cap: ReasoningCapability): Record<string, unknown> {
  const mode = req.reasoning
  const claude = req.protocol === 'anthropic-messages'
  const invalid = () => {
    throw new Error('当前模型或协议不支持此思考设置，请重新选择')
  }
  const effort = (value: string) =>
    req.protocol === 'openai-chat'
      ? { reasoning_effort: value }
      : req.protocol === 'openai-responses'
        ? { reasoning: { effort: value, summary: 'auto' } }
        : req.protocol === 'gemini'
          ? { thinkingConfig: { thinkingLevel: value.toUpperCase() } }
          : { thinking: { type: 'adaptive' }, output_config: { effort: value } }
  switch (mode.mode) {
    case 'default':
      return {}
    case 'off':
      if (!cap.off) return invalid()
      return claude ? { thinking: { type: 'disabled' } } : effort('none')
    case 'effort':
      if (claude || !cap.efforts.includes(mode.effort)) return invalid()
      return effort(mode.effort)
    case 'adaptive':
      if (!cap.adaptive || (mode.effort !== undefined && !cap.efforts.includes(mode.effort)))
        return invalid()
      return { thinking: { type: 'adaptive' }, ...(mode.effort ? effort(mode.effort) : {}) }
    case 'budget':
      if (
        !cap.budget ||
        !Number.isSafeInteger(mode.tokens) ||
        mode.tokens < 1024 ||
        mode.tokens > cap.maxBudget
      )
        throw new Error('手动预算无效，请为正文保留至少 2048 Tokens')
      return {
        thinking: { type: 'enabled', budget_tokens: mode.tokens },
        max_tokens: Math.min(cap.maxOutputTokens, Math.max(8192, mode.tokens + 2048)),
      }
    case 'custom':
      // Never materialize arbitrary keys or paths from the input. Map a single allowed slot.
      if (!cap.customField || mode.field !== cap.customField || !safeReasoningWord(mode.value))
        throw new Error('仅允许指定的网关思考字段与安全扩展值')
      if (mode.value === 'off' && claude) return { thinking: { type: 'disabled' } }
      if (mode.value === 'off' && req.protocol !== 'gemini') return effort('none')
      return effort(mode.value)
    default:
      return invalid()
  }
}

export function inferenceBody(
  req: ChatRequest,
  gateway: GatewayCapabilities = {},
): Record<string, unknown> {
  const { model, messages, protocol, systemPrompt, temperature, reasoning } = req
  const cap = reasoningCapability(model, protocol, gateway)
  if (!Object.hasOwn(fields, protocol) || !cap.supported)
    throw new Error('此协议未接入，请显式选择可用的兼容协议')
  if (!model.trim() || !Number.isFinite(temperature) || temperature < 0 || temperature > 2)
    throw new Error('模型或温度无效')
  if (protocol === 'gemini') {
    if (!/^[\w.-]+$/.test(model) || /^\.{1,2}$/.test(model))
      throw new Error('请核对 Gemini 模型 ID 与支持的思考档位')
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => {
        const text = withTextFiles(m.content, m.attachments)
        const images = (m.attachments ?? []).flatMap((a) => {
          if (a.kind === 'text') return []
          const { mime, data } = checkImage(a.dataUrl)
          return [{ inlineData: { mimeType: mime, data } }]
        })
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [...images, ...(text ? [{ text }] : [])],
        }
      })
    return {
      contents,
      generationConfig: {
        ...(allowedTemperature(cap, reasoning) ? { temperature } : {}),
        ...parameters(req, cap),
      },
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      ...(req.webSearch ? { tools: [{ googleSearch: {} }] } : {}),
    }
  }
  const sendTemp = allowedTemperature(cap, reasoning)
  if (sendTemp && protocol === 'anthropic-messages' && temperature > 1)
    throw new Error('Messages 温度最高为 1')
  const base = {
    model,
    stream: true,
    ...(sendTemp ? { temperature } : {}),
    ...parameters(req, cap),
    ...(req.webSearch ? searchOptions(protocol) : {}),
  }
  const input = messages
    .filter((m) => m.role !== 'system')
    .map((message) => serializeMessage(message, protocol))
  if (protocol === 'anthropic-messages') {
    if (cap.maxOutputTokens < 1) throw new Error('输出预算不足')
    return {
      max_tokens: Math.min(cap.maxOutputTokens, 8192),
      ...base,
      messages: input,
      ...(systemPrompt ? { system: systemPrompt } : {}),
    }
  }
  if (protocol === 'openai-responses')
    return { ...base, input, ...(systemPrompt ? { instructions: systemPrompt } : {}) }
  return {
    ...base,
    messages: systemPrompt ? [{ role: 'system', content: systemPrompt }, ...input] : input,
    stream_options: { include_usage: true },
  }
}
