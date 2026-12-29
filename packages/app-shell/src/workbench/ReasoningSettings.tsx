import { useState } from 'react'
import { ChevronDown, Clock3, Plus, X } from 'lucide-react'
import {
  availableLevels,
  levelIntent,
  reasoningLevels,
  reasoningValue,
  safeReasoningWord,
  standardLevels,
  type LaneSettings,
  type ReasoningPreset,
  type ReasoningIntent,
} from '@astelume/core-sdk'
import {
  OpticalButton,
  OpticalCheckbox,
  ReasoningScrubber,
  reasoningLevelName,
  Switch,
} from '@astelume/ui-kit'
import { useShell } from '../context'
import { useAppearanceSettings } from '../appearance'
import type { Chat } from './useConversations'
import './reasoning-settings.css'

type Props = {
  chat: Chat
  lane: LaneSettings
  prefix: string
  update: (patch: Partial<LaneSettings>) => void
  close?: () => void
  onDraggingChange?: (dragging: boolean) => void
}

function Budget({
  tokens,
  max,
  disabled,
  change,
}: {
  tokens: number
  max: number
  disabled: boolean
  change: (intent: ReasoningIntent) => void
}) {
  const [draft, setDraft] = useState<string>()
  const value = draft ?? String(tokens)
  const valid = Number.isSafeInteger(Number(value)) && Number(value) >= 1024 && Number(value) <= max
  return (
    <label className="field">
      思考预算 · Tokens
      <input
        type="number"
        className="input mono"
        inputMode="numeric"
        min={1024}
        max={max}
        step={1}
        disabled={disabled}
        aria-invalid={!valid}
        value={value}
        onChange={(e) => {
          const input = e.currentTarget
          setDraft(input.value)
          if (input.validity.valid && Number.isSafeInteger(input.valueAsNumber))
            change({ mode: 'budget', tokens: input.valueAsNumber })
        }}
        onBlur={() => setDraft(undefined)}
      />
      {!valid && (
        <small role="alert">
          请输入 1024–{max} 的整数，当前仍为 {tokens}。
        </small>
      )}
      <small className="subtle">为正文保留至少 2,048 Tokens</small>
    </label>
  )
}

export default function ReasoningSettings({
  chat,
  lane,
  prefix,
  update,
  close,
  onDraggingChange,
}: Props) {
  const { appearance, update: updateAppearance } = useAppearanceSettings()
  const { gateway, notify } = useShell()
  const cap = chat.capability(lane)
  const standard = standardLevels(cap)
  const pref = chat.reasoningPreset(lane.model)
  const levels = availableLevels(cap, pref)
  const disabled = chat.busy || chat.conflict || !cap.supported || !lane.model
  const [expanded, expand] = useState(true)
  const [word, setWord] = useState('')
  const [error, setError] = useState('')
  const intent = lane.reasoning
  const budget = intent.mode === 'budget'
  const value = reasoningValue(intent)
  const change = (reasoning: ReasoningIntent) => update({ reasoning })
  const select = (next: string) => change(levelIntent(cap, next, pref))
  const save = (next: Partial<ReasoningPreset>) => chat.setPreset(lane, { ...pref, ...next })
  const toggle = (level: string, checked: boolean) => {
    const enabled = checked ? [...pref.enabled, level] : pref.enabled.filter((v) => v !== level)
    if (enabled.length) save({ enabled })
  }
  function add() {
    if (!safeReasoningWord(word) || gateway.containsSecret(word)) {
      setError(
        '请输入 1–32 位字母开头的扩展词，可含数字、点、短横线和下划线。不能含密钥或使用保留词。',
      )
      return
    }
    if ([...reasoningLevels, ...pref.custom].some((v) => v.toLowerCase() === word.toLowerCase())) {
      setError('已有此档位，请在列表中勾选。')
      return
    }
    if (save({ custom: [...pref.custom, word], enabled: [...pref.enabled, word] })) {
      setError('')
      setWord('')
    }
  }
  return (
    <div className="reasoning-settings">
      <ReasoningScrubber
        label={prefix + '推理等级'}
        value={value}
        formatLevel={budget ? () => '手动预算 · ' + intent.tokens : undefined}
        disabled={disabled || budget}
        levels={budget ? ['budget'] : levels}
        onChange={select}
        nebula={appearance.reasoningNebula}
        extension={(level) => !budget && !standard.includes(level)}
        onDraggingChange={onDraggingChange}
      />
      {close && (
        <div className="rs-option">
          <span>
            星云紫光{' '}
            <small className="subtle">
              {appearance.reasoningNebula ? '动态光谱' : '跟随主题强调色'}
            </small>
          </span>
          <Switch
            label="星云紫光"
            checked={appearance.reasoningNebula}
            onChange={(reasoningNebula) => {
              if (!updateAppearance({ reasoningNebula }))
                notify('无法持久保存偏好，当前窗口仍可使用')
            }}
          />
        </div>
      )}
      {cap.customField && (
        <div className="rs-option">
          解锁网关扩展
          <Switch
            label={prefix + '解锁网关扩展'}
            checked={pref.unlocked}
            disabled={disabled}
            onChange={(unlocked) => {
              expand(true)
              save({ unlocked, enabled: pref.enabled.length ? pref.enabled : standard })
            }}
          />
        </div>
      )}
      {cap.customField && pref.unlocked && (
        <div className="rs-levels">
          <button
            type="button"
            className="rs-option"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            档位勾选 · {levels.length}
            <ChevronDown size={16} />
          </button>
          {expanded && (
            <>
              <p className="subtle">仅对当前网关和模型生效。至少保留一档，扩展档位需网关支持。</p>
              <div className="rs-checks" role="group" aria-label={prefix + '档位勾选'}>
                {[...reasoningLevels, ...pref.custom].map((name) => {
                  const custom = pref.custom.includes(name)
                  const checked = pref.enabled.includes(name)
                  return (
                    <div key={name} className={custom ? 'rs-custom' : undefined}>
                      <OpticalCheckbox
                        disabled={disabled || (checked && levels.length === 1)}
                        checked={checked}
                        onChange={(active) => toggle(name, active)}
                      >
                        <span>
                          {reasoningLevelName(name)}
                          {!standard.includes(name) && <small>网关扩展</small>}
                        </span>
                      </OpticalCheckbox>
                      {custom && (
                        <OpticalButton
                          iconOnly
                          variant="ghost"
                          aria-label={'移除扩展词 ' + name}
                          disabled={disabled}
                          onClick={() => {
                            const enabled = pref.enabled.filter((v) => v !== name)
                            save({
                              custom: pref.custom.filter((v) => v !== name),
                              enabled: enabled.length ? enabled : ['default'],
                            })
                          }}
                        >
                          <X size={15} />
                        </OpticalButton>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="rs-add">
                <input
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="input mono"
                  placeholder="扩展词，如 none"
                  aria-label={prefix + '自定义网关扩展词'}
                  value={word}
                  disabled={disabled}
                  onChange={(e) => {
                    setWord(e.target.value)
                    setError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      add()
                    }
                  }}
                />
                <OpticalButton
                  variant="tint"
                  disabled={disabled || !word}
                  onClick={add}
                  aria-label="添加扩展词"
                >
                  <Plus size={15} />
                  添加
                </OpticalButton>
              </div>
              {error && <small role="alert">{error}</small>}
            </>
          )}
        </div>
      )}
      {cap.budget && (
        <details className="rs-budget" open={budget || undefined}>
          <summary>手动 Token 预算{budget && ' · ' + intent.tokens}</summary>
          <div className="rs-option">
            使用 budget_tokens
            <Switch
              label={prefix + '手动预算'}
              disabled={disabled}
              checked={budget}
              onChange={(enabled) =>
                enabled
                  ? change({ mode: 'budget', tokens: Math.min(2048, cap.maxBudget) })
                  : select('default')
              }
            />
          </div>
          {budget && (
            <Budget
              tokens={intent.tokens}
              max={cap.maxBudget}
              disabled={disabled}
              change={change}
            />
          )}
        </details>
      )}
      {close &&
        chat.mode === 'single' &&
        chat.capability({ ...lane, protocol: 'openai-responses' }).persistent && (
          <button
            type="button"
            className="rs-persistent"
            disabled={disabled || !lane.group}
            onClick={() => {
              if (lane.protocol !== 'openai-responses') update({ protocol: 'openai-responses' })
              chat.setPersistentFor(chat.current.id)
              close()
            }}
          >
            <Clock3 size={16} />
            异步持续思考 · Persistent
          </button>
        )}
    </div>
  )
}
