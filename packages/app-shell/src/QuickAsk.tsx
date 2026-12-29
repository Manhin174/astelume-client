import '@astelume/ui-kit/tokens.css'
import './quick.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Copy, ExternalLink, Square } from 'lucide-react'
import { QuickMarkdown } from './QuickMarkdown'
import { availableLevels, levelIntent, reasoningValue, standardLevels } from '@astelume/core-sdk'
import { useReasoningPreferences } from './reasoningPreferences'
import {
  OpticalSelect,
  ReasoningScrubber,
  reasoningLevelName,
  OpticalTooltip,
  AstelumePrismLogo,
  LiquidGlassSurface,
  OpticalButton,
} from '@astelume/ui-kit'
import { quickBridge, type QuickPrompt } from '@astelume/platform-bridge/quick'
import { readPreference, useAppearance } from './appearance'

import { quickTargets, quickCapability, type QuickTarget as Target } from './quickModels'
export function QuickAsk({ bridge = quickBridge }: { bridge?: typeof quickBridge }) {
  const { appearance } = useAppearance()
  const input = useRef<HTMLTextAreaElement>(null)
  const running = useRef<QuickPrompt | null>(null)
  const [choices, setChoices] = useState<Target[]>([])
  const [model, select] = useState('')
  const target = choices.find((t) => t.model === model) ?? choices[0]
  const cap = quickCapability(target)
  const { refresh, preset, restore, remember } = useReasoningPreferences(target?.gateway ?? 'demo')
  const config = preset(model)
  const intent = restore(model, cap)
  const effort = intent.mode === 'budget' ? 'budget:' + intent.tokens : reasoningValue(intent)
  const levels = availableLevels(cap, config)
  if (cap.budget && (!cap.adaptive || intent.mode === 'budget')) {
    const budgets = new Set([1024, 3072, 6144])
    if (intent.mode === 'budget') budgets.add(intent.tokens)
    for (const tokens of [...budgets].sort((a, b) => a - b)) {
      if (tokens <= cap.maxBudget) levels.push('budget:' + tokens)
    }
  }
  const response = useRef<HTMLElement>(null)
  const stick = useRef(true)
  const [draft, setDraft] = useState('')
  const [prompt, setPrompt] = useState<QuickPrompt>()
  const [answer, setAnswer] = useState('')
  const [copyStatus, report] = useState('')
  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(answer)
      report('已复制全部回答')
    } catch {
      report('复制失败，请手动复制')
    }
  }
  const [reasoning, setReasoning] = useState('')
  const [state, setState] = useState<
    'ready' | 'pending' | 'done' | 'stopped' | 'saving' | 'saved' | 'error'
  >('ready')
  const [error, setError] = useState('')
  const statusRequest = useRef(0)
  const [syncing, setSyncing] = useState(true)
  const focus = useCallback(() => {
    if (running.current) return
    const revision = ++statusRequest.current
    setSyncing(true)
    input.current?.focus()
    void bridge
      .status()
      .then(({ gateway }) => {
        if (revision !== statusRequest.current) return
        const targets = quickTargets(
          readPreference('astelume.demo.enabled', false) ? null : gateway,
        )
        setChoices(targets)
        select(targets[0]?.model ?? '')
        refresh()
      })
      .catch(() => {
        if (revision !== statusRequest.current) return
        setChoices([])
        setError('请先在主窗口检查网关设置')
      })
      .finally(() => {
        if (revision === statusRequest.current) setSyncing(false)
      })
  }, [bridge, refresh])
  useEffect(() => {
    focus()
    window.addEventListener('focus', focus)
    return () => {
      statusRequest.current++
      window.removeEventListener('focus', focus)
    }
  }, [focus])
  useEffect(() => {
    const view = response.current
    if (view && stick.current) view.scrollTop = view.scrollHeight
  }, [answer, reasoning, state])
  function stop() {
    const active = running.current
    if (!active) return
    running.current = null
    setState('stopped')
    if (active.gateway) void bridge.cancel(active.id).catch(() => setError('无法确认网关停止状态'))
  }
  async function send() {
    if (!draft.trim() || !target || running.current || syncing || state === 'saving') return
    const { gateway, model, protocol } = target
    const next = {
      gateway,
      model,
      protocol,
      reasoning: intent,
      question: draft.trim(),
      id: crypto.randomUUID(),
    }
    stick.current = true
    running.current = next
    setPrompt(next)
    setAnswer('')
    report('')
    setReasoning('')
    setError('')
    setDraft('')
    setState('pending')
    let complete = false
    let failed = false
    try {
      if (next.gateway) {
        await bridge.stream(next, (event) => {
          if (running.current !== next) return
          if (event.type === 'reasoning') setReasoning((v) => v + event.text)
          if (event.type === 'text') setAnswer((v) => v + event.text)
          if (event.type === 'done') complete = true
          if (event.type === 'error') failed = true
        })
      } else {
        setReasoning('本地演示，不发出网络请求。')
        for (const text of ['已收到你的问题。', '这是本地生成的示例。', '转入主窗口可继续对话。']) {
          await new Promise((resolve) => setTimeout(resolve, 240))
          if (running.current !== next) return
          setAnswer((v) => v + text)
        }
        complete = true
      }
      if (!complete || failed) throw new Error()
      if (running.current === next) setState('done')
    } catch {
      if (running.current === next) {
        setError('本次提问未完成，请检查主窗口中的模型和连接。')
        setState('error')
        setDraft(next.question)
      }
    } finally {
      if (running.current === next) running.current = null
    }
  }
  async function transfer() {
    if (!prompt || !(state === 'done' || state === 'stopped')) return
    setState('saving')
    try {
      await bridge.transfer(prompt, answer, reasoning, state === 'stopped')
      setState('saved')
    } catch {
      setState(state)
      setError('请检查主窗口历史和网关后再试')
    }
  }
  return (
    <main className="quick-root">
      <LiquidGlassSurface className="quick-card">
        <header>
          <AstelumePrismLogo size={32} />
          <h1>快速提问</h1>
          <small>
            {target?.gateway ? '实时请求 · 按用量计费' : target ? '本地演示' : '请在主窗口选择模型'}
          </small>
        </header>
        <section
          ref={response}
          onScroll={(e) => {
            const v = e.currentTarget
            stick.current = v.scrollHeight - v.scrollTop - v.clientHeight < 48
          }}
          aria-label="快速回答"
        >
          {!prompt && !error && (
            <div className="quick-empty">
              <AstelumePrismLogo size={44} />
              <p>随时提问，随时回到工作台。</p>
            </div>
          )}
          {prompt && <p className="quick-question">{prompt.question}</p>}
          {reasoning && (
            <details>
              <summary>推理过程 · Thinking</summary>
              <p>{reasoning}</p>
            </details>
          )}
          <div aria-live="polite">
            <QuickMarkdown text={answer} />
          </div>
          {answer && state !== 'pending' && (
            <OpticalButton variant="ghost" onClick={copyAnswer}>
              <Copy size={15} />
              {copyStatus || '复制全部回答'}
            </OpticalButton>
          )}
          {state === 'stopped' && <small>已停止生成</small>}
          {error && <p role="alert">{error}</p>}
        </section>
        <textarea
          ref={input}
          placeholder="输入问题…"
          aria-label="消息输入框"
          rows={2}
          maxLength={16000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <ReasoningScrubber
          compact
          nebula={appearance.reasoningNebula}
          levels={levels}
          value={effort}
          extension={(level) =>
            !standardLevels(cap).includes(level) && !level.startsWith('budget:')
          }
          formatLevel={(value) =>
            value.startsWith('budget:') ? '预算 ' + value.slice(7) : reasoningLevelName(value)
          }
          disabled={syncing || !target || state === 'pending'}
          onChange={(value) => {
            const next = value.startsWith('budget:')
              ? { mode: 'budget' as const, tokens: Number(value.slice(7)) }
              : levelIntent(cap, value, config)
            if (!remember(model, next)) setError('未能保存推理等级，请检查本地存储')
          }}
        />
        <footer>
          <div className="quick-controls">
            <OpticalSelect
              label="快速切换模型"
              value={target?.model ?? ''}
              disabled={!choices.length || state === 'pending'}
              onChange={select}
              options={choices.map((t) => ({
                value: t.model,
                label: (t.starred ? '星标 · ' : '') + t.model,
              }))}
            />
          </div>
          {prompt && state !== 'pending' && state !== 'error' && (
            <OpticalButton
              variant="ghost"
              onClick={() => void transfer()}
              aria-label={state === 'saved' ? '已转入主窗口' : '转入主窗口继续'}
              className="quick-transfer"
              disabled={state === 'saving' || state === 'saved'}
            >
              <ExternalLink size={16} />
              <span>{state === 'saved' ? '已转入主窗口' : '转入主窗口继续'}</span>
            </OpticalButton>
          )}
          {state === 'pending' ? (
            <OpticalButton iconOnly onClick={stop} aria-label="停止生成">
              <Square size={16} />
            </OpticalButton>
          ) : (
            <OpticalButton
              iconOnly
              variant="primary"
              onClick={() => void send()}
              disabled={!target || syncing || !draft.trim() || state === 'saving'}
              aria-label="发送消息"
            >
              <ArrowUp size={18} />
            </OpticalButton>
          )}
        </footer>
      </LiquidGlassSurface>
      <OpticalTooltip />
    </main>
  )
}
