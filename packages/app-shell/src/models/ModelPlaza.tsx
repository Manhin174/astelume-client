import { lazy, memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronRight, Grid2X2, List, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import { catalogGroups, safeGroup } from '@astelume/core-sdk'
import {
  bindOpticalEffects,
  OpticalButton,
  OpticalCheckbox,
  SegmentedPill,
  Skeleton,
} from '@astelume/ui-kit'
import {
  contextSize,
  CopyButton,
  Empty,
  PageHeading,
  ProviderMark,
  SearchBar,
  SelectField,
  SourceBadge,
  Verification,
} from '../shared'
import { useShell } from '../context'
import { readPreference, savePreference } from '../appearance'
import {
  defaultPlaza,
  modelTags,
  plazaPreferences,
  type PlazaPreferences,
} from './filterPreferences'
import { GroupLinks, useModelBridge } from './ModelBridge'
import { Estimator } from './Estimator'
import { ModelAction, ModelLabels, ModelPrice } from './PriceDetails'
import { DeferredPanel } from '../OptionalPanel'
import {
  all,
  billingMode,
  cardColumns,
  endpointNames,
  prepareRows,
  groupOption,
  modeLabels,
  quote,
  scenario,
  sortOptions,
  type Filter,
  type PlazaRow,
} from './prices'
import './models.css'
const Detail = lazy(() => import('./ModelDetail').then((m) => ({ default: m.Detail })))

function Identity({ row, show }: { row: PlazaRow; show: () => void }) {
  const { model: m } = row
  return (
    <>
      <div className="model-identity">
        <ProviderMark provider={m.provider} icon={m.icon} size={36} />
        <div className="model-name">
          <button type="button" onClick={show} className="mono" data-tooltip={m.id}>
            {m.id}
          </button>
          <span className="subtle" data-tooltip={m.provider}>
            {m.provider}
          </span>
        </div>
        <CopyButton value={m.id} label="复制 ID" text />
      </div>
      {m.description && <p className="plaza-description">{m.description}</p>}
    </>
  )
}
function Loading({ table }: { table: boolean }) {
  return (
    <div role="status" aria-label="正在加载模型目录" className={table ? 'stack' : 'model-columns'}>
      {Array.from({ length: 6 }, (_, i) => (
        <div className="panel padded stack" key={i}>
          <Skeleton width="64%" height={22} />
          <Skeleton height={14} />
          {!table && (
            <>
              <Skeleton width="83%" />
              <Skeleton height={64} />
              <Skeleton width="45%" height={26} />
            </>
          )}
        </div>
      ))}
    </div>
  )
}
const singleColumn = () => window.matchMedia?.('(max-width: 767px)')
function subscribeLayout(changed: () => void) {
  const media = singleColumn()
  media?.addEventListener?.('change', changed)
  return () => media?.removeEventListener?.('change', changed)
}
export function ModelPlaza() {
  useEffect(() => bindOpticalEffects(document), [])
  const { gateway } = useShell()
  const scope = gateway.catalog.source === 'demo' ? 'demo' : gateway.historyScope
  const storageKey = 'astelume.plaza.filters.v1.' + encodeURIComponent(scope)
  return <Plaza key={storageKey} storageKey={storageKey} />
}

function Plaza({ storageKey }: { storageKey: string }) {
  const { gateway, destination, clearDestination, notify } = useShell()
  const { catalog, refreshing, refresh } = gateway
  const account = catalog.source === 'live' ? gateway.account : undefined
  const intent = destination?.page === 'models' ? destination : undefined
  const [saved, setSaved] = useState<unknown>(() => readPreference(storageKey, null))
  const [query, search] = useState(intent?.model ?? '')
  // Entering the plaza with a targeted model must not build the entire grid.
  const [retainCards, retain] = useState(false)
  const prefs = useMemo(
    () => plazaPreferences(saved, catalog, account, gateway.containsSecret),
    [saved, catalog, account],
  )
  const { layout, view } = prefs
  const criteria = useMemo(() => ({ ...prefs.criteria, query }), [prefs, query])
  function save(changes: Partial<PlazaPreferences>) {
    const next = plazaPreferences(
      { ...prefs, ...changes },
      catalog,
      account,
      gateway.containsSecret,
    )
    retain(false)
    setSaved(next)
    if (
      gateway.containsSecret(storageKey + JSON.stringify(next)) ||
      !savePreference(storageKey, next)
    )
      notify('筛选仅在本页生效，未能保存本地偏好')
  }
  function patch(changes: Partial<Filter>) {
    save({ criteria: { ...prefs.criteria, ...changes } })
  }
  function reset() {
    search('')
    save(defaultPlaza)
  }
  const [expanded, expand] = useState(false)
  const [detail, open] = useState<string | undefined>(intent?.model)
  useEffect(() => {
    if (!intent) return
    retain(false)
    search(intent.model)
    setSaved({ ...prefs, criteria: { ...all, group: intent.group ?? '' } })
    open(intent.model)
    clearDestination()
  }, [intent])
  const { group, provider, mode, ability, protocol, verification, showWarnings, order } = criteria
  const bridge = useModelBridge(catalog.models, view, group, showWarnings)
  const match = useMemo(
    () => prepareRows(catalog.models, prefs.criteria, bridge.stars, account, account?.token),
    [catalog, prefs.criteria, bridge.stars, account],
  )
  const list = useMemo(() => match(query), [match, query])
  // CSS order alone leaves mobile keyboard navigation in two columns.
  // One actual parent also preserves estimates when a preceding result
  // disappears and would otherwise switch every subsequent card's column.
  const narrow = useSyncExternalStore(
    subscribeLayout,
    () => singleColumn()?.matches ?? false,
    () => false,
  )
  const loading = refreshing && !gateway.cachedCatalog
  const columns = useMemo(
    () => (layout === 'cards' ? cardColumns(retainCards ? match('') : list, list, narrow) : []),
    [layout, retainCards, list, match, narrow],
  )
  const current = list.find((r) => r.model.id === detail)
  const vendors = useMemo(() => {
    const names = new Map(
      catalog.vendors?.map((v) => [v.name, { icon: v.icon, count: 0, description: v.description }]),
    )
    for (const m of catalog.models) {
      const row = names.get(m.provider)
      if (row) row.count++
      else names.set(m.provider, { icon: m.icon, count: 1, description: undefined })
    }
    return [...names].sort(([a, x], [b, y]) => y.count - x.count || a.localeCompare(b))
  }, [catalog])
  const groups = useMemo(
    () => catalogGroups(catalog, account).filter((g) => showWarnings || safeGroup(g)),
    [catalog, account, showWarnings],
  )
  const endpoints = useMemo(() => [...new Set(catalog.models.flatMap(endpointNames))], [catalog])
  const abilities = useMemo(() => modelTags(catalog), [catalog])
  const lookup = (values: string[], label: string) => [
    { value: '', label },
    ...values.map((value) => ({ value, label: value })),
  ]
  const active =
    layout !== 'cards' ||
    view.unit !== '1M' ||
    view.recharge ||
    Object.keys(all).some((key) => criteria[key as keyof Filter] !== all[key as keyof Filter])
  return (
    <>
      <PageHeading
        title={
          <>
            模型广场<span className="plaza-subhead">与实时报价</span>
          </>
        }
        meta={
          <>
            {gateway.cachedCatalog ? (
              <span className="tag">有效缓存</span>
            ) : (
              <SourceBadge source={catalog.source} />
            )}
            {gateway.demo && catalog.source === 'live' && (
              <span className="tag">推理 · 本地演示模式</span>
            )}
          </>
        }
      >
        <OpticalButton
          disabled={refreshing}
          variant="ghost"
          className="refresh-catalog"
          aria-label={refreshing ? '更新中' : '刷新报价'}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          <span>{refreshing ? '更新中' : '刷新报价'}</span>
        </OpticalButton>
        <SegmentedPill
          label="展示方式"
          value={layout}
          onChange={(layout) => save({ layout })}
          className="view-switch"
          options={[
            {
              value: 'cards',
              label: (
                <>
                  <Grid2X2 size={15} />
                  <span>卡片</span>
                </>
              ),
              ariaLabel: '卡片视图',
            },
            {
              value: 'table',
              label: (
                <>
                  <List size={16} />
                  <span>表格</span>
                </>
              ),
              ariaLabel: '表格视图',
            },
          ]}
        />
      </PageHeading>
      <div className="filters panel padded">
        <div className="search-line">
          <SearchBar
            value={criteria.query}
            onChange={(next) => {
              if (!query.trim() && !loading && layout === 'cards') retain(true)
              search(next)
            }}
            placeholder="搜索模型、厂商、简介、标签或分组"
          />
          <div className="filter-chips providers" role="group" aria-label="供应商">
            {vendors
              .filter(([, info]) => info.count > 0)
              .slice(0, 4)
              .map(([name, info]) => (
                <button
                  type="button"
                  key={name}
                  aria-pressed={provider === name}
                  onClick={() => patch({ provider: provider === name ? '' : name })}
                >
                  <ProviderMark provider={name} icon={info.icon} size={19} /> {name}{' '}
                  <small>{info.count}</small>
                </button>
              ))}
          </div>
          <OpticalButton
            className="filter-more"
            aria-expanded={expanded}
            variant={expanded ? 'tint' : 'secondary'}
            onClick={() => expand(!expanded)}
          >
            <SlidersHorizontal size={16} />
            筛选
          </OpticalButton>
        </div>
        <div className={'filter-body ' + (expanded ? 'show-filters' : '')}>
          <div className="price-selects">
            <SelectField
              label="按厂商筛选"
              value={provider}
              onChange={(provider) => patch({ provider })}
              options={[
                { value: '', label: '全部厂商 · ' + vendors.length },
                ...vendors.map(([name, info]) => ({
                  label: name,
                  value: name,
                  badge: info.count,
                  icon: <ProviderMark provider={name} icon={info.icon} size={22} />,
                  subtitle: info.description,
                })),
              ]}
            />
            <SelectField
              label="按分组筛选"
              value={group}
              onChange={(group) => patch({ group })}
              options={[{ value: '', label: '全部分组' }, ...groups.map(groupOption)]}
            />
            <SelectField
              label="计费模式"
              value={mode}
              onChange={(mode) => patch({ mode })}
              options={[
                { value: '', label: '全部计费模式' },
                ...Object.entries(modeLabels).map(([value, label]) => ({ value, label })),
              ]}
            />
            <SelectField
              label="端点协议"
              value={protocol}
              onChange={(protocol) => patch({ protocol })}
              options={lookup(endpoints, '全部端点协议')}
            />
            <SelectField
              label="能力标签"
              value={ability}
              onChange={(ability) => patch({ ability })}
              options={lookup(abilities, '全部能力')}
            />
            <SelectField
              label="验收状态"
              value={verification}
              onChange={(verification) => patch({ verification })}
              options={[
                { value: '', label: '全部验收状态' },
                { value: 'verified', label: '已验收' },
                { value: 'untested', label: '未测试' },
                { value: 'degraded', label: '异常' },
              ]}
            />
          </div>
          <div className="plaza-checks">
            <OpticalCheckbox
              checked={criteria.favorites}
              onChange={(favorites) => patch({ favorites })}
            >
              仅看收藏
            </OpticalCheckbox>
            <OpticalCheckbox
              checked={criteria.accountOnly}
              disabled={!account}
              onChange={(accountOnly) => patch({ accountOnly })}
            >
              仅看当前账号可用
            </OpticalCheckbox>
            <OpticalCheckbox
              checked={showWarnings}
              onChange={(showWarnings) =>
                patch({
                  showWarnings,
                  group:
                    !showWarnings && groups.find((g) => g.name === group)?.cautionGroup
                      ? ''
                      : group,
                })
              }
            >
              显示已弃用与警示分组
            </OpticalCheckbox>
            {catalog.source === 'live' && (
              <button
                type="button"
                className="link"
                aria-pressed={criteria.quoted}
                onClick={() => patch({ quoted: !criteria.quoted })}
              >
                有分组报价
              </button>
            )}
          </div>
        </div>
        <div className="plaza-pricing">
          <SelectField
            label="排序方式"
            value={order}
            onChange={(order) => patch({ order })}
            options={sortOptions}
          />
          <SegmentedPill
            label="Token 单位"
            value={view.unit}
            onChange={(unit) => save({ view: { ...view, unit } })}
            options={[
              { value: '1M', label: '1M' },
              { value: '1K', label: '1K' },
            ]}
          />
          <SegmentedPill
            label="价格口径"
            value={view.recharge ? 'recharge' : 'list'}
            onChange={(v) => save({ view: { ...view, recharge: v === 'recharge' } })}
            options={[
              { value: 'list', label: '标价' },
              {
                value: 'recharge',
                label: '充值折算价',
                disabled: !catalog.status?.usdExchangeRate || catalog.status?.price == null,
              },
            ]}
          />
        </div>
      </div>
      <div className="result-caption spread">
        <span>
          共 <b className="mono">{list.length}</b> 个模型　
          {catalog.source === 'demo' ? (
            '价格与验收仅为演示'
          ) : group ? (
            '已按分组折算'
          ) : (
            <>
              安全分组最低参考价<span className="explanation">，未知显示 —</span>
            </>
          )}
        </span>
        {active && (
          <button type="button" className="link" onClick={reset}>
            <X size={14} />
            清空筛选
          </button>
        )}
      </div>
      {!loading && !list.length && (
        <Empty>
          没有符合条件的模型<OpticalButton onClick={reset}>重置筛选</OpticalButton>
        </Empty>
      )}
      {loading ? (
        <Loading table={layout === 'table'} />
      ) : layout === 'cards' ? (
        <div className={list.length ? 'model-columns' : undefined} hidden={!list.length}>
          {columns.map(({ rows, id }) => (
            <div key={id} className="model-column">
              {rows.map(({ row, hidden }) => (
                <article
                  key={row.model.id}
                  className={hidden ? undefined : 'model-card panel padded opt-spotlight'}
                  aria-label={row.model.id}
                  hidden={hidden}
                >
                  <ModelCard
                    row={row}
                    open={open}
                    view={view}
                    group={group}
                    action={bridge.action}
                    choice={bridge.state(row.model.id)}
                  />
                </article>
              ))}
            </div>
          ))}
        </div>
      ) : !list.length ? null : (
        <div className="panel model-table">
          <table>
            <thead>
              <tr>
                <th>模型 ID</th>
                <th>协议与能力</th>
                <th>输入 / {view.unit}</th>
                <th>输出 / {view.unit}</th>
                <th>缓存读</th>
                <th>上下文</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((row) => {
                return (
                  <ModelTableRow
                    key={row.model.id}
                    row={row}
                    open={open}
                    view={view}
                    group={group}
                    action={bridge.action}
                    choice={bridge.state(row.model.id)}
                  />
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {bridge.panel}
      {current && (
        <DeferredPanel close={() => open(undefined)}>
          <Detail
            key={current.model.id + ':' + group}
            row={current}
            view={view}
            close={() => open(undefined)}
          />
        </DeferredPanel>
      )}
    </>
  )
}

type ResultProps = {
  row: PlazaRow
  open: (id: string) => void
  view: PlazaPreferences['view']
  group: string
  choice: ReturnType<ReturnType<typeof useModelBridge>['state']>
  action: ReturnType<typeof useModelBridge>['action']
}
const ModelCard = memo(function ModelCard({ row, open, view, group, action, choice }: ResultProps) {
  const { model: m, groups: prices, quote: priced } = row
  const show = () => open(m.id)
  const count = prices.filter(
    (g) => g.input != null || g.output != null || g.requestPrice != null,
  ).length

  return (
    <>
      <Identity row={row} show={show} />
      <ModelLabels model={m} />
      <div className="spread wrap">
        {m.source === 'demo' ? (
          <Verification status={m.verification} />
        ) : (
          <button className="link quote-overview" onClick={show}>
            {count} 条分组报价
          </button>
        )}
        {action(m, choice)}
      </div>
      <div className="subtle plaza-quote" data-tooltip={priced?.name}>
        {priced?.name ?? '暂无报价'}
        {priced?.ratio != null ? ' · ' + priced.ratio + '×' : ''}
      </div>
      <ModelPrice model={m} group={priced} view={view} />
      <GroupLinks model={m} view={view} group={group} row={row} />
      <Estimator
        card={row}
        model={m}
        initialGroup={group || undefined}
        groups={prices}
        view={view}
        key={group}
      />
      <footer className="spread wrap">
        <button className="link view-details" onClick={show}>
          模型详情
          <ChevronRight size={14} />
        </button>
        <ModelAction row={row} selected={group ? priced : undefined} />
      </footer>
    </>
  )
})
const ModelTableRow = memo(function ModelTableRow({
  row,
  open,
  view,
  group,
  action,
  choice,
}: ResultProps) {
  const { model: m, quote: g } = row
  const fixed = billingMode(m) === 'request'
  return (
    <tr>
      <td>
        <Identity row={row} show={() => open(m.id)} />
        {action(m, choice)}
      </td>
      <td>
        <ModelLabels model={m} />
        <small className="subtle" data-tooltip={g?.name}>
          {g?.name}
        </small>
      </td>
      {fixed ? (
        <td className="mono" colSpan={3} data-label="按次参考价">
          {scenario(m, g, view) || quote(m, g, 'fixed', view)}
        </td>
      ) : (
        (['p', 'c', 'cr'] as const).map((id, i) => (
          <td
            key={id}
            className="mono"
            data-label={['输入', '输出', '缓存读'][i] + ' / ' + view.unit}
          >
            {quote(m, g, id, view)}
          </td>
        ))
      )}
      <td className="mono" data-label="上下文">
        {contextSize(m.contextWindow)}
      </td>
      <td>
        <ModelAction row={row} selected={group ? g : undefined} />
      </td>
    </tr>
  )
})
