import { useEffect, useMemo, useRef, useState } from 'react'
import {
  defaultLane,
  defaultGroup,
  mediaKind,
  redactPrivate,
  sampleCatalog,
} from '@astelume/core-sdk'
import { Download, FlaskConical, ListPlus, Plus, Play, Square, Upload, X } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { PageHeading, SectionTitle, SelectField, SourceBadge } from '../shared'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { useMetrics } from '../workbench/metrics'
import { oneShot, planFor } from '../workbench/oneShot'
import { inspect } from '../workbench/review'
import { money } from '../workbench/ModelStudio'
import {
  variables,
  expand,
  importCases,
  type Variables,
  type Cell,
  csvReport,
  rate,
  pool,
  success,
} from './bench'
import { availableRoutes, groupOption } from '../models/prices'
import { SuiteControls } from './SuiteControls'
import { summaries, type SuiteDraft, type Target } from './suites'
import './eval.css'

export default function Eval() {
  const { gateway } = useShell()
  const scope = gateway.demo
    ? 'demo'
    : gateway.historyScope + '#' + (gateway.account?.user.id ?? 'manual')
  return (
    <Bench scope={scope} key={scope + '#' + gateway.profileId + '#' + gateway.account?.token?.id} />
  )
}
// Scoped to the lifetime of this gateway client. Reopening the plaza can add a target without losing the draft.
const drafts = new WeakMap<object, SuiteDraft & { scope: string }>()
const initial = { model: '', group: '' }
function Bench({ scope }: { scope: string }) {
  const { gateway, personal, adapter, notify, destination, clearDestination } = useShell()
  const pending = destination?.page === 'eval' ? destination : undefined
  const previous = drafts.get(gateway.client)
  const draft = previous?.scope === scope ? previous : undefined
  const { demo, account } = gateway
  const models = useMemo(() => {
    const items =
      gateway.sessionModels ??
      (gateway.catalog.source === 'live'
        ? gateway.catalog.models
        : demo
          ? sampleCatalog.models
          : [])
    return items.filter(
      (m) =>
        !m.deprecated &&
        !mediaKind(m.id, m.endpoints) &&
        !m.capabilities.includes('向量') &&
        availableRoutes(m, demo ? undefined : account, demo ? undefined : account?.token).length,
    )
  }, [gateway.sessionModels, gateway.catalog, demo, account])
  const metrics = useMetrics(scope)
  const [template, write] = useState(draft?.template ?? '请用一句话解释 {{topic}}。')
  const names = useMemo(() => variables(template), [template])
  const [cases, setCases] = useState<Variables[]>(draft?.cases ?? [{ topic: '流式输出' }])
  const [targets, choose] = useState<Target[]>(draft?.targets ?? [initial])
  const [concurrency, parallel] = useState('2')
  const [cells, setCells] = useState<Cell[]>([])
  const [width, columns] = useState(1)
  const [running, wait] = useState(false)
  const [review, ask] = useState(false)
  const [error, fail] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const task = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => task.current?.abort(), [])
  const routes = useMemo(() => {
    const map = new Map(
      models.map((m) => [
        m.id,
        availableRoutes(m, demo ? undefined : account, demo ? undefined : account?.token),
      ]),
    )
    return (id: string) => map.get(id) ?? []
  }, [models, demo, account])
  const lanes = useMemo(
    () =>
      targets.map((t) => {
        const model = t.model || models[0]?.id || ''
        return { model, group: t.group || defaultGroup(routes(model)) || '' }
      }),
    [targets, models, routes],
  )
  useEffect(() => {
    if (!pending || gateway.loading) return
    clearDestination()
    const target = { model: pending.model, group: pending.group ?? '' }
    if (
      lanes.some(
        (l, i) => targets[i]?.model && l.model === target.model && l.group === target.group,
      )
    ) {
      notify('当前评测已包含该线路')
    } else if (targets.length >= 4) {
      notify('评测已满 4 条线路，请移除一个目标后再添加', { tone: 'caution' })
    } else choose(targets.length === 1 && !targets[0]?.model ? [target] : [...lanes, target])
  }, [pending, gateway.loading])
  useEffect(() => {
    const next = { scope, template, cases, targets }
    if (gateway.containsSecret(JSON.stringify(next))) drafts.delete(gateway.client)
    else drafts.set(gateway.client, next)
  }, [gateway.client, scope, template, cases, targets])
  const preview = useMemo(() => {
    try {
      if (
        !template.trim() ||
        !names.length ||
        names.length > 32 ||
        !cases.length ||
        cases.length > 100
      )
        throw new Error()
      let size = 0
      const plans = cases.flatMap((row) => {
        const content = expand(template, row)
        size += content.length * lanes.length
        if (size > 2000000) throw new Error()
        return lanes.map(({ model, group }) => {
          const m = models.find((m) => m.id === model)
          if (!m || !routes(model).some((g) => g.name === group)) throw new Error()
          return planFor({
            ...defaultLane(model, m),
            group,
            messages: [{ role: 'user', content }],
            systemPrompt: '',
          })
        })
      })
      return { plans, ...inspect(plans, routes, personal.settings, gateway.hasCredential) }
    } catch {
      return undefined
    }
  }, [lanes, template, cases, names, personal.settings, routes, models, gateway.hasCredential])
  useEffect(() => ask(false), [template, cases, targets, concurrency, models, personal.settings])
  async function load(f: File) {
    try {
      if (f.size > 2000000) throw new Error()
      const rows = importCases(await f.text())
      if (running) return
      setCases(rows)
      fail('')
      notify('已载入 ' + rows.length + ' 个样例，请核对模板变量')
    } catch {
      fail('无法导入，请使用包含表头的 CSV 或对象数组 JSON，最多 100 行、32 列、2 MB。')
    }
  }
  function update(i: number, patch: Partial<Cell>) {
    setCells((old) => old.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  }
  async function start(once?: boolean) {
    if (!preview || running || task.current) return
    if (once === undefined && (preview.categories.length || preview.warning)) {
      ask(true)
      return
    }
    if (once && !preview.original) return
    ask(false)
    fail('')
    const plans = once ? preview.plans : preview.clean
    const controller = new AbortController()
    task.current = controller
    const { signal } = controller
    columns(lanes.length)
    setCells(
      plans.map(({ request: r }) => ({
        prompt: gateway.redact(redactPrivate(r.messages[0]!.content)),
        model: r.model,
        protocol: r.protocol,
        group: r.group!,
        state: '排队',
      })),
    )
    wait(true)
    try {
      await pool(plans.length, Number(concurrency), signal, async (i) => {
        const plan = plans[i]!
        update(i, { state: '运行中' })
        try {
          const message = await oneShot(
            plan,
            gateway,
            routes(plan.request.model),
            signal,
            metrics.record,
          )
          update(i, { state: '成功', message })
        } catch {
          update(i, { state: signal.aborted ? '已停止' : '失败' })
        }
      })
    } finally {
      if (signal.aborted)
        setCells((old) => old.map((c) => (c.state === '排队' ? { ...c, state: '已停止' } : c)))
      task.current = undefined
      wait(false)
    }
  }
  const completed = cells.filter((c) => c.state !== '运行中' && c.state !== '排队').length
  return (
    <>
      <PageHeading title="批量评测" meta={<SourceBadge source={demo ? 'demo' : 'live'} />}>
        <OpticalButton
          disabled={running || !cells.length}
          onClick={() =>
            void exportFile(
              adapter,
              'astelume-eval.csv',
              csvReport(cells, width, demo, gateway.hasCredential),
              'text/csv;charset=utf-8',
            ).catch(() => notify('导出失败'))
          }
        >
          <Download size={16} />
          导出 CSV 报告
        </OpticalButton>
      </PageHeading>
      <div className="eval-view">
        <SuiteControls
          scope={scope}
          draft={{ template, cases, targets: lanes }}
          running={running}
          valid={!!preview}
          load={(suite) => {
            if (!suite.targets.every((t) => routes(t.model).some((g) => g.name === t.group))) {
              notify('套件含已下线、警示或当前密钥不可用的线路，请检查模型与分组。', {
                tone: 'caution',
              })
              return false
            }
            write(suite.template)
            setCases(suite.cases)
            choose(suite.targets)
            setCells([])
            fail('')
            ask(false)
            return true
          }}
        />
        <div className="eval-setup">
          <section className="panel padded stack">
            <SectionTitle title="提示词与样例" icon={ListPlus}>
              <OpticalButton
                variant="ghost"
                disabled={running}
                onClick={() => file.current?.click()}
              >
                <Upload size={15} />
                导入 CSV / JSON
              </OpticalButton>
              <input
                hidden
                type="file"
                accept=".csv,.json"
                aria-label="导入评测样例"
                ref={file}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void load(f)
                  e.target.value = ''
                }}
              />
            </SectionTitle>
            <label className="field">
              提示词模板
              <textarea
                className="input"
                rows={3}
                maxLength={16000}
                disabled={running}
                spellCheck={false}
                value={template}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <small>
              用 {'{{变量名}}'} 标记可替换内容。导入会替换当前样例。未保存的内容仅在本次会话中暂存。
            </small>
            <div className="eval-cases">
              {cases.map((row, i) => (
                <div className="eval-row" key={i}>
                  <b>{i + 1}</b>
                  <div>
                    {names.slice(0, 32).map((name) => (
                      <label className="field" key={name}>
                        {name}
                        <textarea
                          rows={1}
                          aria-label={'样例 ' + (i + 1) + ' · ' + name}
                          className="input"
                          disabled={running}
                          maxLength={30000}
                          value={Object.hasOwn(row, name) ? row[name] : ''}
                          onChange={(e) =>
                            setCases(
                              cases.map((v, j) => (j === i ? { ...v, [name]: e.target.value } : v)),
                            )
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <OpticalButton
                    variant="ghost"
                    disabled={running || cases.length === 1}
                    iconOnly
                    aria-label={'删除样例 ' + (i + 1)}
                    onClick={() => setCases(cases.filter((_, j) => j !== i))}
                  >
                    <X size={15} />
                  </OpticalButton>
                </div>
              ))}
            </div>
            <OpticalButton
              variant="ghost"
              disabled={running || cases.length >= 100}
              onClick={() => setCases([...cases, {}])}
            >
              <Plus size={15} />
              添加样例
            </OpticalButton>
          </section>
          <section className="panel padded stack">
            <SectionTitle title="模型与分组" icon={FlaskConical}>
              <small>{lanes.length} / 4</small>
            </SectionTitle>
            {lanes.map(({ model, group }, i) => (
              <div className="eval-row" key={i}>
                <b>{String.fromCharCode(65 + i)}</b>
                <div className="eval-lane">
                  <SelectField
                    label={'评测模型 ' + (i + 1)}
                    value={model}
                    options={models.map((m) => ({ value: m.id, label: m.id }))}
                    disabled={running}
                    onChange={(value) =>
                      choose(targets.map((t, j) => (i === j ? { model: value, group: '' } : t)))
                    }
                  />
                  <SelectField
                    label={'评测分组 ' + (i + 1)}
                    value={group}
                    options={routes(model).map(groupOption)}
                    disabled={running}
                    onChange={(value) =>
                      choose(targets.map((t, j) => (i === j ? { model, group: value } : t)))
                    }
                  />
                </div>
                <OpticalButton
                  iconOnly
                  variant="ghost"
                  disabled={running || lanes.length === 1}
                  aria-label={'移除目标 ' + (i + 1)}
                  onClick={() => choose(targets.filter((_, j) => j !== i))}
                >
                  <X size={15} />
                </OpticalButton>
              </div>
            ))}
            <div className="spread wrap">
              <OpticalButton
                variant="ghost"
                disabled={running || lanes.length >= 4}
                onClick={() =>
                  choose([...targets, { model: models[lanes.length]?.id ?? '', group: '' }])
                }
              >
                <Plus size={15} />
                添加目标
              </OpticalButton>
              <SelectField
                label="评测并发数"
                value={concurrency}
                options={['1', '2', '3', '4'].map((v) => ({ value: v, label: '并发 ' + v }))}
                disabled={running}
                onChange={parallel}
              />
            </div>
            <div className="eval-summary stack">
              <strong>
                {cases.length} 个样例 × {lanes.length} 个目标 · {cases.length * lanes.length} 次请求
              </strong>
              {preview ? (
                <small>
                  {preview.tokens.toLocaleString()} 输入 Tokens · 已知美元输入费约{' '}
                  {'$' + preview.dollars.toFixed(5)}，未含缺失报价、其他币种和输出。
                </small>
              ) : (
                <small role="status">请检查模板、列名、变量值、批次大小及模型分组。</small>
              )}
              <small>
                {demo
                  ? '演示仅模拟流程，耗时与费用不代表模型实际表现。'
                  : '按当前网关计费。离开本页会终止未完成的请求并清空结果。'}
              </small>
              {running ? (
                <OpticalButton onClick={() => task.current?.abort()}>
                  <Square size={14} />
                  停止评测
                </OpticalButton>
              ) : review && preview ? (
                <section className="pro-review" aria-label="批量发送前核对">
                  <strong>{preview.warning ? '批量费用或上下文超过阈值' : '发现敏感内容'}</strong>
                  <small>{preview.categories.join(' · ')}</small>
                  {preview.preview && <pre>{preview.preview}</pre>}
                  <div className="row wrap">
                    <OpticalButton variant="primary" onClick={() => void start(false)}>
                      {preview.categories.length ? '打码后发送' : '确认运行'}
                    </OpticalButton>
                    {!!preview.categories.length && preview.original && (
                      <OpticalButton onClick={() => void start(true)}>本次放行</OpticalButton>
                    )}
                    <OpticalButton onClick={() => ask(false)}>返回修改</OpticalButton>
                  </div>
                </section>
              ) : (
                <OpticalButton variant="primary" onClick={() => void start()} disabled={!preview}>
                  <Play size={15} />
                  运行评测
                </OpticalButton>
              )}
            </div>
            {error && (
              <p role="alert" className="signal">
                {error}
              </p>
            )}
          </section>
        </div>
        {!!cells.length && (
          <section className="panel padded stack">
            <SectionTitle title="结果矩阵">
              <strong role="status">
                {completed} / {cells.length} · 成功率 {success(cells)}%
              </strong>
            </SectionTitle>
            <small>
              线路成功率按已结束请求统计。首字延迟与吞吐仅计有数据的成功请求，未返回用量时按文本估算。可手动评分
              1–5 分。
            </small>
            <div className="eval-stats" role="region" aria-label="各线路综合指标">
              {summaries(cells, width).map((s, i) => (
                <article key={i}>
                  <div className="spread wrap">
                    <strong>
                      {String.fromCharCode(65 + i)} · {s.model}
                    </strong>
                    <span className="tag">{s.group === 'auto' ? '自动优选' : s.group}</span>
                  </div>
                  <dl>
                    <div>
                      <dt>
                        成功率 · 已结束 {s.done}/{s.count}
                      </dt>
                      <dd>{s.success == null ? '—' : s.success + '%'}</dd>
                    </div>
                    <div>
                      <dt>平均 TTFT</dt>
                      <dd>{s.ttft == null ? '—' : Math.round(s.ttft) + ' ms'}</dd>
                    </div>
                    <div>
                      <dt>平均吞吐</dt>
                      <dd>{s.throughput == null ? '—' : s.throughput.toFixed(1) + ' tok/s'}</dd>
                    </div>
                    <div>
                      <dt>总预估费用</dt>
                      <dd>
                        {[...s.totals]
                          .map(([currency, total]) => money(total, currency))
                          .join(' + ') || '—'}
                        {s.minimum ? ' 起' : ''}
                      </dd>
                    </div>
                  </dl>
                  {!!s.missing && <small>另有 {s.missing} 条成功请求缺少报价。</small>}
                </article>
              ))}
            </div>
            <div className="eval-matrix" role="region" aria-label="评测结果" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">样例</th>
                    {cells.slice(0, width).map((c, i) => (
                      <th scope="col" key={i}>
                        {c.model} · {c.group}
                        <br />
                        <small>成功率 {success(cells.filter((_, j) => j % width === i))}%</small>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: cells.length / width }, (_, i) => (
                    <tr key={i}>
                      <th scope="row">
                        <small>样例 {i + 1}</small>
                        <pre>{cells[i * width]!.prompt}</pre>
                      </th>
                      {cells.slice(i * width, i * width + width).map((c, j) => {
                        const m = c.message
                        return (
                          <td key={j}>
                            <div className="spread">
                              <strong>{c.state}</strong>
                              <SelectField
                                label={'样例 ' + (i + 1) + ' 目标 ' + (j + 1) + ' 评分'}
                                disabled={!m}
                                value={c.score ?? ''}
                                options={['', '1', '2', '3', '4', '5'].map((value) => ({
                                  value,
                                  label: value ? value + ' 分' : '评分',
                                }))}
                                onChange={(score) => update(i * width + j, { score })}
                              />
                            </div>
                            {m && (
                              <>
                                <pre>{m.content}</pre>
                                <small className="mono">
                                  TTFT {m.ttftMs ?? '—'} ms · {rate(m) || '—'} tok/s ·{' '}
                                  {m.cost
                                    ? money(m.cost.total, m.cost.currency) +
                                      (m.cost.minimum ? ' 起' : '')
                                    : '待报价'}
                                </small>
                              </>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </>
  )
}
