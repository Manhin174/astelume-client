import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowDown,
  Check,
  ChevronDown,
  Columns3,
  Plus,
  Scale,
  Square,
  Trophy,
  X,
} from 'lucide-react'
import { channelOf, laneOf, replyRate, type ChatMessage } from '@astelume/core-sdk'
import { OpticalButton } from '@astelume/ui-kit'
import { Answer, useElapsed, type AnswerProps } from './Message'
import { ModelPicker, money } from './ModelStudio'
import type { Chat } from './useConversations'
import './arena.css'

const letter = (index: number) => String.fromCharCode(65 + index)
const active = (m: ChatMessage) => m.state === 'streaming' || m.state === 'queued'
const finished = (m: ChatMessage) => m.state === 'complete' && !!m.content.trim()

/** Compact access to the same lanes as the full collaboration inspector. */
export function ArenaRoster({
  chat,
  exit,
  inspecting,
  jump,
}: {
  chat: Chat
  exit: () => void
  inspecting: boolean
  jump?: () => void
}) {
  // The first import may finish after the stream. Keep the roster collapsed
  // over an existing comparison, just like a roster mounted before sending.
  const [open, setOpen] = useState(
    () =>
      !inspecting &&
      !chat.busy &&
      chat.lanes.length <= 3 &&
      !chat.current.messages.some((message) => message.comparisonId),
  )
  const id = useId()
  useEffect(() => {
    if (chat.busy || inspecting) setOpen(false)
  }, [chat.busy, inspecting])
  return (
    <>
      <div className="arena-controls">
        {jump && (
          <OpticalButton
            className="arena-jump"
            variant="ghost"
            iconOnly
            aria-label="滚动到底部"
            onClick={jump}
          >
            <ArrowDown size={16} />
          </OpticalButton>
        )}
        {chat.busy ? (
          <OpticalButton variant="tint" onClick={chat.stop}>
            <Square size={13} fill="currentColor" />
            全部停止
          </OpticalButton>
        ) : (
          <>
            <button
              type="button"
              className="arena-trigger"
              aria-controls={id}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              <Columns3 size={15} />
              {chat.lanes.length} 路竞技
              <ChevronDown size={13} />
            </button>
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label="退出竞技"
              title="退出竞技"
              onClick={exit}
            >
              <X size={16} />
            </OpticalButton>
          </>
        )}
      </div>
      <div
        className="arena-roster"
        role="group"
        aria-label="并行竞技模型与分组"
        hidden={!open || chat.busy}
        id={id}
      >
        {open &&
          !chat.busy &&
          chat.lanes.map((lane, index) => (
            <div key={index} className="arena-route" data-lane={index}>
              <b>{letter(index)}</b>
              <ModelPicker
                chat={chat}
                lane={lane}
                prefix={'候选 ' + letter(index) + ' '}
                onPick={(next, level) => chat.configure(index, next, level)}
              />
              {index >= 2 && (
                <OpticalButton
                  variant="ghost"
                  iconOnly
                  aria-label={'移除候选 ' + letter(index)}
                  onClick={() => chat.resizeArena(index)}
                >
                  <X size={15} />
                </OpticalButton>
              )}
            </div>
          ))}
        {chat.lanes.length === 2 && (
          <OpticalButton variant="tint" onClick={() => chat.resizeArena()}>
            <Plus size={15} />
            添加第三路
          </OpticalButton>
        )}
        <small className="subtle">
          {chat.current.source === 'demo' ? '本地演示 · 指标仅供体验' : '同一问题，逐路计费'}
        </small>
      </div>
    </>
  )
}

function LaneHeading({
  message: m,
  chat,
  classic,
}: {
  message: ChatMessage
  chat: Chat
  classic: boolean
}) {
  const elapsed = useElapsed(m)
  const speed = replyRate(m, elapsed)
  const cost = chat.price(m)
  const lane = channelOf(m)
  const thread = chat.active.current.get(chat.current.id)
  const running = active(m)
  const canWin =
    finished(m) &&
    !chat.conflict &&
    !chat.switching &&
    (!thread || (thread.adopt && thread.targets.includes(m.id)))
  const state = running
    ? m.state === 'queued'
      ? '排队'
      : m.content
        ? '生成中'
        : '等待首字'
    : m.state === 'stopped'
      ? '已停止'
      : finished(m)
        ? '完成'
        : '未完成'
  return (
    <header className="arena-heading usage">
      <div className="arena-identity">
        <b>{letter(lane)}</b>
        <span className="mono" data-tooltip={[m.model, m.route?.group].filter(Boolean).join(' · ')}>
          {m.model}
          <small>
            {m.route?.group === 'auto' ? '自动优选' : m.route?.group}
            {m.usage && (
              <>
                {' '}
                · {m.usageEstimated && '≈ '}入 {m.usage.inputTokens ?? '—'} · 出{' '}
                {m.usage.outputTokens ?? '—'}
              </>
            )}
          </small>
        </span>
        <small data-state={m.state}>{state}</small>
      </div>
      <dl className="arena-badges">
        <div>
          <dt data-tooltip="从开始请求到首段正文，包含思考时间">TTFT</dt>
          <dd>{m.ttftMs === undefined ? '—' : m.ttftMs + ' ms'}</dd>
        </div>
        <div>
          <dt>生成速率</dt>
          <dd>{speed ? (m.usageEstimated ? '≈ ' : '') + speed + ' tok/s' : '—'}</dd>
        </div>
        <div>
          <dt>总耗时</dt>
          <dd>{elapsed === undefined ? '—' : (elapsed / 1000).toFixed(2) + ' s'}</dd>
        </div>
        <div>
          <dt
            data-tooltip={
              cost?.minimum
                ? '自动优选，按最低已知分组报价估算'
                : m.usageEstimated
                  ? '按文本估算，网关用量返回后校正'
                  : '依据分组、缓存和用量估算'
            }
          >
            预估费用
          </dt>
          <dd>
            {cost ? money(cost.total, cost.currency) + (cost.minimum ? ' 起' : '') : '待确认'}
          </dd>
        </div>
      </dl>
      {running ? (
        <OpticalButton
          variant="secondary"
          onClick={() => (thread?.stopLane ? thread.stopLane(m.id) : chat.stop())}
        >
          <Square size={12} fill="currentColor" />
          停止候选 {letter(lane)}
        </OpticalButton>
      ) : (
        finished(m) && (
          <OpticalButton
            variant="tint"
            disabled={!canWin}
            aria-label={classic ? '采纳此路' : '设为胜出并继续主对话'}
            title={thread && canWin ? '停止其余通道并保留已生成的内容' : undefined}
            onClick={() => chat.adopt(m)}
          >
            <Trophy size={15} />
            {classic ? (
              '采纳此路'
            ) : (
              <span>
                设为胜出<span>并继续主对话</span>
              </span>
            )}
          </OpticalButton>
        )
      )}
    </header>
  )
}

const narrowQuery = '(max-width: 767px)'
function subscribe(update: () => void) {
  const media = window.matchMedia?.(narrowQuery)
  media?.addEventListener?.('change', update)
  return () => media?.removeEventListener?.('change', update)
}
interface Props {
  chat: Chat
  group: ChatMessage[]
  row: (m: ChatMessage) => AnswerProps
  target?: string
}

function Candidates({ chat, group, row, target }: Props) {
  const narrow = useSyncExternalStore(subscribe, () => !!window.matchMedia?.(narrowQuery).matches)
  const [picked, pick] = useState<{ id: string; target?: string }>()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  const selected = picked?.target === target && picked ? picked.id : target
  const current = Math.max(
    0,
    group.findIndex((m) => m.id === selected),
  )
  function select(i: number) {
    pick({ id: group[i]!.id, target })
    // A shorter candidate must not inherit a long peer's scroll offset.
    const turn = buttons.current[i]?.closest('.arena-turn')
    const canvas = turn?.closest('.chat-canvas')
    if (turn && canvas && turn.getBoundingClientRect().top < canvas.getBoundingClientRect().top)
      turn.scrollIntoView({ block: 'start', behavior: 'instant' })
  }
  return (
    <>
      {narrow && (
        <div className="arena-tabs" role="tablist" aria-label="切换竞技候选">
          {group.map((m, i) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              ref={(b) => {
                buttons.current[i] = b
              }}
              data-lane={channelOf(m)}
              id={id + '-tab-' + i}
              aria-controls={id + '-lane-' + i}
              aria-selected={i === current}
              tabIndex={i === current ? 0 : -1}
              onClick={() => select(i)}
              onKeyDown={(event) => {
                const n = group.length
                const key = event.key
                const next =
                  key === 'ArrowRight'
                    ? (i + 1) % n
                    : key === 'ArrowLeft'
                      ? (i + n - 1) % n
                      : key === 'Home'
                        ? 0
                        : key === 'End'
                          ? n - 1
                          : undefined
                if (next === undefined) return
                event.preventDefault()
                buttons.current[next]?.focus({ preventScroll: true })
                select(next)
              }}
            >
              <b>{letter(channelOf(m))}</b>
              <span>{m.model}</span>
              {active(m) && <i className="work-dot pulsing" />}
            </button>
          ))}
        </div>
      )}
      <div className="compared" data-count={group.length}>
        {group.map((m, i) => (
          <div
            key={m.id}
            className="arena-lane"
            data-lane={channelOf(m)}
            id={id + '-lane-' + i}
            hidden={narrow && i !== current}
            role={narrow ? 'tabpanel' : 'region'}
            aria-label={narrow ? undefined : '候选 ' + letter(channelOf(m)) + ' · ' + m.model}
            aria-labelledby={narrow ? id + '-tab-' + i : undefined}
          >
            <Answer
              {...row(m)}
              heading={<LaneHeading message={m} chat={chat} classic={group.length === 4} />}
            />
          </div>
        ))}
      </div>
    </>
  )
}

export default function ArenaTurn({ chat, group, row, target }: Props) {
  const lanes = group.filter((m) => !m.judge)
  const judge = group.find((m) => m.judge)
  const complete = lanes.filter(finished).length
  const winner = group.find((m) => m.adopted)
  const rest = group.filter((m) => m !== winner)
  const [expanded, expand] = useState<{ winner: string; open: boolean }>()
  const showReferences =
    rest.some((m) => m.id === target || active(m)) ||
    (expanded && expanded.winner === winner?.id
      ? expanded.open
      : lanes.length === 4 && !!winner?.judge)
  const turn = group[0]!.comparisonId!
  const judgeRow = judge && judge !== winner && (
    <div className="arena-judge">
      <Answer {...row(judge)} />
      {finished(judge) && (
        <OpticalButton variant="tint" disabled={chat.busy} onClick={() => chat.adopt(judge)}>
          <Check size={15} />
          采纳裁判
        </OpticalButton>
      )}
    </div>
  )
  const council = complete >= 2 && !lanes.some(active) && (
    <div className="council">
      <span className="row">
        <Scale size={16} />
        裁判
      </span>
      <ModelPicker
        chat={chat}
        prefix="汇总裁判"
        lane={chat.current.judge ?? laneOf(chat.current)}
        onPick={(lane, level) => chat.configure('judge', lane, level)}
      />
      <OpticalButton variant="tint" disabled={chat.busy} onClick={() => chat.judge(turn)}>
        {judge ? '重新汇总' : '裁判汇总'} · {complete} 路
      </OpticalButton>
    </div>
  )
  return (
    <section className="arena-turn" data-arena-id={turn} aria-label="多模型回答对比">
      {winner ? (
        <>
          <Answer {...row(winner)} />
          {!!rest.length && (
            <details
              key={winner.id}
              className="arena-references"
              open={showReferences}
              onToggle={(e) => expand({ winner: winner.id, open: e.currentTarget.open })}
            >
              <summary>
                <Columns3 size={15} />
                其他回答 · {rest.length} 条参考
                <ChevronDown size={15} />
              </summary>
              {showReferences &&
                rest
                  .filter((m) => !m.judge)
                  .map((m) => (
                    <div key={m.id} className="arena-reference">
                      <Answer {...row(m)} />
                      {finished(m) && (
                        <OpticalButton
                          variant="tint"
                          disabled={chat.busy}
                          onClick={() => chat.adopt(m)}
                        >
                          {lanes.length === 4 ? '采纳此路' : '改设此路胜出'}
                        </OpticalButton>
                      )}
                    </div>
                  ))}
              {showReferences && council}
              {showReferences && judgeRow}
            </details>
          )}
        </>
      ) : (
        <>
          <Candidates chat={chat} group={lanes} row={row} target={target} />
          {council}
          {judgeRow}
        </>
      )}
    </section>
  )
}
