import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Plus, Trash2, Square, Play } from 'lucide-react'
import {
  addSpend,
  availableLevels,
  defaultGroup,
  estimateWorkflow,
  gatewayExtensionsAllowed,
  inferenceBody,
  isChatModel,
  laneOf,
  levelIntent,
  orchestrate,
  reasoningValue,
  redactPrivate,
  researchDemo,
  safeFallbacks,
  studioWorkflows,
  validateWorkflow,
  type AgentNode,
  type ChatMessage,
  type StageReport,
  type StudioBudget,
  type Workflow,
} from '@astelume/core-sdk'
import {
  ModalDrawer,
  OpticalButton,
  OpticalCheckbox,
  OpticalSelect,
  reasoningLevelName,
} from '@astelume/ui-kit'
import { useShell } from '../context'
import { Sources } from './Citations'
import { ModelPicker, money } from './ModelStudio'
import { amount } from './Usage'
import { now, uuid, type Thread } from './useHistory'
import type { Chat } from './useConversations'
import './orchestrator.css'

const labels = {
  queued: '等待中',
  running: '执行中',
  complete: '已完成',
  cancelled: '已取消',
  failed: '失败',
}
function StageCard({ row }: { row: StageReport }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (row.status !== 'running') return
    const timer = setInterval(() => tick((old) => old + 1), 150)
    return () => clearInterval(timer)
  }, [row.status])
  const ms = row.status === 'running' ? Math.max(0, Date.now() - row.startedAt!) : row.elapsedMs
  return (
    <details className="research-card" data-state={row.status} open={row.status === 'running'}>
      <summary>
        <strong>
          {row.stage + 1} · {row.agent.name}
        </strong>
        <span>{labels[row.status]}</span>
        <ChevronDown size={15} />
        <small>
          {row.agent.model} · {ms} ms · {row.estimated ? '≈ ' : ''}
          {row.usage.totalTokens ?? 0} Tokens ·{' '}
          {row.cost
            ? money(row.cost.total, row.cost.currency) + (row.cost.minimum ? ' 起' : '')
            : '费用待确认'}{' '}
          · 引用 {row.citations.length}
        </small>
      </summary>
      <p>{row.content || '暂无正文'}</p>
      {row.citations.length > 0 && <Sources items={row.citations} />}
    </details>
  )
}
function AgentEditor({
  chat,
  agent,
  prefix,
  change,
}: {
  chat: Chat
  agent: AgentNode
  prefix: string
  change: (agent: AgentNode) => void
}) {
  const cap = chat.capability(agent)
  const preset = chat.reasoningPreset(agent.model)
  const levels = availableLevels(cap, preset)
  if (cap.budget) levels.push('budget')
  return (
    <div className="research-editor">
      <ModelPicker
        chat={chat}
        lane={agent}
        prefix={prefix}
        onPick={(lane) =>
          change({ ...agent, ...laneOf(lane), webSearch: lane.webSearch && chat.canSearch(lane) })
        }
      />
      <OpticalSelect
        label={prefix + '推理强度'}
        value={reasoningValue(agent.reasoning)}
        disabled={!cap.supported}
        options={levels.map((value) => ({ value, label: reasoningLevelName(value) }))}
        onChange={(value) =>
          change({
            ...agent,
            reasoning:
              value === 'budget'
                ? { mode: 'budget', tokens: Math.min(2048, cap.maxBudget) }
                : levelIntent(cap, value, preset),
          })
        }
      />
      {agent.reasoning.mode === 'budget' && (
        <label className="field">
          思考预算
          <input
            className="input"
            type="number"
            min="1024"
            max={cap.maxBudget}
            value={agent.reasoning.tokens}
            onChange={(e) =>
              change({ ...agent, reasoning: { mode: 'budget', tokens: Number(e.target.value) } })
            }
          />
        </label>
      )}
      {chat.canSearch(agent) && (
        <OpticalCheckbox
          checked={!!agent.webSearch}
          onChange={(webSearch) => change({ ...agent, webSearch })}
        >
          使用此模型的原生联网搜索
        </OpticalCheckbox>
      )}
      <label className="field">
        角色提示词
        <textarea
          aria-label={prefix + '角色提示词'}
          rows={3}
          className="input"
          maxLength={8000}
          value={agent.systemPrompt}
          onChange={(e) => change({ ...agent, systemPrompt: e.target.value })}
        />
      </label>
    </div>
  )
}

export default function Orchestrator({
  chat,
  close,
  draft,
}: {
  chat: Chat
  close: () => void
  draft: string
}) {
  const { gateway, personal } = useShell()
  const [flows, setFlows] = useState(() => {
    const builtins = studioWorkflows(chat.builtins[0]!.nodes)
    const custom: Workflow = {
      id: 'custom',
      name: '自定义流水线',
      stages: builtins[3]!.stages
        .slice(0, 2)
        .map(([agent], i) => [{ ...agent!, name: '阶段 ' + (i + 1) }]),
    }
    return [...builtins, custom]
  })
  const [id, select] = useState('research')
  const flow = flows.find((f) => f.id === id)!
  const [task, edit] = useState(draft.slice(0, 128000))
  const [budget, setBudget] = useState<StudioBudget>({
    tokens: personal.settings.contextLimit,
    USD: personal.settings.turnLimit,
    CNY: personal.settings.sessionBudgetCny || 1.5,
  })
  const [reports, setReports] = useState<StageReport[]>([])
  const [message, setMessage] = useState('')
  const [approve, setApprove] = useState(false)
  const [running, setRunning] = useState(false)
  const output = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (reports.length || message) output.current?.scrollIntoView?.({ block: 'nearest' })
  }, [reports.length, message])
  const control = useRef<AbortController>(undefined)
  useEffect(() => () => control.current?.abort(), [gateway.client, chat.indexScope])
  const estimate = useMemo(
    () => estimateWorkflow(flow, task, chat.groups, budget),
    [flow, task, chat.groups, budget],
  )
  const disabled =
    running ||
    !task.trim() ||
    chat.busy ||
    !chat.ready ||
    chat.conflict ||
    chat.switching ||
    Object.values(budget).some((n) => !Number.isFinite(n) || n < 0) ||
    !Number.isInteger(budget.tokens)
  function update(stages: Workflow['stages']) {
    setFlows(flows.map((item) => (item.id === id ? { ...item, stages } : item)))
    setMessage('')
    setReports([])
  }
  const sanitize = (text: string) => gateway.redact(redactPrivate(text))
  async function start(confirmed = false) {
    if (
      disabled ||
      control.current ||
      chat.active.current.has(chat.current.id) ||
      chat.current !== chat.latest.current
    )
      return
    setApprove(false)
    const c = chat.current
    const prompt = sanitize(task.trim())
    const controller = new AbortController()
    const thread: Thread = {
      conversation: c,
      controller,
      label: flow.name,
      targets: [],
      phase: '正在编排',
    }
    const own = () => chat.active.current.get(c.id) === thread
    try {
      validateWorkflow(flow)
      if (!gateway.demo && !gateway.hasKey) throw new Error('请先检查工作台密钥')
      if (
        prompt !== task.trim() ||
        gateway.containsSecret(JSON.stringify(flow)) ||
        flow.stages.flat().some((n) => sanitize(n.systemPrompt) !== n.systemPrompt)
      )
        throw new Error('检测到敏感信息，请先移除或脱敏任务和角色提示词')
      for (const node of flow.stages.flat()) {
        const model = chat.entries.get(node.model)
        if (
          !model ||
          model.deprecated ||
          !isChatModel(model) ||
          !node.group ||
          defaultGroup(chat.groups(node.model), node.group) !== node.group ||
          (node.webSearch && !chat.canSearch(node)) ||
          (node.reasoning.mode === 'custom' &&
            !availableLevels(chat.capability(node), chat.reasoningPreset(node.model)).includes(
              node.reasoning.value,
            ))
        )
          throw new Error('请检查各阶段模型、分组与推理等级')
        inferenceBody(
          { ...node, messages: [{ role: 'user', content: prompt }] },
          {
            protocols: model.protocols,
            allowExtensions: gatewayExtensionsAllowed(gateway.settings.baseUrl),
          },
        )
      }
      if ((gateway.demo ? estimate.exceeded : estimate.confirm) && !confirmed)
        return setApprove(true)
      setRunning(true)
      setMessage('')
      setReports([])
      chat.active.current.set(c.id, thread)
      chat.signal()
      control.current = controller
      const createdAt = now()
      const question: ChatMessage = {
        id: uuid(),
        role: 'user',
        createdAt,
        source: c.source,
        content: prompt,
        parentId: c.messages.at(-1)?.id,
        branchId: c.id,
      }
      const allSources = new Map<string, StageReport['citations'][number]>()
      const final = await orchestrate({
        task: prompt,
        flow,
        signal: controller.signal,
        groups: chat.groups,
        sanitize,
        stream: (req, node, index) =>
          gateway.demo
            ? researchDemo(
                prompt,
                node,
                index,
                index === flow.stages.length - 1,
                controller.signal,
                flow.id,
              )
            : gateway.client.stream({ ...req, fallbacks: safeFallbacks(chat.groups(req.model)) }),
        onUpdate: (row) => {
          if (!own()) return
          if (row.status === 'running') thread.phase = row.agent.name
          if (
            row.status === 'complete' ||
            row.status === 'failed' ||
            (row.status === 'cancelled' && row.startedAt)
          ) {
            chat.metrics.record({
              id: uuid(),
              role: 'assistant',
              content: '',
              createdAt,
              model: row.agent.model,
              route: laneOf(row.agent),
              state:
                row.status === 'complete'
                  ? 'complete'
                  : row.status === 'failed'
                    ? 'error'
                    : 'stopped',
              source: c.source,
              usage: row.usage,
              cost: row.cost,
            })
            for (const source of row.citations) allSources.set(source.url, source)
          }
          setReports((old) => {
            const next = old.slice()
            next[row.index] = row
            return next
          })
        },
      })
      if (!own() || controller.signal.aborted) return
      const reply: ChatMessage = {
        id: uuid(),
        parentId: question.id,
        branchId: c.id,
        role: 'assistant',
        model: final.agent.model,
        route: laneOf(final.agent),
        createdAt: now(),
        state: 'complete',
        content: final.content,
        source: c.source,
        citations: [...allSources.values()].slice(0, 32),
        priorStages: final.priorStages,
        usage: final.usage,
        usageEstimated: final.estimated,
        cost: final.cost,
        elapsedMs: final.elapsedMs,
      }
      thread.targets = [reply.id]
      const base = thread.conversation
      const saved = await chat.persist(
        {
          ...base,
          updatedAt: now(),
          title: base.title === '新对话' ? prompt.slice(0, 28) : base.title,
          messages: [...base.messages, question, reply],
        },
        [question, reply],
      )
      setMessage(saved ? '综合结果已保存到当前会话' : '本地保存失败，请另存副本')
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? '已取消，未写入未完成的回答'
          : control.current
            ? '本次编排未完成，请检查阶段状态和模型权限'
            : gateway.redact(error instanceof Error ? error.message : '请检查编排参数'),
      )
    } finally {
      if (control.current === controller) {
        control.current = undefined
        setRunning(false)
        chat.finish(thread)
        if (!gateway.demo && gateway.account && !chat.active.current.size)
          void gateway.refreshSession()
      }
    }
  }
  return (
    <ModalDrawer
      title="多智能体工作室"
      onClose={() => {
        control.current?.abort()
        close()
      }}
      footer={
        <>
          {running ? (
            <OpticalButton variant="danger" onClick={() => control.current?.abort()}>
              <Square size={15} />
              取消执行
            </OpticalButton>
          ) : (
            <>
              <OpticalButton onClick={close}>返回对话</OpticalButton>
              <OpticalButton disabled={disabled} variant="primary" onClick={() => void start()}>
                <Play size={15} />
                {gateway.demo ? '运行离线演示' : '开始执行'}
              </OpticalButton>
            </>
          )}
        </>
      }
    >
      <div className="research-studio">
        <div className="research-lede">
          <strong>{gateway.demo ? '本地演示 · 不联网' : '实时推理 · 按阶段计费'}</strong>
          <small>各阶段只接收下方任务与前序成果。中间草稿留在面板，最终回答写入当前对话。</small>
        </div>
        <OpticalSelect
          label="工作流"
          value={id}
          disabled={running}
          options={flows.map((f) => ({ value: f.id, label: f.name }))}
          onChange={(v) => {
            select(v)
            setMessage('')
            setReports([])
          }}
        />
        <label className="field">
          研究或创作任务
          <textarea
            className="input"
            maxLength={128000}
            rows={4}
            value={task}
            disabled={running}
            placeholder="写下问题，或粘贴要审查的差异、要精炼的原文…"
            onChange={(e) => {
              edit(e.target.value)
              setReports([])
              setMessage('')
            }}
          />
        </label>
        <div className="research-plan">
          {flow.stages.map((stage, i) => (
            <div className="research-stage" key={id + i}>
              <small>
                阶段 {i + 1}
                {stage.length > 1 ? ' · 并行' : ''}
              </small>
              {stage.map((agent, j) => (
                <details key={j}>
                  <summary>
                    <strong>{agent.name}</strong>
                    <span>
                      {agent.model} · {reasoningLevelName(reasoningValue(agent.reasoning), true)}
                    </span>
                    <ChevronDown size={15} />
                  </summary>
                  {!running && (
                    <AgentEditor
                      chat={chat}
                      agent={agent}
                      prefix={agent.name}
                      change={(next) =>
                        update(
                          flow.stages.map((s, k) =>
                            i === k ? s.map((a, m) => (m === j ? next : a)) : s,
                          ),
                        )
                      }
                    />
                  )}
                </details>
              ))}
              {id === 'custom' && flow.stages.length > 2 && (
                <OpticalButton
                  variant="ghost"
                  disabled={running}
                  onClick={() =>
                    update(
                      flow.stages
                        .filter((_, k) => i !== k)
                        .map(([a], k) => [{ ...a!, name: '阶段 ' + (k + 1) }]),
                    )
                  }
                >
                  <Trash2 size={14} />
                  移除此阶段
                </OpticalButton>
              )}
            </div>
          ))}
          {id === 'custom' && (
            <OpticalButton
              disabled={running || flow.stages.length >= 4}
              onClick={() =>
                update([
                  ...flow.stages,
                  [
                    {
                      ...flow.stages.at(-1)![0]!,
                      name: '阶段 ' + (flow.stages.length + 1),
                      systemPrompt: '核对前序结果，给出最终交付。',
                    },
                  ],
                ])
              }
            >
              <Plus size={15} />
              增加阶段
            </OpticalButton>
          )}
        </div>
        <section className="research-budget">
          <strong>
            预估 {estimate.tokens} Tokens · {amount(estimate.spend)}
          </strong>
          <small>每次预计输出 1,024 Tokens，另计思考预算。仅作提醒，0 关闭对应上限。</small>
          <div>
            {(['tokens', 'USD', 'CNY'] as const).map((k) => (
              <label key={k} className="field">
                {k === 'tokens' ? 'Token' : k} 软预算
                <input
                  className="input mono"
                  type="number"
                  disabled={running}
                  min={0}
                  step={k === 'tokens' ? 1 : 0.01}
                  value={budget[k]}
                  onChange={(e) => setBudget({ ...budget, [k]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
        </section>
        {reports.length > 0 && (
          <strong className="research-total">
            已执行 {reports.filter((r) => r.status === 'complete').length}/{reports.length} · 合计{' '}
            {reports.reduce((n, row) => n + (row.usage.totalTokens ?? 0), 0)} Tokens ·{' '}
            {amount(
              reports
                .filter((row) => row.startedAt)
                .reduce((sum, row) => addSpend(sum, row.cost), {}),
            )}
          </strong>
        )}
        {reports.map((row) => (
          <StageCard key={row.index} row={row} />
        ))}
        <div ref={output}>{message && <strong role="status">{message}</strong>}</div>
      </div>
      {approve && (
        <ModalDrawer
          mode="modal"
          title="确认多阶段预算"
          onClose={() => setApprove(false)}
          footer={
            <>
              <OpticalButton onClick={() => setApprove(false)}>返回调整</OpticalButton>
              <OpticalButton variant="primary" onClick={() => void start(true)}>
                确认继续执行
              </OpticalButton>
            </>
          }
        >
          <p>
            {estimate.exceeded ? '预估用量超过软预算。' : '部分分组只有最低报价或费用待确认。'}
            合计约 {estimate.tokens} Tokens，{amount(estimate.spend)}。
          </p>
          <p>
            {gateway.demo
              ? '演示不会产生账单。'
              : '实际费用以网关结算为准。取消无法撤回已经处理的请求。'}
          </p>
        </ModalDrawer>
      )}
    </ModalDrawer>
  )
}
