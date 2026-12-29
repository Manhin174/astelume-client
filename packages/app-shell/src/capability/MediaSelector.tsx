import { useState } from 'react'
import {
  catalogGroups,
  defaultGroup,
  groupTier,
  listPrice,
  mediaKind,
  modelGroups,
  safeGroup,
  safeFallbacks,
  type Model,
  type ModelGroup,
  type BillingFactor,
} from '@astelume/core-sdk'
import { OpticalSelect, ProviderMark } from '@astelume/ui-kit'
import { useShell } from '../context'
import { groupOption, quote, scenario } from '../models/prices'

export type Medium = 'image' | 'video' | 'tts' | 'stt'
export type MediaChoice = { model: string; group?: string }
const manualIds = { image: 'gpt-image-1', video: 'sora-2', tts: 'tts-1', stt: 'whisper-1' }
const titles = { image: '图像', video: '视频', tts: '语音合成', stt: '语音转写' }
const factors: Partial<Record<BillingFactor, string>> = {
  p: '输入',
  c: '输出',
  img: '图像输入',
  img_o: '图像输出',
  ai: '音频输入',
  ao: '音频输出',
}

function reference(model: Model | undefined, selected?: ModelGroup) {
  const tier = selected && groupTier(selected)
  if (!model || !selected || !tier) return '暂无当前线路报价，请核对网关计费。'
  if (tier.fixed != null)
    return quote(model, selected, 'fixed', listPrice) + (tier.perImage ? ' / 张' : ' / 次')
  const parts = (Object.keys(factors) as BillingFactor[])
    .filter((k) => tier.rates[k] != null)
    .map((k) => factors[k] + ' ' + quote(model, selected, k, listPrice))
  return parts.length
    ? parts.join(' · ') + ' / 1M Token' + (tier.condition ? ' · 首档' : '')
    : '暂无当前线路报价，请核对网关计费。'
}

export function useMediaModel(kind: Medium) {
  const { gateway } = useShell()
  const [values, setValues] = useState<Partial<Record<Medium, MediaChoice>>>({})
  const models = gateway.sessionModels ?? gateway.routingCatalog.models
  const candidates = models.filter(
    (m) =>
      !m.deprecated &&
      (mediaKind(m.id, m.endpoints) === kind ||
        (!mediaKind(m.id, m.endpoints) &&
          ((kind === 'image' && m.capabilities.includes('生图')) ||
            (kind === 'video' && m.capabilities.includes('视频'))))),
  )
  const value = values[kind]?.model ?? candidates[0]?.id ?? manualIds[kind]
  const model = value.trim()
  const entry =
    models.find((m) => m.id === model) ?? gateway.routingCatalog.models.find((m) => m.id === model)
  const rows = modelGroups(entry, gateway.account, gateway.account?.token)
  // Third-party models may not have per-model metadata. Offer the published routes without inventing a rate.
  if (!entry && !gateway.account)
    for (const item of catalogGroups(gateway.routingCatalog)) {
      rows.push({ ...item, input: null, output: null, currency: 'USD' })
    }
  const safe = rows.filter(safeGroup)
  const options = safe.length === rows.length ? safe : safe.filter((g) => g.name !== 'auto')
  const group = defaultGroup(
    rows,
    values[kind]?.group,
    entry ? options.find((g) => g.name !== 'auto')?.name : undefined,
  )
  const selected = options.find((g) => g.name === group)
  const permitted =
    !!selected &&
    !entry?.deprecated &&
    (!gateway.sessionModels || models.some((m) => m.id === model)) &&
    !gateway.containsSecret(model) &&
    !gateway.containsSecret(selected.name)
  const choose = (choice: MediaChoice, target: Medium = kind) =>
    setValues((old) => ({ ...old, [target]: choice }))
  return {
    kind,
    candidates,
    value,
    model,
    group,
    selected,
    entry,
    permitted,
    options,
    choose,
    fallbacks: safeFallbacks(options),
  }
}

export function MediaSelector({
  route,
  disabled,
}: {
  route: ReturnType<typeof useMediaModel>
  disabled?: boolean
}) {
  const { kind, candidates, value, model, entry, options, selected, choose } = route
  return (
    <>
      <div className="field">
        {titles[kind]}模型
        <OpticalSelect
          label={titles[kind] + '模型'}
          value={candidates.some((m) => m.id === model) ? model : ''}
          disabled={disabled}
          searchable={candidates.length > 5}
          onChange={(model) => choose({ model })}
          options={[
            ...candidates.map((m) => ({
              value: m.id,
              label: m.id,
              subtitle: m.provider,
              icon: <ProviderMark provider={m.provider} />,
            })),
            { value: '', label: '手动输入模型 ID' },
          ]}
        />
      </div>
      <label className="field">
        模型 ID
        <input
          className="input mono"
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          maxLength={160}
          placeholder="请填写网关支持的模型 ID"
          value={value}
          onChange={(e) => choose({ model: e.target.value })}
        />
      </label>
      <div className="field">
        请求分组
        <OpticalSelect
          label="请求分组"
          value={selected?.name ?? ''}
          options={options.map(groupOption)}
          disabled={disabled}
          placeholder="暂无可安全使用的分组"
          onChange={(group) => choose({ model: value, group })}
        />
      </div>
      <div className="studio-price">
        <strong>参考价</strong> {reference(entry, selected)}
        {entry?.pricing.usageExamples?.map((_, i) => (
          <div key={i}>{scenario(entry, selected, listPrice, i)}</div>
        ))}
        {!entry && <div>当前目录无记录。手填 ID 仅供已确认支持的兼容网关使用。</div>}
        {!route.permitted && (
          <div role="status" className="signal">
            请核对凭据、可用模型与安全分组。
          </div>
        )}
      </div>
    </>
  )
}
