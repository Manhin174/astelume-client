/** Decision contract mirrored in the Android scaffold. There is no implicit VPN handover. */
export type VpnState =
  'idle' | 'blocked' | 'awaiting_consent' | 'ready' | 'starting' | 'running' | 'revoked' | 'failed'
export type VpnProbe = 'clear' | 'occupied' | 'unknown' | 'remote_active' | 'no_engine'
export type VpnEvent =
  'request' | 'approved' | 'denied' | 'establish' | 'attached' | 'stop' | 'revoke' | 'failure'
export type VpnAction = 'none' | 'prepare' | 'start_service' | 'open_tunnel' | 'close'
export interface VpnDecision {
  state: VpnState
  action: VpnAction
  reason: VpnProbe | 'denied' | 'revoked' | 'failed' | 'none'
}
export function androidVpnTransition(
  state: VpnState,
  event: VpnEvent,
  probe: VpnProbe = 'unknown',
): VpnDecision {
  const keep: VpnDecision = { state, action: 'none', reason: 'none' }
  if (event === 'stop') return { state: 'idle', action: 'close', reason: 'none' }
  if (event === 'revoke') return { state: 'revoked', action: 'close', reason: 'revoked' }
  if (event === 'failure') return { state: 'failed', action: 'close', reason: 'failed' }
  if (event === 'denied' && state === 'awaiting_consent')
    return { state: 'blocked', action: 'none', reason: 'denied' }
  if (event === 'attached' && state === 'starting')
    return { state: 'running', action: 'none', reason: 'none' }
  const request = event === 'request' && ['idle', 'blocked', 'failed', 'revoked'].includes(state)
  const approved = event === 'approved' && state === 'awaiting_consent'
  const establish = event === 'establish' && state === 'ready'
  if (!request && !approved && !establish) return keep
  if (probe !== 'clear')
    return { state: 'blocked', action: establish ? 'close' : 'none', reason: probe }
  if (request) return { state: 'awaiting_consent', action: 'prepare', reason: 'none' }
  if (approved) return { state: 'ready', action: 'start_service', reason: 'none' }
  return { state: 'starting', action: 'open_tunnel', reason: 'none' }
}

export type VpnAlternative = 'keep_existing' | 'tailscale_exit_node' | 'loopback_only'
/** A suggestion only. Never call a service start, switch VPNs or edit Tailscale settings here. */
export function vpnAlternatives(
  userConfirmedTailscale: boolean,
  localEndpoint?: string,
): VpnAlternative[] {
  const choices: VpnAlternative[] = ['keep_existing']
  if (userConfirmedTailscale) choices.push('tailscale_exit_node')
  const port = localEndpoint?.match(/^(?:socks5|http):\/\/127\.0\.0\.1:([1-9]\d{0,4})$/)?.[1]
  if (port && Number(port) <= 65535) choices.push('loopback_only')
  return choices
}
