import { DeferredPanel, OptionalPanel } from '../OptionalPanel'
import { lazy, memo, useEffect, useState } from 'react'
import {
  Ellipsis,
  Folder,
  FolderPlus,
  GitBranch,
  MessageSquareText,
  Pencil,
  Pin,
  Plus,
  SquarePen,
  Search,
  Star,
} from 'lucide-react'
import { OpticalCheckbox, OpticalButton } from '@astelume/ui-kit'
import { calendarDay, type ConversationSummary, type Project } from '@astelume/core-sdk'
import { useShell } from '../context'
import { Empty, SearchBar } from '../shared'
import { historyFilters, type HistoryFilter } from './historyActions'
import { uuid } from './useHistory'
import type { Chat } from './useConversations'
import type { Excerpt } from './shareImage'
import './history.css'

const HistoryMenu = lazy(() => import('./HistoryMenu'))
const ProjectEditor = lazy(() => import('./ProjectEditor'))
const BatchHistory = lazy(() => import('./BatchHistory').then((m) => ({ default: m.BatchHistory })))
const ShareImage = lazy(() => import('./Share').then((m) => ({ default: m.ShareImage })))
const DeleteHistory = lazy(() =>
  import('./HistoryMenu').then((m) => ({ default: m.DeleteHistory })),
)
const RenameField = lazy(() => import('./HistoryMenu').then((m) => ({ default: m.Rename })))

export function Rename(props: React.ComponentProps<typeof RenameField>) {
  return (
    <DeferredPanel close={props.close}>
      <RenameField {...props} />
    </DeferredPanel>
  )
}

export const HistoryPanel = memo(function HistoryPanel({
  chat,
  close,
  openSearch,
}: {
  chat: Chat
  close?: () => void
  openSearch: (query: string) => void
}) {
  const { notify, gateway } = useShell()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ConversationSummary[]>([])
  const [excerpt, setExcerpt] = useState<Excerpt>()
  const [target, setTarget] = useState<ConversationSummary[]>()
  const [project, setProject] = useState<Project>()
  const [menu, setMenu] = useState('')
  const [renaming, setRenaming] = useState('')
  const [filter, setFilter] = useState<HistoryFilter>('全部')
  const [batch, setBatch] = useState(false)
  const [working, setWorking] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const selectedIds = new Set(selected)
  const favorites = filter === '收藏'
  const detailed = (filter !== '全部' && !favorites) || (batch && !!chat.cursor)
  const finishBatch = () => {
    setBatch(false)
    setSelected([])
  }
  function chooseFilter(value: HistoryFilter) {
    if (filter === value) return
    setFilter(value)
    setSelected([])
    setResults([])
    setMenu('')
  }
  const [collapsed, setCollapsed] = useState<string[]>([])
  const { search } = chat
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    if (working) return
    const controller = new AbortController()
    if (!query.trim() && !detailed) {
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = setTimeout(
      () => {
        void search(query, controller.signal, Infinity, filter)
          .then((rows) => {
            if (!controller.signal.aborted) setResults(rows)
          })
          .catch(() => {
            if (!controller.signal.aborted) notify('搜索本地历史失败')
          })
          .finally(() => {
            if (!controller.signal.aborted) setSearching(false)
          })
      },
      query.trim() ? 120 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [
    query,
    filter,
    detailed,
    working,
    chat.history,
    chat.current.source,
    chat.current.gateway,
    notify,
  ])
  const today = calendarDay(new Date())
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  const groups: Record<string, ConversationSummary[]> = { 置顶: [], 今天: [], 昨天: [], 更早: [] }
  const rows = (query.trim() || detailed ? results : chat.history).filter(
    (c) => !chat.hidden.has(c.id) && (!favorites || c.starred),
  )
  for (const c of rows) {
    if (chat.projects.some((p) => p.id === c.projectId)) continue
    const day = calendarDay(new Date(c.updatedAt))
    groups[
      c.pinned ? '置顶' : day === today ? '今天' : day === calendarDay(yesterday) ? '昨天' : '更早'
    ]!.push(c)
  }
  function entry(c: ConversationSummary) {
    const active = chat.active.current.has(c.id)
    if (batch) {
      const skipped = chat.unavailable(c.id)
      return (
        <div key={c.id} className="history-item history-multi">
          <OpticalCheckbox
            aria-label={'选择会话 ' + c.title}
            checked={selectedIds.has(c.id) && !skipped}
            disabled={skipped || working}
            onChange={(checked) =>
              setSelected((old) => (checked ? [...old, c.id] : old.filter((id) => id !== c.id)))
            }
          >
            <span>{c.title}</span>
            {skipped && <small>{active ? '生成中' : '待处理'}</small>}
          </OpticalCheckbox>
        </div>
      )
    }
    const unread = chat.unread.find((row) => row.id === c.id)
    const Icon = c.pinned ? Pin : c.starred ? Star : c.parentId ? GitBranch : MessageSquareText
    return (
      <div
        key={c.id}
        draggable={!active}
        onDragStart={(e) => e.dataTransfer.setData('application/x-astelume-thread', c.id)}
        className={'history-item' + (c.id === chat.current.id ? ' selected' : '')}
      >
        {renaming === c.id ? (
          <Rename
            value={c.title}
            save={(title) => {
              if (gateway.containsSecret(title)) notify('请移除标题中的凭据')
              else void chat.organize(c, { title })
            }}
            close={() => setRenaming('')}
          />
        ) : (
          <div className="history-line">
            <button
              type="button"
              data-tooltip={c.title}
              aria-current={c.id === chat.current.id ? 'true' : undefined}
              onClick={() => {
                void chat.select(c)
                setMenu('')
                close?.()
              }}
            >
              {active || unread ? (
                <span
                  className={'work-dot' + (active ? ' pulsing' : '')}
                  role="img"
                  aria-label={active ? '正在生成' : unread?.phase}
                />
              ) : (
                <Icon size={14} />
              )}
              <span>{c.title}</span>
            </button>
            <button
              type="button"
              className="history-more"
              disabled={active}
              aria-expanded={menu === c.id}
              aria-label={'管理会话 ' + c.title}
              onClick={() => setMenu(menu === c.id ? '' : c.id)}
            >
              <Ellipsis size={16} />
            </button>
          </div>
        )}
        {menu === c.id && (
          <DeferredPanel>
            <HistoryMenu
              chat={chat}
              row={c}
              close={() => setMenu('')}
              setRenaming={setRenaming}
              setTarget={setTarget}
              setExcerpt={setExcerpt}
            />
          </DeferredPanel>
        )}
      </div>
    )
  }
  return (
    <aside className="history-panel" aria-busy={working} inert={working}>
      {!close && (
        <header>
          <span className="wordmark">Astelume</span>
        </header>
      )}
      <div className="history-heading">
        <button
          className="new-chat"
          type="button"
          onClick={() => {
            chat.start()
            close?.()
          }}
        >
          <SquarePen size={17} />
          新建对话
        </button>
        <button
          className="history-global"
          type="button"
          aria-label="全局搜索"
          aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
          data-tooltip="全局搜索 · Ctrl+Shift+F"
          onClick={() => openSearch(query)}
        >
          <Search size={17} />
        </button>
      </div>
      <div className="history-search">
        <SearchBar
          value={query}
          onChange={(v) => {
            setResults([])
            setQuery(v)
            setSelected([])
          }}
          placeholder="搜索会话"
        />
        <button
          type="button"
          aria-label="仅星标会话"
          aria-pressed={favorites}
          onClick={() => chooseFilter(favorites ? '全部' : '收藏')}
        >
          <Star size={16} fill={favorites ? 'currentColor' : 'none'} />
        </button>
      </div>
      <div className="history-filters" role="group" aria-label="会话筛选">
        {historyFilters.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            title={value === '近期活跃' ? '最近 7 天内更新的会话' : undefined}
            onClick={() => chooseFilter(value)}
          >
            {value}
          </button>
        ))}
        <button
          type="button"
          className="batch-toggle"
          aria-pressed={batch}
          onClick={() => {
            if (batch) return finishBatch()
            setBatch(true)
            setMenu('')
            setCollapsed([])
          }}
        >
          {batch ? '退出批量' : '批量管理'}
        </button>
      </div>
      <div className="history-list">
        {batch && (
          <DeferredPanel>
            <BatchHistory
              chat={chat}
              rows={rows}
              busy={working}
              setBusy={setWorking}
              selected={selected}
              setSelected={setSelected}
              done={finishBatch}
              remove={setTarget}
            />
          </DeferredPanel>
        )}
        <div className="spread project-label">
          <h3>项目</h3>
          <button
            type="button"
            aria-label="新建项目"
            data-tooltip="新建项目"
            onClick={() => setProject({ id: uuid(), name: '', systemPrompt: '', references: [] })}
          >
            <FolderPlus size={16} />
          </button>
        </div>
        {!chat.projects.length && (
          <button
            type="button"
            className="project-add"
            onClick={() => setProject({ id: uuid(), name: '', systemPrompt: '', references: [] })}
          >
            <Folder size={15} />
            创建项目文件夹
          </button>
        )}
        {chat.projects.map((p) => (
          <div
            className="folder"
            key={p.id}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-astelume-thread')) e.preventDefault()
            }}
            onDrop={(e) => {
              const c = chat.history.find(
                (row) => row.id === e.dataTransfer.getData('application/x-astelume-thread'),
              )
              if (c) {
                e.preventDefault()
                void chat.organize(c, { projectId: p.id })
              }
            }}
          >
            <div className="history-line">
              <button
                type="button"
                aria-expanded={!collapsed.includes(p.id)}
                onClick={() =>
                  setCollapsed(
                    collapsed.includes(p.id)
                      ? collapsed.filter((id) => id !== p.id)
                      : [...collapsed, p.id],
                  )
                }
              >
                <Folder size={15} />
                <span>{p.name}</span>
              </button>
              <button type="button" aria-label={'编辑项目 ' + p.name} onClick={() => setProject(p)}>
                <Pencil size={14} />
              </button>
              <button
                type="button"
                aria-label={'在项目中新建 ' + p.name}
                onClick={() => {
                  chat.start(p.id)
                  close?.()
                }}
              >
                <Plus size={16} />
              </button>
            </div>
            {!collapsed.includes(p.id) && rows.filter((c) => c.projectId === p.id).map(entry)}
          </div>
        ))}
        {Object.entries(groups).map(
          ([title, items]) =>
            items.length > 0 && (
              <section key={title}>
                <h3>{title}</h3>
                {items.map(entry)}
              </section>
            ),
        )}
        {searching && <small>搜索正文中…</small>}
        {!rows.length && !searching && <Empty>{query ? '无匹配会话' : '还没有会话'}</Empty>}
        {chat.cursor && !query.trim() && !detailed && (
          <OpticalButton variant="ghost" onClick={() => void chat.more()}>
            载入更多会话
          </OpticalButton>
        )}
      </div>
      {excerpt && (
        <OptionalPanel close={() => setExcerpt(undefined)}>
          <ShareImage excerpt={excerpt} close={() => setExcerpt(undefined)} />
        </OptionalPanel>
      )}
      {project && (
        <OptionalPanel close={() => setProject(undefined)}>
          <ProjectEditor chat={chat} project={project} close={() => setProject(undefined)} />
        </OptionalPanel>
      )}
      {target && (
        <OptionalPanel close={() => setTarget(undefined)}>
          <DeleteHistory
            target={target}
            close={() => setTarget(undefined)}
            confirm={() => {
              chat.remove(target)
              finishBatch()
              setTarget(undefined)
              close?.()
            }}
          />
        </OptionalPanel>
      )}
    </aside>
  )
})
