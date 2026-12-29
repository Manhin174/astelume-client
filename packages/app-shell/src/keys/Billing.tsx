import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ChevronRight, Gift, RefreshCw, ReceiptText } from 'lucide-react'
import {
  DEFAULT_GATEWAY,
  networkPolicy,
  catalogGroups,
  type LogQuery,
  type LogPage,
  type WeekUsage,
} from '@astelume/core-sdk'
import { OpticalButton, Skeleton, StatusPill } from '@astelume/ui-kit'
import { useShell } from '../context'
import { money, SelectField } from '../shared'
import { groupOption } from '../models/prices'
import { LogDetail } from './LogDetail'

export function useWeek(revision: number) {
  const {
    gateway: { billing },
  } = useShell()
  const [state, set] = useState<{ billing: typeof billing; week?: WeekUsage; error?: boolean }>()
  useEffect(() => {
    if (!billing) {
      set(undefined)
      return
    }
    let active = true
    set(undefined)
    billing.usageWeek().then(
      (week) => {
        if (active) set({ billing, week })
      },
      () => {
        if (active) set({ billing, error: true })
      },
    )
    return () => {
      active = false
    }
  }, [billing, revision])
  return state?.billing === billing ? state : undefined
}

export function RedeemForm() {
  const { gateway, notify } = useShell()
  const busy = gateway.redeeming
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)
  const lock = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [gateway.billing])
  async function submit(input: HTMLInputElement) {
    if (!gateway.billing || !input.value.trim() || busy || lock.current) return
    if (gateway.containsSecret(input.value)) {
      input.value = ''
      setReady(false)
      notify('检测到已保存的凭据，已清空输入并阻止核销', { tone: 'caution' })
      return
    }
    lock.current = true
    setError(false)
    const request = gateway.billing.redeem(input.value)
    input.value = ''
    setReady(false)
    try {
      const credited = await request
      notify(
        credited === null
          ? '核销成功，正在更新余额'
          : '核销成功，已到账 ' + money(credited, 'USD', 4),
        { tone: 'positive' },
      )
    } catch {
      if (active.current) setError(true)
    } finally {
      lock.current = false
    }
  }
  return (
    <form
      className="redeem-form"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void submit(e.currentTarget.querySelector('input')!)
      }}
    >
      <label htmlFor="redeem-code">
        <Gift size={15} />
        兑换码充值
      </label>
      <div className="row">
        <input
          id="redeem-code"
          className="input"
          type="password"
          placeholder="输入兑换码"
          autoComplete="off"
          maxLength={256}
          required
          disabled={busy}
          onChange={(e) => setReady(!!e.currentTarget.value.trim())}
        />
        <OpticalButton type="submit" variant="tint" disabled={!ready || busy}>
          {busy ? '核销中…' : '确认核销'}
        </OpticalButton>
      </div>
      {error && (
        <small role="alert">未能确认到账，请先核对余额与调用日志。系统不会自动重试。</small>
      )}
    </form>
  )
}

const labels = ['全部类型', '充值', '消费', '管理', '系统', '错误', '退款']
export function UsageLogs({ revision }: { revision: number }) {
  const { gateway, adapter, notify } = useShell()
  const { billing } = gateway
  const [filter, setFilter] = useState({ model: '', group: '', type: 0 })
  const [query, setQuery] = useState<LogQuery>({ page: 1 })
  const [result, setResult] = useState<LogPage | null>()
  const [detail, setDetail] = useState<LogPage['items'][number]>()
  useEffect(() => {
    setDetail(undefined)
    if (!billing) return
    let active = true
    setResult(undefined)
    billing.usageLogs(query).then(
      (r) => {
        if (active) setResult(r)
      },
      () => {
        if (active) setResult(null)
      },
    )
    return () => {
      active = false
    }
  }, [query, billing, revision])
  const page = query.page ?? 1
  const groups = catalogGroups(gateway.routingCatalog, gateway.account)
  return (
    <section
      id="usage-logs"
      className="panel padded stack account-logs"
      tabIndex={-1}
      aria-label="近期调用明细日志"
    >
      <header className="spread">
        <h2 className="row">
          <ReceiptText size={17} />
          近期调用明细日志
        </h2>
        <button
          className="link"
          onClick={() =>
            void adapter.shell
              .openExternal(DEFAULT_GATEWAY + '/usage-logs', networkPolicy('payment'))
              .catch(() => notify('无法打开官网'))
          }
        >
          前往中转站完整日志
          <ArrowUpRight size={14} />
        </button>
      </header>
      {billing ? (
        <>
          {detail && (
            <LogDetail
              row={detail}
              type={(detail.type && labels[detail.type]) || '其他'}
              close={() => setDetail(undefined)}
            />
          )}
          <form
            className="log-filter"
            onSubmit={(e) => {
              e.preventDefault()
              if (
                gateway.redact(filter.model) !== filter.model ||
                gateway.containsSecret(filter.group)
              ) {
                setFilter({ ...filter, model: '', group: '' })
                notify('日志筛选内容可能包含凭据，已阻止查询', { tone: 'caution' })
                return
              }
              setQuery({ ...filter, page: 1 })
            }}
          >
            <input
              type="search"
              className="input"
              value={filter.model}
              autoComplete="off"
              maxLength={160}
              placeholder="输入模型 ID"
              aria-label="日志模型"
              onChange={(e) => setFilter({ ...filter, model: e.target.value })}
            />
            <SelectField
              label="日志分组"
              value={filter.group}
              onChange={(v) => setFilter({ ...filter, group: v })}
              options={[{ value: '', label: '全部分组' }, ...groups.map(groupOption)]}
            />
            <SelectField
              label="日志类型"
              value={String(filter.type)}
              onChange={(v) => setFilter({ ...filter, type: Number(v) })}
              options={labels.map((label, n) => ({ label, value: String(n) }))}
            />
            <OpticalButton type="submit" variant="tint">
              筛选日志
            </OpticalButton>
            <OpticalButton
              type="button"
              aria-label="刷新日志"
              iconOnly
              disabled={result === undefined}
              onClick={() => setQuery({ ...query })}
            >
              <RefreshCw size={16} />
            </OpticalButton>
          </form>
          {result === undefined ? (
            <div className="stack" role="status" aria-label="正在读取调用日志">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} height={32} />
              ))}
            </div>
          ) : result === null ? (
            <p role="alert">日志暂时无法读取，请检查筛选条件或刷新账号。</p>
          ) : (
            <>
              {!result.items.length ? (
                <p className="subtle">当前条件下暂无调用记录。</p>
              ) : (
                <div className="log-table">
                  <table>
                    <thead>
                      <tr>
                        {[
                          '时间',
                          '模型',
                          '分组',
                          '提示 / 补全 Token',
                          '耗时',
                          '金额（USD）',
                          '类型',
                        ].map((t) => (
                          <th key={t}>{t}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.items.map((r, i) => (
                        <tr key={i} onClick={() => setDetail(r)}>
                          <td>
                            {r.createdAt ? new Date(r.createdAt).toLocaleString('zh-CN') : '—'}
                          </td>
                          <td className="mono">
                            <button type="button" className="log-open" aria-haspopup="dialog">
                              {r.model || '—'}
                              <span className="assistive"> 查看调用日志详情</span>
                              <ChevronRight size={14} />
                            </button>
                          </td>
                          <td>{r.group || '—'}</td>
                          <td className="mono">
                            {r.input?.toLocaleString() ?? '—'} / {r.output?.toLocaleString() ?? '—'}
                          </td>
                          <td>{r.seconds === null ? '—' : r.seconds + ' s'}</td>
                          <td className="mono">{money(r.amount, 'USD', 6)}</td>
                          <td>
                            <StatusPill
                              tone={
                                r.type === 5 ? 'negative' : r.type === 1 ? 'positive' : 'neutral'
                              }
                            >
                              {(r.type && labels[r.type]) || '其他'}
                            </StatusPill>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="spread">
                <small>
                  第 {page} 页 · 共 {result.total} 条
                </small>
                <div className="row">
                  <OpticalButton
                    disabled={page <= 1}
                    onClick={() => setQuery({ ...query, page: page - 1 })}
                  >
                    上一页
                  </OpticalButton>
                  <OpticalButton
                    disabled={page * 20 >= result.total}
                    onClick={() => setQuery({ ...query, page: page + 1 })}
                  >
                    下一页
                  </OpticalButton>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
        <p className="subtle">请在中转站同源工作台登录后查看调用日志与核销兑换码。</p>
      )}
    </section>
  )
}
