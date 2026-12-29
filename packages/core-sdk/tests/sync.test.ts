import { createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  demoConversations,
  encryptSync,
  decryptSync,
  mergeSync,
  portableData,
  redactCredentials,
  redactDiagnostic,
  redactPrivate,
  unsafeUrlPart,
  syncRecord,
  verifySyncSnapshot,
  type SyncEnvelope,
  type SyncSnapshot,
  type SyncRecord,
  type SyncChoice,
} from '../src'

const passphrase = '独立且仅用于测试的同步口令－fixture'
const prompt = (text: string) => ({ type: 'prompt', name: '写作', text })
it('removes account and subscription credentials from diagnostics, local text and the portable plaintext', async () => {
  const samples = [
    'astelume://net/sync?code=fixture-private',
    'https://sub.astelume.cc.cd/api/v1/client/subscribe?token=fixture-private',
    'https://sub.astelume.cc.cd/s/fixture-private',
    'https://sub.astelume.cc.cd:443/s/fixture-private',
    'https://sub.astelume.cc.cd.:443/s/fixture-private',
    '/hub-api/subscription/fixture-private',
    'subscribe_url=https://gateway.test/s/fixture-private',
    'X-Auth-Session: fixture-private',
    'X-CSRF-Token: fixture-private',
    'Authorization: Bearer fixture-private',
    '{"sid":"fixture-private","xboard_token":"fixture-private"}',
    'session_cookie=fixture-private',
    'Cookie: foo=bar; session=fixture-private',
    'Set-Cookie: session=fixture-private; HttpOnly',
    'auth_data=fixture-private',
    'refreshToken=fixture-private',
    '{"session":"fixture-private"}',
    'subscriptionToken: fixture-private',
    encodeURIComponent(encodeURIComponent('https://sub.astelume.cc.cd/s/fixture-private')),
  ]
  for (const sample of samples) {
    for (const redact of [redactCredentials, redactDiagnostic, redactPrivate])
      expect(redact(sample)).not.toContain('fixture-private')
    expect(() => portableData('memory', { text: sample })).toThrow()
    expect(unsafeUrlPart(encodeURIComponent(sample))).toBe(true)
  }
  const signature = 'ab12'.repeat(16)
  const path = '/hub-api/subscription/' + signature + '/universal'
  for (const redact of [redactCredentials, redactDiagnostic, redactPrivate]) {
    expect(redact(path)).not.toContain(signature)
    expect(redact('https://sub.astelume.cc.cd' + path)).not.toContain(signature)
  }
  const record = await syncRecord('knowledge', 'network', prompt([...samples, path].join('\n')))
  expect(JSON.stringify(record)).not.toContain('fixture-private')
  expect(JSON.stringify(record)).not.toContain(signature)
  const cipher = await encryptSync({ records: [record] }, passphrase, 'device-one')
  expect(JSON.stringify(await decryptSync(cipher, passphrase))).not.toContain('fixture-private')
  expect(redactCredentials('session: 10, token_count: 42')).toBe('session: 10, token_count: 42')
})
const example = async () => ({
  records: [await syncRecord('knowledge', 'prompt-one', prompt('离线审阅专用样本'))],
})
it('binds fresh salt, nonce, device metadata and format to every authenticated envelope', async () => {
  const snapshot = await example()
  const a = await encryptSync(snapshot, passphrase, 'device-a')
  const b = await encryptSync(snapshot, passphrase, 'device-a')
  const x: SyncEnvelope = JSON.parse(a)
  const y: SyncEnvelope = JSON.parse(b)
  expect(x).toMatchObject({
    format: 'astelume.sync.v1',
    kdf: 'PBKDF2-SHA256',
    iterations: 600000,
    cipher: 'AES-256-GCM',
  })
  expect(atob(x.salt)).toHaveLength(16)
  expect(atob(x.iv)).toHaveLength(12)
  expect(x.salt).not.toBe(y.salt)
  expect(x.iv).not.toBe(y.iv)
  expect(x.ciphertext).not.toBe(y.ciphertext)
  for (const privateValue of [
    passphrase,
    '离线审阅专用样本',
    'prompt-one',
    'knowledge',
    snapshot.records[0]!.contentHash,
  ])
    expect(a).not.toContain(privateValue)
  expect(await decryptSync(a, passphrase)).toEqual(snapshot)
  await expect(decryptSync(a, passphrase + '!')).rejects.toThrow(/无法验证/)
  for (const patch of [
    { deviceId: 'device-b' },
    { createdAt: x.createdAt + 1 },
    { iv: y.iv },
    { salt: y.salt },
    { ciphertext: y.ciphertext },
    { format: 'astelume.sync.v2' },
    { iterations: 1 },
    { iterations: 2 ** 32 },
    { kdf: 'none' },
    { cipher: 'AES-128-GCM' },
    { extra: true },
    { iv: 'AAAA' },
    { salt: '?' },
  ]) {
    await expect(decryptSync(JSON.stringify({ ...x, ...patch }), passphrase)).rejects.toThrow(
      /无法验证/,
    )
  }
  await expect(encryptSync(snapshot, 'short', 'device')).rejects.toThrow(/独立同步口令/)
}, 15000)
it('projects a nested allowlist, scrubs free-text credentials and rejects unknown record fields before encryption', async () => {
  const chat = demoConversations()[0]!
  const raw = {
    ...chat,
    apiKey: 'sensitive-1',
    token: 'sensitive-2',
    gateway: 'https://sensitive-3',
    xboard: { password: 'sensitive-4' },
    mcp: { authorization: 'sensitive-5' },
    remoteHost: 'sensitive-6',
    group: 'sensitive-group',
    projectId: 'sensitive-project',
    pipeline: { name: 'sensitive-template' },
    judge: { model: 'sensitive-model' },
    reasoning: { mode: 'custom', field: 'key', value: 'sensitive-7' },
    messages: [
      {
        ...chat.messages[0]!,
        steps: [{ content: 'sensitive-8' }],
        privateKey: 'sensitive-9',
        stage: { agent: { systemPrompt: 'sensitive-node' } },
        route: { group: 'sensitive-route' },
        versions: [{ content: 'sensitive-version' }],
        attachments: [{ kind: 'text', text: 'sensitive-attachment' }],
        content: [
          'Authorization: Bearer sensitive-A',
          'https://login:sensitive-B@host/a?key=sensitive-C',
          'sk-sensitive-D',
          '-----BEGIN PRIVATE KEY-----\nsensitive-E\n-----END PRIVATE KEY-----',
          'socks5://u:sensitive-F@proxy:80',
          'xboard_password=sensitive-G',
          '{"adminToken":"sensitive-H"}',
          '落地密码：sensitive-I',
          'ghp_sensitive-J',
        ].join('\n'),
      },
    ],
  }
  const row = await syncRecord('conversation', chat.id, raw)
  expect(JSON.stringify(row)).not.toContain('sensitive-')
  expect(row.data).toMatchObject({ reasoning: { mode: 'default' } })
  expect(await verifySyncSnapshot({ records: [row] })).toEqual({ records: [row] })
  const forged: unknown[] = [
    { ...row, contentHash: '0'.repeat(64) },
    { ...row, token: 'private' },
    { ...row, data: { ...row.data, headers: { Authorization: 'x' } } },
    { ...row, updatedAt: 0 },
    { ...row, id: '../secret' },
    { ...row, revision: 0 },
    { ...row, kind: 'xboard' },
  ]
  for (const bad of forged)
    await expect(
      encryptSync({ records: [bad] } as SyncSnapshot, passphrase, 'dev'),
    ).rejects.toThrow()
  await expect(verifySyncSnapshot({ records: [row, row] })).rejects.toThrow()
  expect(() =>
    portableData('conversation', { ...chat, messages: [{ ...chat.messages[0], state: 'queued' }] }),
  ).toThrow()
  expect(() =>
    portableData('conversation', {
      ...chat,
      messages: [{ ...chat.messages[0]!, state: 'streaming' }],
    }),
  ).toThrow()
  expect(() =>
    portableData('model', { model: 'https://unsafe', protocol: 'openai-chat' }),
  ).toThrow()
  expect(() => portableData('appearance', { theme: 'unknown' })).toThrow()
  expect(() => portableData('knowledge', prompt('x'.repeat(32001)))).toThrow()
  await expect(syncRecord('appearance', 'default', null)).rejects.toThrow()
})
it('merges distinct records deterministically, never resolves divergent content by wall clock and supports all choices', async () => {
  const note = await syncRecord('knowledge', 'a', prompt('本地'), 20, 2)
  const remote = await syncRecord('knowledge', 'a', prompt('远端'), 300, 40)
  const unchanged = await syncRecord('knowledge', 'b', prompt('相同'), 100, 3)
  const model = await syncRecord(
    'model',
    'default',
    { model: 'm', protocol: 'openai-responses' },
    123,
  )
  const local = [note, unchanged]
  const other = [model, remote, { ...unchanged, revision: 7, updatedAt: 50 }]
  const result = mergeSync(local, other)
  expect(result).toEqual(mergeSync([...local].reverse(), [...other].reverse()))
  expect(result.records.map((r) => r.revision)).toEqual([2, 7, 1])
  expect(result.conflicts).toEqual([{ key: 'knowledge:a', local: note, remote }])
  for (const choice of ['local', 'remote', 'both'] as SyncChoice[]) {
    const choices = new Map([['knowledge:a', choice]])
    const merged = mergeSync(local, other, choices)
    expect(merged.conflicts).toEqual([])
    expect(merged.records).toHaveLength(choice === 'both' ? 4 : 3)
    expect(merged.records[0]).toEqual({
      ...(choice === 'remote' ? remote : note),
      revision: 41,
      updatedAt: 301,
    })
    expect(mergeSync(merged.records, other, choices).records).toHaveLength(merged.records.length)
    expect(await verifySyncSnapshot({ records: merged.records })).toEqual({
      records: merged.records,
    })
  }
})
it('retains a tombstone and a named live copy even if a copy id is already in use', async () => {
  const live = await syncRecord('knowledge', 'doc', prompt('正文'))
  const gone = await syncRecord('knowledge', 'doc', null)
  const copy = await syncRecord(
    'knowledge',
    'doc-copy-' + live.contentHash.slice(0, 20),
    prompt('已有'),
  )
  for (const [a, b] of [
    [gone, live],
    [live, gone],
  ] as [SyncRecord, SyncRecord][]) {
    const result = mergeSync([a, copy], [b], new Map([['knowledge:doc', 'both']]))
    expect(result.records.map((r) => r.data)).toEqual([null, copy.data, live.data])
    expect(result.records[2]?.id).toBe(copy.id + '-1')
  }
})
it('interoperates with an independent Node receiver using canonical AAD and an appended 128-bit tag', async () => {
  const snapshot = await example()
  const wire = await encryptSync(snapshot, passphrase, 'sample-device')
  const { ciphertext, ...header } = JSON.parse(wire) as SyncEnvelope
  const key = pbkdf2Sync(
    Buffer.from(passphrase),
    Buffer.from(header.salt, 'base64'),
    600000,
    32,
    'sha256',
  )
  try {
    const receiver = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'))
    receiver.setAAD(Buffer.from(JSON.stringify(header, Object.keys(header).sort())))
    const data = Buffer.from(ciphertext, 'base64')
    receiver.setAuthTag(data.subarray(-16))
    const content = Buffer.concat([receiver.update(data.subarray(0, -16)), receiver.final()])
    expect(JSON.parse(content.toString('utf8'))).toEqual(snapshot)
  } finally {
    key.fill(0)
  }
})

it('syncs only user-authored non-secret instruction and memory text, excluding all extra fields', async () => {
  const instructions = await syncRecord('instructions', 'default', {
    text: '简洁中文',
    secret: 'omit',
  })
  const memory = await syncRecord('memory', 'fact-one', { text: 'Tools use Rust', token: 'omit' })
  expect(instructions.data).toEqual({ text: '简洁中文' })
  expect(memory.data).toEqual({ text: 'Tools use Rust' })
  const c = demoConversations()[0]!
  const conversation = await syncRecord('conversation', c.id, {
    ...c,
    includeMemory: false,
    messages: [{ ...c.messages[0]!, content: 'access_token=opaque-fixture sk-t' }],
  })
  expect(conversation.data).toMatchObject({ includeMemory: false })
  const records = [instructions, memory, conversation]
  expect(JSON.stringify(records)).not.toMatch(/opaque-fixture|access_token|sk-t|omit/)
  const box = await encryptSync({ records }, passphrase, 'device')
  expect(box).not.toMatch(/简洁中文|Tools use Rust|access_token|sk-/)
  expect(await decryptSync(box, passphrase)).toEqual(await verifySyncSnapshot({ records }))
  for (const text of [
    'sk-short',
    'access_token: abc',
    'Bearer fake',
    'token=abc',
    'password=x',
    'https://h/path?q=secret',
    '-----BEGIN RSA PRIVATE KEY-----\nexample',
    'ghp_fixture12345',
    'a'.repeat(8001),
  ]) {
    for (const kind of ['memory', 'instructions'] as const)
      expect(() => portableData(kind, { text })).toThrow()
  }
  await expect(syncRecord('memory', 'sk-bad', { text: 'OK' })).rejects.toThrow()
})
