import { ArrowUpRight, CircleStop } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { type AsyncTask } from '@astelume/core-sdk'
import { useShell } from '../context'
import type { Chat } from './useConversations'

const taskKinds = { persistent: '持续思考', image: '图像工坊', video: '视频工坊' }

export default function ThreadList({
  chat,
  items,
  close,
}: {
  chat: Chat
  items: AsyncTask[]
  close: () => void
}) {
  const { monitor, remoteTasks, openTask } = useShell()
  const { watching, markSeen, pause } = monitor
  const rows = [
    ...chat.threads.map((t) => ({
      id: t.conversation.id,
      title:
        t.conversation.title === '新对话'
          ? t.conversation.messages.find((m) => m.role === 'user')?.content.slice(0, 36) ||
            t.conversation.title
          : t.conversation.title,
      kind: t.label,
      status: t.phase,
      go: () => void chat.select(t.conversation),
      stop: () => t.controller.abort(),
    })),
    ...chat.unread.map((c) => ({
      id: c.id,
      title: c.title,
      kind: c.label,
      status: c.phase,
      go: () => void chat.select(c),
      stop: undefined,
    })),
    ...remoteTasks.map((t) => ({
      id: t.id,
      title: t.label,
      kind: 'BYO 远控',
      status: '待审批',
      go: () => openTask('remote', t.id),
      stop: undefined,
    })),
    ...items.map((t) => ({
      id: t.id,
      title: t.spec.prompt,
      kind: taskKinds[t.spec.kind],
      status:
        t.status === 'completed'
          ? '已完成未读'
          : !watching.includes(t.id)
            ? '待查询'
            : t.status === 'queued'
              ? '排队'
              : t.spec.kind === 'persistent'
                ? '思考中'
                : '生成中',
      go: () => {
        if (t.status === 'completed') markSeen(t.id)
        openTask('studio', t.id)
      },
      stop: watching.includes(t.id) ? () => pause(t.id) : undefined,
      poll: true,
    })),
  ]
  return (
    <ModalDrawer title="活跃线程总览" onClose={close}>
      <div className="thread-list">
        {!rows.length && (
          <p className="subtle">暂时没有运行中或未读的任务。生成时可以切换到其他会话。</p>
        )}
        {monitor.error && (
          <p className="signal" role="alert">
            本地异步任务暂时不可用。
          </p>
        )}
        {rows.map((row) => (
          <div key={row.kind + row.id} className="thread-row">
            <button
              type="button"
              onClick={() => {
                row.go()
                close()
              }}
            >
              <strong>{row.title}</strong>
              <span>
                <i className={'work-dot' + (row.status === '待审批' ? ' waiting' : '')} />
                {row.kind} · {row.status}
              </span>
            </button>
            {row.stop ? (
              <OpticalButton
                iconOnly
                variant="ghost"
                aria-label={('poll' in row ? '暂停轮询 ' : '停止线程 ') + row.title}
                onClick={row.stop}
              >
                <CircleStop size={17} />
              </OpticalButton>
            ) : (
              <ArrowUpRight size={15} />
            )}
          </div>
        ))}
        {items.length > 0 && <small>工坊任务默认显示本地回执，恢复轮询后会跨模块更新。</small>}
      </div>
    </ModalDrawer>
  )
}
