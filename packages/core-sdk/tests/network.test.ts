import { expect, it, vi } from 'vitest'
import {
  ApiClient,
  chainPreview,
  singBoxPreview,
  checkDialers,
  checkTunTargets,
  checkProxyHost,
  networkPolicy,
  type ProxyNode,
  type Transport,
} from '../src'

it('selects a purpose outside headers for every SDK request', async () => {
  const transport = vi.fn<Transport>(async (url) =>
    url.endsWith('/v1/chat/completions')
      ? new Response('data: [DONE]\n\n')
      : Response.json({ success: true, data: [] }),
  )
  const client = new ApiClient({ transport, apiKey: 'test' })
  await client.probe()
  await client.status()
  for await (const _event of client.stream({
    model: 'm',
    protocol: 'openai-chat',
    systemPrompt: '',
    reasoning: { mode: 'default' },
    temperature: 0.5,
    messages: [],
  })) {
    expect(_event.type).toBe('done')
  }
  expect(transport.mock.calls.map(([, , p]) => p.purpose)).toEqual([
    'diagnostic',
    'diagnostic',
    'gateway-account',
    'gateway-inference',
  ])
  for (const [, init, p] of transport.mock.calls) {
    expect(p.route).toBe('direct')
    expect(init.headers).not.toHaveProperty('purpose')
  }
})
it('rejects self-routing subscriptions, controllers, account probes and ambiguous outbound selectors', () => {
  for (const purpose of [
    'subscription',
    'core-update',
    'gateway-account',
    'remote-control',
    'workspace-sync',
  ] as const) {
    expect(networkPolicy(purpose).route).toBe('direct')
    expect(() => networkPolicy(purpose, 'system')).toThrow()
    expect(() => networkPolicy(purpose, 'managed-proxy')).toThrow()
  }
  expect(networkPolicy('payment').route).toBe('system')
  expect(() => networkPolicy('diagnostic', 'specific-outbound')).toThrow()
  expect(networkPolicy('diagnostic', 'specific-outbound', 'exit-b').outboundId).toBe('exit-b')
  expect(() => networkPolicy('gateway-inference', 'managed-proxy', 'invalid')).toThrow()
  for (const host of [
    '127.1',
    '127.0.0.1',
    '0x7f000001',
    'localhost',
    '192.168.2.3',
    '10.0.1.1',
    'a.test\nscript: 1',
    'a.test:123',
  ])
    expect(() => checkProxyHost(host)).toThrow()
})

it('binds an optional exit to inference only and leaves the account and gateway probe direct', async () => {
  const transport = vi.fn<Transport>(async (url) =>
    url.endsWith('/v1/chat/completions')
      ? new Response('data: [DONE]\n\n')
      : Response.json({ success: true, data: [] }),
  )
  const client = new ApiClient({
    transport,
    apiKey: 'test',
    inferenceRoute: { route: 'specific-outbound', outboundId: 'exit-b' },
  })
  await client.probe()
  await client.status()
  for await (const event of client.stream({
    model: 'm',
    protocol: 'openai-chat',
    systemPrompt: '',
    reasoning: { mode: 'default' },
    temperature: 0.5,
    messages: [],
  })) {
    expect(event.type).toBe('done')
  }
  expect(transport.mock.calls.map(([, , policy]) => policy.route)).toEqual([
    'direct',
    'direct',
    'direct',
    'specific-outbound',
  ])
  expect(transport.mock.calls[3]![2].outboundId).toBe('exit-b')
})
it('validates both hops and exports only sing-box IPv4 TCP metadata', () => {
  const front = {
    id: 'node-safe',
    server: 'a.test',
    type: 'ss',
    port: 443,
    authenticated: true,
    password: 'blocked',
    cipher: 'blocked',
  } as const
  const exit = {
    id: 'exit-safe',
    server: 'b.test',
    type: 'socks5',
    port: 1080,
    authenticated: true,
    username: 'blocked',
  } as const
  const cfg = singBoxPreview(front, exit, 7890)
  expect(cfg.inbounds[0]).toMatchObject({ type: 'mixed', listen: '127.0.0.1', listen_port: 7890 })
  expect(cfg.outbounds[0]).toMatchObject({ type: 'shadowsocks', network: 'tcp' })
  expect(cfg.outbounds[1]).toMatchObject({
    type: 'socks',
    network: 'tcp',
    version: '5',
    detour: front.id,
  })
  expect(cfg.route.rules).toEqual([
    { network: 'udp', action: 'reject' },
    { ip_version: 6, action: 'reject' },
  ])
  expect(cfg.route.final).toBe(exit.id)
  expect(JSON.stringify(cfg)).not.toMatch(/blocked|secret|password|username|controller/)
  expect(singBoxPreview(front, { ...exit, type: 'http' }, 7890).outbounds[1]).not.toHaveProperty(
    'network',
  )
  for (const bad of [
    { ...front, detour: exit.id },
    { ...front, server: '127.0.0.1' },
    { ...front, id: exit.id },
    { ...front, id: 'reject' },
    { ...front, id: 'bad-id' },
    { ...front, id: 'node-' },
    { ...front, server: exit.server, port: exit.port },
  ])
    expect(() => singBoxPreview(bad, exit, 7890)).toThrow()
})
it('constructs only a TCP chain and never copies untrusted fields or credentials', () => {
  const front = {
    id: 'node-a',
    server: 'vpn.test',
    type: 'trojan',
    authenticated: true,
    port: 443,
    password: 'fixture',
    script: 'unsafe',
  } as const
  const exit: ProxyNode = {
    id: 'exit-b',
    type: 'http',
    server: 'b.test',
    port: 8080,
    authenticated: false,
  }
  const config = chainPreview(front, exit, 7890)
  expect(config.proxies[1]).toMatchObject({ 'dialer-proxy': 'node-a', udp: false })
  expect(config['bind-address']).toBe('127.0.0.1')
  expect(JSON.stringify(config)).not.toMatch(/fixture|password|script|external-controller/)
  expect(() => chainPreview(front, exit, 0)).toThrow()
  expect(() => chainPreview(front, { ...exit, id: front.id }, 7890)).toThrow()
  expect(() =>
    checkDialers([
      { id: 'a', dialerProxy: 'b' },
      { id: 'b', dialerProxy: 'a' },
    ]),
  ).toThrow(/循环/)
  expect(() => checkDialers([{ id: 'a', dialerProxy: 'x' }])).toThrow(/缺失/)
  expect(() => checkDialers([{ id: 'a', dialerProxy: 'a' }])).toThrow(/循环/)
})
it('allows only reviewed public split tunnel targets before invoking native preflight', () => {
  for (const row of [
    [],
    ['100.64.1.1'],
    ['10.2.1.1'],
    ['example.org'],
    ['192.0.2.5'],
    ['192.168.0.3'],
    ['999.1.1.1'],
    ['1.1.1.1', '1.1.1.1'],
    ['8.8.8.8'],
    ['198.18.0.2'],
    Array.from({ length: 33 }, (_, i) => '8.8.8.' + i),
  ])
    expect(() => checkTunTargets(row, ['8.8.8.8'])).toThrow()
  expect(() => checkTunTargets(['1.1.1.1', '9.9.9.9'])).not.toThrow()
})
