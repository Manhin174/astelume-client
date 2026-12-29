import { useEffect, useId, useState } from 'react'
import { ArrowDown, ArrowUp, Command, Keyboard, Plus, Save, Trash2 } from 'lucide-react'
import {
  allowedTemperature,
  deferredReasoning,
  laneOf,
  type LaneSettings,
  type PipelineTemplate,
} from '@astelume/core-sdk'
import { OpticalSlider, OpticalButton, SegmentedPill, Switch } from '@astelume/ui-kit'
import { contextSize, CopyButton, protocolOptions } from '../shared'
import ReasoningSettings from './ReasoningSettings'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import { ModelPicker } from './ModelStudio'
import { uuid } from './useHistory'

type LaneProps = {
  chat: Chat
  lane: LaneSettings
  prefix: string
  update: (patch: Partial<LaneSettings>, pickedLevel?: string) => void
}
function LanePanel({
  chat,
  lane,
  prefix,
  update,
  modelPicker = true,
}: LaneProps & { modelPicker?: boolean }) {
  const tempId = useId()
  const cap = chat.capability(lane)
  const temp = allowedTemperature(cap, lane.reasoning)
  const max = lane.protocol === 'anthropic-messages' ? 1 : 2
  return (
    <section className="lane-panel stack">
      <div className="field">
        {modelPicker ? (
          <ModelPicker chat={chat} lane={lane} prefix={prefix} onPick={update} />
        ) : (
          <span>{prefix}模型 ID</span>
        )}
        <div className="id-field">
          <code>{lane.model || '未选择'}</code>
          {lane.model && <CopyButton value={lane.model} label={'复制' + prefix + '模型 ID'} />}
        </div>
      </div>
      <div className="field">
        <span>{prefix}请求协议</span>
        <SegmentedPill
          label={prefix + '请求协议'}
          value={lane.protocol}
          options={protocolOptions.map((o) => ({
            ...o,
            disabled: chat.busy || !chat.capability({ ...lane, protocol: o.value }).supported,
          }))}
          onChange={(protocol) =>
            update({
              protocol,
              reasoning: { mode: 'default' },
              temperature:
                protocol === 'anthropic-messages'
                  ? Math.min(lane.temperature, 1)
                  : lane.temperature,
            })
          }
        />
        {!cap.supported && <small className="signal">此协议未接入，请重新选择</small>}
        {lane.model.toLowerCase().includes('gemini') && (
          <small className="subtle">按目录选择 Gemini 原生或 OpenAI Chat 兼容协议。</small>
        )}
      </div>
      {(chat.canSearch(lane) || lane.webSearch) && (
        <div className="spread wrap">
          <div>
            <span>联网搜索</span>
            <small className="subtle"> · 可能额外计费</small>
          </div>
          <Switch
            label={prefix + '联网搜索'}
            checked={!!lane.webSearch}
            disabled={chat.busy || chat.conflict}
            onChange={(webSearch) => update({ webSearch })}
          />
        </div>
      )}
      <div className="field">
        <ReasoningSettings
          key={lane.model + lane.protocol}
          chat={chat}
          lane={lane}
          prefix={prefix}
          update={update}
        />
      </div>
      <div className="field">
        <div className="spread">
          <label htmlFor={tempId}>
            {prefix}温度 <span className="subtle">Temperature</span>
          </label>
          <output className="mono" htmlFor={tempId}>
            {temp ? lane.temperature.toFixed(1) : '省略'}
          </output>
        </div>
        <OpticalSlider
          aria-label={prefix + '温度 Temperature'}
          id={tempId}
          min={0}
          max={max}
          step={0.1}
          disabled={chat.busy || !temp}
          value={lane.temperature}
          ticks={[0, max / 2, max]}
          onChange={(temperature) => update({ temperature })}
        />
        {temp ? (
          <div className="spread subtle">
            <span>精确</span>
            <span>创意</span>
          </div>
        ) : (
          <small className="subtle">当前模型和模式省略温度参数</small>
        )}
      </div>
    </section>
  )
}

export function Inspector({ chat, close }: { chat: Chat; close?: () => void }) {
  const { adapter } = useShell()
  const [shortcut, setShortcut] = useState<string | null>(null)
  useEffect(() => {
    let here = true
    void adapter.shell
      .getQuickAskShortcut()
      .then((s) => {
        if (here) setShortcut(s)
      })
      .catch(() => undefined)
    return () => {
      here = false
    }
  }, [adapter])
  const { current } = chat
  return (
    <aside className="inspector stack">
      <LanePanel
        chat={chat}
        lane={laneOf(current)}
        prefix=""
        update={(patch, level) => chat.configure(0, patch, level)}
        modelPicker={false}
      />
      <label className="field">
        <span>系统提示词</span>
        <textarea
          className="input"
          rows={4}
          placeholder="设置助手的角色与回答偏好…"
          disabled={chat.busy}
          value={current.systemPrompt}
          onChange={(e) => chat.change({ systemPrompt: e.target.value })}
        />
      </label>
      <div className="spread subtle">
        <span>上下文窗口</span>
        <span className="mono">
          {contextSize(chat.entries.get(current.model)?.contextWindow ?? null)}
        </span>
      </div>
      <p className="subtle">{deferredReasoning.description}</p>
      {chat.mode === 'single' &&
        chat.capability({ ...current, protocol: 'openai-responses' }).persistent && (
          <OpticalButton
            variant="tint"
            disabled={chat.busy || chat.conflict || !current.group}
            onClick={() => {
              if (current.protocol !== 'openai-responses')
                chat.configure(0, { protocol: 'openai-responses' })
              chat.setPersistentFor(current.id)
              close?.()
            }}
          >
            {current.protocol === 'openai-responses'
              ? '打开异步持续思考表单'
              : '切换到 Responses 并打开持续思考表单'}
          </OpticalButton>
        )}
      <div className="spread subtle">
        <span className="row">
          <Keyboard size={16} />
          Quick Ask
        </span>
        {shortcut ? (
          <kbd>{shortcut}</kbd>
        ) : (
          <span>
            <Command size={13} /> 桌面端快捷唤起
          </span>
        )}
      </div>
    </aside>
  )
}

export function Collaboration({ chat }: { chat: Chat }) {
  const pipeline = chat.current.pipeline
  if (pipeline) return <PipelineEditor chat={chat} pipeline={pipeline} />
  if (!chat.current.comparison) return <Inspector chat={chat} />
  return (
    <div className="stack collaboration">
      <div className="spread">
        <strong>{chat.lanes.length} 路并行</strong>
        <OpticalButton
          variant="tint"
          disabled={chat.busy || chat.lanes.length >= 4}
          onClick={() => chat.resizeArena()}
        >
          <Plus size={15} />
          添加通道
        </OpticalButton>
      </div>
      <small>每路请求分别计费。裁判只在点击汇总后调用。</small>
      {chat.lanes.map((lane, i) => (
        <div key={i} className="settings-sheet">
          <div className="spread">
            <strong>通道 {i + 1}</strong>
            {i > 0 && chat.lanes.length > 2 && (
              <OpticalButton
                iconOnly
                aria-label={'移除通道 ' + (i + 1)}
                variant="ghost"
                disabled={chat.busy}
                onClick={() => chat.resizeArena(i)}
              >
                <Trash2 size={15} />
              </OpticalButton>
            )}
          </div>
          <LanePanel
            lane={lane}
            prefix={'通道 ' + (i + 1) + ' '}
            update={(patch, level) => chat.configure(i, patch, level)}
            chat={chat}
          />
        </div>
      ))}
      <div className="settings-sheet">
        <strong>裁判 · Council Judge</strong>
        <LanePanel
          lane={chat.current.judge ?? laneOf(chat.current)}
          prefix="裁判"
          update={(patch, level) => chat.configure('judge', patch, level)}
          chat={chat}
        />
      </div>
    </div>
  )
}

function PipelineEditor({ chat, pipeline }: { chat: Chat; pipeline: PipelineTemplate }) {
  const templates = [...chat.builtins, ...chat.templates]
  const patch = (changes: Partial<PipelineTemplate>) =>
    chat.change({ pipeline: { ...pipeline, ...changes } })
  const nodes = pipeline.nodes
  function move(i: number, delta: number) {
    const next = [...nodes]
    next.splice(i + delta, 0, ...next.splice(i, 1))
    patch({ nodes: next })
  }
  const custom = chat.templates.some((t) => t.id === pipeline.id)
  const createNode = () => ({
    ...laneOf(chat.current),
    webSearch: undefined,
    name: '新角色',
    systemPrompt: '',
  })
  return (
    <div className="stack collaboration">
      <div className="spread wrap">
        <strong>协作模板</strong>
        <OpticalButton
          variant="tint"
          disabled={chat.busy}
          onClick={() => patch({ id: uuid(), name: '自定义流水线', nodes: [createNode()] })}
        >
          <Plus size={15} />
          新建模板
        </OpticalButton>
      </div>
      <div className="template-options">
        {templates.map((t) => (
          <button
            key={t.id}
            type="button"
            disabled={chat.busy}
            aria-pressed={pipeline.id === t.id}
            onClick={() => patch(t)}
          >
            <strong>{t.name}</strong>
            <small>{t.nodes.map((n) => n.name).join(' → ')}</small>
          </button>
        ))}
      </div>
      <label className="field">
        模板名称
        <input
          className="input"
          disabled={chat.busy}
          maxLength={80}
          value={pipeline.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      <div className="spread wrap">
        <OpticalButton
          variant="primary"
          disabled={chat.busy}
          onClick={() => chat.saveTemplate(pipeline)}
        >
          <Save size={15} />
          保存模板
        </OpticalButton>
        {custom && (
          <OpticalButton
            variant="ghost"
            disabled={chat.busy}
            onClick={() => {
              if (chat.saveTemplates(chat.templates.filter((t) => t.id !== pipeline.id)))
                patch(chat.builtins[0]!)
            }}
          >
            删除模板
          </OpticalButton>
        )}
      </div>
      <small>{nodes.length} 步顺序执行，每一步会收到上一阶段的输出。实时模式按步骤分别计费。</small>
      {nodes.map((node, i) => {
        const update = (values: Partial<typeof node>) =>
          patch({ nodes: nodes.map((n, index) => (i === index ? { ...n, ...values } : n)) })
        return (
          <section className="settings-sheet" key={i}>
            <div className="spread">
              <strong>步骤 {i + 1}</strong>
              <div className="row">
                <OpticalButton
                  iconOnly
                  variant="ghost"
                  aria-label={'上移步骤 ' + (i + 1)}
                  disabled={chat.busy || !i}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={15} />
                </OpticalButton>
                <OpticalButton
                  iconOnly
                  variant="ghost"
                  aria-label={'下移步骤 ' + (i + 1)}
                  disabled={chat.busy || i === nodes.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={15} />
                </OpticalButton>
                <OpticalButton
                  iconOnly
                  variant="ghost"
                  aria-label={'删除步骤 ' + (i + 1)}
                  disabled={chat.busy || nodes.length === 1}
                  onClick={() => patch({ nodes: nodes.filter((_, index) => i !== index) })}
                >
                  <Trash2 size={15} />
                </OpticalButton>
              </div>
            </div>
            <label className="field">
              角色名称
              <input
                className="input"
                disabled={chat.busy}
                value={node.name}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label className="field">
              角色系统提示词
              <textarea
                className="input"
                rows={3}
                disabled={chat.busy}
                value={node.systemPrompt}
                onChange={(e) => update({ systemPrompt: e.target.value })}
              />
            </label>
            <LanePanel
              lane={laneOf(node)}
              prefix={'步骤 ' + (i + 1) + ' '}
              update={(values, level) => chat.configure(i, values, level)}
              chat={chat}
            />
          </section>
        )
      })}
      <OpticalButton
        variant="tint"
        disabled={chat.busy}
        onClick={() => patch({ nodes: [...nodes, createNode()] })}
      >
        <Plus size={16} />
        添加步骤
      </OpticalButton>
    </div>
  )
}
