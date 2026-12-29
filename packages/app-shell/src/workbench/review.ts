import {
  categories,
  estimateTokens,
  withTextFiles,
  privacyScan,
  needsReview,
  estimateRouteCost,
  type ChatRequest,
  type ModelGroup,
} from '@astelume/core-sdk'
import type { Options } from '../personal'
import type { Plan } from './run'

export type Review = {
  categories: string[]
  preview: string
  tokens: number
  dollars: number
  warning: boolean
  original: boolean
  draft: boolean
  canvas?: boolean
  proceed: (once: boolean) => boolean
}

export function requestTokens(req: ChatRequest) {
  return req.messages.reduce(
    (sum, m) => sum + estimateTokens(withTextFiles(m.content, m.attachments)),
    estimateTokens(req.systemPrompt),
  )
}

export function inspect(
  plans: Plan[],
  groups: (model: string) => ModelGroup[],
  settings: Pick<Options, 'turnLimit' | 'contextLimit'> & Partial<Options>,
  credential: (value: string) => boolean,
  previous?: string,
) {
  let tokens = 0,
    dollars = 0,
    original = true
  const previews = new Set<string>()
  const labels = new Set<string>()
  let safePrevious = previous
  const clean = plans.map((p, i) => {
    const { request: req } = p
    const scan = privacyScan()
    function check(s: string) {
      let safe = scan.redact(s)
      if (credential(s)) {
        original = false
        labels.add('网关凭据')
        if (credential(safe)) safe = '[REDACTED_CREDENTIAL]'
      }
      if (s !== safe) {
        const pos = Math.max(safe.indexOf('[REDACTED_'), 0)
        previews.add(
          (pos > 80 ? '…' : '') +
            safe.slice(Math.max(0, pos - 80), pos + 180) +
            (safe.length > pos + 180 ? '…' : ''),
        )
      }
      return safe
    }
    const systemPrompt = check(req.systemPrompt)
    const messages = req.messages.map((m) => ({
      ...m,
      content: check(m.content),
      attachments: m.attachments?.map((a) =>
        a.kind === 'image'
          ? { ...a, name: check(a.name) }
          : { ...a, name: check(a.name), text: check(a.text) },
      ),
    }))
    if (i === 0 && previous) safePrevious = check(previous)
    const continuation = p.continuation && check(p.continuation)
    const stage = p.answer.stage
    const answer = {
      ...p.answer,
      ...(continuation ? { content: continuation, continuedFrom: continuation.length } : {}),
      ...(stage
        ? {
            stage: {
              ...stage,
              agent: { ...stage.agent, systemPrompt: check(stage.agent.systemPrompt) },
            },
          }
        : {}),
    }
    for (const category of scan.hits.keys()) labels.add(categories[category])
    const count =
      (i === 0 && previous ? estimateTokens(previous) : 0) +
      requestTokens(req) +
      estimateTokens(p.continuation ?? '') +
      estimateTokens(p.answer.stage?.agent.systemPrompt ?? '')
    tokens += count
    const price = estimateRouteCost(groups(req.model), req.group, {
      inputTokens: count,
      outputTokens: 0,
    })
    if (price?.currency === 'USD') dollars += price.total
    return { ...p, answer, continuation, request: { ...req, systemPrompt, messages } }
  })
  return {
    clean,
    previous: safePrevious,
    tokens,
    dollars,
    original,
    warning: needsReview(tokens, dollars, settings),
    categories: [...labels],
    preview: [...previews].slice(0, 12).join('\n'),
  }
}
