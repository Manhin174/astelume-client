import { OpticalSlider } from '@astelume/ui-kit'
import { useState } from 'react'
import { networkPolicy } from '@astelume/core-sdk'
import {
  Activity,
  ArrowUpRight,
  ChartNoAxesColumn,
  Eye,
  EyeOff,
  ShieldCheck,
  WalletCards,
} from 'lucide-react'
import { OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import { DEFAULT_GATEWAY, type Ledger } from '@astelume/core-sdk'
import { useShell } from '../context'
import { money, SectionTitle } from '../shared'

import { RedeemForm } from './Billing'
export function AssetSummary({ data }: { data: Ledger }) {
  const [visible, setVisible] = useState(true)
  const { adapter, notify, gateway } = useShell()
  const spent = data.week.every((d) => d.spend !== null)
    ? data.week.reduce((total, row) => total + row.spend!, 0)
    : null
  const available =
    data.balance !== null && data.quotaLimit !== null && data.quotaLimit > 0
      ? Math.min(100, Math.max(0, (data.balance / data.quotaLimit) * 100))
      : null
  function amount(value: number | null) {
    return visible ? money(value, data.currency) : '••••••'
  }
  const protection = gateway.account ? 'memory' : adapter.secureStore.protection
  return (
    <section className="panel bento asset-summary">
      <div className="spread">
        <h2>
          <WalletCards size={18} />
          可用余额{' '}
          <OpticalButton
            variant="ghost"
            iconOnly
            aria-label={visible ? '隐藏余额' : '显示余额'}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <Eye size={16} /> : <EyeOff size={16} />}
          </OpticalButton>
        </h2>
        <button
          type="button"
          className="link"
          aria-label="前往官网充值 ↗"
          onClick={() =>
            void adapter.shell
              .openExternal(DEFAULT_GATEWAY + '/wallet', networkPolicy('payment'))
              .catch(() => notify('无法打开官网'))
          }
        >
          前往官网充值 <ArrowUpRight size={15} />
        </button>
      </div>
      <div className="balance mono">{amount(data.balance)}</div>
      <div className="quota-block">
        <div className="spread">
          <span>额度剩余</span>
          <span className="mono">
            {visible && available !== null ? available.toFixed(1) + '%' : '—'}
          </span>
        </div>
        <div className="quota-track">
          {visible && available !== null && <span style={{ width: available + '%' }} />}
        </div>
      </div>
      <div className="asset-metrics">
        <div>
          <span>{gateway.account ? '累计消耗' : '本月消耗'}</span>
          <strong>
            {amount(
              gateway.account
                ? gateway.account.user.used_quota / gateway.account.quotaPerUnit
                : data.monthlySpend,
            )}
          </strong>
        </div>
        <div>
          <span>近 7 日消耗</span>
          <strong>{amount(spent)}</strong>
        </div>
        <div>
          <span>活跃密钥</span>
          <strong>{data.keys.filter((k) => k.status === 'active').length}</strong>
        </div>
      </div>
      {gateway.billing && <RedeemForm />}
      <div className="protection">
        <ShieldCheck size={15} />
        {protection === 'os'
          ? '系统密钥链保护'
          : protection === 'encrypted'
            ? '浏览器密钥环 · AES-GCM'
            : '仅当前会话 · 内存保护'}
        <span className="mono">{data.group}</span>
      </div>
    </section>
  )
}

export function UsageChart({ data }: { data: Ledger }) {
  const [mode, setMode] = useState<'spend' | 'tokens'>('spend')
  const [hover, setHover] = useState<number>()
  const points = data.week.map((row) => row[mode])
  const max = Math.max(0, ...points.map((v) => v ?? 0))
  const total = points.some((v) => v === null)
    ? null
    : points.reduce<number>((sum, v) => sum + (v ?? 0), 0)
  const format = (n: number | null) =>
    mode === 'spend' ? money(n, data.currency) : (n?.toLocaleString('en-US') ?? '—')
  const step = max === 0 ? 1 : 10 ** Math.floor(Math.log10(max))
  const ceiling = max === 0 ? 4 : Math.ceil(max / step) * step
  const row = hover === undefined ? null : data.week[hover]
  return (
    <section className="panel bento usage-chart">
      <SectionTitle title="近 7 日用量" icon={ChartNoAxesColumn}>
        <SegmentedPill
          label="用量维度"
          className="metric-switch"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'spend', label: '按费用' },
            { value: 'tokens', label: '按 Token' },
          ]}
        />
      </SectionTitle>
      <div className="chart-caption">
        <span>{row ? row.date.replaceAll('-', '/') : '7 日合计'}</span>
        <strong className="mono">{format(row ? row[mode] : total)}</strong>
        {mode === 'tokens' && <span>Tokens</span>}
      </div>
      {total === null ? (
        <div className="chart-missing">
          <Activity size={24} />
          暂无完整用量记录
        </div>
      ) : (
        <figure className="chart-plot" aria-label="近七天用量柱状图">
          <div className="y-labels" aria-hidden="true">
            {[4, 3, 2, 1, 0].map((n) => (
              <span key={n}>
                {Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(
                  (ceiling * n) / 4,
                )}
              </span>
            ))}
          </div>
          <div className="bars">
            <OpticalSlider
              aria-label="选择用量日期"
              className="bar-slider"
              min={0}
              max={6}
              step={1}
              value={hover ?? 6}
              aria-valuetext={
                (data.week[hover ?? 6]?.date ?? '') +
                ' ' +
                format(data.week[hover ?? 6]?.[mode] ?? null)
              }
              onChange={setHover}
              onBlur={() => setHover(undefined)}
            />
            <div className="chart-lines" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <i key={i} />
              ))}
            </div>
            {data.week.map((d, index) => {
              const v = d[mode] ?? 0
              const body = (
                <>
                  <span
                    className="bar-fill"
                    style={{ height: (v / ceiling) * 100 + '%' }}
                    data-active={(hover ?? 6) === index}
                  />
                  <span className="bar-day mono">{d.date.slice(5).replace('-', '/')}</span>
                </>
              )
              return (
                <div key={d.date} className="bar-slot">
                  <button
                    type="button"
                    className="bar"
                    aria-label={d.date + ' ' + format(v)}
                    aria-pressed={hover === index}
                    onPointerEnter={() => setHover(index)}
                    onPointerLeave={() => setHover(undefined)}
                    onClick={() => setHover(index)}
                    onFocus={() => setHover(index)}
                    onBlur={() => setHover(undefined)}
                  >
                    {body}
                  </button>
                  <span className="bar bar-static" aria-hidden="true">
                    {body}
                  </span>
                </div>
              )
            })}
          </div>
        </figure>
      )}
    </section>
  )
}
