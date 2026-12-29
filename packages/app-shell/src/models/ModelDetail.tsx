import { useState } from 'react'
import { FlaskConical } from 'lucide-react'
import {
  scaleTier,
  safeGroup,
  type PriceView,
  type Model,
  type ModelGroup,
  type BillingFactor,
} from '@astelume/core-sdk'
import { OpticalButton, ModalDrawer, CodeFrame } from '@astelume/ui-kit'
import { ProviderMark, SourceBadge, CopyButton, SelectField } from '../shared'
import { useShell } from '../context'
import {
  billingMode,
  isMedia,
  priceText,
  quote,
  scenario,
  groupOption,
  type PlazaRow,
} from './prices'
import { Estimator } from './Estimator'

import { ModelAction, ModelLabels, ModelPrice } from './PriceDetails'
function example(m: Model) {
  const kind = isMedia(m)
  const model = m.id
  const prompt = '请介绍这个模型'
  if (kind === 'image' || kind === 'video')
    return {
      path: kind === 'video' ? '/v1/videos' : '/v1/images/generations',
      data: { model, prompt: '山间日落' },
    }
  if (kind === 'tts')
    return { path: '/v1/audio/speech', data: { model, input: prompt, voice: 'alloy' } }
  if (kind === 'stt')
    return {
      path: '/v1/audio/transcriptions · multipart/form-data',
      data: { model, file: '本地录音文件' },
    }
  if (m.endpoints?.includes('embeddings'))
    return { path: '/v1/embeddings', data: { model, input: prompt } }
  const messages = [{ role: 'user', content: prompt }]
  switch (m.protocols[0]) {
    case 'openai-responses':
      return { path: '/v1/responses', data: { model, input: prompt } }
    case 'anthropic-messages':
      return { path: '/v1/messages', data: { model, messages, max_tokens: 1024 } }
    case 'gemini':
      return {
        path: '/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
        data: { contents: [{ role: 'user', parts: [{ text: prompt }] }] },
      }
    default:
      return { path: '/v1/chat/completions', data: { model, messages } }
  }
}
const tierFields: [BillingFactor, string][] = [
  ['p', '输入'],
  ['c', '输出'],
  ['cr', '缓存读'],
  ['cc', '写 5m'],
  ['cc1h', '写 1h'],
  ['cc12h', '写 12h'],
  ['img', '图像输入'],
  ['img_o', '图像输出'],
  ['img_cr', '图像缓存'],
  ['ai', '音频输入'],
  ['ao', '音频输出'],
]
export function Detail({
  row,
  view,
  close,
}: {
  row: PlazaRow
  view: PriceView
  close: () => void
}) {
  const { model, groups, routes } = row
  const { gateway, connect, tryModel, openDestination, copy } = useShell()
  const [group, set] = useState(row.quote?.name)
  const chosen = groups.find((g) => g.name === group) ?? row.quote
  const exampleBody = example(model)
  const tiers = model.pricing.expression?.tiers
  const fields = tierFields.filter(
    ([field], i) =>
      i < 6 || tiers?.some((t) => t.rates[field] != null) || model.pricing.rates?.[field] != null,
  )
  const media = isMedia(model)
  const text = !media && !model.capabilities.includes('向量')
  const canUse = (g?: ModelGroup) =>
    !model.deprecated && routes.some((r) => !g || r.name === g.name)
  const request = billingMode(model) === 'request'
  return (
    <ModalDrawer
      title="模型详情"
      onClose={close}
      footer={
        <>
          <OpticalButton onClick={() => connect()}>一键接入</OpticalButton>
          {text && (
            <OpticalButton
              disabled={!canUse(chosen)}
              onClick={() =>
                openDestination({ page: 'eval', model: model.id, group: chosen?.name })
              }
            >
              <FlaskConical size={15} />
              加入批量评测
            </OpticalButton>
          )}
          {(text || media) && <ModelAction row={row} selected={chosen} />}
        </>
      }
    >
      <div className="stack detail-model">
        <div className="spread wrap">
          <div className="row">
            <ProviderMark provider={model.provider} icon={model.icon} />
            <span>{model.provider}</span>
          </div>
          {gateway.cachedCatalog && model.source === 'live' ? (
            <span className="tag">有效缓存</span>
          ) : (
            <SourceBadge source={model.source} />
          )}
        </div>
        <div className="spread">
          <h2 className="mono">{model.id}</h2>
          <CopyButton value={model.id} label="复制 ID" text />
        </div>
        {model.description && <p>{model.description}</p>}
        <ModelLabels model={model} />
        <div className="spread wrap">
          <h3>
            {view.recharge ? '充值折算价' : '标价'} · {view.unit} Token
          </h3>
          <SelectField
            label="详情计价分组"
            value={chosen?.name ?? ''}
            onChange={set}
            options={groups.map(groupOption)}
            placeholder="未公布分组"
          />
        </div>
        {chosen?.description && <p className="subtle">{chosen.description}</p>}
        <ModelPrice model={model} view={view} group={chosen} />
        {tiers?.length ? (
          <section>
            <h3>分层阶梯价</h3>
            <div className="tariff-table" tabIndex={0} role="region" aria-label="全部阶梯价格">
              <table>
                <thead>
                  <tr>
                    <th>条件</th>
                    {request ? (
                      <th>按次 / 张</th>
                    ) : (
                      fields.map(([id, label]) => <th key={id}>{label}</th>)
                    )}
                  </tr>
                </thead>
                <tbody>
                  {tiers.map((t, i) => {
                    const value = scaleTier(t, chosen?.ratio ?? null, model.pricing.status)
                    return (
                      <tr key={i}>
                        <th scope="row">
                          {t.name}
                          <small>{t.condition}</small>
                        </th>
                        {request ? (
                          <td>{priceText(model, value?.fixed, view, false)}</td>
                        ) : (
                          fields.map(([id]) => (
                            <td key={id}>{priceText(model, value?.rates[id], view)}</td>
                          ))
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ) : model.pricing.mode === 'tiered_expr' ? (
          <p className="signal">无法解析计费规则，未估算价格。</p>
        ) : null}
        {!tiers && fields.length > 3 && (
          <div className="row wrap">
            {fields.slice(3).map(([id, label]) => {
              const rate = model.pricing.rates?.[id]
              return rate != null && chosen?.ratio != null ? (
                <span key={id} className="tag">
                  {label} {priceText(model, rate * chosen.ratio, view)}
                </span>
              ) : null
            })}
          </div>
        )}
        {model.pricing.usageExamples?.length ? (
          <section className="stack">
            <h3>任务用量示例</h3>
            {model.pricing.usageExamples.map((entry, index) => (
              <div key={index} className="quote-row">
                <strong>{scenario(model, chosen, view, index)}</strong>
                <p className="subtle">
                  {Object.entries(entry.facts)
                    .map(([k, v]) => k + ' ' + v)
                    .join(' · ')}
                </p>
              </div>
            ))}
            <small>未提供分场景计价规则时，仅列出按次参考价。实际费用以账单为准。</small>
          </section>
        ) : null}
        <h3>分组最终报价</h3>
        <div className="tariff-table" role="region" tabIndex={0} aria-label="分组最终价表">
          <table>
            <thead>
              <tr>
                <th>分组</th>
                <th>倍率</th>
                {request ? (
                  <th>按次 / 张</th>
                ) : (
                  <>
                    <th>输入</th>
                    <th>输出</th>
                    <th>缓存读</th>
                    <th>缓存写</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.name} data-warning={!safeGroup(g) || undefined}>
                  <th scope="row">
                    <button
                      className="link"
                      type="button"
                      disabled={!safeGroup(g) || !canUse(g) || !text}
                      onClick={() => tryModel(model, g.name)}
                    >
                      {g.name}
                      {!safeGroup(g) ? ' · 警示' : ''}
                    </button>
                    <small>{g.description}</small>
                  </th>
                  <td>{g.ratio != null ? g.ratio + '×' : '—'}</td>
                  {request ? (
                    <td>{quote(model, g, 'fixed', view)}</td>
                  ) : (
                    (['p', 'c', 'cr', 'cc'] as const).map((k) => (
                      <td key={k}>{quote(model, g, k, view)}</td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!groups.length && <small>未公布分组价格</small>}
        </div>
        <Estimator
          model={model}
          initialGroup={chosen?.name}
          open
          groups={groups}
          view={view}
          onGroup={set}
        />
        <h3>API 示例</h3>
        <code>POST {exampleBody.path}</code>
        <CodeFrame
          language="json"
          code={JSON.stringify(exampleBody.data, null, 2)}
          copy={copy}
          deferHighlight
        />
        <p className="notice">
          {model.source === 'demo'
            ? '离线样本仅用于演示。'
            : '价格来自当前网关，未知项显示为 —。分组表按首档或当前时段计算。'}
        </p>
      </div>
    </ModalDrawer>
  )
}
