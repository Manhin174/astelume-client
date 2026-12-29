import type { Chat } from './useConversations'
import { OpticalButton } from '@astelume/ui-kit'
import { ShieldCheck } from 'lucide-react'
export default function ReviewBar({
  chat,
  compact,
  onDone,
}: {
  chat: Chat
  compact: () => void
  onDone: () => void
}) {
  const r = chat.review
  if (!r) return null
  const lane = chat.targets[0]!
  const available = chat.groups(lane.model)
  const base = available.find((g) => g.name === lane.group)
  const cheap = available
    .filter(
      (g) =>
        g.name !== 'auto' &&
        !g.cautionGroup &&
        g.currency === base?.currency &&
        g.input !== null &&
        g.input < (base.input ?? Infinity),
    )
    .sort((a, b) => a.input! - b.input!)[0]
  const send = (once: boolean) => {
    if (r.proceed(once) && r.draft) onDone()
  }
  return (
    <section className="pro-review" role="region" aria-label="发送前核对">
      <strong>
        <ShieldCheck size={16} /> {r.categories.length ? '请核对敏感内容' : '大上下文与费用提醒'}
      </strong>
      {!!r.categories.length && (
        <>
          <p>{r.categories.join(' · ')} · 仅在本机检查</p>
          <pre>{r.preview}</pre>
          <small>
            {r.original
              ? '本次放行会将原文发送给选定模型，历史只保留打码副本。'
              : '当前网关凭据不能放行，请先移除。'}
          </small>
        </>
      )}
      {r.warning && (
        <p role="status">
          本次约 {r.tokens.toLocaleString()} Tokens · 已知美元输入费约 {'$' + r.dollars.toFixed(4)}
          ，超过提醒阈值。未含输出、工具和图片。
        </p>
      )}
      <div className="row wrap">
        <OpticalButton variant="primary" onClick={() => send(false)}>
          {r.categories.length ? '打码后发送' : '确认发送'}
        </OpticalButton>
        {!!r.categories.length && r.original && (
          <OpticalButton onClick={() => send(true)}>本次放行</OpticalButton>
        )}
        {r.warning && cheap && (
          <OpticalButton
            onClick={() => {
              chat.cancelReview()
              chat.configure(0, { group: cheap.name })
            }}
          >
            切换低价分组 · {cheap.name}
          </OpticalButton>
        )}
        {r.warning && !!chat.current.messages.length && (
          <OpticalButton
            onClick={() => {
              chat.cancelReview()
              compact()
            }}
          >
            先压缩上下文
          </OpticalButton>
        )}
        <OpticalButton onClick={chat.cancelReview}>返回修改</OpticalButton>
      </div>
    </section>
  )
}
