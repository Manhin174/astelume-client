import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  supportsSearch,
  privacyScan,
  knowledgePrompt,
  type Match,
  redactPrivate,
  compactConversation,
  nextGroup,
  defaultGroup as chooseGroup,
  safeGroup,
  safeFallbacks,
  hasVision,
  isChatModel,
  estimateRouteCost,
  type Reply,
  arenaLanes,
  adoptAnswer,
  branch,
  channelOf,
  defaultLane,
  inferenceBody,
  judgeRequest,
  laneOf,
  laneRequest,
  modelGroups,
  newReply,
  pipelineTemplates,
  projectContext,
  reasoningCapability,
  reasoningValue,
  levelIntent,
  restoreReasoningIntent,
  availableLevels,
  gatewayExtensionsAllowed,
  selectVersion,
  redactSecrets,
  type AgentNode,
  type Attachment,
  type ChatMessage,
  type Conversation,
  type ConversationScope,
  type LaneSettings,
  type Model,
  type ModelPreference,
  type PipelineTemplate,
  type Project,
  type ReasoningPreset,
} from '@astelume/core-sdk'
import { modelPreferenceKey } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { readPreference, savePreference } from '../appearance'
import { useHistory, now, uuid } from './useHistory'
import { inspect, type Review } from './review'
import { runTurn, type Plan } from './run'
import { publishTargets } from '../quickModels'
import { useReasoningPreferences } from '../reasoningPreferences'
import { useReadAloud } from './Voice'
import { useMetrics } from './metrics'
import { useTools } from './useTools'
import { usePreferences } from './usePreferences'

const single = { comparison: undefined, extraLanes: undefined, pipeline: undefined }
export type Mode = 'single' | 'arena' | 'pipeline'
export type LaneIndex = number | 'judge'

export function useConversations(visible: boolean) {
  const { adapter, gateway, notify, selectedModel, personal } = useShell()
  const pref = usePreferences()
  const source = gateway.demo ? 'demo' : 'live'
  const endpoint = gateway.demo ? undefined : gateway.historyScope
  const allowExtensions = gatewayExtensionsAllowed(gateway.settings.baseUrl)
  const reasoning = useReasoningPreferences(endpoint ?? 'demo', gateway.containsSecret)
  const account = gateway.demo ? undefined : gateway.account
  const token = account?.token
  const indexScope = endpoint ? endpoint + '#' + (account?.user.id ?? 'manual') : 'demo'
  const metrics = useMetrics(indexScope)
  const scope = useMemo<ConversationScope>(
    () => ({ source, gateway: endpoint }),
    [source, endpoint, account?.user.id],
  )
  const models = useMemo(
    () =>
      gateway.sessionModels ??
      (gateway.catalog.source === source || source === 'demo' ? gateway.catalog.models : []),
    [gateway.sessionModels, gateway.catalog, source],
  )
  const entries = useMemo(() => new Map(models.map((m) => [m.id, m])), [models])
  // A palette search and billing footer may ask about one route many times.
  // Invalidate quotes with the directory or the authenticated account.
  const groups = useMemo(() => {
    const cache = new Map<string, ReturnType<typeof modelGroups>>()
    return (id: string) => {
      let options = cache.get(id)
      if (!options) {
        options = modelGroups(entries.get(id), account, token)
        cache.set(id, options)
      }
      return options
    }
  }, [entries, account, token])
  const usable = (model: Model) => isChatModel(model) && !!chooseGroup(groups(model.id))
  const prefKey = gateway.custom ? modelPreferenceKey + '.' + gateway.profileId : modelPreferenceKey
  function defaultGroup(id: string, selected?: string) {
    if (entries.get(id)?.deprecated) return ''
    const options = groups(id)
    return chooseGroup(options, selected, pref.lastGroup(id), account?.group) ?? ''
  }
  function route(id: string, group?: string) {
    const entry = entries.get(id)
    const lane = defaultLane(id, entry)
    return {
      ...lane,
      group: defaultGroup(id, group),
      reasoning: reasoning.restore(id, capability(lane)),
    }
  }
  function blank(previous?: Conversation, projectId?: string): Conversation {
    const preference = readPreference<ModelPreference | null>(prefKey, null)
    const match = models.find(
      (m) => usable(m) && m.id === preference?.model && m.protocols.includes(preference.protocol),
    )
    const id =
      match?.id ||
      (previous?.model &&
      (!entries.has(previous.model) ? !gateway.sessionModels : usable(entries.get(previous.model)!))
        ? previous.model
        : '') ||
      models.find(usable)?.id ||
      ''
    const lane =
      previous?.model === id
        ? { ...laneOf(previous), group: defaultGroup(id, previous.group) }
        : route(id)
    if (match && preference && previous?.model !== id) lane.protocol = preference.protocol
    lane.reasoning = reasoning.restore(id, capability(lane))
    return {
      ...scope,
      ...lane,
      webSearch: undefined,
      id: uuid(),
      revision: 0,
      schemaVersion: 2,
      title: '新对话',
      updatedAt: now(),
      projectId,
      systemPrompt: '',
      messages: [],
    }
  }
  const store = useHistory(scope, () => blank(), visible)
  const { current, busy, ready, conflict } = store
  const tools = useTools(indexScope, current.id, current.projectId)
  const [review, setReview] = useState<Review>()
  const [persistentFor, setPersistentFor] = useState('')
  useEffect(() => {
    setPersistentFor('')
  }, [current.id, visible])
  const cancelReview = () => setReview(undefined)
  const grantKey = tools.choices.map((t) => t.handle).join(',')
  useEffect(() => {
    setReview(undefined)
  }, [
    current,
    gateway.client,
    visible,
    grantKey,
    personal.prompt,
    personal.settings.turnLimit,
    personal.settings.contextLimit,
  ])
  const voice = useReadAloud(
    visible && ready && current.source === source && current.gateway === endpoint,
    current.id,
  )
  const lanes = arenaLanes(current)
  const mode: Mode = current.pipeline ? 'pipeline' : current.comparison ? 'arena' : 'single'
  const linked = useRef<string>('')
  const handoff = useRef<Model | null>(null)
  useEffect(() => {
    if (!ready || current.source !== source || current.gateway !== endpoint) return
    if (
      selectedModel &&
      selectedModel !== handoff.current &&
      (selectedModel.source === source || source === 'demo')
    ) {
      handoff.current = selectedModel
      const picks = [selectedModel, ...(selectedModel.peers ?? [])]
      const routes = picks.map((m) => route(m.id, m.selectedGroup))
      const choice = routes[0]!
      if (
        picks.length > 3 ||
        picks.some((m, i) => {
          const entry = entries.get(m.id)
          return (
            !entry ||
            !isChatModel(entry) ||
            !routes[i]!.group ||
            (m.selectedGroup && m.selectedGroup !== routes[i]!.group)
          )
        })
      ) {
        notify('所选模型或分组已不可用，请重新选择')
        return
      }
      linked.current = account?.model ?? ''
      record(choice, true)
      if (routes[1]) {
        const setup = { ...single, ...choice, comparison: routes[1], extraLanes: routes.slice(2) }
        if (!busy && !store.switching && !conflict) change(setup)
        else store.start({ ...blank(), ...setup })
      } else store.start({ ...blank(), ...choice })
      return
    }
    if (busy) return
    const linkedModel = account?.model ? entries.get(account.model) : undefined
    const link = linkedModel && usable(linkedModel) ? linkedModel.id : ''
    const requested = link && linked.current !== link ? link : undefined
    linked.current = link
    const invalid = (id: string) => {
      const model = entries.get(id)
      return model ? !isChatModel(model) : !!gateway.sessionModels || source === 'demo'
    }
    const next =
      requested ||
      (current.model && !invalid(current.model) ? current.model : (models.find(usable)?.id ?? ''))
    const group = defaultGroup(next, requested ? account?.group : current.group)
    const reset = !!current.comparison && lanes.some((l) => invalid(l.model))
    if (next !== current.model || group !== current.group || reset)
      store.show({
        ...current,
        ...(next !== current.model ? route(next, group) : { group }),
        ...(reset ? single : {}),
      })
  }, [current, ready, busy, source, endpoint, selectedModel, models, account?.model, token?.id])
  function capabilities(lane: LaneSettings) {
    return {
      protocols: entries.get(lane.model)?.protocols,
      allowExtensions,
    }
  }
  const canSearch = (lane: LaneSettings) => {
    const model = entries.get(lane.model)
    return !!model && supportsSearch(model, lane.protocol)
  }
  function capability(lane: LaneSettings) {
    return reasoningCapability(lane.model, lane.protocol, capabilities(lane))
  }
  useEffect(() => {
    if (
      !ready ||
      adapter.runtime !== 'tauri-desktop' ||
      gateway.custom ||
      source !== current.source ||
      current.gateway !== endpoint ||
      !current.model ||
      !capability(current).supported ||
      gateway.containsSecret(current.model)
    )
      return
    publishTargets(endpoint ?? null, current, pref.stars, entries, gateway.containsSecret)
  }, [
    ready,
    endpoint,
    current.model,
    current.protocol,
    models,
    pref.stars,
    source,
    current.source,
    current.gateway,
  ])
  function safe(value: unknown) {
    const text = JSON.stringify(value)
    return !gateway.containsSecret(text) && !/\bsk-[\w.-]{6,}/i.test(text)
  }
  function change(patch: Partial<Conversation>, upserts?: ChatMessage[], removed?: string[]) {
    if (!safe(patch)) {
      notify('请移除会话凭据')
      return
    }
    store.change(patch, upserts, removed)
  }
  function record(lane: LaneSettings, primary = false) {
    if (!safe(lane) || !lane.model || redactSecrets(lane.model) !== lane.model) return
    if (lane.group) pref.rememberGroup(lane.model, lane.group)
    if (primary) savePreference(prefKey, { model: lane.model, protocol: lane.protocol })
  }
  function configure(index: LaneIndex, patch: Partial<LaneSettings>, pickedLevel?: string) {
    const pipeline = current.pipeline
    const prior =
      index === 'judge'
        ? (current.judge ?? laneOf(current))
        : pipeline
          ? pipeline.nodes[index]
          : lanes[index]
    if (!prior) return
    const lane = { ...prior, ...patch }
    const cap = capability(lane)
    // A deliberate selection in the picker overrides remembered settings only
    // after the user confirms a group. Rebind against the destination protocol.
    const preset = reasoning.preset(lane.model)
    const choice =
      pickedLevel && cap.supported && availableLevels(cap, preset).includes(pickedLevel)
    if (choice) lane.reasoning = levelIntent(cap, pickedLevel, preset)
    else if (pickedLevel || prior.protocol !== lane.protocol || prior.model !== lane.model)
      lane.reasoning = reasoning.restore(lane.model, cap)
    if (
      (choice || (patch.reasoning && !patch.model && prior.protocol === lane.protocol)) &&
      safe(lane) &&
      (lane.reasoning.mode !== 'budget' ||
        (lane.reasoning.tokens >= 1024 &&
          lane.reasoning.tokens <= cap.maxBudget &&
          Number.isInteger(lane.reasoning.tokens))) &&
      !reasoning.remember(lane.model, lane.reasoning)
    )
      notify('未能保存此模型的推理等级')
    if (!canSearch(lane)) lane.webSearch = undefined
    if (lane.protocol === 'anthropic-messages') lane.temperature = Math.min(lane.temperature, 1)
    if (patch.model || patch.protocol || patch.group) record(laneOf(lane), !pipeline && index === 0)
    if (pipeline && index !== 'judge') {
      change({
        pipeline: {
          ...pipeline,
          nodes: pipeline.nodes.map((node, i) =>
            i === index ? { ...node, ...laneOf(lane) } : node,
          ),
        },
      })
      return
    }
    if (index === 'judge') change({ judge: lane })
    else if (index === 0) change(lane)
    else if (index === 1) change({ comparison: lane })
    else change({ extraLanes: lanes.slice(2).map((l, i) => (i === index - 2 ? lane : l)) })
  }
  function setPreset(lane: LaneSettings, next: ReasoningPreset) {
    if (!reasoning.configure(lane.model, next)) {
      notify('请检查档位和本地存储，设置未保存')
      return false
    }
    if (lane.reasoning.mode !== 'budget') {
      const intent = levelIntent(capability(lane), reasoningValue(lane.reasoning), next)
      if (!reasoning.remember(lane.model, intent)) notify('未能保存此模型的推理等级')
    }
    return true
  }
  // Historical routes and other lanes can outlive an unlock. Keep each independent
  // selection when valid, and remove disabled fields before the next turn.
  useEffect(() => {
    if (
      !ready ||
      busy ||
      conflict ||
      store.switching ||
      current.source !== source ||
      current.gateway !== endpoint
    )
      return
    let changed = false
    function reconcile<T extends LaneSettings>(lane: T): T {
      const intent = restoreReasoningIntent(
        capability(lane),
        lane.reasoning,
        reasoning.preset(lane.model),
      )
      if (intent === lane.reasoning) return lane
      changed = true
      return { ...lane, reasoning: intent }
    }
    const next = {
      ...reconcile(current),
      comparison: current.comparison && reconcile(current.comparison),
      extraLanes: current.extraLanes?.map(reconcile),
      judge: current.judge && reconcile(current.judge),
      pipeline: current.pipeline && {
        ...current.pipeline,
        nodes: current.pipeline.nodes.map(reconcile),
      },
    }
    if (changed && store.latest.current === current) store.show(next)
  }, [
    ready,
    busy,
    conflict,
    store.switching,
    current,
    source,
    endpoint,
    models,
    allowExtensions,
    reasoning.preset,
  ])
  function alternative(used: LaneSettings[]) {
    const next = models.find((m) => usable(m) && !used.some((l) => l.model === m.id))
    return next ? route(next.id) : laneOf(current)
  }
  const builtins = pipelineTemplates([
    laneOf(current),
    alternative([current]),
    alternative([current, alternative([current])]),
  ])
  function setMode(next: Mode, template?: PipelineTemplate) {
    if (next === mode && !template) return
    if (next === 'single') change(single)
    else if (next === 'arena')
      change({
        ...single,
        comparison: alternative([current]),
        judge: current.judge ?? { ...laneOf(current), webSearch: undefined },
      })
    else change({ ...single, pipeline: template ?? builtins[0] })
  }
  function resizeArena(remove?: number) {
    const other = lanes.slice(1)
    if (remove !== undefined) other.splice(remove - 1, 1)
    else if (lanes.length < 4) other.push(alternative(lanes))
    change({ comparison: other[0], extraLanes: other.slice(1) })
  }
  function projectPrompt(c: Conversation) {
    const library = c.projectId ? (adapter.capabilities.knowledge.service?.list() ?? []) : []
    const project = projectContext(
      c,
      pref.projects,
      library.filter((item) => item.type === 'reference'),
    )
    return [c.includeMemory === false ? undefined : personal.prompt, project]
      .filter(Boolean)
      .join('\n\n')
  }
  function saveProject(project: Project) {
    const name = project.name.trim()
    if (!name) return false
    return pref.saveProjects([
      { ...project, name },
      ...pref.projects.filter((p) => p.id !== project.id),
    ])
  }
  function deleteProject(id: string) {
    if (pref.saveProjects(pref.projects.filter((p) => p.id !== id))) {
      tools.detach('project:' + id)
      void store.detachProject(id)
      void adapter.projectIndex
        ?.remove(indexScope, id)
        .catch(() => notify('请检查本地索引，项目文档清理失败'))
    }
  }
  function saveTemplate(template: PipelineTemplate) {
    if (
      !template.name.trim() ||
      !template.nodes.length ||
      template.nodes.some((node) => !node.name.trim() || !node.systemPrompt.trim() || !node.model)
    ) {
      notify('请填写模板名及每一步的角色、提示词和模型')
      return false
    }
    const next = {
      ...template,
      id: builtins.some((t) => t.id === template.id) ? uuid() : template.id,
    }
    if (!pref.saveTemplates([next, ...pref.templates.filter((t) => t.id !== next.id)])) return false
    setMode('pipeline', next)
    notify('已保存流水线模板')
    return true
  }

  function request(c: Conversation, lane: LaneSettings, signal: AbortSignal, channel = 0) {
    return laneRequest({ ...c, systemPrompt: projectPrompt(c) }, lane, channel, signal)
  }
  function answer(lane: LaneSettings, prior?: ChatMessage): ChatMessage {
    const reply = {
      model: lane.model,
      route: laneOf(lane),
      createdAt: now(),
      content: '',
      state: 'queued' as const,
    }
    return prior ? newReply(prior, reply) : { ...reply, role: 'assistant', id: uuid(), source }
  }
  function launch(
    c: Conversation,
    plans: Plan[],
    controller: AbortController,
    inserted: ChatMessage[] = [],
    previous?: string,
    preflight = false,
    onStart?: (id: string) => void,
    allowTools = true,
  ) {
    if (
      !plans.length ||
      !ready ||
      store.switching ||
      conflict ||
      store.active.current.has(c.id) ||
      c.source !== source ||
      c.gateway !== endpoint
    )
      return false
    if (!gateway.demo && !gateway.hasKey) {
      notify('请先检查工作台密钥')
      return false
    }
    for (const { request: req, answer: a, continuation } of plans) {
      if (continuation) {
        const previous = c.messages.find((m) => m.id === a.id)
        a.content = continuation
        a.continuedFrom = continuation.length
        a.citations = previous?.citations?.filter(
          (item) =>
            previous.content === continuation ||
            (!!item.endIndex && item.endIndex <= continuation.length),
        )
      }
      const entry = entries.get(req.model)
      if (entry?.deprecated) throw new Error('该模型已弃用，请更换模型后发送')
      if (entry && !isChatModel(entry))
        throw new Error('该模型不支持对话，请选择对话模型或前往多模态工坊')
      if (req.webSearch && !canSearch(req))
        throw new Error('请切换至支持原生联网搜索的模型或关闭搜索')
      if (gateway.sessionModels && !entry) throw new Error('请检查当前密钥和允许使用的模型')
      const options = groups(req.model)
      req.group ??= defaultGroup(req.model)
      if (a.route && !a.route.group) a.route = { ...a.route, group: req.group }
      if (a.stage && !a.stage.agent.group)
        a.stage = { ...a.stage, agent: { ...a.stage.agent, group: req.group } }
      if (
        !options.some((g) => g.name === req.group && safeGroup(g)) ||
        (req.group === 'auto' && options.some((g) => !safeGroup(g)))
      )
        throw new Error('该模型的分组不可用，请重新选择')
      req.fallbacks = safeFallbacks(options)
      if (
        req.messages.some((m) => m.attachments?.some((file) => file.kind === 'image')) &&
        (!entry || !hasVision(entry))
      )
        throw new Error(req.model + ' 未标注视觉能力，请改用视觉模型')
      if (
        allowTools &&
        c.id === current.id &&
        plans.length === 1 &&
        !a.stage &&
        !a.judge &&
        tools.choices.length
      )
        req.tools = tools.definitions()
      if (!safe(a)) throw new Error('请移除消息中的会话凭据')
      if (req.reasoning.mode === 'custom') {
        const preset = reasoning.preset(req.model)
        if (
          !preset.unlocked ||
          !availableLevels(capability(req), preset).includes(req.reasoning.value)
        )
          throw new Error('此网关扩展已关闭，请重新选择推理等级')
      }
      inferenceBody(req, capabilities(req))
    }
    const check = inspect(plans, groups, personal.settings, gateway.hasCredential, previous)
    const snapshot = store.latest.current
    let consumed = false
    const begin = (once: boolean) => {
      if (consumed || (once && !check.original)) return false
      if (store.latest.current !== snapshot || store.active.current.has(c.id)) {
        cancelReview()
        notify('会话已更改，请重新检查后发送')
        return false
      }
      consumed = true
      cancelReview()
      const accepted = once ? plans : check.clean
      if (
        accepted.some((p) =>
          once ? gateway.hasCredential(JSON.stringify(p.request)) : !safe(p.request),
        )
      )
        throw new Error('请移除消息中的会话凭据')
      const mask = privacyScan()
      const saved = inserted.map((m) => ({
        ...m,
        content: gateway.redact(mask.redact(m.content)),
        attachments: mask
          .attachments(m.attachments)
          ?.map((a) =>
            a.kind === 'text'
              ? { ...a, name: gateway.redact(a.name), text: gateway.redact(a.text) }
              : { ...a, name: gateway.redact(a.name) },
          ),
      }))
      const started = startTurn(
        { ...c, messages: c.messages.map((m) => saved.find((s) => s.id === m.id) ?? m) },
        accepted,
        controller,
        saved,
        once ? previous : check.previous,
      )
      if (started) onStart?.(accepted[0]!.answer.id)
      return started
    }
    if (check.categories.length || check.warning) {
      setReview({
        ...check,
        draft: !onStart && !!inserted.length && c.id === current.id,
        canvas: !!onStart,
        proceed: (once) => attempt(() => begin(once)),
      })
      return false
    }
    return preflight || begin(false)
  }
  function startTurn(
    c: Conversation,
    plans: Plan[],
    controller: AbortController,
    inserted: ChatMessage[],
    previous?: string,
  ) {
    const updated = plans.map((p) => p.answer)
    const messages = c.messages.map((m) => updated.find((a) => a.id === m.id) ?? m)
    let replace = !c.revision && c.messages.length > inserted.length
    for (const a of updated) {
      if (messages.some((m) => m.id === a.id)) continue
      if (a.judge) {
        const index = messages.findLastIndex((m) => m.comparisonId === a.comparisonId)
        if (index + 1 !== messages.length) replace = true
        messages.splice(index + 1, 0, a)
      } else messages.push(a)
    }
    // Give each new node an edge on its own path. A judge or an Arena
    // channel is a child of the prompt, never of a competing answer.
    for (const m of [...inserted, ...updated]) {
      m.branchId = c.id
      m.parentId ??= m.comparisonId ?? messages[messages.indexOf(m) - 1]?.id
    }
    const conversation = { ...c, messages, updatedAt: now() }
    store.start(conversation)
    void runTurn(store, gateway, notify, {
      conversation,
      controller,
      plans,
      inserted,
      previous,
      replace,
      groups,
      autoTitle: personal.settings.autoTitle,
      measure: metrics.record,
    })
    return true
  }
  function attempt(action: () => boolean) {
    try {
      return action()
    } catch (e) {
      notify(e instanceof Error ? gateway.redact(e.message) : '请检查会话参数')
      return false
    }
  }

  function send(
    text: string,
    attachments: Attachment[] = [],
    base: Conversation = store.latest.current,
    matches: Match[] = [],
    phase: 'preflight' | 'send' = 'send',
    onStart?: (id: string) => void,
    allowTools = true,
  ) {
    return attempt(() => {
      if (!text.trim() && !attachments.length) return false
      const controller = new AbortController()
      const user: ChatMessage = {
        id: uuid(),
        role: 'user',
        ...(base.parentId && !base.revision ? { siblingBranchIds: [base.parentId] } : {}),
        content: text.trim(),
        createdAt: now(),
        source,
        ...(attachments.length ? { attachments } : {}),
      }
      const c = { ...base, messages: [...base.messages, user] }
      const nodes = c.pipeline?.nodes
      if (nodes?.some((n) => !n.name.trim() || !n.systemPrompt.trim()))
        throw new Error('请补齐每一步的角色与系统提示词')
      const targets = nodes ?? arenaLanes(c)
      const plans = targets.map((lane, i) => {
        const a = answer(lane)
        if (nodes) a.stage = { run: user.id, index: i, agent: nodes[i]! }
        else if (targets.length > 1) {
          a.comparisonId = user.id
          a.channel = i
          if (i < 2) a.lane = i ? 'secondary' : 'primary'
        }
        const req = request(c, lane, controller.signal, i)
        if (matches.length) {
          if (matches.some((m) => m.passage.projectId !== c.projectId))
            throw new Error('项目已更改，请重新检索')
          req.systemPrompt = [req.systemPrompt, knowledgePrompt(matches)]
            .filter(Boolean)
            .join('\n\n')
          a.passages = matches.map((m) => m.passage)
        }
        return { answer: a, request: req }
      })
      return launch(
        c,
        plans,
        controller,
        [user],
        undefined,
        phase === 'preflight',
        onStart,
        allowTools,
      )
    })
  }
  function answerFork(m: ChatMessage) {
    return attempt(() => {
      if (current.messages.at(-1)?.id !== m.id || m.role !== 'user' || mode !== 'single')
        return false
      const controller = new AbortController()
      const lane = laneOf(current)
      return launch(
        current,
        [{ answer: answer(lane), request: request(current, lane, controller.signal) }],
        controller,
      )
    })
  }
  function judge(
    turn: string,
    lane = current.judge ?? laneOf(current),
    continuation?: string,
    base = current,
  ) {
    return attempt(() => {
      const controller = new AbortController()
      const old = current.messages.find((m) => m.comparisonId === turn && m.judge)
      const a = answer(lane, old)
      a.judge = true
      a.comparisonId = turn
      if (!old && current.messages.some((m) => m.comparisonId === turn && m.adopted != null))
        a.adopted = false
      const req = judgeRequest(
        { ...current, systemPrompt: projectPrompt(current) },
        turn,
        lane,
        controller.signal,
      )
      return launch(base, [{ answer: a, request: req, continuation }], controller)
    })
  }
  function rerun(m: ChatMessage, override?: LaneSettings, continuation?: string, base = current) {
    return attempt(() => {
      const stage = m.stage!
      const stages = current.messages.filter((a) => a.stage?.run === stage.run)
      const start = stages.findIndex((a) => a.id === m.id)
      const before = stages[start - 1]
      if (before && (before.state !== 'complete' || !before.content))
        throw new Error('请先重跑未完成的上一步')
      const index = current.messages.indexOf(stages[0]!)
      const controller = new AbortController()
      const context = { ...current, messages: current.messages.slice(0, index) }
      const plans = stages.slice(start).map((old, i) => {
        const node = {
          ...old.stage!.agent,
          ...(i === 0 && override ? laneOf(override) : old.route),
        }
        const next = answer(node, old)
        return {
          answer: next,
          request: request(context, node, controller.signal),
          continuation: i === 0 ? continuation : undefined,
        }
      })
      return launch(base, plans, controller, [], before?.content)
    })
  }
  function regenerate(m: ChatMessage, lane?: LaneSettings, continuation?: string, base = current) {
    if (lane && m.adopted !== false) record(lane)
    if (m.stage) return rerun(m, lane, continuation, base)
    if (m.judge)
      return judge(
        m.comparisonId!,
        lane ?? (continuation ? m.route : undefined),
        continuation,
        base,
      )
    return attempt(() => {
      const chosen = lane ?? m.route ?? laneOf(current)
      const controller = new AbortController()
      const index = current.messages.findIndex((a) => a.id === m.id)
      const history = current.messages
        .slice(0, index)
        .filter((a) => !m.comparisonId || a.comparisonId !== m.comparisonId)
      const req = request(
        { ...current, messages: history },
        chosen,
        controller.signal,
        channelOf(m),
      )
      const next = answer(chosen, m)
      return launch(base, [{ answer: next, request: req, continuation }], controller)
    })
  }
  function retryGroup(m: ChatMessage) {
    if (
      !m.failure ||
      !['limited', 'timeout', 'server', 'group'].includes(m.failure) ||
      !m.route ||
      m.state !== 'error' ||
      entries.get(m.route.model)?.deprecated
    )
      return
    const options = groups(m.route.model)
    const healthy = options
      .filter(
        (g) =>
          safeGroup(g) &&
          g.name !== m.route!.group &&
          g.name !== 'auto' &&
          metrics.stats.get(g.name)?.tone === 'good',
      )
      .sort(
        (a, b) =>
          (metrics.stats.get(a.name)?.ttft ?? Infinity) -
          (metrics.stats.get(b.name)?.ttft ?? Infinity),
      )
    return healthy[0]?.name ?? nextGroup(options, m.route.group)
  }
  function retryProtocol(m: ChatMessage) {
    const lane = m.route
    if (!lane || m.state !== 'error' || m.failure !== 'protocol') return
    const model = entries.get(lane.model)
    if (model?.deprecated) return
    return model?.protocols.find(
      (protocol) => protocol !== lane.protocol && capability({ ...lane, protocol }).supported,
    )
  }
  function retry(m: ChatMessage) {
    if (!m.route || busy) return false
    const protocol = retryProtocol(m)
    const group = protocol ? defaultGroup(m.route.model, m.route.group) : retryGroup(m)
    if (!group) return false
    const lane: LaneSettings = protocol
      ? {
          ...m.route,
          protocol,
          group,
          reasoning: { mode: 'default' },
          webSearch: undefined,
          temperature: Math.min(protocol === 'anthropic-messages' ? 1 : 2, m.route.temperature),
        }
      : { ...m.route, group }
    const channel = channelOf(m)
    const base = { ...current }
    if (m.judge) base.judge = lane
    else if (m.stage) {
      if (base.pipeline)
        base.pipeline = {
          ...base.pipeline,
          nodes: base.pipeline.nodes.map((node, i) =>
            i === m.stage!.index && node.model === lane.model ? { ...node, ...lane } : node,
          ),
        }
    } else if (m.adopted !== false) {
      // Retrying a folded reference must not change the winning route.
      if (!channel || m.adopted) Object.assign(base, lane)
      else if (channel === 1 && base.comparison) base.comparison = lane
      else if (base.extraLanes)
        base.extraLanes = base.extraLanes.map((l, i) => (i === channel - 2 ? lane : l))
    }
    // Preserve the failed version verbatim. Only the prior successful prefix
    // belongs in the continuation request, even after a partial stream.
    const continuation = m.continuedFrom ? m.content.slice(0, m.continuedFrom) : undefined
    return regenerate(m, lane, continuation, base)
  }
  function compact() {
    if (busy || conflict || store.switching || !current.messages.length) return
    try {
      const next = compactConversation(
        current,
        uuid(),
        uuid(),
        now(),
        entries.get(current.model)?.contextWindow,
      )
      if (!safe(next)) throw new Error()
      store.start(next)
      void store.persist(next, next.messages)
      return next.id
    } catch {
      notify('未能生成接续摘要，请检查会话内容')
    }
  }
  const price = useCallback(
    (reply: Reply) => {
      return (
        reply.cost ??
        (reply.usage
          ? (estimateRouteCost(
              groups(reply.model ?? current.model),
              reply.route?.group ?? 'auto',
              reply.usage,
            ) ?? undefined)
          : undefined)
      )
    },
    [groups, current.model],
  )
  function edit(m: ChatMessage, text: string) {
    if (!text.trim()) return false
    const c = branch(current, m.id, uuid(), now())
    return send(text, m.attachments, {
      ...c,
      messages: c.messages.slice(0, -1),
      title: gateway.redact(redactPrivate(text)).slice(0, 28) + ' · 分支',
    })
  }
  function adopt(m: ChatMessage) {
    const latest = store.latest.current
    if (latest.id !== current.id || conflict || store.switching) return
    const patch = adoptAnswer(latest, m, m.route ?? route(m.model ?? current.model))
    if (!patch || !safe(patch)) return
    const thread = store.active.current.get(current.id)
    if (thread) {
      if (!thread.adopt?.(m.id)) return
    } else
      store.change(
        patch,
        patch.messages.filter((a) => a.comparisonId === m.comparisonId),
      )
    record(laneOf(patch), true)
    notify('已采纳，后续对话将使用此回答')
  }
  function version(m: ChatMessage, index: number) {
    const next = selectVersion(m, index)
    change({ messages: current.messages.map((a) => (a.id === m.id ? next : a)) }, [next])
  }
  function removeMessage(id: string) {
    const parent = current.messages.find((m) => m.id === id)?.parentId
    const updated: ChatMessage[] = []
    const messages = current.messages
      .filter((m) => m.id !== id)
      .map((m) => {
        if (m.parentId !== id) return m
        const next = { ...m, parentId: parent }
        updated.push(next)
        return next
      })
    change({ messages }, updated, [id])
  }
  const targets: LaneSettings[] = current.pipeline?.nodes ?? lanes
  function chooseVision() {
    const vision = models.find((m) => hasVision(m) && usable(m))
    if (!vision) {
      notify('当前没有可用的视觉模型')
      return
    }
    const update = (lane: LaneSettings) =>
      hasVision(entries.get(lane.model)) ? lane : route(vision.id)
    if (current.pipeline) {
      const nodes = current.pipeline.nodes.map((n: AgentNode) => ({ ...n, ...update(laneOf(n)) }))
      change({ pipeline: { ...current.pipeline, nodes } })
    } else {
      const next = lanes.map(update)
      change({ ...next[0], comparison: next[1], extraLanes: next.slice(2) })
    }
  }
  return {
    ...store,
    persistentFor,
    setPersistentFor,
    remove(row: Parameters<typeof store.remove>[0]) {
      store.remove(row, (id) => tools.detach(id))
    },
    ...pref,
    review,
    cancelReview,
    indexScope,
    tools,
    change,
    models,
    entries,
    lanes,
    mode,
    targets,
    groups,
    route,
    defaultGroup,
    capability,
    reasoningPreset: reasoning.preset,
    setPreset,
    canSearch,
    configure,
    resizeArena,
    setMode,
    builtins,
    saveTemplate,
    saveProject,
    deleteProject,
    projectPrompt,
    send,
    answerFork,
    judge,
    edit,
    adopt,
    regenerate,
    version,
    removeMessage,
    chooseVision,
    compact,
    metrics,
    voice,
    retry,
    retryGroup,
    retryProtocol,
    price,
    start: (projectId?: string) => store.start(blank(current, projectId)),
    stop: () => store.stop(),
  }
}
export type Chat = ReturnType<typeof useConversations>
