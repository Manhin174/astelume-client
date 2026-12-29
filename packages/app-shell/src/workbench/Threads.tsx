import { lazy, useEffect, useState } from 'react'
import { Activity } from 'lucide-react'
import { DeferredPanel } from '../OptionalPanel'
import { pendingTask } from '@astelume/core-sdk'
import { useShell } from '../context'
import type { Chat } from './useConversations'

const ThreadList = lazy(() => import('./ThreadList'))
export function Threads({ chat, active }: { chat: Chat; active: boolean }) {
  const { monitor, remoteTasks } = useShell()
  const { items: jobs, refresh, seen } = monitor
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (open) void refresh()
  }, [refresh, open])
  useEffect(() => {
    if (!active) setOpen(false)
  }, [active])
  const items = jobs.filter(
    (t) => pendingTask(t) || (!seen.includes(t.id) && t.status === 'completed'),
  )
  const count = chat.threads.length + chat.unread.length + items.length + remoteTasks.length
  return (
    <>
      <button
        type="button"
        aria-label={'活跃线程总览 · 线程 ' + count}
        className="thread-pill"
        title="活跃线程总览"
        onClick={() => setOpen(true)}
      >
        {count ? <span className="work-dot pulsing" /> : <Activity size={16} />}
        <span>线程</span>
        <b className="mono">{count}</b>
      </button>
      {open && (
        <DeferredPanel close={() => setOpen(false)}>
          <ThreadList chat={chat} items={items} close={() => setOpen(false)} />
        </DeferredPanel>
      )}
    </>
  )
}
