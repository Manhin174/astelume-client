import { useState } from 'react'
import { Calculator, ChevronDown } from 'lucide-react'
import {
  PRESETS,
  groupCost,
  groupTier,
  displayPrice,
  safeGroup,
  type PriceView,
  type CostPreset,
  type Model,
  type ModelGroup,
} from '@astelume/core-sdk'
import { SegmentedPill } from '@astelume/ui-kit'
import { money, SelectField } from '../shared'
import { groupOption, preferredQuote, type PlazaRow } from './prices'

type Estimate = {
  expanded: boolean
  local?: string
  preset: CostPreset
  custom?: { input: number; output: number }
  read: number
}
// A search can move an individual model to the other column. Remember edits
// only for this ordered catalogue. The detail dialog keeps independent state.
const edits = new WeakMap<PlazaRow, Estimate>()

const options = Object.entries(PRESETS).map(([value, p]) => ({
  value: value as CostPreset,
  label: p.label,
}))
export function Estimator({
  model,
  initialGroup,
  open = false,
  card,
  groups,
  view,
  onGroup,
}: {
  model: Model
  initialGroup?: string
  open?: boolean
  card?: PlazaRow
  groups: ModelGroup[]
  view: PriceView
  onGroup?: (name: string) => void
}) {
  const [estimate, setEstimate] = useState<Estimate>(
    () =>
      (card && edits.get(card)) ?? {
        expanded: open,
        local: initialGroup,
        preset: 'short-chat',
        read: 0,
      },
  )
  const { expanded, local, preset, custom, read } = estimate
  const update = (patch: Partial<Estimate>) => {
    const next = { ...estimate, ...patch }
    if (card) edits.set(card, next)
    setEstimate(next)
  }
  const available = expanded ? groups.filter(safeGroup) : []
  const selected =
    preferredQuote(available, onGroup ? initialGroup : local) ?? preferredQuote(available)
  const usage = custom ?? PRESETS[preset]
  const tier = selected && groupTier(selected, usage.input)
  const cost = expanded
    ? groupCost(selected, { inputTokens: usage.input, outputTokens: usage.output }, read)
    : null
  const total = expanded ? displayPrice(cost?.total, model.pricing.status, view, false) : null
  const group = selected?.name ?? ''
  const change = (id: string) => {
    update({ local: id })
    onGroup?.(id)
  }
  return (
    <div className={'estimator ' + (expanded ? 'open' : '')}>
      <button
        type="button"
        className="estimate-toggle"
        aria-expanded={expanded}
        onClick={() => update({ expanded: !expanded })}
      >
        <Calculator size={16} />
        分组成本估算器
        <ChevronDown size={16} />
      </button>
      {expanded && (
        <div className="estimate-body">
          <div className="estimate-setting">
            <span>计费分组</span>
            {available.length > 0 &&
            available.length <= 3 &&
            available.every((g) => g.name.length <= 8) ? (
              <SegmentedPill
                label="计费分组"
                value={group}
                onChange={change}
                options={available.map((g) => ({ value: g.name, label: g.name }))}
              />
            ) : (
              <SelectField
                label="计费分组"
                value={group}
                onChange={change}
                options={available.map(groupOption)}
                placeholder="未公开分组"
              />
            )}
          </div>
          {tier?.fixed == null && (
            <>
              <div className="estimate-setting">
                <span>使用场景</span>
                <SegmentedPill
                  label="使用场景"
                  value={custom ? '' : preset}
                  onChange={(v) => {
                    update({ preset: v || preset, custom: undefined, read: 0 })
                  }}
                  options={options}
                />
              </div>
              <div className="estimate-numbers">
                {(['input', 'output'] as const).map((field) => (
                  <label key={field}>
                    {field === 'input' ? '输入' : '输出'} Token
                    <input
                      className="input mono"
                      type="number"
                      min={0}
                      max={100000000}
                      value={usage[field]}
                      onChange={(e) =>
                        update({
                          custom: {
                            ...usage,
                            [field]: Math.min(
                              100000000,
                              Math.max(0, Math.floor(Number(e.target.value))),
                            ),
                          },
                        })
                      }
                    />
                  </label>
                ))}
                {tier?.rates.cr != null && (
                  <label>
                    其中缓存读
                    <input
                      className="input mono"
                      type="number"
                      min={0}
                      max={usage.input}
                      value={read}
                      onChange={(e) =>
                        update({
                          read: Math.min(
                            usage.input,
                            Math.max(0, Math.floor(Number(e.target.value))),
                          ),
                        })
                      }
                    />
                  </label>
                )}
              </div>
            </>
          )}
          <div className="estimate-result">
            <div>
              <span>{tier?.perImage ? '单张估算' : '单次估算'}</span>
              <strong className="mono" aria-label="估算金额">
                {total != null && total > 0 && total < 0.00005
                  ? money(total, model.pricing.currency, 8)
                  : money(total, model.pricing.currency, 4)}
              </strong>
            </div>
            <div>
              <span>分组倍率</span>
              <b className="mono">{selected?.ratio != null ? selected.ratio + '×' : '—'}</b>
            </div>
          </div>
          <small>
            {view.recharge ? '充值折算价' : '标价'}
            {tier?.condition ? ' · ' + tier.condition : ''}
          </small>
          {cost === null && <small>倍率、缓存用量或单价待确认，暂不估算。</small>}
        </div>
      )}
    </div>
  )
}
