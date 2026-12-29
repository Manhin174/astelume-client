import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleHelp, Search, Star } from 'lucide-react'
import {
  availableLevels,
  fuzzyMatch,
  levelIntent,
  mediaKind,
  reasoningValue,
  standardLevels,
  type Model,
} from '@astelume/core-sdk'
import { ModalDrawer, ReasoningScrubber } from '@astelume/ui-kit'
import { useAppearanceSettings } from '../appearance'
import { ProviderMark, contextSize } from '../shared'
import { useShell } from '../context'
import { Groups, routeBadge } from './GroupOptions'
import type { PickerProps as Props } from './ModelStudio'
import { ReasoningBadge } from './ReasoningCapsule'
const capabilities = ['推理', '视觉', '长上下文'] as const
const vendor = (m: Model) => m.provider || '其他'
export default function ModelChooser({ chat, lane, onPick, close }: { close: () => void } & Props) {
  const { gateway, navigate, openDestination } = useShell()
  const { appearance } = useAppearanceSettings()
  const [draft, setDraft] = useState<{ model: string; level: string }>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('全部')
  const [caps, setCaps] = useState<string[]>([])
  const [highlight, setHighlight] = useState(lane.model)
  const input = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const routes = useRef<HTMLDivElement>(null)
  const { counts, vendors } = useMemo(() => {
    const counts = new Map<string, number>()
    if (gateway.catalog.source === 'live')
      for (const v of gateway.catalog.vendors ?? []) counts.set(v.name, 0)
    for (const m of chat.models) counts.set(vendor(m), (counts.get(vendor(m)) ?? 0) + 1)
    const vendors = [...counts.keys()].sort(
      (a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b),
    )
    return { counts, vendors }
  }, [chat.models, gateway.catalog])
  const recent = useMemo(
    () =>
      [
        ...new Set(
          [...chat.history]
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map((row) => row.model),
        ),
      ].slice(0, 15),
    [chat.history],
  )
  const rowsByModel = useMemo(
    () =>
      new Map(
        chat.models.map((m) => {
          return [
            m,
            {
              label: [m.id, vendor(m), m.description, ...(m.tags ?? []), ...(m.groups ?? [])].join(
                ' ',
              ),
              price: routeBadge(chat.groups(m.id), m.id === lane.model ? lane.group : undefined),
              reasoning: chat.route(m.id).reasoning,
            },
          ]
        }),
      ),
    [chat.models, chat.groups, chat.route, lane.model, lane.group],
  )
  const options = useMemo(
    () =>
      chat.models
        .filter((m) => {
          const provider = vendor(m)
          return (
            (filter === '全部' ||
              (filter === '收藏'
                ? chat.stars.includes(m.id)
                : filter === '最近常用'
                  ? recent.includes(m.id)
                  : filter === provider)) &&
            caps.every((c) => m.capabilities.some((value) => value === c)) &&
            fuzzyMatch(rowsByModel.get(m)!.label, query)
          )
        })
        .sort((a, b) =>
          filter === '最近常用'
            ? recent.indexOf(a.id) - recent.indexOf(b.id)
            : Number(chat.stars.includes(b.id)) - Number(chat.stars.includes(a.id)),
        ),
    [chat.models, chat.stars, rowsByModel, filter, caps, recent, query],
  )
  const custom =
    !gateway.demo &&
    !gateway.sessionModels &&
    query.trim() &&
    !chat.entries.has(query.trim()) &&
    !/\s|sk-[\w.-]+/i.test(query.trim()) &&
    !gateway.containsSecret(query.trim())
  const id =
    options.some((m) => m.id === highlight) || (custom && highlight === query.trim())
      ? highlight
      : (options[0]?.id ?? (custom ? query.trim() : ''))
  useEffect(() => {
    rows.current?.scrollTo?.(0, 0)
  }, [query, filter, caps])
  const selected = chat.defaultGroup(id, lane.model === id ? lane.group : undefined)
  const entry = chat.entries.get(id)
  const media = entry && mediaKind(id, entry.endpoints)
  const embedding = entry?.capabilities.includes('向量')
  const target = lane.model === id ? lane : chat.route(id)
  const cap = chat.capability(target)
  const preset = chat.reasoningPreset(id)
  const levels = availableLevels(cap, preset)
  const standard = standardLevels(cap)
  const editable =
    !!entry &&
    !entry.deprecated &&
    !media &&
    !embedding &&
    cap.supported &&
    target.reasoning.mode !== 'budget' &&
    levels.length > 1
  const chosen =
    editable && draft?.model === id && levels.includes(draft.level) ? draft.level : undefined
  const intent = chosen ? levelIntent(cap, chosen, preset) : target.reasoning
  function pick(group: string) {
    if (!id || !group || entry?.deprecated || embedding || chat.defaultGroup(id, group) !== group)
      return
    if (media) {
      close()
      openDestination({ page: 'studio', model: id, group })
      return
    }
    const next = lane.model === id ? { ...lane, group } : chat.route(id, group)
    if (chosen) onPick({ ...next, reasoning: intent }, chosen)
    else onPick(next)
    close()
  }
  return (
    <ModalDrawer title="模型与分组 · Model & Group Studio" mode="modal" onClose={close}>
      <div
        className="model-studio"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          const field = e.target === input.current
          const row = e.target instanceof Element && e.target.closest('.studio-row')
          if (((field && e.altKey) || row) && e.key === 'ArrowRight') {
            e.preventDefault()
            const groups = routes.current?.querySelector('.group-options')
            const current =
              groups?.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled') ??
              groups?.querySelector<HTMLButtonElement>('button:enabled')
            current?.focus()
          } else if (
            e.key === 'ArrowLeft' &&
            e.target instanceof Element &&
            e.target.closest('.group-options')
          ) {
            e.preventDefault()
            input.current?.focus()
          } else if (row && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault()
            const adjacent =
              e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling
            adjacent?.querySelector<HTMLButtonElement>('button')?.focus()
          }
          if (
            (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) &&
            document.activeElement !== input.current
          ) {
            e.preventDefault()
            input.current?.focus()
          }
        }}
      >
        <div className="model-choices">
          <label className="studio-query">
            <Search size={17} />
            <input
              ref={input}
              data-autofocus
              type="search"
              aria-label="搜索模型"
              aria-keyshortcuts="ArrowUp ArrowDown Alt+ArrowRight Enter"
              placeholder="搜索模型或厂商"
              autoComplete="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setHighlight('')
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const index = Math.max(
                    0,
                    Math.min(
                      options.length - 1,
                      options.findIndex((m) => m.id === id) + (e.key === 'ArrowDown' ? 1 : -1),
                    ),
                  )
                  setHighlight(options[index]?.id ?? '')
                  rows.current?.children[index]?.scrollIntoView?.({ block: 'nearest' })
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  pick(selected)
                }
              }}
            />
            <kbd>↑ ↓</kbd>
          </label>
          <div className="studio-filters studio-vendors" role="group" aria-label="厂商筛选">
            {['全部', '收藏', '最近常用', ...vendors].map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={filter === item}
                disabled={counts.get(item) === 0}
                onClick={() => setFilter(item)}
              >
                {item === '收藏' && <Star size={13} />}
                {item} {counts.has(item) && <span className="mono">{counts.get(item)}</span>}
              </button>
            ))}
          </div>
          <div className="studio-filters" role="group" aria-label="能力筛选">
            {capabilities.map((c) => (
              <button
                type="button"
                key={c}
                aria-pressed={caps.includes(c)}
                onClick={() =>
                  setCaps(caps.includes(c) ? caps.filter((k) => k !== c) : [...caps, c])
                }
              >
                {c}
              </button>
            ))}
            <small>{options.length} 个模型</small>
          </div>
          {gateway.sessionModels && gateway.account?.token?.model_limits_enabled && (
            <small>受当前密钥模型白名单限制</small>
          )}
          <div className="studio-rows" ref={rows}>
            {options.map((m) => {
              const favorite = chat.stars.includes(m.id)
              const { price: startingPrice, reasoning } = rowsByModel.get(m)!
              return (
                <div key={m.id} className={'studio-row' + (id === m.id ? ' selected' : '')}>
                  <button
                    type="button"
                    aria-pressed={m.id === id}
                    data-tooltip={m.id}
                    onClick={() => setHighlight(m.id)}
                    onFocus={() => setHighlight(m.id)}
                  >
                    <span className="assistive">查看分组</span>{' '}
                    <strong className="studio-model-title">
                      <span className="studio-brand">
                        <ProviderMark provider={vendor(m)} icon={m.icon} size={22} />
                      </span>
                      <span className="studio-model-id">{m.id}</span>
                      <ReasoningBadge
                        intent={
                          m.id === id ? intent : m.id === lane.model ? lane.reasoning : reasoning
                        }
                      />
                    </strong>{' '}
                    <small>
                      {vendor(m)}
                      {m.contextWindow && <span>{contextSize(m.contextWindow)}</span>}
                      {m.deprecated && <span className="signal">已弃用</span>}
                      {m.capabilities.slice(0, 3).map((c) => (
                        <span key={c}> {c}</span>
                      ))}
                    </small>{' '}
                    <span className="mono model-quote">{startingPrice}</span>
                    {m.description && (
                      <span className="studio-intro" data-tooltip={m.description}>
                        {m.description}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-pressed={favorite}
                    aria-label={(favorite ? '取消收藏 ' : '收藏 ') + m.id}
                    onClick={() => chat.star(m.id)}
                  >
                    <Star size={16} fill={favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
              )
            })}
            {custom && (
              <button
                type="button"
                aria-pressed={id === query.trim()}
                onClick={() => setHighlight(query.trim())}
              >
                使用自定义 ID <code>{query.trim()}</code>
              </button>
            )}
            {!options.length && !custom && (
              <p className="subtle">没有匹配的模型，试试其他筛选条件。</p>
            )}
          </div>
        </div>
        <div className="route-choices" ref={routes}>
          <header aria-live="polite" aria-atomic="true">
            <small>
              可用分组{' '}
              {gateway.catalog.source === 'demo'
                ? '· 本地示例'
                : gateway.cachedCatalog
                  ? '· 缓存报价'
                  : '· 实时报价'}
            </small>
            <h3 data-tooltip={id}>{id || '请选择模型'}</h3>
          </header>
          {editable && (
            <ReasoningScrubber
              key={'reasoning:' + id}
              label="模型推理等级"
              compact
              nebula={appearance.reasoningNebula}
              extension={(level) => !standard.includes(level)}
              disabled={chat.busy || !!chat.conflict}
              levels={levels}
              value={reasoningValue(intent)}
              onChange={(level) => setDraft({ model: id, level })}
            />
          )}
          {media && <p className="subtle">选择分组后前往多模态工坊，不会自动提交任务。</p>}
          {embedding && <p className="subtle">向量模型不支持对话。</p>}
          {id && <Groups key={'groups:' + id} chat={chat} id={id} value={selected} onPick={pick} />}
          {chosen && (
            <small role="status" className="studio-draft">
              选择分组以应用推理等级
            </small>
          )}
          <button
            type="button"
            className="studio-plaza"
            onClick={() => {
              close()
              navigate('models')
            }}
          >
            <CircleHelp size={15} />
            浏览模型广场
          </button>
        </div>
      </div>
    </ModalDrawer>
  )
}
