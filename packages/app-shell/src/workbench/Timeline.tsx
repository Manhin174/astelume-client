import { lazy, useEffect, useState } from 'react'
import { BrainCircuit, ChevronDown, GitCompareArrows, Wrench, ListChecks } from 'lucide-react'
import type { ChatMessage, ExecutionStep } from '@astelume/core-sdk'
import { OptionalPanel } from '../OptionalPanel'
import './timeline.css'

const DiffBody = lazy(() => import('./MarkdownBody').then((m) => ({ default: m.DiffBody })))
const labels = {
  running: '执行中',
  complete: '已完成',
  failed: '未执行或失败',
  stopped: '已停止',
  observed: '仅记录',
}
const duration = (ms: number) =>
  ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'

// Stored step text deliberately remains readable in older clients and exports.
// Outcome comes only from the executor, never from an argument containing a label.
export function stepPreview(step: ExecutionStep) {
  const text = step.content
  if (!step.state || !text.startsWith('参数\n')) return { input: text }
  const split = /\n\n(?:结果|未执行或失败) · \d+ ms\n/.exec(text)
  return split
    ? { input: text.slice(3, split.index), output: text.slice(split.index + split[0].length) }
    : { input: text.slice(3) }
}
function Step({
  step,
  index,
  message,
  elapsed,
}: {
  step: ExecutionStep
  index: number
  message: ChatMessage
  elapsed?: number
}) {
  const state =
    step.state === 'running' && message.state !== 'streaming'
      ? message.state === 'error'
        ? 'failed'
        : 'stopped'
      : (step.state ?? 'observed')
  const ms =
    state === 'running' && elapsed != null && step.startedMs != null
      ? Math.max(0, elapsed - step.startedMs)
      : step.elapsedMs
  const { input, output } = stepPreview(step)
  const diff = step.kind === 'diff'
  return (
    <details className="reasoning execution-step">
      <summary>
        <span className="step-number mono">{String(index + 1).padStart(2, '0')}</span>
        {diff ? <GitCompareArrows size={15} /> : <Wrench size={15} />}
        <strong>{diff ? 'Diff' : '工具调用 · ' + step.title}</strong>
        <span className="step-status" data-state={state}>
          {labels[state]}
        </span>
        <span className="mono">{ms == null ? '耗时未知' : duration(ms)}</span>
        <ChevronDown size={15} />
      </summary>
      {diff ? (
        <OptionalPanel fallback={<pre>{input}</pre>} unavailable={<pre>{input}</pre>}>
          <DiffBody code={input} />
        </OptionalPanel>
      ) : (
        <div className="step-preview">
          <small>输入参数</small>
          <pre>{input || '暂无参数'}</pre>
          <small>输出预览</small>
          <pre>{output ?? (state === 'running' ? '等待工具返回…' : '未收到工具输出')}</pre>
        </div>
      )}
    </details>
  )
}

export default function Timeline({ message: m }: { message: ChatMessage }) {
  const [now, tick] = useState(Date.now)
  const active = m.state === 'streaming'
  const thinking = active && !m.content && !m.steps?.length
  const running = active && (thinking || m.steps?.some((s) => s.state === 'running'))
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => tick(Date.now()), 200)
    return () => window.clearInterval(id)
  }, [running])
  const elapsed = active ? Math.max(0, now - Date.parse(m.createdAt)) : m.elapsedMs
  const ms = thinking ? elapsed : m.thinkingMs
  const thought = m.reasoningContent && (
    <details className="reasoning execution-thought" data-thinking={thinking}>
      <summary>
        <BrainCircuit size={16} />
        <span>推理过程 · Thinking</span>
        {ms != null && (
          <span className="mono">
            {thinking ? '思考中 ' : '已思考 '}
            {duration(ms)}
          </span>
        )}
        <ChevronDown size={15} />
      </summary>
      <p>{m.reasoningContent}</p>
    </details>
  )
  if (!m.steps?.length) return <div className="execution-timeline">{thought}</div>
  return (
    <details className="execution-timeline" open>
      <summary>
        <ListChecks size={16} />
        执行时间线
        <small>
          {m.steps.length} 步{elapsed != null && ' · ' + duration(elapsed)}
        </small>
        <ChevronDown size={15} />
      </summary>
      {thought}
      {m.steps.map((s, i) => (
        <Step key={s.key ?? i} step={s} index={i} message={m} elapsed={elapsed} />
      ))}
    </details>
  )
}
