export const defaultRoutes = {
  'gateway-inference': 'direct',
  'gateway-account': 'direct',
  subscription: 'direct',
  'core-update': 'direct',
  payment: 'system',
  'remote-control': 'direct',
  'workspace-sync': 'direct',
  diagnostic: 'direct',
} as const
export type NetworkPurpose = keyof typeof defaultRoutes
export type NetworkRoute = 'direct' | 'system' | 'managed-proxy' | 'specific-outbound'
export interface NetworkPolicy {
  purpose: NetworkPurpose
  route: NetworkRoute
  outboundId?: string
}
export function networkPolicy(
  purpose: NetworkPurpose,
  route: NetworkRoute = defaultRoutes[purpose],
  outboundId?: string,
): NetworkPolicy {
  const managed = route === 'managed-proxy' || route === 'specific-outbound'
  if (
    !Object.hasOwn(defaultRoutes, purpose) ||
    (route !== defaultRoutes[purpose] &&
      !(managed && (purpose === 'gateway-inference' || purpose === 'diagnostic')))
  )
    throw new Error('此请求用途不允许该代理策略')
  if (route === 'specific-outbound') {
    if (!outboundId || !validId(outboundId)) throw new Error('请指定有效出站')
    return { purpose, route, outboundId }
  }
  if (outboundId !== undefined) throw new Error('路由和出站不匹配')
  return { purpose, route }
}

export const validId = (id: string) =>
  typeof id === 'string' &&
  /^[a-z][a-z0-9_-]{0,63}$/.test(id) &&
  !['direct', 'reject', 'global', 'pass', 'match'].includes(id)
