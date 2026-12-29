import { citationUrl } from '@astelume/core-sdk'

export const modelPreferenceKey = 'astelume.model.preference.v1'
export const memoryPrefix = 'astelume.memory.v1:'
export const instructionsKey = 'astelume.instructions.v1'

export function checkedSyncEndpoint(raw: string) {
  if (
    !raw ||
    /astsync_/i.test(raw) ||
    raw.length > 2048 ||
    !/^https:\/\//i.test(raw) ||
    /[\s\\?#]/.test(raw)
  )
    throw new Error('同步端点必须是无凭据和查询串的 HTTPS 地址')
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || !citationUrl(raw))
    throw new Error('同步端点地址不能包含凭据')
  return url.href
}
