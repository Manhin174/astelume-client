import { lazy, useCallback, useMemo, useState } from 'react'
import { Columns3, Star, X } from 'lucide-react'
import { type PriceView, type Model, safeGroup } from '@astelume/core-sdk'
import { OpticalButton, OpticalCheckbox } from '@astelume/ui-kit'
import { OptionalPanel } from '../OptionalPanel'
import { useShell } from '../context'
import { usePreferences } from '../workbench/usePreferences'
import { availableRoutes, priceGroups, quote, isMedia, type PlazaRow } from './prices'

const ModelComparison = lazy(() => import('./ModelComparison'))
const limit = 3
type Selection = { id: string; group?: string }

export function GroupLinks({
  model,
  prices = false,
  view,
  group,
  showWarnings = false,
  row,
}: {
  model: Model
  prices?: boolean
  view: PriceView
  group?: string
  showWarnings?: boolean
  row?: PlazaRow
}) {
  const { gateway, tryModel } = useShell()
  const account = model.source === 'live' ? gateway.account : undefined
  const routes = row?.routes ?? availableRoutes(model, account, account?.token)
  const groups = (row?.groups ?? priceGroups(model, account, showWarnings)).filter(
    (g) => prices || !group || group === g.name,
  )
  if (!groups.length) return <small className="subtle">暂无分组报价</small>
  return (
    <div className="plaza-routes" aria-label="选择分组到工作台" role="group">
      {(prices ? groups : groups.slice(0, 3)).map((g) => (
        <button
          key={g.name}
          type="button"
          data-warning={!safeGroup(g) || undefined}
          disabled={
            !safeGroup(g) ||
            !routes.some((r) => r.name === g.name) ||
            !!isMedia(model) ||
            !!model.deprecated ||
            model.capabilities.includes('向量')
          }
          onClick={() => tryModel(model, g.name)}
          data-tooltip={
            g.description
              ? g.name + ' · ' + g.description
              : '用 ' + model.id + ' · ' + g.name + ' 开始对话'
          }
        >
          <span className="assistive">带入工作台 {model.id} · </span>
          <span className="route-name">{g.name}</span> {g.ratio !== null && <span>{g.ratio}×</span>}
          {prices && (
            <small>
              {g.requestPrice != null
                ? quote(model, g, 'fixed', view) + '/次'
                : quote(model, g, 'p', view) + ' / ' + quote(model, g, 'c', view)}
            </small>
          )}
        </button>
      ))}
      {!prices && groups.length > 3 && <small>另有 {groups.length - 3} 组</small>}
    </div>
  )
}

export function useModelBridge(
  models: Model[],
  view: PriceView,
  group: string,
  showWarnings: boolean,
) {
  const { stars, star } = usePreferences()
  const [selected, setSelected] = useState<Selection[]>([])
  const [opened, open] = useState(false)
  const compare = useMemo(
    () =>
      selected.flatMap((item) => {
        const model = models.find((m) => m.id === item.id)
        return model && (showWarnings || !model.deprecated) ? [{ model, group: item.group }] : []
      }),
    [selected, models, showWarnings],
  )
  const count = compare.length
  const state = (id: string) =>
    compare.some((item) => item.model.id === id)
      ? 'selected'
      : count >= limit
        ? 'full'
        : 'available'
  const remove = useCallback((id: string) => {
    setSelected((items) => items.filter((item) => item.id !== id))
  }, [])
  const action = useCallback(
    (m: Model, choice: ReturnType<typeof state>) => {
      const favorite = stars.includes(m.id)
      const chosen = choice === 'selected'
      return (
        <div className="plaza-tools">
          <button
            aria-pressed={favorite}
            aria-label={(favorite ? '已星标，取消星标 ' : '星标 ') + m.id}
            onClick={() => star(m.id)}
          >
            <Star size={15} fill={favorite ? 'currentColor' : 'none'} />
            {favorite ? '已星标' : '星标'}
          </button>
          <OpticalCheckbox
            checked={chosen}
            aria-label={'加入对比 ' + m.id}
            disabled={choice === 'full'}
            onChange={(checked) => {
              if (!checked) return remove(m.id)
              setSelected((items) => {
                const current = items.filter((item) =>
                  models.some(
                    (model) => model.id === item.id && (showWarnings || !model.deprecated),
                  ),
                )
                return current.length >= limit || current.some((item) => item.id === m.id)
                  ? current
                  : [...current, { id: m.id, group: group || undefined }]
              })
            }}
          >
            {chosen ? '已加入' : '加入对比'}
          </OpticalCheckbox>
        </div>
      )
    },
    [star, stars, models, group, showWarnings, remove],
  )
  const close = () => open(false)
  const panel = count > 0 && (
    <>
      <section className="plaza-compare panel" aria-label="模型对比栏">
        <span className="subtle" role="status">
          已选 {count} / {limit}
        </span>
        <div className="compare-picks">
          {compare.map(({ model: m }) => (
            <button
              type="button"
              className="tag"
              key={m.id}
              data-tooltip={m.id}
              onClick={() => remove(m.id)}
              aria-label={'移除 ' + m.id}
            >
              <span>{m.id}</span> <X size={14} />
            </button>
          ))}
        </div>
        <OpticalButton variant="ghost" onClick={() => setSelected([])}>
          清空
        </OpticalButton>
        <OpticalButton variant="primary" onClick={() => open(true)}>
          <Columns3 size={16} />
          并排对比
        </OpticalButton>
      </section>
      {opened && (
        <OptionalPanel close={close} fallback={<span role="status">正在载入对比…</span>}>
          <ModelComparison
            items={compare}
            view={view}
            showWarnings={showWarnings}
            close={close}
            select={(id, group) =>
              setSelected((prev) => prev.map((entry) => (entry.id === id ? { id, group } : entry)))
            }
          />
        </OptionalPanel>
      )}
    </>
  )
  return { panel, action, stars, state }
}
