import { useMemo, useRef, useState } from 'react'
import {
  groupCost,
  isChatModel,
  groupTier,
  scaleTier,
  type PriceView,
  type Model,
  type ModelGroup,
} from '@astelume/core-sdk'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { Columns3 } from 'lucide-react'
import { contextSize, ProviderMark, SelectField, SourceBadge } from '../shared'
import { useShell } from '../context'
import { GroupLinks } from './ModelBridge'
import { ModelAction } from './PriceDetails'
import {
  availableRoutes,
  billingMode,
  endpointNames,
  groupOption,
  modeLabels,
  priceGroups,
  preferredQuote,
  priceText,
  scenario,
  type PlazaRow,
} from './prices'
import './comparison.css'

function TierCell({ m, g, view }: { m: Model; g?: ModelGroup; view: PriceView }) {
  const tiers = m.pricing.expression?.tiers
  if (!tiers) return '—'
  return (
    <div className="stack">
      {tiers.map((t, i) => {
        const tier = scaleTier(t, g?.ratio ?? null, m.pricing.status)
        return (
          <div key={i}>
            {t.condition || t.name} ·{' '}
            {tier?.fixed != null
              ? priceText(m, tier.fixed, view, false, g?.currency)
              : [tier?.rates.p, tier?.rates.c, tier?.rates.cr]
                  .map((v) => priceText(m, v, view, true, g?.currency))
                  .join(' / ')}
          </div>
        )
      })}
    </div>
  )
}

const defaults = { input: '10000', output: '2000' }
const valid = (s: string) => /^\d{1,9}$/.test(s) && Number(s) <= 100_000_000

function compareQuote(row: PlazaRow, view: PriceView, input: string, output: string, now: Date) {
  const { model, quote: group } = row
  const usage =
    valid(input) && valid(output)
      ? { inputTokens: Number(input), outputTokens: Number(output) }
      : null
  const tier =
    group && (valid(input) || !model.pricing.expression)
      ? groupTier(group, Number(input), now)
      : null
  const total = usage ? groupCost(group, usage, 0, now)?.total : null
  const price = (value?: number | null, perToken = true) =>
    priceText(model, value, view, perToken, group?.currency)
  const over = !!(
    usage &&
    tier?.fixed == null &&
    model.contextWindow &&
    usage.inputTokens + usage.outputTokens > model.contextWindow
  )
  return { ...row, tier, over, total: price(total, false), price }
}

type Column = ReturnType<typeof compareQuote>

function Summary({
  column,
  select,
  view,
}: {
  column: Column
  select: (model: string, group: string) => void
  view: PriceView
}) {
  const { model: m, groups, quote, tier, over, total, price } = column
  const fixed = tier?.fixed != null || billingMode(m) === 'request'
  const rates = tier?.rates
  return (
    <article className="compare-card" aria-label={m.id}>
      <header>
        <div className="row subtle">
          <ProviderMark provider={m.provider} icon={m.icon} size={24} />
          {m.provider}
        </div>
        <h3 className="mono">{m.id}</h3>
      </header>
      <div className="compare-group">
        <span className="subtle">分组</span>
        <SelectField
          label={'计价分组 ' + m.id}
          value={quote?.name ?? ''}
          onChange={(name) => select(m.id, name)}
          options={groups.map(groupOption)}
          placeholder={groups.length ? '请选择分组' : '未公开分组'}
          disabled={!groups.length}
        />
      </div>
      <div className="compare-cost">
        <span>{tier?.perImage ? '单张预估' : '单次预估'}</span>
        <strong className="mono" aria-live="polite" aria-label={m.id + ' 预估金额'}>
          {total}
        </strong>
      </div>
      <dl>
        <div>
          <dt>上下文</dt>
          <dd>{contextSize(m.contextWindow)}</dd>
        </div>
        <div>
          <dt>计费模式</dt>
          <dd>{modeLabels[billingMode(m)]}</dd>
        </div>
        {(
          [
            ['输入', 'p'],
            ['输出', 'c'],
            ['缓存读取', 'cr'],
            ['缓存创建', 'cc'],
          ] as const
        ).map(([label, key]) => (
          <div key={key}>
            <dt>
              {label} / {view.unit}
            </dt>
            <dd>{price(rates?.[key])}</dd>
          </div>
        ))}
        {fixed && (
          <div>
            <dt>{tier?.perImage ? '每张' : '每次'}</dt>
            <dd>{price(tier?.fixed, false)}</dd>
          </div>
        )}
      </dl>
      <div className="compare-action">
        {over && <small className="signal">用量超过上下文窗口</small>}
        {tier?.condition && <small className="subtle">{tier.condition}</small>}
        {quote && !column.routes.some((g) => g.name === quote.name) && (
          <small className="subtle">当前分组不可用</small>
        )}
        <ModelAction row={column} selected={quote} chatLabel="选用该模型开聊" />
      </div>
    </article>
  )
}

export default function ModelComparison({
  items,
  view,
  showWarnings,
  select,
  close,
}: {
  items: { model: Model; group?: string }[]
  view: PriceView
  showWarnings: boolean
  select: (id: string, group: string) => void
  close: () => void
}) {
  const { gateway, tryModel } = useShell()
  const [tokens, setTokens] = useState(defaults)
  const matrix = useRef<HTMLDivElement>(null)
  const rows = useMemo(
    () =>
      items.map(({ model, group }) => {
        const account = model.source === 'live' ? gateway.account : undefined
        const groups = priceGroups(model, account, showWarnings)
        const routes = availableRoutes(model, account, account?.token)
        const quote = preferredQuote(groups, group) ?? preferredQuote(groups)
        return { model, groups, routes, quote }
      }),
    [items, gateway.account, showWarnings],
  )
  const now = new Date()
  const columns = rows.map((row) => compareQuote(row, view, tokens.input, tokens.output, now))
  const arenaReady =
    rows.length >= 2 &&
    rows.length <= 3 &&
    rows.every(
      ({ model, quote, routes }) =>
        isChatModel(model) && routes.some((g) => !quote || g.name === quote.name),
    )
  const details = [
    ['供应商', ({ model }) => model.provider],
    ['计价分组', ({ quote }) => quote?.name ?? '—'],
    [
      '缓存写 5m · 1h · 12h',
      ({ tier, price }) =>
        [tier?.rates.cc, tier?.rates.cc1h, tier?.rates.cc12h].map((n) => price(n)).join(' / '),
    ],
    ['分层阶梯 · 入 / 出 / 读', ({ model, quote }) => <TierCell m={model} g={quote} view={view} />],
    [
      '按次 / 任务',
      ({ model, quote, tier, price }) =>
        scenario(model, quote, view) || price(tier?.fixed, false) + (tier?.perImage ? '/张' : ''),
    ],
    ['协议', ({ model }) => endpointNames(model).join(' · ') || '—'],
    ['能力', ({ model }) => model.capabilities.join(' · ') || '—'],
    ['分组 · 输入 / 输出', (row) => <GroupLinks model={row.model} row={row} view={view} prices />],
  ] satisfies [string, (row: Column) => React.ReactNode][]
  return (
    <ModalDrawer title="模型对比" onClose={close}>
      <div className="stack model-comparison">
        <div className="spread wrap">
          <div className="row">
            <SourceBadge source={gateway.catalog.source} />
            <span>
              {view.recharge ? '充值折算价' : '标价'} · {view.unit} Token
            </span>
          </div>
          <button
            className="link"
            type="button"
            onClick={() => {
              matrix.current?.focus({ preventScroll: true })
              matrix.current?.scrollIntoView({ block: 'start' })
            }}
          >
            查看完整参数
          </button>
        </div>
        <div className="spread wrap">
          <OpticalButton
            variant="primary"
            disabled={!arenaReady}
            onClick={() => {
              const [first, ...peers] = rows
              if (!first || !arenaReady) return
              tryModel(
                first.model,
                first.quote?.name,
                peers.map(({ model, quote }) => ({ ...model, selectedGroup: quote?.name })),
              )
            }}
          >
            <Columns3 size={16} />
            启动并行竞技 · {rows.length} 路
          </OpticalButton>
          <small className="subtle">
            {arenaReady
              ? '携带所选模型和分组，发送后再开始。'
              : '请选择 2–3 个可对话的模型和可用分组。'}
          </small>
        </div>
        <div className="compare-usage">
          {(['input', 'output'] as const).map((field) => (
            <label key={field}>
              {field === 'input' ? '输入' : '输出'} Token
              <input
                type="text"
                autoComplete="off"
                maxLength={32}
                inputMode="numeric"
                className="input mono"
                value={tokens[field]}
                aria-invalid={!valid(tokens[field])}
                onChange={(e) => setTokens({ ...tokens, [field]: e.target.value })}
              />
            </label>
          ))}
          <OpticalButton variant="ghost" onClick={() => setTokens(defaults)}>
            恢复默认
          </OpticalButton>
        </div>
        {(!valid(tokens.input) || !valid(tokens.output)) && (
          <small role="alert">请输入 0 至 1 亿之间的整数。</small>
        )}
        <div className="compare-cards" data-count={columns.length}>
          {columns.map((column) => (
            <Summary column={column} key={column.model.id} select={select} view={view} />
          ))}
        </div>
        <small className="subtle">
          每次按未命中缓存估算，按次或按张模型取单次参考价。—
          表示暂无报价或不适用。实际费用以账单为准。
        </small>
        <h3>完整参数与分组报价</h3>
        {columns.length === 3 && (
          <p className="compare-hint subtle">左右滑动表格，可查看第三款模型</p>
        )}
        <div
          className="comparison-scroll"
          tabIndex={0}
          role="region"
          aria-label="模型横向对比"
          ref={matrix}
        >
          <table data-models={columns.length}>
            <thead>
              <tr>
                <th scope="col">参数</th>
                {columns.map(({ model }) => (
                  <th key={model.id} scope="col" className="mono">
                    {model.id}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {details.map(([name, render]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  {columns.map((row) => (
                    <td key={row.model.id}>{render(row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </ModalDrawer>
  )
}
