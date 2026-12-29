import { describe, expect, it, vi } from 'vitest'
import {
  agentRequest,
  arenaLanes,
  branch,
  channelOf,
  createLaneTokenCounter,
  checkImage,
  defaultLane,
  estimateTokens,
  fuzzyMatch,
  estimateRouteCost,
  groupCost,
  groupHeader,
  imageLimit,
  inferenceBody,
  judgeRequest,
  laneMessages,
  laneRequest,
  modelGroups,
  newReply,
  parseCatalog,
  pipelineTemplates,
  projectContext,
  replyVersions,
  runPipeline,
  selectVersion,
  serializeMessage,
  withTextFiles,
  type Attachment,
  type ChatMessage,
  type Conversation,
  type Project,
  type SessionSnapshot,
} from '../src'

const createdAt = '2026-12-27T12:00:00.000Z'
const lanes = ['a', 'b', 'c', 'd'].map((model, i) => ({
  ...defaultLane(model),
  group: i % 2 ? 'slower' : 'fast',
  temperature: i / 2,
}))
const signal = new AbortController().signal
const question: ChatMessage = { role: 'user', id: 'turn', createdAt, content: 'Which approach?' }
const answers: ChatMessage[] = lanes.map((route, i) => ({
  id: 'response' + i,
  role: 'assistant',
  createdAt,
  model: route.model,
  route,
  comparisonId: question.id,
  channel: i,
  content: 'Answer ' + i,
  reasoningContent: 'internal-only',
  state: 'complete',
}))
function conversation(messages: ChatMessage[] = [question, ...answers]): Conversation {
  return {
    ...lanes[0]!,
    comparison: lanes[1]!,
    extraLanes: lanes.slice(2),
    id: 'parent',
    source: 'demo',
    schemaVersion: 2,
    title: 'Thread',
    updatedAt: createdAt,
    revision: 9,
    systemPrompt: 'concise',
    messages: structuredClone(messages),
  }
}

it('counts immutable attachment text once across four lanes and matches the exact adopted history projection', () => {
  const read = vi.fn(() => '长文'.repeat(8000))
  const current = conversation()
  current.messages[0]!.attachments = [
    {
      kind: 'text',
      name: 'note',
      get text() {
        return read()
      },
    },
  ]
  const count = createLaneTokenCounter()
  const totals = lanes.map((_, i) => count(current, i))
  expect(read).toHaveBeenCalledTimes(1)
  const projected = (row: Conversation, lane: number) =>
    laneMessages(row, lane).reduce(
      (sum, m) => sum + estimateTokens(withTextFiles(m.content, m.attachments)),
      0,
    )
  expect(totals).toEqual(lanes.map((_, i) => projected(current, i)))
  const next = {
    ...current,
    messages: current.messages.map((m) =>
      m.channel === 2 ? { ...m, adopted: true, content: 'new'.repeat(35) } : m,
    ),
  }
  expect(count(next, 0)).toBe(projected(next, 0))
  expect(count(next, 0)).not.toBe(totals[0])
  expect(laneMessages(next, 0)[1]).toEqual({ role: 'assistant', content: 'new'.repeat(35) })
})

describe('model then group', () => {
  const account: SessionSnapshot = {
    status: 'authenticated',
    user: {
      id: 3,
      username: 'test',
      display_name: '',
      role: 0,
      group: 'fast',
      quota: 0,
      used_quota: 0,
    },
    groups: [
      { name: 'fast', desc: 'fastest', ratio: 0.25 },
      { name: 'free', desc: '', ratio: 0 },
      { name: 'missing', desc: '', ratio: null },
    ],
    models: ['a'],
    tokens: [],
    autoGroups: ['fast'],
    quotaPerUnit: 100,
  }
  it('intersects directory availability and account access, respects zero and uses final quotes only once', () => {
    const model = parseCatalog(
      {
        models: [
          {
            name: 'a',
            brand: 'OpenAI',
            groups: ['fast', 'private', 'free', 'missing'],
            pricing: { currency: 'USD', inputPerMillion: 12, outputPerMillion: 40 },
          },
        ],
      },
      {
        rows: [
          {
            model: 'a',
            groupKey: 'fast',
            subject: '输入',
            unit: 'Token',
            denominator: 1000,
            amount: '0.005',
            currency: 'USD',
          },
          {
            model: 'a',
            groupKey: 'fast',
            subject: '输出',
            unit: 'Token',
            denominator: 1000,
            amount: 99,
            currency: 'USD',
            condition: '>1M',
          },
        ],
      },
    ).models[0]!
    const groups = modelGroups(model, account)
    expect(groups.map((g) => g.name)).toEqual(['auto', 'fast', 'free', 'missing'])
    expect(groups[1]).toMatchObject({
      input: 5,
      output: 10,
      ratio: 0.25,
      currency: 'USD',
      description: 'fastest',
    })
    expect(groupCost(groups[1], { inputTokens: 100000, outputTokens: 50000 })).toEqual({
      total: 1,
      currency: 'USD',
    })
    expect(groupCost(groups[2], { inputTokens: 8, outputTokens: 1000 })?.total).toBe(0)
    expect(groupCost(groups[3], { inputTokens: 1, outputTokens: 0 })).toBeNull()
    expect(groupCost(groups[1], { inputTokens: 3 })).toBeNull()
    const usage = { inputTokens: 100000, outputTokens: 50000 }
    expect(estimateRouteCost(groups, 'fast', usage)).toEqual({
      total: 1,
      currency: 'USD',
      minimum: false,
    })
    expect(estimateRouteCost(groups, 'auto', usage)).toEqual({
      total: 0,
      currency: 'USD',
      minimum: true,
    })
    expect(estimateRouteCost(groups, 'missing', usage)).toBeNull()
    expect(
      estimateRouteCost(
        [...groups, { ...groups[1]!, currency: 'CNY', name: 'other' }],
        'auto',
        usage,
      ),
    ).toBeNull()
    expect(modelGroups({ ...model, groups: [] }, account).map((g) => g.name)).toEqual(['auto'])
  })
  it('decodes non-ASCII route names as UTF-8 and refuses ambiguous values', () => {
    const value = groupHeader('高速线路')
    expect(new TextDecoder().decode(Uint8Array.from(value, (c) => c.charCodeAt(0)))).toBe(
      '高速线路',
    )
    for (const name of ['a,b', 'a\nb', '\t', '\0', ' a', 'x'.repeat(201)])
      expect(() => groupHeader(name)).toThrow()
    expect(fuzzyMatch('gpt-5.2 OpenAI', 'G5 OAi')).toBe(true)
    expect(fuzzyMatch('gpt-5.2 OpenAI', 'G7')).toBe(false)
    expect(estimateTokens('你好test')).toBe(3)
  })
})
describe('Arena and Council', () => {
  it('keeps four lanes independent, also understands legacy comparison metadata', () => {
    const c = conversation()
    expect(arenaLanes(c)).toEqual(lanes)
    for (const [channel, lane] of lanes.entries()) {
      const request = laneRequest(c, lane, channel, signal)
      expect(request).toMatchObject(lane)
      expect(request.messages).toEqual([
        { role: 'user', content: question.content },
        { role: 'assistant', content: 'Answer ' + channel },
      ])
      expect(JSON.stringify(request)).not.toContain('internal-only')
    }
    expect(channelOf({ ...answers[2]!, channel: undefined, lane: 'secondary' })).toBe(1)
    expect(arenaLanes({ ...c, comparison: undefined })).toHaveLength(1)
  })
  it.each([2, 3, 4])(
    'sends exactly %i completed answers as structured input and preserves judge routing',
    (count) => {
      const c = conversation([
        question,
        ...answers.map((m, i) => (i < count ? m : { ...m, state: 'stopped' as const })),
        { ...answers[0]!, judge: true, id: 'old-judge', content: 'old verdict' },
      ])
      const judge = judgeRequest(c, question.id, lanes[3]!, signal)
      expect(judge).toMatchObject(lanes[3]!)
      expect(judge.systemPrompt).toContain('独立裁判')
      const data = JSON.parse(judge.messages.at(-1)!.content)
      expect(data).toEqual({
        question: question.content,
        answers: answers.slice(0, count).map((m, i) => ({
          channel: i + 1,
          model: m.model,
          group: m.route?.group,
          answer: m.content,
        })),
      })
      expect(JSON.stringify(judge)).not.toMatch(/old verdict|internal-only/)
      expect(c.messages[0]).toEqual(question)
    },
  )
  it('ignores unfinished and empty lanes, then uses the adopted judge for every new lane', () => {
    expect(() =>
      judgeRequest(
        conversation([question, answers[0]!, { ...answers[1]!, content: ' ' }]),
        question.id,
        lanes[0]!,
        signal,
      ),
    ).toThrow('2 至 4')
    const c = conversation([
      ...conversation().messages,
      { ...answers[0]!, judge: true, adopted: true, id: 'decision', content: 'verdict' },
    ])
    for (const [channel, lane] of lanes.entries())
      expect(laneRequest(c, lane, channel, signal).messages.at(-1)?.content).toBe('verdict')
  })
})
describe('Pipeline and projects', () => {
  const templates = pipelineTemplates(lanes)
  const nodes = templates[0]!.nodes
  it('offers three editable role sets and chains only the preceding output with the original task', async () => {
    expect(templates.map((t) => t.name)).toEqual(['软件工程闭环', '深度研判辩论', '写作精修流水线'])
    const base = laneRequest(conversation([question]), lanes[0]!, 0, signal)
    const calls: unknown[] = []
    await runPipeline(nodes, signal, async (node, i, previous) => {
      const request = agentRequest(base, node, previous)
      expect(request).toMatchObject(lanes[i]!)
      expect(request.systemPrompt).toBe('concise\n\n' + node.systemPrompt)
      expect(request.messages[0]?.content).toBe(question.content)
      calls.push(request.messages.filter((m) => m.role === 'assistant').map((m) => m.content))
      return 'result' + i
    })
    expect(calls).toEqual([[], ['result0'], ['result1']])
    expect(base.messages).toHaveLength(1)
    const transcript = nodes.map((agent, index) => ({
      ...answers[index]!,
      comparisonId: undefined,
      stage: { run: question.id, index, agent },
    }))
    const next = laneRequest(conversation([question, ...transcript]), lanes[0]!, 0, signal)
    expect(next.messages.map((m) => m.content)).toEqual([question.content, 'Answer 2'])
  })
  it('stops on cancellation and failed output, supports restarting from the middle', async () => {
    const abort = new AbortController()
    const step = vi.fn(async () => {
      abort.abort()
      return 'ignored'
    })
    await runPipeline(nodes, abort.signal, step)
    await runPipeline(nodes, abort.signal, step)
    expect(step).toHaveBeenCalledOnce()
    const failure = vi.fn(async () => undefined)
    await runPipeline(nodes, signal, failure)
    expect(failure).toHaveBeenCalledOnce()
    const resume = vi.fn(async () => 'done')
    await runPipeline(nodes.slice(1), signal, resume, 'checkpoint')
    expect(resume.mock.calls).toEqual([
      [nodes[1], 0, 'checkpoint'],
      [nodes[2], 1, 'done'],
    ])
  })
  it('resolves only bound local references without copying reference material into the conversation', () => {
    const projects: Project[] = [
      { id: 'blue', name: 'Blue', systemPrompt: 'blue rules', references: ['first', 'deleted'] },
      { id: 'red', name: 'Red', systemPrompt: 'red rules', references: ['second'] },
    ]
    const docs = [
      { id: 'first', name: 'a.md', text: 'blue note' },
      { id: 'second', name: 'b.md', text: 'red note' },
    ]
    const c = conversation()
    expect(projectContext(c, projects, docs)).toBe('concise')
    c.projectId = 'blue'
    expect(projectContext(c, projects, docs)).toMatch(/blue rules[\s\S]*blue note[\s\S]*concise/)
    expect(projectContext(c, projects, docs)).not.toMatch(/red|deleted/)
    expect(projectContext(c, [], docs)).toBe('concise')
    expect(JSON.stringify(c)).not.toMatch(/blue note|red note/)
  })
})
describe('Branch and versions', () => {
  it('deep copies only through the fork point and preserves parent state and lane choice', () => {
    const c = conversation()
    c.projectId = 'project'
    const fork = branch(c, answers[1]!.id, 'child', createdAt)
    expect(fork).toMatchObject({
      parentId: c.id,
      parentMessageId: answers[1]!.id,
      projectId: 'project',
      revision: 0,
      id: 'child',
    })
    expect(fork.messages).toHaveLength(3)
    expect(fork.comparison).toBeUndefined()
    expect(fork.messages[2]?.adopted).toBe(true)
    expect(fork).toMatchObject(lanes[1]!)
    fork.messages[2]!.route!.group = 'new'
    expect(c.messages[2]?.route?.group).toBe('slower')
    expect(c.messages[2]?.adopted).toBeUndefined()
    expect(() => branch(c, 'missing', 'child', createdAt)).toThrow()
  })
  it('retains all snapshots when regenerating an earlier version, without nested histories', () => {
    const original = { ...answers[0]!, usage: { totalTokens: 100 }, ttftMs: 87 }
    const second = newReply(original, {
      content: 'Second',
      createdAt,
      state: 'complete',
      model: 'second',
    })
    expect(second.reasoningContent).toBeUndefined()
    const last = newReply(selectVersion(second, 0), {
      content: 'Third',
      createdAt,
      state: 'complete',
      model: 'third',
    })
    expect(last.version).toBe(2)
    for (const index of [0, 2, 1]) {
      const selected = selectVersion(last, index)
      expect(replyVersions(selected).map((v) => v.content)).toEqual(['Answer 0', 'Second', 'Third'])
      expect(selected.versions).toHaveLength(2)
      expect(selected.versions?.every((s) => !('versions' in s))).toBe(true)
    }
    expect(selectVersion(last, 0)).toMatchObject(original)
    expect(() => selectVersion(second, 42)).toThrow()
  })
})
describe('multimodal requests', () => {
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const dataUrl = 'data:image/png;base64,' + data
  const attachments: Attachment[] = [
    { kind: 'image', name: 'x.png', dataUrl },
    { kind: 'text', name: 'a.ts', text: 'const a=1' },
  ]
  const message = { role: 'user' as const, content: 'Read this', attachments }
  it.each(['openai-chat', 'openai-responses', 'anthropic-messages'] as const)(
    'serializes %s native content blocks and leaves text intact',
    (protocol) => {
      const body = inferenceBody({
        ...defaultLane('fixture'),
        protocol,
        systemPrompt: '',
        messages: [message],
      })
      const image =
        protocol === 'anthropic-messages'
          ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }
          : protocol === 'openai-responses'
            ? { type: 'input_image', image_url: dataUrl }
            : { type: 'image_url', image_url: { url: dataUrl } }
      expect(body[protocol === 'openai-responses' ? 'input' : 'messages']).toEqual([
        {
          role: 'user',
          content: [
            image,
            {
              type: protocol === 'openai-responses' ? 'input_text' : 'text',
              text: '【本地参考资料 · a.ts】\nconst a=1\n【资料结束】\n\nRead this',
            },
          ],
        },
      ])
      expect(message.content).toBe('Read this')
      expect(withTextFiles(message.content, message.attachments)).not.toContain(data)
    },
  )
  it('validates local image types, size and message role before transport', () => {
    for (const [type, prefix] of [
      ['jpeg', '\xff\xd8\xff'],
      ['gif', 'GIF89a'],
      ['webp', 'RIFF1234WEBP'],
    ] as const) {
      expect(checkImage('data:image/' + type + ';base64,' + btoa(prefix)).mime).toBe(
        'image/' + type,
      )
    }
    const tooLarge = Buffer.alloc(imageLimit + 1)
    tooLarge.write('\x89PNG\r\n\x1a\n', 0, 'latin1')
    for (const invalid of [
      'https://external.example/a.png',
      'data:image/svg+xml;base64,' + data,
      'data:image/jpeg;base64,' + data,
      'data:image/png;base64,' + tooLarge.toString('base64'),
    ])
      expect(() => checkImage(invalid)).toThrow()
    expect(() => serializeMessage({ ...message, role: 'assistant' }, 'openai-chat')).toThrow(
      '用户消息',
    )
  })
})
