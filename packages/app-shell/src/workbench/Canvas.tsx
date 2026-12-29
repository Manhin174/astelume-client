import { useEffect, useMemo, useRef, useState } from 'react'
import { laneOf, redactPrivate, type Reply } from '@astelume/core-sdk'
import { OpticalButton } from '@astelume/ui-kit'
import { Check, Undo2, Sparkles } from 'lucide-react'
import { useShell } from '../context'
import type { Chat } from './useConversations'
import { artifacts, type Artifact } from './artifacts'
import { applyCanvas, lineDiff, replacement } from './canvasModel'
import { planFor, oneShot } from './oneShot'
import { inspect, type Review } from './review'
import './canvas.css'

export type EditState = {
  draft: string
  proposed?: string
  generated?: Reply
  pending?: { answerId: string; start: number; end: number }
  responseId?: string
}
const instructions = ['更简洁', '添加注释', '翻译为英文', '修复错误']
export function Diff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => lineDiff(before, after), [before, after])
  const [limit, show] = useState(800)
  return (
    <div className="canvas-diff" role="region" aria-label="逐行差异" tabIndex={0}>
      {rows.slice(0, limit).map(({ before, after, kind, text }, i) => (
        <div key={i} data-change={kind}>
          <span>{before}</span>
          <span>{after}</span>
          <b>{kind}</b>
          <code>{text}</code>
        </div>
      ))}
      {rows.length > limit && (
        <OpticalButton onClick={() => show(limit + 800)}>继续查看差异</OpticalButton>
      )}
    </div>
  )
}
export default function Canvas({
  chat,
  item,
  state,
  setState,
  select,
  diff,
  split,
  changeMode,
  onSelection,
}: {
  chat: Chat
  item: Artifact
  state: EditState
  setState: (s: EditState) => void
  select: (item: Artifact) => void
  diff: boolean
  split?: boolean
  changeMode: (d: boolean) => void
  onSelection: (range: [number, number]) => void
}) {
  const { adapter, gateway, notify, personal } = useShell()
  const { draft, proposed, generated } = state
  const text = proposed ?? draft
  const [range, highlight] = useState([0, 0] as [number, number])
  const [instruction, set] = useState(instructions[0]!)
  const [working, wait] = useState(false)
  const [review, check] = useState<Review>()
  const [error, fail] = useState('')
  const controller = useRef<AbortController | undefined>(undefined)
  const editor = useRef<HTMLTextAreaElement>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    check(undefined)
  }, [draft, instruction, range, diff, chat.current.model, chat.current.group, gateway.profileId])
  function trackRange() {
    const el = editor.current
    if (el)
      highlight((old) =>
        old[0] === el.selectionStart && old[1] === el.selectionEnd
          ? old
          : [el.selectionStart, el.selectionEnd],
      )
  }
  useEffect(() => {
    const el = editor.current
    el?.addEventListener('select', trackRange)
    return () => el?.removeEventListener('select', trackRange)
  }, [diff])
  useEffect(() => onSelection(range), [range, onSelection])
  const [start, end] = range
  const selected = text.slice(start, end)
  const line = (n: number) => text.slice(0, n).split('\n').length
  const disabled = chat.busy || chat.conflict || chat.switching || !item.range || working
  function rewrite() {
    if (!selected.trim() || !instruction.trim() || disabled) return
    fail('')
    const req = {
      ...laneOf(chat.current),
      webSearch: false,
      systemPrompt:
        '你在编辑 ' +
        item.language +
        ' 文件。仅输出替换选区的原文，保留缩进，不要说明，不要加代码围栏。',
      messages: [
        { role: 'user' as const, content: '要求：' + instruction + '\n选区：\n' + selected },
      ],
    }
    const plan = planFor(req)
    const result = inspect([plan], chat.groups, personal.settings, gateway.hasCredential)
    let used = false
    function proceed(once: boolean) {
      if (used || (once && !result.original)) return false
      used = true
      check(undefined)
      const abort = new AbortController()
      controller.current = abort
      wait(true)
      void (async () => {
        try {
          const accepted = once ? plan : result.clean[0]!
          const output = gateway.demo
            ? undefined
            : await oneShot(
                accepted,
                gateway,
                chat.groups(req.model),
                abort.signal,
                chat.metrics.record,
              )
          if (abort.signal.aborted) return
          const example = '[本地改写示例] ' + redactPrivate(selected).trim().replace(/\s+/g, ' ')
          const next = replacement(text, start, end, output?.content ?? example)
          if (next === text) {
            fail('改写未产生差异')
            return
          }
          setState({ draft: text, proposed: next, generated: output })
          changeMode(true)
        } catch {
          if (!abort.signal.aborted) fail('改写未完成，请检查模型、分组和网络。选区未变。')
        } finally {
          if (controller.current === abort) wait(false)
        }
      })()
      return true
    }
    if (result.warning || result.categories.length) check({ ...result, proceed, draft: false })
    else proceed(false)
  }
  function apply() {
    const current = chat.current
    const m = current.messages.find((m) => m.id === item.messageId)
    if (!m || disabled || chat.latest.current !== current) return
    if (gateway.containsSecret(text) || redactPrivate(text) !== text) {
      fail('请先从产物中移除敏感信息再保存')
      return
    }
    try {
      const next = applyCanvas(m, item, text, generated)
      const matches = artifacts([next]).filter((a) => a.version === next.version)
      const version = matches.find((a) => a.range?.start === item.range?.start && a.source === text)
      if (!version) {
        fail('请保留原文档或代码块格式')
        return
      }
      chat.change({ messages: current.messages.map((a) => (a === m ? next : a)) }, [next])
      select(version)
      notify('已保存新版本，原版可随时回退')
    } catch (e) {
      fail(e instanceof Error ? e.message : '版本保存失败')
    }
  }
  return (
    <div className="canvas-edit">
      {item.kind === 'diff' && adapter.desktop?.workspace && (
        <OpticalButton disabled={disabled} onClick={() => chat.tools.openWorkspace(text)}>
          审阅工作区补丁
        </OpticalButton>
      )}
      {diff ? (
        <>
          <Diff before={item.source} after={text} />
          <div className="canvas-actions">
            <p>
              {text === item.source
                ? '尚无差异，请先编辑源码。'
                : proposed !== undefined
                  ? state.responseId
                    ? '来自当前对话 · 采纳后加入产物版本记录'
                    : '建议版本 · 尚未写入会话'
                  : '手动修改 · 尚未写入会话'}
            </p>
            <div className="row wrap">
              <OpticalButton
                variant="primary"
                onClick={apply}
                disabled={disabled || text === item.source}
              >
                <Check size={15} />
                应用更改
              </OpticalButton>
              <OpticalButton
                disabled={working}
                onClick={() => {
                  setState({ draft: proposed === undefined ? item.source : draft })
                  changeMode(false)
                  fail('')
                }}
              >
                <Undo2 size={15} />
                拒绝更改
              </OpticalButton>
            </div>
          </div>
        </>
      ) : (
        <>
          <textarea
            ref={editor}
            className="canvas-text"
            aria-label="编辑产物源码"
            maxLength={512000}
            spellCheck={false}
            value={text}
            readOnly={disabled}
            onSelect={trackRange}
            onBlur={trackRange}
            onKeyUp={trackRange}
            onMouseUp={trackRange}
            onChange={(e) => {
              setState({ draft: e.target.value })
              fail('')
            }}
          />
          {split ? (
            <div className="spread wrap split-actions">
              <small>
                {item.title} · {text.split('\n').length} 行
              </small>
              <OpticalButton
                variant="tint"
                disabled={working || text === item.source}
                onClick={() => changeMode(true)}
              >
                查看差异
              </OpticalButton>
            </div>
          ) : (
            <div className="canvas-actions">
              <div className="spread wrap">
                <small>
                  {selected
                    ? '第 ' +
                      line(start) +
                      '–' +
                      line(end - 1) +
                      ' 行 · ' +
                      selected.length +
                      ' 字符'
                    : '选择一段文字，或直接修改源码'}
                </small>
                <OpticalButton
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => {
                    editor.current?.focus()
                    editor.current?.select()
                    highlight([0, text.length])
                  }}
                >
                  全选
                </OpticalButton>
              </div>
              <div className="row wrap">
                {instructions.map((i) => (
                  <button
                    type="button"
                    key={i}
                    className="feature-pill"
                    aria-pressed={instruction === i}
                    disabled={disabled}
                    onClick={() => set(i)}
                  >
                    {i}
                  </button>
                ))}
              </div>
              <input
                aria-label="改写要求"
                className="input"
                value={instruction}
                maxLength={600}
                disabled={disabled}
                onChange={(e) => set(e.target.value)}
              />
              <small>
                {gateway.demo
                  ? '离线演示 · 生成示例替换文本'
                  : '仅将选区与要求发送到 ' +
                    chat.current.model +
                    ' · ' +
                    (chat.current.group ?? 'auto')}
              </small>
              {review ? (
                <div className="pro-review">
                  <strong>发送前核对 · {review.categories.join('、')}</strong>
                  <pre>{review.preview}</pre>
                  <small>
                    {review.tokens} Tokens · 已知输入费约 ${review.dollars.toFixed(4)}
                  </small>
                  <div className="row wrap">
                    <OpticalButton onClick={() => review.proceed(false)}>
                      {review.categories.length ? '打码后发送' : '确认发送'}
                    </OpticalButton>
                    {review.original && !!review.categories.length && (
                      <OpticalButton onClick={() => review.proceed(true)}>本次放行</OpticalButton>
                    )}
                    <OpticalButton onClick={() => check(undefined)}>返回修改</OpticalButton>
                  </div>
                </div>
              ) : (
                <div className="row wrap">
                  {working ? (
                    <OpticalButton
                      onClick={() => {
                        controller.current?.abort()
                        wait(false)
                      }}
                    >
                      停止改写
                    </OpticalButton>
                  ) : (
                    <OpticalButton
                      variant="primary"
                      onClick={rewrite}
                      disabled={disabled || !selected.trim() || !instruction.trim()}
                    >
                      <Sparkles size={15} />
                      改写选区
                    </OpticalButton>
                  )}
                  <OpticalButton
                    disabled={working || text === item.source}
                    onClick={() => changeMode(true)}
                  >
                    查看差异
                  </OpticalButton>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
    </div>
  )
}
