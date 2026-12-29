import type { ChainPlan, ProxyNode, ProxyCore } from '@astelume/core-sdk'

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
export interface NetworkStatus {
  privileges: import('./capabilities').NetworkPrivileges
  selected: ProxyCore | null
  core: { name: ProxyCore; version: string; sha256: string } | null
  adapters: { name: ProxyCore; version: string | null; supported: boolean }[]
  degraded: boolean
  pid: number | null
  running: ChainPlan | null
  nodes: ProxyNode[]
  landing: ProxyNode | null
  inference: 'direct' | 'managed-proxy' | 'specific-outbound'
  outbound: string | null
  report: {
    accepted: number
    rejected: number
    warnings: { code: string; index: number | null; field: string | null }[]
  } | null
  ownership: {
    state: 'external' | 'unmanaged' | 'managed' | 'degraded'
    revision: string
    lastEvent: string | null
    canRelease: boolean
    canDisable: boolean
  }
}
export interface LandingProfile {
  type: 'socks5' | 'http'
  server: string
  port: number
  username: string
  password: string
}
export interface DiagnosticProbe {
  ip: string | null
  asn: number | null
  organization: string | null
  region: string | null
  dns: string[]
  ipv6: string | null
  firstByteMs: number | null
  httpStatus: number | null
}
export interface DiagnosticResult {
  direct: DiagnosticProbe
  managed: DiagnosticProbe | null
  sameIpv6: boolean | null
  target: string
  checkedAt: string
}
export type NetworkAction =
  | { action: 'select-core'; kind: ProxyCore }
  | { action: 'stop' | 'release' | 'emergency' | 'forget-nodes' }
  | { action: 'enable'; revision: string; takeover: boolean }
  | { action: 'relinquish' | 'disable-endpoint'; revision: string }
  | { action: 'inference'; route: 'managed-proxy' | 'direct' }
  | { action: 'inference'; route: 'specific-outbound'; outbound: string }

export interface TunRequest {
  targets: string[]
  revision: string
  confirm: true
}
export interface NetworkService {
  status(refreshLanding?: boolean): Promise<NetworkStatus>
  sync(external?: string): Promise<NetworkStatus>
  landing(profile: LandingProfile | null): Promise<NetworkStatus>
  install(sha256: string): Promise<NetworkStatus>
  apply(plan: ChainPlan, reload: boolean, tun?: TunRequest): Promise<NetworkStatus>
  manage(action: NetworkAction): Promise<NetworkStatus>
  diagnose(target: 'openai' | 'anthropic'): Promise<DiagnosticResult>
}
export function nativeNetwork(call: Invoke): NetworkService {
  return {
    status: (refreshLanding = true) => call('astelume_network_status', { refreshLanding }),
    sync: (external) => call('astelume_network_sync', { external: external ?? null }),
    landing: (profile) => call('astelume_network_landing', { profile }),
    install: (sha256) => call('astelume_network_install', { sha256 }),
    apply: (plan, reload, tun) =>
      call('astelume_network_apply', { plan, reload, tun: tun ?? null }),
    manage: (request) => call('astelume_network_manage', { request }),
    diagnose: (target) => call('astelume_network_diagnose', { target }),
  }
}
