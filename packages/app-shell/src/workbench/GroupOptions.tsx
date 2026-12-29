import { useLayoutEffect, useState, type RefObject } from 'react'
import { Check, ChevronRight, Layers3, Search, Star, Zap } from 'lucide-react'
import {
  fuzzyMatch,
  isChatModel,
  safeGroup,
  groupTier,
  protocolNames,
  statusCurrency,
  type ModelGroup,
} from '@astelume/core-sdk'
import type { Chat } from './useConversations'
import { money, ratio, groupLabel } from './ModelStudio'

function amount(g: ModelGroup, value?: number | null) {
  if (value == null) return '待确认'
  const formatted = money(value, g.currency)
  return g.pricing?.status?.quotaDisplayType === 'CUSTOM'
    ? statusCurrency(g.pricing.status).symbol + formatted.slice(1)
    : formatted
}

// A multiplier belongs to the quoted group. Never pair a minimum price with
// a different group's ratio, or use a placeholder when a tier cannot resolve.
export function routeBadge(groups: ModelGroup[], selected?: string) {
  const exact = selected && selected !== 'auto'
  const candidates = groups
    .filter(
      (g) => !g.deprecated && safeGroup(g) && (exact ? g.name === selected : g.name !== 'auto'),
    )
    .map((g) => {
      const tier = groupTier(g)
      return {
        g,
        rate: tier?.fixed ?? tier?.rates.p,
        unit: tier?.fixed == null ? '/M' : tier.perImage ? '/张' : '/次',
      }
    })
  const best = candidates.sort((a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity))[0]
  if (!best) return '待确认'
  return [
    amount(best.g, best.rate) +
      (best.rate != null ? best.unit + (!exact && candidates.length > 1 ? ' 起' : '') : ''),
    ratio(best.g) || '倍率待确认',
  ].join(' · ')
}
function prices(g: ModelGroup) {
  const quote = (value?: number | null) => amount(g, value)
  const tier = groupTier(g)
  if (tier?.fixed != null) return quote(tier.fixed) + (tier.perImage ? ' / 张' : ' / 次')
  return (
    '输入 ' +
    quote(tier?.rates.p) +
    ' · 输出 ' +
    quote(tier?.rates.c) +
    (tier?.rates.cr != null ? ' · 缓存读 ' + quote(tier.rates.cr) : '') +
    ' / 百万 Token'
  )
}

function GroupHealth({ chat, name }: { chat: Chat; name: string }) {
  const health = chat.metrics.stats.get(name)
  return (
    <small
      className="group-health"
      data-health={health?.tone}
      data-tooltip={health ? '本机最近 ' + health.count + ' 次实测' : '仅按本机实时请求统计'}
    >
      <i />
      {health
        ? '成功 ' + health.rate + '% · TTFT ' + (health.ttft === null ? '—' : health.ttft + ' ms')
        : '暂无实测'}
    </small>
  )
}
export function Groups({
  chat,
  id,
  value,
  onPick,
  compact = false,
  query = '',
}: {
  chat: Chat
  id: string
  value?: string
  onPick: (name: string) => void
  compact?: boolean
  query?: string
}) {
  const entry = chat.entries.get(id)
  const groups = chat.groups(id)
  const protocols = entry?.protocols ?? []
  const warnings = groups.filter((g) => !safeGroup(g))
  const blocked =
    entry?.deprecated || entry?.capabilities.includes('向量') || !chat.defaultGroup(id)
  const routes = groups.filter(
    (g) =>
      safeGroup(g) &&
      !(g.name === 'auto' && warnings.length) &&
      fuzzyMatch(groupLabel(g) + ' ' + g.name + ' ' + g.description, query),
  )
  return (
    <div
      className="group-options"
      onKeyDown={(e) => {
        if (
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.nativeEvent.isComposing ||
          !(e.target instanceof HTMLButtonElement)
        )
          return
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
        )
        const at = buttons.indexOf(e.target)
        if (at < 0) return
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : e.key === 'ArrowDown'
                ? Math.min(at + 1, buttons.length - 1)
                : e.key === 'ArrowUp'
                  ? Math.max(0, at - 1)
                  : undefined
        if (next === undefined) return
        e.preventDefault()
        e.stopPropagation()
        buttons[next]?.focus()
      }}
    >
      {!groups.length && (
        <p className="signal">此模型与当前密钥的绑定分组不匹配，请更换模型或密钥。</p>
      )}
      {entry?.deprecated && <p className="signal">该模型已弃用，请选用其他模型。</p>}
      {routes.map((g) => (
        <button
          key={g.name}
          disabled={blocked}
          type="button"
          aria-pressed={value === g.name}
          data-tooltip={groupLabel(g) + (g.description ? ' · ' + g.description : '')}
          onClick={() => onPick(g.name)}
        >
          <span className="group-line">
            {g.name === 'auto' ? <Zap size={15} /> : <Layers3 size={15} />}
            <strong>{groupLabel(g)}</strong>
            <span className="mono">{g.name === 'auto' ? 'auto' : ratio(g) || '倍率待确认'}</span>
            {value === g.name ? <Check size={16} /> : <ChevronRight size={15} />}
          </span>
          <small className="group-price">
            {g.name === 'auto' ? '智能降级 · 按实际命中分组计价' : prices(g)}
          </small>
          <GroupHealth chat={chat} name={g.name} />
          {!compact && g.description && <small>{g.description}</small>}
          {!compact && (
            <span className="protocol-tags">
              {protocols.length ? (
                protocols.map((p) => <span key={p}>{protocolNames[p]}</span>)
              ) : (
                <small>协议待确认</small>
              )}
            </span>
          )}
        </button>
      ))}
      {!query && warnings.length > 0 && (
        <details className="route-warnings">
          <summary>警示分组 · 已拦截 {warnings.length}</summary>
          <p>分组名含使用警示或倍率达到 5×，已排除自动选择及重试。</p>
          {warnings.map((g) => (
            <button type="button" key={g.name} disabled>
              <strong>
                {g.name} {ratio(g)}
              </strong>
              <small>{g.description || prices(g)}</small>
            </button>
          ))}
        </details>
      )}
    </div>
  )
}

export default function QuickGroup({
  button,
  popover,
  chat,
  id,
  value,
  onPick,
}: {
  chat: Chat
  id: string
  value?: string
  onPick: (group: string, model: string) => void
  button: RefObject<HTMLButtonElement | null>
  popover: RefObject<HTMLDivElement | null>
}) {
  const [query, setQuery] = useState('')
  const [model, setModel] = useState(id)
  const term = query.trim()
  const matches = chat.models
    .filter(
      (m) =>
        m.id !== model &&
        (term
          ? fuzzyMatch([m.id, m.provider, ...(m.tags ?? [])].join(' '), term)
          : chat.stars.includes(m.id)) &&
        isChatModel(m) &&
        chat.defaultGroup(m.id),
    )
    .sort((a, b) => Number(chat.stars.includes(b.id)) - Number(chat.stars.includes(a.id)))
  useLayoutEffect(() => {
    const el = popover.current
    const anchor = button.current
    if (!el || !anchor) return
    const viewport = window.visualViewport
    let frame = 0
    function position() {
      frame = 0
      if (!el || !anchor) return
      const box = anchor.getBoundingClientRect()
      const x = viewport?.offsetLeft ?? 0,
        y = viewport?.offsetTop ?? 0
      const w = viewport?.width ?? innerWidth,
        h = viewport?.height ?? innerHeight
      if (box.bottom < y || box.top > y + h || !box.width) {
        el.hidePopover?.()
        return
      }
      const above = box.top - y,
        below = y + h - box.bottom
      const width = Math.min(342, w - 20)
      const available = Math.min(h - 20, 440, Math.max(72, Math.max(above, below) - 16))
      // The mobile bottom sheet owns its full viewport width in CSS.
      el.style.setProperty('--quick-width', width + 'px')
      el.style.maxHeight = available + 'px'
      el.style.left = Math.max(x + 10, Math.min(x + w - width - 10, box.left)) + 'px'
      const height = el.offsetHeight
      const top = above > below ? box.top - height - 6 : box.bottom + 6
      el.style.top = Math.max(y + 10, Math.min(y + h - height - 10, top)) + 'px'
    }
    const schedule = (event?: Event) => {
      if (event?.target instanceof Node && el.contains(event.target)) return
      if (!frame) frame = requestAnimationFrame(position)
    }
    position()
    if (anchor.matches(':focus-visible')) {
      const current =
        el.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled') ??
        el.querySelector<HTMLButtonElement>('button:enabled')
      current?.focus({ preventScroll: true })
      current?.scrollIntoView?.({ block: 'nearest' })
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    const resize =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => schedule())
    resize?.observe(anchor)
    if (el.firstElementChild) resize?.observe(el.firstElementChild)
    return () => {
      cancelAnimationFrame(frame)
      resize?.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
    }
  }, [button, popover])
  return (
    <div className="quick-switch">
      <label className="studio-query">
        <Search size={15} />
        <input
          type="search"
          aria-label="搜索模型或分组"
          placeholder="搜索模型或分组"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.key !== 'ArrowDown') return
            const first = popover.current?.querySelector<HTMLButtonElement>('button:enabled')
            if (first) {
              e.preventDefault()
              first.focus()
            }
          }}
        />
      </label>
      <strong className="quick-current">{model}</strong>
      <Groups
        chat={chat}
        id={model}
        query={term}
        value={model === id ? value : chat.defaultGroup(model)}
        onPick={(group) => onPick(group, model)}
        compact
      />
      {matches.map((m) => (
        <button
          key={m.id}
          type="button"
          className="quick-candidate"
          onClick={() => {
            setModel(m.id)
            setQuery('')
            popover.current?.scrollTo?.({ top: 0 })
          }}
        >
          {chat.stars.includes(m.id) && <Star size={14} fill="currentColor" aria-label="已收藏" />}
          <strong>{m.id}</strong>
          <small className="mono">{routeBadge(chat.groups(m.id))}</small>
        </button>
      ))}
      {term && !matches.length && <small className="quick-empty">没有匹配的模型或分组</small>}
    </div>
  )
}
