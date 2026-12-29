import { useState } from 'react'
import { Calculator, Braces } from 'lucide-react'
import { cacheSavings, groupCost, groupTier, listPrice, safeGroup } from '@astelume/core-sdk'
import { OpticalButton, OpticalSlider, SegmentedPill } from '@astelume/ui-kit'
import { CopyButton, PageHeading, SectionTitle, SelectField, SourceBadge } from '../shared'
import { priceGroups, preferredQuote, priceText, groupOption } from '../models/prices'
import { useShell } from '../context'
import { formatSource, parseSource, structuralDiff, tokenEstimate, type Format } from './format'
import '../utilities.css'

export default function Toolbox() {
  const {
    gateway: { catalog, account },
  } = useShell()
  const [id, setId] = useState('')
  const [group, setGroup] = useState('')
  const [mode, setMode] = useState<'text' | 'tokens'>('text')
  const [quantity, setQuantity] = useState('10000')
  const [hit, setHit] = useState(60)
  const [text, setText] = useState('')
  const [output, setOutput] = useState('500')
  const [format, setFormat] = useState<Format>('JSON')
  const [before, setBefore] = useState('')
  const [after, setAfter] = useState('')
  const [result, setResult] = useState('')
  const [failed, setFailed] = useState(false)
  const models = catalog.models.filter(
    (m) => !m.deprecated && priceGroups(m, account).some(safeGroup),
  )
  const model =
    models.find((m) => m.id === id) ?? models.find((m) => m.pricing.rates?.cr != null) ?? models[0]
  const groups = model ? priceGroups(model, account) : []
  const selected = preferredQuote(groups, group) ?? preferredQuote(groups)
  const number = (text: string) =>
    /^\d{1,9}$/.test(text) && Number(text) <= 100_000_000 ? Number(text) : NaN
  const input = mode === 'text' ? tokenEstimate(text) : number(quantity)
  const expected = number(output)
  const tier = selected && groupTier(selected, Number.isFinite(input) ? input : 0)
  const fixed = tier?.fixed != null
  const canCache = !fixed && tier?.rates.cr != null
  const savings = cacheSavings(selected, input, expected, canCache ? hit : 0)
  const normal = groupCost(selected, { inputTokens: input, outputTokens: expected })
  const amount = (n: number | undefined) =>
    model && n != null ? (n < 0 ? '−' : '') + priceText(model, Math.abs(n), listPrice, false) : '—'
  function run(diff: boolean) {
    try {
      const value = diff
        ? structuralDiff(parseSource(format, before), parseSource(format, after)).join('\n') ||
          '结构相同'
        : formatSource(format, before)
      setFailed(false)
      setResult(value)
    } catch {
      setFailed(true)
      setResult('请检查语法、嵌套深度和长度。YAML 禁用别名和扩展标签。')
    }
  }
  const clear = () => {
    setResult('')
    setFailed(false)
  }
  return (
    <>
      <PageHeading title="开发者工具箱" meta={<SourceBadge source={catalog.source} />} />
      <div className="utility-grid">
        <section className="panel padded stack">
          <SectionTitle title="分层与 Prompt Cache 省钱计算器" icon={Calculator} />
          <div className="field">
            <span>估算模型</span>
            <SelectField
              label="估算模型"
              value={model?.id ?? ''}
              onChange={(value) => {
                setId(value)
                setGroup('')
              }}
              options={models.map((m) => ({ label: m.id, value: m.id, subtitle: m.provider }))}
              placeholder="暂无已报价模型"
            />
          </div>
          <div className="field">
            <span>分组</span>
            <SelectField
              label="计费分组"
              value={selected?.name ?? ''}
              options={groups.map(groupOption)}
              onChange={setGroup}
              placeholder="暂无可用分组"
            />
          </div>
          {!fixed && (
            <>
              <SegmentedPill
                label="输入方式"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'text', label: '提示词估算' },
                  { value: 'tokens', label: '手动 Token 数' },
                ]}
              />
              {mode === 'text' ? (
                <label className="field">
                  输入文本
                  <textarea
                    className="input"
                    rows={4}
                    value={text}
                    maxLength={500000}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="仅在浏览器本地估算，不发送提示词"
                  />
                </label>
              ) : (
                <label className="field">
                  输入 Token 数
                  <input
                    className="input mono"
                    type="number"
                    min={0}
                    max={100000000}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  />
                </label>
              )}
              <label className="field">
                预期输出 Tokens
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  max={100000000}
                  value={output}
                  onChange={(e) => setOutput(e.target.value)}
                />
              </label>
              <OpticalSlider
                aria-label="调整预期输出长度"
                value={Number.isFinite(expected) ? expected : 0}
                min={0}
                max={Math.max(32000, Number.isFinite(expected) ? expected : 0)}
                step={100}
                onChange={(n) => setOutput(String(n))}
              />
              <div className="field">
                <span>缓存命中率 · {canCache ? hit + '%' : '暂无缓存报价'}</span>
                <OpticalSlider
                  aria-label="缓存命中率"
                  value={canCache ? hit : 0}
                  unit="%"
                  min={0}
                  max={100}
                  step={1}
                  disabled={!canCache}
                  onChange={setHit}
                />
              </div>
            </>
          )}
          <div className="utility-result cache-cost" role="region" aria-label="本地费用对比">
            {tier?.condition && (
              <div className="spread wrap">
                <span>适用阶梯</span>
                <code>
                  {tier.condition} · {tier.name}
                </code>
              </div>
            )}
            {fixed ? (
              <div className="spread wrap">
                <span>{tier.perImage ? '每张参考价' : '每次参考价'}</span>
                <code>{amount(tier.fixed)}</code>
              </div>
            ) : (
              <>
                <div className="spread wrap">
                  <span>估计输入</span>
                  <code>{Number.isFinite(input) ? input.toLocaleString('en-US') : '—'} Tokens</code>
                </div>
                {canCache && (
                  <div className="spread wrap">
                    <span>缓存单价 / 1M</span>
                    <code>{amount(tier.rates.cr)}</code>
                  </div>
                )}
                <div className="spread wrap">
                  <span>标准无缓存费用</span>
                  <code>{amount(normal?.total)}</code>
                </div>
                <div className="spread wrap">
                  <span>缓存后预估实付</span>
                  <code>{amount(canCache ? savings?.cached : undefined)}</code>
                </div>
                <div className="spread wrap">
                  <strong>节省比例</strong>
                  <strong>{canCache && savings ? savings.percent.toFixed(2) + '%' : '—'}</strong>
                </div>
                <div className="spread wrap">
                  <span>单次节省</span>
                  <code>{amount(canCache ? savings?.saved : undefined)}</code>
                </div>
                <div className="spread wrap">
                  <span>千次节省</span>
                  <code>{amount(canCache ? savings?.thousand : undefined)}</code>
                </div>
              </>
            )}
          </div>
          <small className="subtle">
            {catalog.source === 'demo' ? '演示目录使用模拟缓存价。' : ''}
            {fixed
              ? '按张或按次计费不适用 Token 缓存折扣。'
              : '文本按中日韩字符约 1 Token、其他字符约 1/4 Token 粗估。命中部分按缓存读价计费，不含首次写入成本。'}
            仅在本机计算，缺少单价或倍率时显示 —，实际费用以网关账单为准。
          </small>
        </section>
        <section className="panel padded stack">
          <SectionTitle title="格式化与结构 Diff" icon={Braces}>
            <SelectField
              label="数据格式"
              value={format}
              options={(['JSON', 'YAML', 'TOML'] as const).map((value) => ({
                value,
                label: value,
              }))}
              onChange={(v) => {
                setFormat(v)
                clear()
              }}
            />
          </SectionTitle>
          <div className="utility-pair">
            <label className="field">
              原文
              <textarea
                spellCheck={false}
                className="input mono"
                rows={12}
                maxLength={200000}
                value={before}
                onChange={(e) => {
                  setBefore(e.target.value)
                  clear()
                }}
              />
            </label>
            <label className="field">
              对照文本
              <textarea
                spellCheck={false}
                className="input mono"
                rows={12}
                maxLength={200000}
                value={after}
                onChange={(e) => {
                  setAfter(e.target.value)
                  clear()
                }}
              />
            </label>
          </div>
          <div className="row wrap">
            <OpticalButton variant="primary" disabled={!before} onClick={() => run(false)}>
              格式化原文
            </OpticalButton>
            <OpticalButton disabled={!before || !after} onClick={() => run(true)}>
              对比结构
            </OpticalButton>
          </div>
          {result && (
            <div className="utility-result">
              <div className="spread">处理结果{!failed && <CopyButton value={result} text />}</div>
              <pre role={failed ? 'alert' : 'status'}>{result}</pre>
            </div>
          )}
          <p className="subtle">内容仅在本地处理。格式化会移除注释，结构对比忽略对象键顺序。</p>
        </section>
      </div>
    </>
  )
}
