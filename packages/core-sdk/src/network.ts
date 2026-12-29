import { checkProxyHost } from './network-host'
import formats from './network-formats.json'
import { validId } from './network-policy'
// The browser's network preview loads this format catalog only on demand.
// The desktop SDK uses the same data directly, with no network dependency.
type NodeType = 'vless' | 'vmess' | 'trojan' | 'ss' | 'hysteria2' | 'tuic' | 'socks5' | 'http'
export const proxyCores = formats.cores as readonly ProxyCore[]
export const landingTypes = formats.landing as readonly ('socks5' | 'http')[]
export const nodeTypes = [...formats.front, ...landingTypes] as readonly NodeType[]
const outputTypes: Partial<Record<NodeType, string>> = formats.types
export interface ProxyNode {
  id: string
  type: (typeof nodeTypes)[number]
  server: string
  port: number
  authenticated: boolean
}
export type ProxyCore = 'mihomo' | 'sing-box'
export interface ChainPlan {
  frontId: string
  landingId: string
  mixedPort: number
}
export function checkPort(port: number, min = 1) {
  if (!Number.isInteger(port) || port < min || port > 65535) throw new Error('端口超出范围')
}

export function checkDialers(nodes: ReadonlyArray<{ id: string; dialerProxy?: string }>) {
  const byId = new Map<string, string | undefined>()
  for (const { id, dialerProxy } of nodes) {
    if (!validId(id) || byId.has(id)) throw new Error('节点 ID 无效或重复')
    byId.set(id, dialerProxy)
  }
  const done = new Set<string>()
  for (const key of byId.keys()) {
    if (done.has(key)) continue
    const visiting = new Set<string>()
    let id: string | undefined = key
    while (id !== undefined && !done.has(id)) {
      if (!byId.has(id)) throw new Error('节点引用缺失')
      if (visiting.has(id)) throw new Error('链式代理包含循环引用')
      visiting.add(id)
      id = byId.get(id)
    }
    for (const v of visiting) done.add(v)
  }
}

/** Only reconstruct known metadata. A subscription object must never be spread into a preview. */
export function chainPreview(front: ProxyNode, landing: ProxyNode, mixedPort: number) {
  if (
    !validId(front.id) ||
    !validId(landing.id) ||
    !/^node-[a-z0-9-]+$/.test(front.id) ||
    !/^exit-[a-z0-9-]+$/.test(landing.id)
  )
    throw new Error('请核对前置与落地节点 ID')
  if (front.server.toLowerCase() === landing.server.toLowerCase() && front.port === landing.port)
    throw new Error('前置与落地不能指向同一地址和端口')
  if (
    [front, landing].some((node) =>
      ['detour', 'dialer-proxy', 'dialerProxy'].some((k) => Object.hasOwn(node, k)),
    )
  )
    throw new Error('禁止从节点注入链式引用')
  checkDialers([{ id: front.id }, { id: landing.id, dialerProxy: front.id }])
  checkPort(mixedPort, 1024)
  if (!nodeTypes.includes(front.type) || !landingTypes.some((value) => value === landing.type))
    throw new Error('请选择受支持的前置与落地协议')
  const serialize = ({ id, type, server, port }: ProxyNode) => {
    checkProxyHost(server)
    checkPort(port)
    return { name: id, type, server, port, udp: false }
  }
  return {
    'mixed-port': mixedPort,
    'allow-lan': false,
    'bind-address': '127.0.0.1',
    ipv6: false,
    mode: 'rule',
    'log-level': 'silent',
    'geo-auto-update': false,
    proxies: [serialize(front), { ...serialize(landing), 'dialer-proxy': front.id }],
    rules: ['NETWORK,UDP,REJECT', 'MATCH,' + landing.id],
  }
}

/** sing-box uses network for layer 4 and ip_version for IPv6. HTTP CONNECT is TCP-only. */
export function singBoxPreview(front: ProxyNode, landing: ProxyNode, mixedPort: number) {
  const verified = chainPreview(front, landing, mixedPort)
  const outbounds = verified.proxies.map(({ name, type, server, port }, index) => ({
    tag: name,
    type: outputTypes[type] ?? type,
    server,
    server_port: port,
    ...(type === landingTypes[0] ? { version: '5' } : {}),
    ...(type === 'http' ? {} : { network: 'tcp' }),
    ...(index === 1 ? { detour: front.id } : {}),
  }))
  return {
    log: { disabled: true },
    dns: { strategy: 'ipv4_only' },
    inbounds: [{ type: 'mixed', tag: 'local', listen: '127.0.0.1', listen_port: mixedPort }],
    outbounds,
    route: {
      rules: [
        { network: 'udp', action: 'reject' },
        { ip_version: 6, action: 'reject' },
      ],
      final: landing.id,
    },
  }
}
/** UI preflight only. Native code re-resolves both hops, DNS and routes immediately before writing. */
export function checkTunTargets(ips: readonly string[], hops: readonly string[] = []) {
  const invalid = '请填写 1 至 32 个互不重复的公网 IPv4，排除代理节点、内网及 Tailscale 网段'
  if (!ips.length || ips.length > 32 || new Set(ips).size !== ips.length) throw new Error(invalid)
  for (const ip of ips) {
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) || hops.includes(ip)) throw new Error(invalid)
    try {
      checkProxyHost(ip)
    } catch {
      throw new Error(invalid)
    }
  }
}
