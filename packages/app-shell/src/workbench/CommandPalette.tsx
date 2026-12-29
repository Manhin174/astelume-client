import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ClipboardList,
  Ticket,
  Keyboard,
  HeartPulse,
  Palette,
  Rows3,
  Tags,
  ArrowUp,
  Box,
  Command,
  CornerDownLeft,
  GitBranch,
  Merge,
  MessageSquare,
  Moon,
  Network,
  Search,
  Slash,
  SquarePen,
  Sun,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { fuzzyMatch, safeGroup, isChatModel, type ConversationSummary } from '@astelume/core-sdk'
import type { NetworkService, KnowledgeItem } from '@astelume/platform-bridge'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { useShell } from '../context'
import { pages } from '../routes'
import { accents, useAppearanceSettings } from '../appearance'
import { priceGroups, priceText, preferredQuote } from '../models/prices'
import { actions, type ComposeAction } from './Composer'
import type { Chat, Mode } from './useConversations'
import './commands.css'

interface CommandEntry {
  title: string
  detail: string
  icon: LucideIcon
  run: () => void
  aliases?: string
  bodyMatch?: boolean
  confirm?: boolean
}

export function commandScore(title: string, tags: string, q: string) {
  const key = title.toLowerCase()
  if (!q) return 1
  if (key === q) return 7
  if (key.startsWith(q)) return 6
  if (key.includes(q)) return 5
  if (tags.toLowerCase().includes(q)) return 4
  if (fuzzyMatch(title, q)) return 3
  return fuzzyMatch(title + ' ' + tags, q) ? 2 : 0
}

/** Only undo our own lease or claim an idle proxy. Conflicts require Network Center. */
export async function toggleManagedProxy(api: NetworkService) {
  const { ownership, running, degraded } = await api.status(false)
  if (ownership.state === 'managed') {
    await api.manage({ action: 'release' })
    return '已恢复系统代理'
  }
  if (degraded || ownership.state !== 'unmanaged' || !running) return
  await api.manage({ action: 'enable', revision: ownership.revision, takeover: false })
  return '已启用系统代理'
}

export function CommandPalette({
  chat,
  openLibrary,
  close,
  insert,
  changeMode,
  compact,
}: {
  chat: Chat
  openLibrary: (query: string) => void
  close: () => void
  insert: (action: ComposeAction) => void
  changeMode: (mode: Mode) => void
  compact: () => void
}) {
  const appearance = useAppearanceSettings()
  const { adapter, navigate, notify, gateway, openDestination, openShortcuts } = useShell()
  const list = useId()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [inFlight, setInFlight] = useState(false)
  const [matches, setMatches] = useState<{ query: string; rows: ConversationSummary[] }>()
  const input = useRef<HTMLInputElement>(null)
  const q = query.toLowerCase().trim().replace(/\s+/g, ' ')
  const promptsOnly = q.startsWith('/')
  const term = promptsOnly
    ? q
        .slice(1)
        .replace(/^prompt\b/, '')
        .trim()
    : q
  const { current, history, search } = chat
  useEffect(() => {
    if (!q || promptsOnly) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void search(q, controller.signal, 100)
        .then((rows) => {
          if (!controller.signal.aborted) setMatches({ query: q, rows })
        })
        .catch(() => {
          if (!controller.signal.aborted) notify('无法检索本地正文')
        })
    }, 180)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [q, history, current.source, current.gateway, notify])
  const prompts = useMemo(() => {
    try {
      return (
        adapter.capabilities.knowledge.service?.list().filter((item) => item.type === 'prompt') ??
        []
      )
    } catch {
      return [] as KnowledgeItem[]
    }
  }, [adapter])
  const locked = chat.busy || chat.conflict || chat.switching || !chat.ready
  const dark = document.documentElement.dataset.theme === 'dark'
  const api = adapter.capabilities.network.service
  const items: CommandEntry[] = []
  function work(
    title: string,
    detail: string,
    icon: LucideIcon,
    action: () => void,
    aliases?: string,
    bodyMatch?: boolean,
  ) {
    items.push({
      title,
      detail,
      icon,
      aliases,
      bodyMatch,
      run: () => {
        navigate('workbench')
        action()
      },
    })
  }
  if (!promptsOnly) {
    if (chat.ready && !chat.switching)
      work('新建对话', '工作台', SquarePen, () => chat.start(), 'new chat')
    if (!locked) {
      if (current.messages.length) {
        work(
          '从此处创建分支',
          '当前会话',
          GitBranch,
          () => void chat.fork(current.messages.at(-1)?.id),
          'fork branch',
        )
        work('压缩并继续', '当前会话', Merge, compact, 'compact continue 压缩上下文')
      }
      for (const [mode, title] of [
        ['single', '单对话'],
        ['arena', '多模型 Arena'],
        ['pipeline', '多 Agent 流水线'],
      ] as const)
        work(title, '切换模式', Workflow, () => changeMode(mode), mode)
    }
    items.push({
      title: dark ? '切换至浅色主题' : '切换至深色主题',
      detail: '外观',
      icon: dark ? Sun : Moon,
      aliases: 'theme light dark 夜间 明亮',
      run: () => appearance.update({ theme: dark ? 'light' : 'dark' }),
    })
    const compactMode = appearance.appearance.density === 'compact'
    const changeAppearance = (next: Parameters<typeof appearance.update>[0]) => {
      if (!appearance.update(next)) notify('偏好暂时无法持久保存。')
    }
    items.push(
      {
        title: '查看近期调用日志',
        detail: '资产 · 调用明细',
        aliases: '账单 usage logs 近期日志',
        icon: ClipboardList,
        run: () => openDestination({ page: 'keys', section: 'logs' }),
      },
      {
        title: '核销兑换码充值',
        detail: '资产 · 同源账号',
        aliases: '兑换码充值 topup wallet',
        icon: Ticket,
        run: () => openDestination({ page: 'keys', section: 'topup' }),
      },
      {
        title: '运行系统健康自检',
        detail: '设置与诊断',
        aliases: '系统自检 health diagnostics',
        icon: HeartPulse,
        run: () => openDestination({ page: 'settings', section: 'check' }),
      },
      {
        title: '打开快捷键速查',
        detail: 'Ctrl+/',
        aliases: '帮助 shortcuts keyboard',
        icon: Keyboard,
        run: openShortcuts,
      },
      {
        title: '切换界面密度',
        detail: compactMode ? '切换至舒适' : '切换至紧凑',
        aliases: '紧凑 舒适 density compact',
        icon: Rows3,
        run: () => changeAppearance({ density: compactMode ? 'comfortable' : 'compact' }),
      },
    )
    for (const accent of accents)
      items.push({
        title: '切换强调色 · ' + accent.label,
        detail: appearance.appearance.accent === accent.value ? '当前强调色' : '外观',
        aliases: 'accent color ' + accent.value,
        icon: Palette,
        run: () => changeAppearance({ accent: accent.value }),
      })
    for (const p of pages)
      items.push({
        title: p.title,
        detail: '打开模块',
        icon: p.icon,
        aliases:
          p.id +
          (p.id === 'connect' ? ' hub connect hub' : p.id === 'models' ? ' model plaza' : ''),
        run: () => navigate(p.id),
      })
    items.push({
      title: '切换系统代理',
      detail: api ? '需要确认' : '打开网络中心',
      icon: Network,
      aliases: 'toggle system proxy',
      confirm: !!api,
      run: () => navigate('network'),
    })
    const found = new Map(history.map((row) => [row.id, row]))
    const body = new Set<string>()
    if (q && matches?.query === q)
      for (const row of matches.rows) {
        found.set(row.id, row)
        body.add(row.id)
      }
    for (const row of found.values())
      work(
        row.title,
        '会话 · ' + row.model,
        MessageSquare,
        () => void chat.select(row),
        'chat history',
        body.has(row.id),
      )
  }
  for (const action of actions)
    if (!action.mode || !locked)
      work(action.title, '/prompt · 快捷指令', Slash, () => insert(action), action.id + ' 提示词')
  for (const item of prompts)
    work(item.name, '/prompt · 我的预设', Slash, () => insert({ prompt: item.text }), '提示词')
  if (!promptsOnly && !locked) {
    const pipeline = current.pipeline
    const first = pipeline?.nodes[0] ?? current
    const change = (id: string, group: string) => {
      chat.configure(0, id === first.model ? { group } : chat.route(id, group))
    }
    const where = pipeline ? '节点 1' : chat.mode === 'arena' ? '通道 A' : '模型'
    const safeRoutes = (model: string) => {
      const groups = chat.groups(model)
      const safe = groups.filter(safeGroup)
      return safe.length === groups.length ? safe : safe.filter((g) => g.name !== 'auto')
    }
    for (const group of safeRoutes(first.model))
      work(
        group.name,
        '分组 · ' + first.model,
        Box,
        () => change(first.model, group.name),
        'switch group 切换分组',
      )
    const stars = new Set(chat.stars)
    const models = chat.models
      .slice()
      .sort((a, b) => Number(stars.has(b.id)) - Number(stars.has(a.id)))
    for (const model of models) {
      const group = chat.defaultGroup(model.id)
      const routes = safeRoutes(model.id)
      if (!isChatModel(model) || !routes.some((g) => g.name === group)) continue
      work(
        model.id,
        (stars.has(model.id) ? '星标 ' : '') + where + ' · ' + group,
        Box,
        () => change(model.id, group),
        'switch model 切换模型',
      )
      if (!term) continue
      for (const g of routes) {
        if (g.name === 'auto') continue
        work(
          model.id + ' · ' + g.name,
          '切换分组' + (g.ratio == null ? '' : ' · ' + g.ratio + '×'),
          Box,
          () => change(model.id, g.name),
          'switch group 切组 ' + model.id + ' ' + g.name,
        )
      }
    }
  }
  if (!promptsOnly && term) {
    for (const model of gateway.catalog.models) {
      if (model.deprecated) continue
      const rows = priceGroups(model, gateway.account)
      if (!rows.length && model.groups?.length) continue
      const g = preferredQuote(rows)
      const quote =
        g?.requestPrice != null
          ? priceText(model, g.requestPrice, undefined, false) + ' / 次'
          : g?.input != null
            ? '输入 ' + priceText(model, g.input) + ' / 1M'
            : '查看定价'
      items.push({
        title: '查价 · ' + model.id,
        detail: quote,
        aliases: '模型查价 price pricing ' + model.provider + ' ' + model.id,
        icon: Tags,
        run: () => openDestination({ page: 'models', model: model.id }),
      })
    }
  }
  const results = items
    .map((entry) => ({
      entry,
      score:
        commandScore(entry.title, entry.detail + ' ' + (entry.aliases ?? ''), term) ||
        (entry.bodyMatch ? 1 : 0),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 100)
  const selected = Math.min(index, Math.max(0, results.length - 1))
  useEffect(() => {
    document.getElementById(list + '-' + selected)?.scrollIntoView?.({ block: 'nearest' })
  }, [list, selected, q])
  function run(entry?: CommandEntry) {
    if (!entry) return
    if (entry.confirm) {
      setConfirm(true)
      return
    }
    close()
    entry.run()
  }
  async function toggle() {
    if (!api || inFlight) return
    setInFlight(true)
    try {
      const result = await toggleManagedProxy(api)
      if (!result) navigate('network')
      else window.dispatchEvent(new Event('astelume:proxy'))
      notify(result ?? '请先启动托管核心或在网络中心处理代理冲突')
    } catch {
      notify('切换失败，请在网络中心检查托管状态')
    } finally {
      close()
    }
  }
  if (confirm)
    return (
      <ModalDrawer
        key="confirm"
        mode="modal"
        title="确认切换系统代理"
        onClose={() => {
          if (!inFlight) close()
        }}
        footer={
          <>
            <OpticalButton disabled={inFlight} onClick={close}>
              取消
            </OpticalButton>
            <OpticalButton disabled={inFlight} variant="primary" onClick={() => void toggle()}>
              确认切换
            </OpticalButton>
          </>
        }
      >
        若已托管，将恢复原系统代理。若系统代理空闲，将使用正在运行的本地核心。遇到外部代理或冲突会转至网络中心。
      </ModalDrawer>
    )
  return (
    <ModalDrawer mode="modal" title="命令面板" onClose={close}>
      <div className="command-menu">
        <div className="command-input">
          <Search size={19} />
          <input
            ref={input}
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-controls={list}
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={results.length ? list + '-' + selected : undefined}
            aria-label="查找模块、会话或操作"
            placeholder="搜索会话、模型、操作或 / 预设"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                run(results[selected]?.entry)
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                close()
              }
              if (results.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault()
                setIndex(
                  (selected + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length,
                )
              }
            }}
          />
          <OpticalButton
            variant="ghost"
            className="open-library"
            onClick={() => openLibrary(query)}
          >
            全库搜索
          </OpticalButton>
        </div>
        <div id={list} role="listbox" aria-label="命令与搜索结果" className="command-list">
          {results.map(({ entry }, i) => {
            const Icon = entry.icon
            return (
              <div
                role="option"
                aria-selected={selected === i}
                id={list + '-' + i}
                key={i}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setIndex(i)
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(entry)}
              >
                <Icon size={17} />
                <span>{entry.title}</span>
                <small>{entry.detail}</small>
                {selected === i && <CornerDownLeft size={14} />}
              </div>
            )
          })}
        </div>
        {!results.length && (
          <p role="status" className="subtle">
            没有匹配项，试试更短的关键词
          </p>
        )}
        <div className="command-hints">
          <Command size={14} /> K <span />
          <ArrowUp size={14} />
          <ArrowDown size={14} /> 导航 <CornerDownLeft size={14} /> 执行 <kbd>Esc</kbd> 关闭
        </div>
      </div>
    </ModalDrawer>
  )
}
