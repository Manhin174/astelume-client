import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { GitBranch, GitCompareArrows, Pencil, Trash2 } from 'lucide-react'
import { branchFamily, type Conversation, type ConversationSummary } from '@astelume/core-sdk'
import { ModalDrawer, OpticalButton, OpticalSelect } from '@astelume/ui-kit'
import { useShell } from '../context'
import { Rename } from './HistoryPanel'
import type { Chat } from './useConversations'
import { revealHit } from './revealHit'
import type { useTranscriptTools } from './TranscriptTools'
import './library.css'
import './branches.css'

type Props = {
  chat: Chat
  close: () => void
  locate: ReturnType<typeof useTranscriptTools>['locate']
}

function Path({
  chat,
  row,
  jump,
  compare = false,
}: Pick<Props, 'chat'> & {
  row: ConversationSummary
  jump: (c: Conversation, id: string) => void
  compare?: boolean
}) {
  const { adapter } = useShell()
  const [loaded, setLoaded] = useState<Conversation | null>()
  const [count, setCount] = useState(40)
  const live = chat.threads.find((t) => t.conversation.id === row.id)?.conversation
  const snapshot = chat.current.id === row.id ? chat.current : live
  useEffect(() => {
    if (snapshot) return
    let cancelled = false
    setLoaded(undefined)
    adapter.localDb.getConversation(row.id).then(
      (c) => {
        if (!cancelled)
          setLoaded(
            c && c.id === row.id && c.source === row.source && c.gateway === row.gateway ? c : null,
          )
      },
      () => {
        if (!cancelled) setLoaded(null)
      },
    )
    return () => {
      cancelled = true
    }
  }, [adapter, row.id, row.revision, !!snapshot])
  const c = snapshot ?? loaded
  if (!c) return <p role="status">{c === undefined ? '正在读取分支…' : '本地已找不到此分支'}</p>
  const visible = c.messages.filter((m) => m.role !== 'system')
  return (
    <div className="branch-path">
      {visible.length > count && (
        <OpticalButton onClick={() => setCount(count + 80)}>显示更早节点</OpticalButton>
      )}
      {visible.slice(-count).map((m) => {
        const pivot =
          m.id === row.parentMessageId ||
          (row.parentId && m.siblingBranchIds?.includes(row.parentId))
        return (
          <button type="button" key={m.id} data-pivot={!!pivot} onClick={() => jump(c, m.id)}>
            <small>
              {pivot && <GitBranch size={14} />}
              {m.role === 'user' ? '我' : (m.model ?? '助手')}
              {pivot ? ' · 分叉点' : ''}
            </small>
            <span>
              {(compare ? m.content : m.content.slice(0, 160)) ||
                m.attachments?.[0]?.name ||
                '空消息'}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export default function BranchTree({ chat, close, locate }: Props) {
  const { current } = chat
  const graph = useMemo(() => branchFamily(current, chat.history), [chat.history, current])
  const [expanded, setExpanded] = useState(() => new Set([current.id]))
  const [rename, setRename] = useState('')
  const [remove, setRemove] = useState<ConversationSummary>()
  const [pair, setPair] = useState<string[]>()
  const { notify } = useShell()
  const jump = async (c: Conversation, id: string) => {
    close()
    if (c.id !== chat.latest.current.id) await chat.select(c)
    const next = chat.latest.current
    if (next.id !== c.id) return
    if (!next.messages.some((m) => m.id === id)) {
      notify('这条消息已经变更，请重新选择节点')
      return
    }
    locate(next, id, revealHit('', false))
  }
  const options = graph.map(({ row }, index) => ({
    value: row.id,
    label: index + 1 + ' · ' + row.title,
  }))
  return (
    <ModalDrawer title="可视分支树" onClose={close}>
      <div className="branch-tree">
        <div className="row wrap">
          <strong>{graph.length} 条路径</strong>
          <OpticalButton
            variant={pair ? 'secondary' : 'primary'}
            disabled={graph.length < 2}
            onClick={() =>
              setPair(
                pair ? undefined : [current.id, options.find((o) => o.value !== current.id)!.value],
              )
            }
          >
            <GitCompareArrows size={16} />
            {pair ? '返回分支树' : '并排比较'}
          </OpticalButton>
        </div>
        {pair ? (
          <div className="branch-compare">
            {pair.map((id, i) => {
              const row = graph.find((item) => item.row.id === id)?.row
              return (
                <section key={i}>
                  <OpticalSelect
                    label={i ? '右侧分支' : '左侧分支'}
                    value={id}
                    options={options.map((o) => ({ ...o, disabled: o.value === pair[1 - i] }))}
                    onChange={(value) => setPair(pair.map((v, index) => (i === index ? value : v)))}
                  />
                  {row && <Path key={id} chat={chat} row={row} jump={jump} compare />}
                </section>
              )
            })}
          </div>
        ) : (
          <>
            <p className="subtle">
              选择消息跳转。点对话里的「从此分支」保留原回答，在新路径上更换模型或编辑提问。
            </p>
            <ol>
              {graph.map(({ row, depth }, i) => {
                const active = row.id === current.id
                const opened = expanded.has(row.id)
                const locked = !row.revision || chat.unavailable(row.id)
                return (
                  <li
                    key={row.id}
                    style={{ '--depth': Math.min(depth, 5) } as CSSProperties}
                    data-active={active}
                  >
                    <div className="branch-header">
                      {rename === row.id ? (
                        <Rename
                          value={row.title}
                          save={(title) => void chat.organize(row, { title })}
                          close={() => setRename('')}
                        />
                      ) : (
                        <button
                          type="button"
                          aria-expanded={opened}
                          onClick={() => {
                            const next = new Set(expanded)
                            if (opened) next.delete(row.id)
                            else next.add(row.id)
                            setExpanded(next)
                          }}
                        >
                          <strong>
                            {i + 1} · {row.title}
                          </strong>
                          <small>
                            {active ? '当前 · ' : ''}
                            {row.model}
                          </small>
                        </button>
                      )}
                      <OpticalButton
                        iconOnly
                        variant="ghost"
                        aria-label={'重命名分支 ' + (i + 1)}
                        disabled={locked}
                        onClick={() => setRename(row.id)}
                      >
                        <Pencil size={16} />
                      </OpticalButton>
                      <OpticalButton
                        iconOnly
                        variant="ghost"
                        aria-label={'删除分支 ' + (i + 1)}
                        disabled={locked || graph.length === 1}
                        onClick={() => setRemove(row)}
                      >
                        <Trash2 size={16} />
                      </OpticalButton>
                    </div>
                    {opened && <Path row={row} chat={chat} jump={jump} />}
                  </li>
                )
              })}
            </ol>
          </>
        )}
      </div>
      {remove && (
        <ModalDrawer
          title="删除分支"
          mode="modal"
          onClose={() => setRemove(undefined)}
          footer={
            <>
              <OpticalButton onClick={() => setRemove(undefined)}>取消</OpticalButton>
              <OpticalButton
                variant="danger"
                onClick={() => {
                  chat.remove(remove)
                  if (remove.id === current.id)
                    void chat.select(graph.find((item) => item.row.id !== remove.id)!.row)
                  setRemove(undefined)
                  close()
                }}
              >
                确认删除分支
              </OpticalButton>
            </>
          }
        >
          仅删除「{remove.title}」这条路径。其他分支保留完整副本。
        </ModalDrawer>
      )}
    </ModalDrawer>
  )
}
