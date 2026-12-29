import {
  estimateRouteCost,
  tokenUnits,
  type ChatMessage,
  type ChatRequest,
  type ModelGroup,
  type StreamEvent,
} from '@astelume/core-sdk'
import { requestTokens } from './review'

/** Keep estimates separate from the wire counters. A late usage frame must
 * replace the local prediction, including a reported zero. Never recount the
 * saved prefix of a continuation as newly generated output. */
export function streamUsage(req: ChatRequest, groups: ModelGroup[], date = new Date()) {
  const input = requestTokens(req)
  let units = 0
  return {
    observe(event: StreamEvent) {
      if (event.type === 'text' || event.type === 'reasoning') units += tokenUnits(event.text)
    },
    snapshot(message: ChatMessage): ChatMessage {
      const live = message.state === 'streaming'
      const raw = message.usage
      if (!live && !units && !raw && message.state !== 'complete') return message
      const total = !live ? raw?.totalTokens : undefined
      const known = raw?.inputTokens ?? raw?.outputTokens
      const remaining =
        total !== undefined && known !== undefined && total >= known ? total - known : undefined
      const inputTokens =
        raw?.inputTokens ?? remaining ?? (total === undefined ? input : Math.min(input, total))
      const generated = Math.ceil(units / 4)
      const outputTokens =
        live && generated > (raw?.outputTokens ?? 0)
          ? generated
          : (raw?.outputTokens ??
            (total !== undefined && total >= inputTokens ? total - inputTokens : generated))
      const estimated = raw?.inputTokens === undefined || outputTokens !== raw.outputTokens
      const usage = {
        ...raw,
        inputTokens,
        outputTokens,
        totalTokens: total ?? inputTokens + outputTokens,
      }
      return {
        ...message,
        usage,
        usageEstimated: estimated || undefined,
        cost: estimateRouteCost(groups, req.group, usage, date) ?? undefined,
      }
    },
  }
}
