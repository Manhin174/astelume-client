import { ArrowUpRight } from 'lucide-react'
import { groupTier, type PriceView, type Model, type ModelGroup } from '@astelume/core-sdk'
import { OpticalButton, StatusPill } from '@astelume/ui-kit'
import { contextSize } from '../shared'
import { useShell } from '../context'
import {
  billingMode,
  modeLabels,
  isMedia,
  endpointNames,
  quote,
  scenario,
  type PlazaRow,
} from './prices'
export function ModelLabels({ model }: { model: Model }) {
  return (
    <div className="row wrap model-pills">
      {model.deprecated && <StatusPill tone="negative">已弃用</StatusPill>}
      <span className="tag mode-tag">{modeLabels[billingMode(model)]}</span>
      {model.pricing.mode === 'tiered_expr' && billingMode(model) === 'request' && (
        <span className="tag">分层表达式</span>
      )}
      {endpointNames(model).map((p) => (
        <span key={p} className="tag">
          {p}
        </span>
      ))}
      {model.capabilities
        .filter((c) => c !== '视觉' || !model.capabilities.includes('多模态'))
        .map((c) => (
          <span key={c} className="cap-label">
            {c}
          </span>
        ))}
    </div>
  )
}
export function ModelPrice({
  model,
  group,
  view,
}: {
  model: Model
  group?: ModelGroup
  view: PriceView
}) {
  const tier = group && groupTier(group)
  return (
    <>
      <div className="model-prices">
        {billingMode(model) === 'request' ? (
          <div>
            <span>{tier?.perImage ? '单张价格' : '按次参考价'}</span>
            <strong>{quote(model, group, 'fixed', view)}</strong>
          </div>
        ) : (
          <>
            <div>
              <span>输入 / {view.unit}</span>
              <strong>{quote(model, group, 'p', view)}</strong>
            </div>
            <div>
              <span>输出 / {view.unit}</span>
              <strong>{quote(model, group, 'c', view)}</strong>
            </div>
            <div>
              <span>缓存读 / {view.unit}</span>
              <strong>{quote(model, group, 'cr', view)}</strong>
            </div>
          </>
        )}
        <div>
          <span>上下文</span>
          <strong>{contextSize(model.contextWindow)}</strong>
        </div>
      </div>
      {model.pricing.usageExamples?.length ? <small>{scenario(model, group, view)}</small> : null}
    </>
  )
}

export function ModelAction({
  row,
  selected,
  chatLabel = '在工作台试用',
}: {
  row: PlazaRow
  selected?: ModelGroup
  chatLabel?: string
}) {
  const { openDestination, tryModel } = useShell()
  const media = isMedia(row.model)
  const group = selected?.name
  const allowed =
    !row.model.deprecated &&
    !row.model.capabilities.includes('向量') &&
    row.routes.some((g) => !group || g.name === group)
  return (
    <OpticalButton
      variant="tint"
      disabled={!allowed}
      onClick={() =>
        media
          ? openDestination({ page: 'studio', model: row.model.id, group })
          : tryModel(row.model, group)
      }
    >
      {media ? '前往多模态工坊' : chatLabel}
      <ArrowUpRight size={15} />
    </OpticalButton>
  )
}
